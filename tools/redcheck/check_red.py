#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""域名防红自动巡检（DNS 黑名单源，经 DoH 直查，绕开本地 DNS 污染）
每 5 分钟跑一次（systemd timer）：
  - Spamhaus DBL（邮件网关拦截源）
  - SURBL（邮件链接扫描源）
  - URIBL（邮件链接扫描源）
判定防误报：任一源连续两次巡检都命中才确认 RED；首次命中只标 pending。
确认 RED 后写入状态文件，中转页据此切到健康域名。
"""
import json, os, sqlite3, sys
import urllib.request
from datetime import datetime, timezone

POOL_FALLBACK = ["bagolive.win", "jdace.site", "sodocasino.win", "xojili.site"]
DB_PATH = "/var/lib/gateway-console/gateway.db"

def load_pool():
    """落地池：从数据库读 role='landing' 的域名；读不到用兜底列表。"""
    try:
        con = sqlite3.connect(DB_PATH)
        rows = [r[0] for r in con.execute("SELECT domain FROM domains WHERE role='landing' ORDER BY id")]
        con.close()
        if rows:
            return rows
    except Exception:
        pass
    return list(POOL_FALLBACK)

STATUS_PATH = "/var/www/redcheck/status.json"
PREV_PATH = "/var/www/redcheck/prev.json"
LOG_PATH = "/var/log/gateway-redcheck.log"
ENTRY = "/logo.gif"
DOH = "https://dns.google/resolve?name={}&type=A"

SOURCES = [("spamhaus", "dbl.spamhaus.org"),
           ("surbl", "multi.surbl.org"),
           ("uribl", "multi.uribl.com")]

def log(msg):
    line = f"[{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}] {msg}"
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass
    print(line)

def dns_blocked_doh(domain, suffix):
    """DoH 查询黑名单：返回 True(列入) / False(未列入) / None(查询失败)。"""
    q = domain + "." + suffix
    try:
        req = urllib.request.Request(DOH.format(q), headers={"Accept": "application/dns-json"})
        with urllib.request.urlopen(req, timeout=15) as resp:
            data = json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    status = data.get("Status")
    if status == 3:  # NXDOMAIN = 未列入
        return False
    if status != 0:
        return None
    answers = [str(a.get("data", "")) for a in data.get("Answer", [])]
    return any(a.startswith("127.") for a in answers)

def load_prev():
    try:
        with open(PREV_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}

def main():
    os.makedirs(os.path.dirname(STATUS_PATH), exist_ok=True)
    pool = load_pool()
    prev = load_prev()
    now_prev = {}
    report = {}
    for d in pool:
        src = {}
        for name, suffix in SOURCES:
            src[name] = dns_blocked_doh(d, suffix)
        confirmed, pending = [], []
        for name, _ in SOURCES:
            r = src[name]
            if r is True:
                (confirmed if prev.get(d, {}).get(name) is True else pending).append(name)
        red = bool(confirmed)
        lines = []
        for name, _ in SOURCES:
            v = src[name]
            lines.append(f"{name}:{'RED' if v is True else ('ok' if v is False else '?')}")
        if pending:
            lines.append(f"pending首次命中: {','.join(pending)}")
        report[d] = {"red": red, "pending": pending, "sources": lines}
        now_prev[d] = src
        log(f"{d}: {'RED' if red else 'OK'} | {'; '.join(lines)}")

    with open(PREV_PATH, "w", encoding="utf-8") as f:
        json.dump(now_prev, f, ensure_ascii=False)

    active = next((d for d in pool if report[d].get("red") is False and not report[d].get("pending")), None)
    degraded = active is None
    if active is None:
        active = next((d for d in pool if report[d].get("red") is False), pool[0])

    status = {
        "updated": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "entry": ENTRY,
        "active": active,
        "degraded": degraded,
        "pool": pool,
        "domains": report,
    }
    with open(STATUS_PATH, "w", encoding="utf-8") as f:
        json.dump(status, f, ensure_ascii=False, indent=1)
    log(f"active={active} degraded={degraded} status written")
    if degraded:
        log("WARNING: 池内域名全部 RED/pending，回退使用第一个")

if __name__ == "__main__":
    try:
        main()
    except Exception as e:
        log(f"FATAL {type(e).__name__}: {e}")
        sys.exit(1)
