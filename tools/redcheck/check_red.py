#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""域名防红自动巡检（每 5 分钟跑一次，systemd timer）：
  - Google Safe Browsing 官方状态查询（透明报告公开接口，无 key）：
    被标记=2/3 直接判红 —— 日本客户在 Chrome/Line/Safari 看到的红屏就是它
  - Spamhaus DBL + SURBL（邮件黑名单，本地 DNS 直连查询）
  - OpenPhish（全球钓鱼 URL feed，https 拉取）
判定防误报：DNS/feed 源滞回计分，score>=2 确认 RED，==1 是 pending；
Safe Browsing 命中是权威信号，直接置 3（立即红）。确认 RED 后写入状态
文件，中转域名据此 302 到健康落地域名，红域名不参与轮换。

说明：
- URIBL 对未注册查询者一律返回 127.0.0.1（假命中），已剔除；
- Spamhaus/SURBL 经公共 DoH 会被拒绝，必须用服务器本地 DNS 直连查询。
- 手动标红 override.json（运维兜底，root 直接写文件，优先级最高）。

Safe Browsing 透明报告接口返回样例：
  [["sb.ssr",2,false,false,true,false,false,<检测时间ms>,"https://域名",false]]
状态码：1/4=安全，2=部分内容欺骗性（红），3=恶意/钓鱼（红），6=无数据。
"""
import json, os, re, socket, sqlite3, sys, urllib.request, urllib.error, urllib.parse
from datetime import datetime, timezone
from urllib.parse import urlsplit

POOL_FALLBACK = ["bagolive.win", "jdace.site", "sodocasino.win", "xojili.site"]
DB_PATH = "/var/lib/gateway-console/gateway.db"
STATUS_PATH = "/var/www/redcheck/status.json"
PREV_PATH = "/var/www/redcheck/prev.json"
OVERRIDE_PATH = "/var/lib/gateway-console/redcheck-override.json"
LOG_PATH = "/var/log/gateway-redcheck.log"
ENTRY = "/logo.gif"
OPENPHISH_FEED = "https://openphish.com/feed.txt"
SAFEBROWSING_API = ("https://transparencyreport.google.com/transparencyreport/"
                    "api/v3/safebrowsing/status?site=")
UA = "Mozilla/5.0 (redcheck; +https://gateway.local)"

# DNS 黑名单源：(源名, 后缀)。openphish/safebrowsing 不走 DNS，单独处理。
DNS_SOURCES = [("spamhaus", "dbl.spamhaus.org"),
               ("surbl", "multi.surbl.org")]
SOURCE_NAMES = ["safebrowsing", "spamhaus", "surbl", "openphish"]


def load_pool():
    """监测池：落地 + 中转域名都要查红；读不到用兜底列表。"""
    try:
        con = sqlite3.connect(DB_PATH)
        rows = [r[0] for r in con.execute("SELECT domain FROM domains ORDER BY id")]
        con.close()
        if rows:
            return rows
    except Exception:
        pass
    return list(POOL_FALLBACK)


def load_client_redirect_hosts():
    """客户端分流跳转池里的域名（settings.client_redirect_rules）。"""
    hosts = []
    try:
        con = sqlite3.connect(DB_PATH)
        row = con.execute("SELECT value FROM settings WHERE key='client_redirect_rules'").fetchone()
        con.close()
        if row:
            data = json.loads(row[0] or "{}")
            if isinstance(data, dict):
                for item in data.values():
                    urls = []
                    if isinstance(item, dict):
                        if isinstance(item.get("urls"), list):
                            urls = item["urls"]
                        elif item.get("url"):
                            urls = [item["url"]]
                    elif isinstance(item, str):
                        urls = [item]
                    for u in urls:
                        h = urlsplit(str(u)).netloc.split(":")[0].lower()
                        if h:
                            hosts.append(h)
    except Exception:
        pass
    return hosts


def load_landing_pool():
    """落地池：只有落地域名能当 active（中转域名是入口，不参与轮换）。"""
    try:
        con = sqlite3.connect(DB_PATH)
        rows = [r[0] for r in con.execute("SELECT domain FROM domains WHERE role='landing' ORDER BY id")]
        con.close()
        return rows
    except Exception:
        return list(POOL_FALLBACK)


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


def safebrowsing_blocked(domain):
    """Google Safe Browsing 官方状态查询（透明报告公开接口，无 key）。
    返回 True(被标记=红) / False(安全或无数据) / None(查询失败)。
    """
    site = urllib.parse.quote("https://" + domain, safe="")
    req = urllib.request.Request(SAFEBROWSING_API + site, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            text = resp.read(8000).decode("utf-8", "replace")
    except (urllib.error.URLError, OSError, ValueError) as exc:
        log(f"safebrowsing {domain}: query failed {type(exc).__name__}")
        return None
    m = re.search(r"\[\"sb\.ssr\",(\d+)", text)
    if not m:
        log(f"safebrowsing {domain}: unparsable response")
        return None
    code = int(m.group(1))
    if code in (2, 3):
        return True   # 2=部分内容欺骗性，3=恶意/钓鱼 —— 红
    if code in (1, 4, 6):
        return False  # 1/4=安全，6=无数据
    return None       # 其他状态码按失败处理，不改分数


def openphish_hosts():
    """拉取 OpenPhish 当前钓鱼 URL feed，返回主机名集合；失败返回 None。"""
    req = urllib.request.Request(OPENPHISH_FEED, headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=25) as resp:
            data = resp.read(2 * 1024 * 1024)
    except (urllib.error.URLError, OSError, ValueError) as exc:
        log(f"openphish fetch failed: {type(exc).__name__}")
        return None
    hosts = set()
    for line in data.decode("utf-8", "replace").splitlines():
        line = line.strip()
        if not line.startswith("http"):
            continue
        try:
            host = (urlsplit(line).netloc or "").lower().split(":")[0]
            if host:
                hosts.add(host)
        except ValueError:
            pass
    return hosts


def load_override():
    """手动标红列表：{域名: True}；读不到返回空。"""
    try:
        with open(OVERRIDE_PATH, encoding="utf-8") as f:
            data = json.load(f)
        if isinstance(data, dict):
            return {str(k): True for k, v in data.items() if v is True}
    except Exception:
        pass
    return {}


def load_prev():
    try:
        with open(PREV_PATH, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return {}


def main():
    os.makedirs(os.path.dirname(STATUS_PATH), exist_ok=True)
    pool = load_pool()
    for h in load_client_redirect_hosts():
        if h not in pool:
            pool.append(h)
    override = load_override()
    prev = load_prev()
    phish_hosts = openphish_hosts()
    now_prev = {}
    report = {}
    for d in pool:
        src = {}
        src["safebrowsing"] = safebrowsing_blocked(d)
        for name, suffix in DNS_SOURCES:
            src[name] = dns_blocked(d, suffix)
        src["openphish"] = (d in phish_hosts) if phish_hosts is not None else None
        # 滞回计分：命中 +1（上限 3），干净 -1（下限 0），查询失败不动。
        # Safe Browsing 命中是权威信号，直接置 3（立即红）。
        # score>=2 确认红，score==1 是 pending —— 单次抖动不会翻转状态。
        scores = {}
        red_sources, pending_sources = [], []
        for name in SOURCE_NAMES:
            r = src[name]
            old = prev.get(d, {}).get(name, 0)
            if r is True:
                new = 3 if name == "safebrowsing" else min(3, old + 1)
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
        for name in SOURCE_NAMES:
            v = src[name]
            lines.append(f"{name}:{'RED' if v is True else ('ok' if v is False else '?')}[score={scores[name]}]")
        if d in override:
            red = True
            pending_sources = []
            red_sources = ["manual"]
            lines.append("manual:true")
        if pending_sources:
            lines.append(f"pending: {','.join(pending_sources)}")
        report[d] = {"red": red, "pending": pending_sources, "sources": lines}
        now_prev[d] = scores
        log(f"{d}: {'RED' if red else 'OK'} | {'; '.join(lines)}")

    with open(PREV_PATH, "w", encoding="utf-8") as f:
        json.dump(now_prev, f, ensure_ascii=False)

    landing = load_landing_pool()
    active = next((d for d in landing if report.get(d, {}).get("red") is False and not report.get(d, {}).get("pending")), None)
    degraded = active is None
    if active is None:
        active = next((d for d in landing if report.get(d, {}).get("red") is False), landing[0] if landing else pool[0])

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
