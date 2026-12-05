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
import json, os, socket, sqlite3, sys
from datetime import datetime, timezone

POOL_FALLBACK = ["bagolive.win", "jdace.site", "sodocasino.win", "xojili.site"]
DB_PATH = "/var/lib/gateway-console/gateway.db"

# 说明：
# - URIBL 对未注册查询者一律返回 127.0.0.1（假命中），已剔除；
# - Spamhaus/SURBL 经公共 DoH 会被拒绝（127.255.255.254 / SERVFAIL），
#   必须用服务器本地 DNS 直连查询才是真实结果。
SOURCES = [("spamhaus", "dbl.spamhaus.org"),
           ("surbl", "multi.surbl.org")]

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

def log(msg):
    line = f"[{datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')}] {msg}"
    try:
        with open(LOG_PATH, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except OSError:
        pass
    print(line)

def dns_blocked(domain, suffix):
    """本地 DNS 直连黑名单查询：返回 True(列入) / False(未列入) / None(查询失败)。

    公共 DoH（Google/Cloudflare）查这些黑名单会被拒绝或返回假命中，
    必须走服务器本地 resolver（systemd-resolved 上游真实递归）。
    """
    q = domain + "." + suffix
    try:
        answers = socket.getaddrinfo(q, None, family=socket.AF_INET)
        hits = [a[4][0] for a in answers]
        # Spamhaus 127.0.1.x = 列入；127.255.255.254 = 查询被拒（按失败处理）
        if any(h.startswith("127.255.") for h in hits):
            return None
        return any(h.startswith("127.") for h in hits)
    except socket.gaierror:
        return False  # NXDOMAIN = 未列入
    except Exception:
        return None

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
            src[name] = dns_blocked(d, suffix)
        # 滞回计分：命中 +1（上限 3），干净 -1（下限 0），查询失败不动。
        # score>=2 才确认红，score==1 是 pending —— 单次抖动不会翻转状态，
        # 域名红了也不会因为一轮查询抖动就变绿。
        scores = {}
        red_sources, pending_sources = [], []
        for name, _ in SOURCES:
            r = src[name]
            old = prev.get(d, {}).get(name, 0)
            if r is True:
                new = min(3, old + 1)
            elif r is False:
                new = max(0, old - 1)
            else:
                new = old
            scores[name] = new
            if new >= 2:
                red_sources.append(f"{name}({new})")
            elif new == 1:
                pending_sources.append(f"{name}(1)")
        red = bool(red_sources)
        lines = []
        for name, _ in SOURCES:
            v = src[name]
            lines.append(f"{name}:{'RED' if v is True else ('ok' if v is False else '?')}[score={scores[name]}]")
        if pending_sources:
            lines.append(f"pending: {','.join(pending_sources)}")
        report[d] = {"red": red, "pending": pending_sources, "sources": lines}
        now_prev[d] = scores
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
