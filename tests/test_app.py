import base64
import hashlib
import hmac
import http.cookiejar
import json
import os
import sqlite3
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from datetime import datetime
from html.parser import HTMLParser
from pathlib import Path
from unittest import mock

import app


class AppTest(unittest.TestCase):
    # urllib 默认 UA 是 `Python-urllib/3.x`，会命中 app.BOT_UA_PATTERNS 被判成
    # 爬虫，导致 /guard/check 永远带 bot 原因、也走不到 IPRegistry 分支。
    # 测试模拟的是后台管理员的浏览器，统一带一个桌面 UA。
    DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        os.environ["GATEWAY_ADMIN_USER"] = "admin"
        os.environ["GATEWAY_ADMIN_PASSWORD"] = "admin123456"
        app.DATA_DIR = Path(cls.temp.name) / "data"
        app.STORE = app.Store(Path(cls.temp.name) / "test.db")
        app.SESSIONS.clear()
        app.CAPTCHAS.clear()
        cls.server = app.ThreadingHTTPServer(("127.0.0.1", 0), app.Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.base = f"http://127.0.0.1:{cls.server.server_port}"
        jar = http.cookiejar.CookieJar()
        cls.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(jar))

    def setUp(self):
        # 每个测试方法独立：清空访问流水，避免上一条测试在同一 IP（127.0.0.1）
        # 留下的多种 UA 记录触发 UA 轮换检测，污染本条断言。
        app.STORE.clear_events()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.temp.cleanup()

    @classmethod
    def request(cls, path, method="GET", body=None):
        data = json.dumps(body).encode() if body is not None else None
        request = urllib.request.Request(cls.base + path, data=data, method=method)
        request.add_header("User-Agent", cls.DEFAULT_UA)
        if data:
            request.add_header("Content-Type", "application/json")
        try:
            response = cls.opener.open(request)
        except urllib.error.HTTPError as error:
            return error.code, json.loads(error.read())
        with response:
            return response.status, json.loads(response.read())

    def test_complete_flow(self):
        _, captcha = self.request("/api/auth/captcha")
        left, operator, right, _, _ = captcha["question"].split()
        answer = int(left) + int(right) if operator == "+" else int(left) - int(right)
        status, result = self.request("/api/auth/login", "POST", {
            "username": "admin", "password": "admin123456",
            "captcha_id": captcha["id"], "captcha": str(answer),
        })
        self.assertEqual(status, 200)
        self.assertTrue(result["ok"])

        status, result = self.request("/track/visit?domain=example.com&path=/home")
        self.assertEqual(status, 201)
        self.assertGreater(result["id"], 0)

        _, dashboard = self.request("/api/dashboard")
        self.assertEqual(dashboard["total"], 1)
        self.assertEqual(dashboard["visits"], 1)

        _, events = self.request("/api/events?domain=example.com")
        self.assertEqual(events["total"], 1)
        self.assertEqual(events["items"][0]["domain"], "example.com")

        status, domain = self.request("/api/domains", "POST", {
            "domain": "site.example.com", "upstream_port": 8080,
        })
        self.assertEqual(status, 201)
        self.assertFalse(domain["nginx_configured"])

        status, updated_domain = self.request("/api/domains", "POST", {
            "domain": "site.example.com", "frontend_entry": "images/logo.gif",
        })
        self.assertEqual(status, 201)
        self.assertEqual(updated_domain["id"], domain["id"])
        self.assertEqual(app.STORE.domains()[0]["frontend_entry"], "images/logo.gif")

        status, deleted_domain = self.request("/api/domains/site.example.com", "DELETE")
        self.assertEqual(status, 200)
        self.assertTrue(deleted_domain["ok"])
        self.assertIsNone(app.STORE.domain("site.example.com"))
        status, missing_domain = self.request("/api/domains/site.example.com", "DELETE")
        self.assertEqual(status, 404)
        self.assertIn("已经删除", missing_domain["error"])

        status, saved = self.request("/api/settings", "POST", {
            "country_blacklist": "US, GB", "block_android": True,
        })
        self.assertEqual(status, 200)
        self.assertTrue(saved["ok"])
        _, settings = self.request("/api/settings")
        self.assertEqual(settings["country_blacklist"], "US, GB")
        self.assertTrue(settings["block_android"])

        status, downloaded = self.request("/api/catalog/download", "POST", {"source_id": "landing-page"})
        self.assertEqual(status, 201)
        self.assertTrue(Path(downloaded["local_path"], "index.html").is_file())
        self.assertTrue(Path(downloaded["local_path"], "css", "style.css").is_file())
        self.assertTrue(Path(downloaded["local_path"], "images", "d1.jpg").is_file())
        _, projects = self.request("/api/projects")
        self.assertEqual(len(projects["items"]), 1)
        self.assertTrue(projects["catalog"][0]["downloaded"])

        status, updated = self.request("/api/projects/1/update", "POST", {})
        self.assertEqual(status, 200)
        self.assertTrue(updated["ok"])

        status, duplicate = self.request("/api/catalog/download", "POST", {"source_id": "landing-page"})
        self.assertEqual(status, 409)
        self.assertIn("已经下载", duplicate["error"])

        status, deleted = self.request("/api/projects/1", "DELETE")
        self.assertEqual(status, 200)
        self.assertTrue(deleted["ok"])

    def test_ipregistry_status_reads_real_credit_balance_header(self):
        class StatusResponse:
            headers = {
                "Ipregistry-Credits-Remaining": "54179",
                "Ipregistry-Credits-Consumed": "1",
            }

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            @staticmethod
            def read():
                return b"{}"

        app.STORE.save_settings({"ipregistry_api_key": "test-key"})
        with mock.patch("app.urllib.request.urlopen", return_value=StatusResponse()) as urlopen:
            status, result = self.request("/api/ipregistry/status")
        self.assertEqual(status, 200)
        self.assertEqual(result["remaining"], 54179)
        self.assertEqual(result["consumed"], 1)
        self.assertIn("key=test-key", urlopen.call_args.args[0].full_url)

        app.STORE.save_settings({"ipregistry_api_key": ""})
        status, result = self.request("/api/ipregistry/status")
        self.assertEqual(status, 200)
        self.assertFalse(result["configured"])
        self.assertIsNone(result["remaining"])

    def test_country_select_ui_and_whitelist_explanation_are_bundled(self):
        html = (app.STATIC_DIR / "index.html").read_text(encoding="utf-8")
        script = (app.STATIC_DIR / "app.js").read_text(encoding="utf-8")
        self.assertEqual(html.count("data-country-select"), 2)
        self.assertIn("未选择的所有国家会自动加入黑名单", html)
        self.assertIn("COUNTRY_CODES", script)
        self.assertIn("setCountrySelectValue", script)

    def test_dashboard_weekly_chart_and_today_clicks_are_bundled(self):
        html = (app.STATIC_DIR / "index.html").read_text(encoding="utf-8")
        script = (app.STATIC_DIR / "app.js").read_text(encoding="utf-8")
        styles = (app.STATIC_DIR / "styles.css").read_text(encoding="utf-8")
        self.assertIn('id="statTodayClicks"', html)
        self.assertIn('id="weeklyChart"', html)
        self.assertIn('id="dashboardPeriod"', html)
        self.assertIn("renderWeeklyChart", script)
        self.assertIn("data.today_clicks", script)
        self.assertIn("weekly-chart", styles)

    def test_existing_event_database_migrates_rejected_type(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            database = Path(temp_dir) / "legacy.db"
            with sqlite3.connect(database, factory=app.ClosingConnection) as db:
                db.executescript("""
                CREATE TABLE events (
                  id INTEGER PRIMARY KEY AUTOINCREMENT, domain TEXT NOT NULL,
                  event_type TEXT NOT NULL CHECK(event_type IN ('visit','click')),
                  created_at TEXT NOT NULL, ip TEXT NOT NULL, ua TEXT NOT NULL,
                  path TEXT NOT NULL DEFAULT ''
                );
                INSERT INTO events(domain,event_type,created_at,ip,ua,path)
                  VALUES('legacy.example','visit','2026-07-26T23:00:00+08:00','127.0.0.1','Legacy','/');
                """)
            store = app.Store(database)
            store.record_event("legacy.example", "rejected", "203.0.113.5", "Scanner", "/")
            rejected_total, rejected = store.events("legacy.example", "rejected", 1, 25)
            self.assertEqual(rejected_total, 1)
            self.assertEqual(rejected[0]["event_type"], "rejected")
            self.assertEqual(store.stats()["total"], 1)

    def test_dashboard_uses_beijing_22_boundary_and_daily_unique_ips(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = app.Store(Path(temp_dir) / "statistics.db")
            rows = [
                ("site.example", "visit", "2026-07-26T14:00:00+00:00", "198.51.100.1"),
                ("site.example", "visit", "2026-07-27T14:00:00+00:00", "198.51.100.1"),
                ("site.example", "visit", "2026-07-27T14:05:00+00:00", "198.51.100.1"),
                ("site.example", "visit", "2026-07-28T03:00:00+00:00", "198.51.100.2"),
                ("site.example", "click", "2026-07-27T15:00:00+00:00", "198.51.100.1"),
                ("site.example", "click", "2026-07-27T15:05:00+00:00", "198.51.100.1"),
                ("site.example", "visit", "2026-07-28T14:00:00+00:00", "198.51.100.3"),
            ]
            with store.connect() as db:
                db.executemany(
                    "INSERT INTO events(domain,event_type,created_at,ip,ua,path) VALUES(?,?,?,?,?,?)",
                    [(domain, event_type, created_at, ip, "Test", "/") for domain, event_type, created_at, ip in rows],
                )

            before_reset = store.stats(datetime(2026, 7, 28, 21, 30, tzinfo=app.REPORT_TIMEZONE))
            self.assertEqual(before_reset["today_visits"], 2)
            self.assertEqual(before_reset["today_clicks"], 1)
            self.assertEqual(before_reset["visits"], 3)
            self.assertEqual(before_reset["clicks"], 1)
            self.assertEqual(before_reset["reset_at"], "2026-07-27T22:00:00+08:00")
            self.assertEqual(before_reset["next_reset_at"], "2026-07-28T22:00:00+08:00")
            self.assertEqual(len(before_reset["weekly"]), 7)
            self.assertEqual(before_reset["weekly"][-2], {"date": "2026-07-27", "label": "07/27", "visits": 1, "clicks": 0})
            self.assertEqual(before_reset["weekly"][-1], {"date": "2026-07-28", "label": "07/28", "visits": 2, "clicks": 1})

            after_reset = store.stats(datetime(2026, 7, 28, 22, 1, tzinfo=app.REPORT_TIMEZONE))
            self.assertEqual(after_reset["today_visits"], 1)
            self.assertEqual(after_reset["today_clicks"], 0)
            self.assertEqual(after_reset["weekly"][-1]["date"], "2026-07-29")

    def test_domain_helper_and_certificate_commands(self):
        project_root = Path(self.temp.name) / "helper-project"
        project_root.mkdir(parents=True, exist_ok=True)
        (project_root / "index.html").write_text("<html></html>", encoding="utf-8")
        project_id = app.STORE.add_project("Helper", "landing-page", str(project_root))
        completed = mock.Mock(stdout="", stderr="")
        with mock.patch.dict(os.environ, {
            "GATEWAY_DOMAIN_HELPER": "/usr/local/sbin/gateway-domain-helper",
            "GATEWAY_HELPER_USE_SUDO": "1",
        }, clear=False), mock.patch("app.subprocess.run", return_value=completed) as run, mock.patch("app.schedule_web_server_reload") as schedule_reload:
            status, configured = self.request("/api/domains", "POST", {
                "domain": "helper.example.com",
                "project_id": project_id,
                "frontend_entry": "logo.gif",
            })
            self.assertEqual(status, 201)
            self.assertTrue(configured["nginx_configured"])
            self.assertEqual(configured["hosting_mode"], "static")
            self.assertEqual(run.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper",
                "configure-static", "helper.example.com", str(project_root), "logo.gif",
            ])

            status, second_domain = self.request("/api/domains", "POST", {
                "domain": "helper-two.example.com",
                "project_id": project_id,
                "frontend_entry": "logo.gif",
            })
            self.assertEqual(status, 201)
            self.assertTrue(second_domain["nginx_configured"])
            self.assertEqual(run.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper",
                "configure-static", "helper-two.example.com", str(project_root), "logo.gif",
            ])
            project_domains = {item["domain"] for item in app.STORE.domains() if item["project_id"] == project_id}
            self.assertEqual(project_domains, {"helper.example.com", "helper-two.example.com"})
            self.assertEqual(schedule_reload.call_count, 2)
            self.assertEqual(schedule_reload.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper", "reload",
            ])

            status, certificate = self.request("/api/certificates", "POST", {
                "domain": "helper.example.com",
            })
            self.assertEqual(status, 200)
            self.assertEqual(certificate["status"], "active")
            self.assertEqual(run.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper",
                "certificate", "helper.example.com", str(project_root), "logo.gif",
            ])

            status, second_certificate = self.request("/api/certificates", "POST", {
                "domain": "helper-two.example.com",
            })
            self.assertEqual(status, 200)
            self.assertEqual(second_certificate["status"], "active")
            certificate_states = {
                item["domain"]: item["certificate_status"]
                for item in app.STORE.domains() if item["project_id"] == project_id
            }
            self.assertEqual(certificate_states, {
                "helper.example.com": "active",
                "helper-two.example.com": "active",
            })
            self.assertEqual(schedule_reload.call_count, 4)
            self.assertEqual(schedule_reload.call_args.args[1], ("helper-two.example.com", "logo.gif"))

            status, deleted = self.request("/api/domains/helper-two.example.com", "DELETE")
            self.assertEqual(status, 200)
            self.assertTrue(deleted["nginx_removed"])
            self.assertIsNone(app.STORE.domain("helper-two.example.com"))
            self.assertEqual(run.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper",
                "remove", "helper-two.example.com",
            ])
            self.assertEqual(schedule_reload.call_count, 5)
            self.assertEqual(schedule_reload.call_args.args[0], [
                "/usr/bin/sudo", "-n", "/usr/local/sbin/gateway-domain-helper", "reload",
            ])

        status, invalid = self.request("/api/domains", "POST", {
            "domain": "badpath.example.com",
            "project_id": project_id,
            "frontend_entry": "../secret.html",
        })
        self.assertEqual(status, 400)
        self.assertIn("前台入口", invalid["error"])

        failed = subprocess.CalledProcessError(1, ["gateway-domain-helper"], stderr="nginx test failed")
        with mock.patch.dict(os.environ, {
            "GATEWAY_DOMAIN_HELPER": "/usr/local/sbin/gateway-domain-helper",
        }, clear=False), mock.patch("app.subprocess.run", side_effect=failed):
            status, error = self.request("/api/domains", "POST", {
                "domain": "failed-helper.example.com",
                "project_id": project_id,
                "frontend_entry": "logo.gif",
            })
        self.assertEqual(status, 502)
        self.assertIn("failed-helper.example.com", error["error"])
        self.assertIsNone(app.STORE.domain("failed-helper.example.com"))

        app.STORE.add_domain("failed-delete.example.com", 80, project_id, "logo.gif")
        with mock.patch.dict(os.environ, {
            "GATEWAY_DOMAIN_HELPER": "/usr/local/sbin/gateway-domain-helper",
        }, clear=False), mock.patch("app.subprocess.run", side_effect=failed):
            status, error = self.request("/api/domains/failed-delete.example.com", "DELETE")
        self.assertEqual(status, 502)
        self.assertIn("failed-delete.example.com", error["error"])
        self.assertIsNotNone(app.STORE.domain("failed-delete.example.com"))

    def test_guard_device_switches_and_missing_registry_key(self):
        app.STORE.save_settings({
            "block_desktop": False,
            "block_ios": True,
            "block_android": False,
            "ipregistry_enabled": False,
            "country_whitelist": "",
            "country_blacklist": "",
        })
        ios_request = urllib.request.Request(
            self.base + "/guard/check",
            headers={"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile"},
        )
        with self.opener.open(ios_request) as response:
            ios = json.loads(response.read())
        self.assertFalse(ios["allowed"])
        self.assertIn("ios", ios["reasons"])

        app.STORE.save_settings({"block_ios": False, "block_android": True})
        android_request = urllib.request.Request(
            self.base + "/guard/check",
            headers={"User-Agent": "Mozilla/5.0 (Linux; Android 15) Mobile"},
        )
        with self.opener.open(android_request) as response:
            android = json.loads(response.read())
        self.assertFalse(android["allowed"])
        self.assertIn("android", android["reasons"])

        app.STORE.save_settings({
            "block_android": False,
            "ipregistry_enabled": True,
            "ipregistry_api_key": "",
            "blocked_ip_types": ["proxy"],
        })
        status, missing_key = self.request("/guard/check")
        self.assertEqual(status, 502)
        self.assertIn("IPRegistry", missing_key["error"])
        app.STORE.save_settings({"ipregistry_enabled": False, "blocked_ip_types": []})

    def test_guard_rules_are_opt_in(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            settings = app.Store(Path(temp_dir) / "defaults.db").get_settings()
        self.assertFalse(settings["block_desktop"])
        self.assertFalse(settings["block_ios"])
        self.assertFalse(settings["block_android"])
        self.assertEqual(settings["blocked_ip_types"], [])
        self.assertEqual(settings["blocked_threats"], [])
        self.assertEqual(settings["redirect_url"], "")

        app.STORE.save_settings({
            "block_desktop": False,
            "block_ios": False,
            "block_android": False,
            "ipregistry_enabled": True,
            "ipregistry_api_key": "",
            "country_whitelist": "",
            "country_blacklist": "",
            "blocked_ip_types": [],
            "blocked_threats": [],
        })
        with mock.patch("app.urllib.request.urlopen") as urlopen:
            status, decision = self.request("/guard/check")
        self.assertEqual(status, 200)
        self.assertTrue(decision["allowed"])
        urlopen.assert_not_called()
        app.STORE.save_settings({"ipregistry_enabled": False})

    def test_nginx_reload_is_debounced_for_multiple_domains(self):
        first_timer, second_timer = mock.Mock(), mock.Mock()
        app.RELOAD_TIMER = None
        app.RELOAD_VERIFICATIONS.clear()
        with mock.patch("app.threading.Timer", side_effect=[first_timer, second_timer]) as timer:
            app.schedule_web_server_reload(["helper", "reload"], ("one.example.com", "logo.gif"))
            app.schedule_web_server_reload(["helper", "reload"], ("two.example.com", "path/index.html"))
        self.assertEqual(timer.call_count, 2)
        first_timer.start.assert_called_once()
        first_timer.cancel.assert_called_once()
        second_timer.start.assert_called_once()
        self.assertIs(app.RELOAD_TIMER, second_timer)
        self.assertEqual(app.RELOAD_VERIFICATIONS, {
            "one.example.com": "logo.gif",
            "two.example.com": "path/index.html",
        })
        app.RELOAD_TIMER = None
        app.RELOAD_VERIFICATIONS.clear()

    def test_nested_frontend_entry_loads_root_assets(self):
        public_root = Path(self.temp.name) / "nested-entry-project"
        nested_entry = public_root / "instances" / "user" / "login"
        nested_entry.parent.mkdir(parents=True)
        nested_entry.write_bytes((app.SOURCE_DIR / "landing-page" / "index.html").read_bytes())
        (public_root / "css").mkdir()
        (public_root / "css" / "style.css").write_bytes(
            (app.SOURCE_DIR / "landing-page" / "css" / "style.css").read_bytes()
        )
        (public_root / "images").mkdir()
        (public_root / "images" / "d1.jpg").write_bytes(
            (app.SOURCE_DIR / "landing-page" / "images" / "d1.jpg").read_bytes()
        )
        project_id = app.STORE.add_project("Nested entry", "nested-entry", str(public_root))
        app.STORE.add_domain("nested.example.com", 80, project_id, "instances/user/login")
        app.STORE.save_settings({
            "block_desktop": False,
            "block_ios": False,
            "block_android": False,
            "ipregistry_enabled": False,
            "country_whitelist": "",
            "country_blacklist": "",
            "redirect_links": [],
                    })

        visits_before, _ = app.STORE.events("nested.example.com", "visit", 1, 25)
        entry_request = urllib.request.Request(
            self.base + "/instances/user/login",
            headers={"Host": "nested.example.com", "User-Agent": "Mozilla/5.0 Mobile"},
        )
        with self.opener.open(entry_request) as response:
            html = response.read()
            self.assertEqual(response.headers.get_content_type(), "text/html")
        self.assertIn(b'href="/css/style.css"', html)
        self.assertIn(b'src="/images/d1.jpg"', html)
        visits_after_entry, _ = app.STORE.events("nested.example.com", "visit", 1, 25)
        self.assertEqual(visits_after_entry, visits_before + 1)

        for path, content_type in (("/css/style.css", "text/css"), ("/images/d1.jpg", "image/jpeg")):
            asset_request = urllib.request.Request(
                self.base + path,
                headers={"Host": "nested.example.com", "User-Agent": "Mozilla/5.0 Mobile"},
            )
            with self.opener.open(asset_request) as response:
                self.assertEqual(response.headers.get_content_type(), content_type)
                self.assertTrue(response.read())
        visits_after_assets, _ = app.STORE.events("nested.example.com", "visit", 1, 25)
        self.assertEqual(visits_after_assets, visits_before + 1)

    def test_deferred_reload_runs_https_verification(self):
        class FakeTimer:
            def __init__(self, delay, callback):
                self.delay = delay
                self.callback = callback
                self.daemon = False

            def start(self):
                pass

            def cancel(self):
                pass

        app.RELOAD_TIMER = None
        app.RELOAD_VERIFICATIONS.clear()
        with mock.patch("app.threading.Timer", FakeTimer):
            app.schedule_web_server_reload(
                ["helper", "reload"],
                ("verified.example.com", "path/logo.gif"),
            )
        pending_timer = app.RELOAD_TIMER
        completed = mock.Mock(stdout="", stderr="")
        with mock.patch("app.threading.current_thread", return_value=pending_timer), mock.patch("app.subprocess.run", return_value=completed) as run:
            pending_timer.callback()
        self.assertEqual(run.call_count, 2)
        self.assertEqual(run.call_args_list[0].args[0], ["helper", "reload"])
        self.assertIn("verified.example.com:443:127.0.0.1", run.call_args_list[1].args[0])
        self.assertIn("https://verified.example.com/path/logo.gif", run.call_args_list[1].args[0])
        self.assertIsNone(app.RELOAD_TIMER)
        self.assertEqual(app.RELOAD_VERIFICATIONS, {})

    def test_public_frontend_records_visits_and_rotates_links(self):
        public_root = Path(self.temp.name) / "public-project"
        public_root.mkdir(parents=True, exist_ok=True)
        (public_root / "logo.gif").write_text("<html><body><a href='https://original.example/'>Go</a></body></html>", encoding="utf-8")
        (public_root / "images").mkdir()
        (public_root / "images" / "1.jpg").write_bytes(b"test-image")
        project_id = app.STORE.add_project("Public", "public-project", str(public_root))
        app.STORE.add_domain("public.example.com", 80, project_id, "logo.gif")
        app.STORE.save_settings({
            "block_desktop": False,
            "ipregistry_enabled": False,
            "ipregistry_api_key": "",
            "country_whitelist": "",
            "country_blacklist": "",
                        "redirect_links": [
                {"url": "https://first.example/", "limit": 1},
                {"url": "https://second.example/", "limit": 0},
            ],
        })
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0", "X-Forwarded-For": "203.0.113.10"},
        )
        visits_before = app.STORE.stats()["total"]
        with self.opener.open(request) as response:
            self.assertEqual(response.headers.get_content_type(), "text/html")
            self.assertIn(b"/__gateway/click", response.read())
        self.assertEqual(app.STORE.stats()["total"], visits_before + 1)

        asset_visits_before = app.STORE.stats()["total"]
        asset_request = urllib.request.Request(
            self.base + "/images/1.jpg",
            headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0"},
        )
        with self.opener.open(asset_request) as response:
            self.assertEqual(response.headers.get_content_type(), "image/jpeg")
            self.assertEqual(response.read(), b"test-image")
        self.assertEqual(app.STORE.stats()["total"], asset_visits_before)

        isolated_request = urllib.request.Request(
            self.base + "/api/auth/captcha",
            headers={"Host": "public.example.com"},
        )
        with self.assertRaises(urllib.error.HTTPError) as raised:
            self.opener.open(isolated_request)
        self.assertEqual(raised.exception.code, 404)

        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, new):
                return None

        click_opener = urllib.request.build_opener(NoRedirect())
        clicks_before = app.STORE.stats()["clicks"]
        for expected in ("https://first.example/", "https://second.example/"):
            click_request = urllib.request.Request(
                self.base + "/__gateway/click",
                headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0"},
            )
            with self.assertRaises(urllib.error.HTTPError) as raised:
                click_opener.open(click_request)
            self.assertEqual(raised.exception.code, 302)
            self.assertEqual(raised.exception.headers["Location"], expected)
        self.assertEqual(app.STORE.stats()["clicks"], clicks_before + 1)

        app.STORE.save_settings({
            "block_desktop": True,
            "redirect_url": "https://blocked.example/",
        })
        blocked_request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0 Desktop"},
        )
        blocked_visits_before = app.STORE.stats()["total"]
        with self.assertRaises(urllib.error.HTTPError) as raised:
            click_opener.open(blocked_request)
        self.assertEqual(raised.exception.code, 302)
        self.assertEqual(raised.exception.headers["Location"], "https://blocked.example/")
        self.assertEqual(app.STORE.stats()["total"], blocked_visits_before)
        rejected_total, rejected = app.STORE.events("public.example.com", "rejected", 1, 25)
        self.assertEqual(rejected_total, 1)
        self.assertIn("Desktop", rejected[0]["ua"])

        class RegistryResponse:
            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

            @staticmethod
            def read():
                return json.dumps({
                    "location": {"country": {"code": "US"}},
                    "security": {"is_proxy": True, "is_threat": True},
                }).encode()

        app.STORE.save_settings({
            "block_desktop": False,
            "ipregistry_enabled": False,
            "ipregistry_api_key": "test-key",
            "country_whitelist": "JP",
            "country_blacklist": "",
        })
        foreign_visits_before = app.STORE.stats()["total"]
        with mock.patch("app.urllib.request.urlopen", return_value=RegistryResponse()):
            with self.assertRaises(urllib.error.HTTPError) as raised:
                click_opener.open(request)
        self.assertEqual(raised.exception.code, 302)
        self.assertEqual(raised.exception.headers["Location"], "https://blocked.example/")
        self.assertEqual(app.STORE.stats()["total"], foreign_visits_before)
        rejected_total, rejected = app.STORE.events("public.example.com", "rejected", 1, 25)
        self.assertEqual(rejected_total, 2)
        self.assertEqual(rejected[0]["event_type"], "rejected")

        app.STORE.save_settings({
            "block_desktop": False,
            "ipregistry_enabled": True,
            "ipregistry_api_key": "test-key",
            "country_whitelist": "CN",
            "blocked_ip_types": ["proxy"],
            "blocked_threats": ["threat"],
        })
        guard_request = urllib.request.Request(
            self.base + "/guard/check",
            headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0 Android Mobile",
                     "X-Forwarded-For": "203.0.113.55"},
        )
        with mock.patch("app.urllib.request.urlopen", return_value=RegistryResponse()):
            with self.opener.open(guard_request) as response:
                decision = json.loads(response.read())
        self.assertFalse(decision["allowed"])
        self.assertIn("country_not_allowed", decision["reasons"])
        self.assertIn("network:proxy", decision["reasons"])
        self.assertIn("threat:threat", decision["reasons"])

        app.STORE.save_settings({
            "ipregistry_enabled": False,
            "country_whitelist": "",
            "country_blacklist": "",
            "blocked_ip_types": [],
            "blocked_threats": [],
            "redirect_links": [],
        })
        original_request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "public.example.com", "User-Agent": "Mozilla/5.0 Mobile",
                     "X-Forwarded-For": "203.0.113.20"},
        )
        with self.opener.open(original_request) as response:
            original_html = response.read()
        self.assertIn(b"https://original.example/", original_html)
        self.assertNotIn(b"/__gateway/click", original_html)

    def test_redirect_link_validation(self):
        status, saved = self.request("/api/settings", "POST", {
            "redirect_links": [
                {"url": "javascript:alert(1)", "limit": 1},
                {"url": "https://valid.example/path", "limit": "5"},
                {"url": "https://negative.example/", "limit": -1},
            ],
        })
        self.assertEqual(status, 200)
        self.assertTrue(saved["ok"])
        _, settings = self.request("/api/settings")
        self.assertEqual(settings["redirect_links"], [{
            "url": "https://valid.example/path",
            "limit": 5,
        }])

    def test_redirect_links_cycle_after_every_link_reaches_its_limit(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            store = app.Store(Path(temp_dir) / "redirects.db")
            links = [
                {"url": "https://first.example/", "limit": 2},
                {"url": "https://second.example/", "limit": 1},
            ]
            actual = [store.next_redirect(links) for _ in range(7)]
        self.assertEqual(actual, [
            "https://first.example/", "https://first.example/", "https://second.example/",
            "https://first.example/", "https://first.example/", "https://second.example/",
            "https://first.example/",
        ])

    def test_redirect_batch_controls_are_bundled(self):
        script = (app.STATIC_DIR / "app.js").read_text(encoding="utf-8")
        styles = (app.STATIC_DIR / "styles.css").read_text(encoding="utf-8")
        self.assertIn("open-redirect-import", script)
        self.assertIn("apply-batch-limit", script)
        self.assertIn("parseRedirectImport", script)
        self.assertIn("redirect-batch-toolbar", styles)
        self.assertIn("pool-add-btn", script)
        self.assertIn("pool-del", script)
        self.assertIn("pool-cert", script)
        self.assertIn("health_red", script)
        self.assertIn("/api/domains/' + encodeURIComponent(domain)", script)
        self.assertIn("poolRows", script)
        self.assertIn("renderPools", script)
        self.assertIn("wizard-submit", script)
        self.assertIn("values.redirect_links = readRedirectLinks(form)", script)

    def test_bundled_landing_page_has_no_external_redirector(self):
        root = app.SOURCE_DIR / "landing-page"
        source = (root / "index.html").read_text(encoding="utf-8")
        self.assertNotIn("link.ccsyshub.com/api/sdk.js", source)
        self.assertNotIn("api.whatsapp.com", source)
        self.assertNotIn("123456789", source)
        self.assertNotIn("api.php", source)
        self.assertNotIn("javascript:showline", source)
        self.assertNotIn("](https://", source)
        self.assertEqual(source.count('href="/__gateway/click"'), 6)
        self.assertIn("常勝!!株LINE", source)

        class AssetParser(HTMLParser):
            def __init__(self):
                super().__init__()
                self.assets = []

            def handle_starttag(self, tag, attrs):
                values = dict(attrs)
                if tag == "link" and values.get("href"):
                    self.assets.append(values["href"])
                if tag == "img" and values.get("src") and not values["src"].startswith("http"):
                    self.assets.append(values["src"])

        parser = AssetParser()
        parser.feed(source)
        self.assertGreaterEqual(len(parser.assets), 18)
        for public_path in parser.assets:
            self.assertTrue(public_path.startswith("/"), public_path)
            self.assertTrue((root / public_path.lstrip("/")).is_file(), public_path)

        installer = (app.ROOT / "install.sh").read_text(encoding="utf-8")
        # 安装器已改成遍历 sources/*/ 的通用循环（以前是给 landing-page 写死一行 cp），
        # 断言跟随实现：只要通用循环在、且没有把 landing-page 漏在循环外即可。
        self.assertIn('template_dirs=("$SOURCE_DIR"/sources/*/)', installer)
        self.assertNotIn('cp -a "$SOURCE_DIR/sources/landing-page/."', installer)

    def test_certificate_helper_verifies_nginx_and_local_tls(self):
        helper = (app.ROOT / "ops" / "gateway-domain-helper").read_text(encoding="utf-8")
        application = (app.ROOT / "app.py").read_text(encoding="utf-8")
        installer = (app.ROOT / "install.sh").read_text(encoding="utf-8")
        service = (app.ROOT / "ops" / "gateway-console.service").read_text(encoding="utf-8")
        self.assertIn("nginx -t || return 1", helper)
        self.assertIn("install_site_config", helper)
        self.assertIn('rm -f "$ENABLED_FILE" "$AVAILABLE_FILE"', helper)
        self.assertIn("nginx rejected removal of the domain configuration", helper)
        self.assertIn('install_site_config "$TEMP_FILE" defer', helper)
        self.assertIn('ACTION" == "reload', helper)
        self.assertIn('"--resolve", f"{domain}:443:127.0.0.1"', application)
        self.assertIn('ln -sfn "$ROOT_PATH/index.html"', helper)
        self.assertIn('config/live/$DOMAIN/fullchain.pem', helper)
        self.assertIn("nginx-static-site-ssl.conf", helper)
        self.assertIn("/var/log/nginx /run", service)
        self.assertIn("gateway-certbot-renew.timer", installer)
        self.assertTrue((app.ROOT / "ops" / "gateway-certbot-renew.service").is_file())
        self.assertTrue((app.ROOT / "ops" / "gateway-certbot-renew.timer").is_file())

    # ---- 防红加固 2026-12-14：拦截原因落库 / 轮换取消短路 / 自动小黑屋 / 硬件探针 / 索引 ----

    def _signed_env(self, payload: dict) -> str:
        body = base64.urlsafe_b64encode(json.dumps(payload).encode()).decode().rstrip("=")
        signature = hmac.new(app.CAPTCHA_SECRET, body.encode(), hashlib.sha256).hexdigest()[:32]
        return f"{body}.{signature}"

    def _make_public(self, domain: str, slug: str):
        public_root = Path(self.temp.name) / slug
        public_root.mkdir(parents=True, exist_ok=True)
        (public_root / "logo.gif").write_text("<html><body>ok</body></html>", encoding="utf-8")
        project_id = app.STORE.add_project(slug, slug, str(public_root))
        app.STORE.add_domain(domain, 80, project_id, "logo.gif")

    def test_rejected_events_record_reason(self):
        """改1：被拦请求把拦截原因写进 events.reason。"""
        self._make_public("reason.example.com", "reason-project")
        app.STORE.save_settings({
            "block_desktop": True, "block_ios": False, "block_android": False,
            "ipregistry_enabled": False, "country_whitelist": "", "country_blacklist": "",
            "redirect_links": [], "redirect_url": "", "client_redirect_enabled": False,
                    })
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "reason.example.com", "User-Agent": self.DEFAULT_UA},
        )
        try:
            self.opener.open(request)
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 403)
        _, rows = app.STORE.events("", "rejected", 1, 25)
        self.assertTrue(rows)
        self.assertEqual(rows[0]["reason"], "desktop")
        self.assertEqual(rows[0]["client_type"], "desktop")

    def test_ua_rotation_not_short_circuited(self):
        """改2：已被 desktop 拦下的请求也要打上 ua_rotation 标签。"""
        app.STORE.record_event(
            "d.example.com", "visit", "127.0.0.1",
            "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
            "/",
        )
        app.STORE.record_event(
            "d.example.com", "visit", "127.0.0.1",
            "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
            "/",
        )
        self._make_public("rot.example.com", "rot-project")
        app.STORE.save_settings({
            "block_desktop": True, "block_ios": False, "block_android": False,
            "ipregistry_enabled": False, "country_whitelist": "", "country_blacklist": "",
            "redirect_links": [], "redirect_url": "", "client_redirect_enabled": False,
                    })
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "rot.example.com", "User-Agent": self.DEFAULT_UA},
        )
        try:
            self.opener.open(request)
        except urllib.error.HTTPError:
            pass
        _, rows = app.STORE.events("", "rejected", 1, 25)
        self.assertTrue(rows)
        self.assertIn("ua_rotation", rows[0]["reason"])
        self.assertIn("desktop", rows[0]["reason"])
        self.assertEqual(rows[0]["client_type"], "ua_rotation")

    def test_auto_ban_and_expiry(self):
        """改3：连续被拒 5 次自动小黑屋，过期后缓存重载自动放行。"""
        ip = "203.0.113.99"
        for _ in range(app.STREAK_LIMIT - 1):
            self.assertFalse(app.STORE.reject_streak_hit(ip))
        self.assertTrue(app.STORE.reject_streak_hit(ip))
        self.assertTrue(app.STORE.auto_ban(ip))
        app.BLACKLIST_LOADED_AT = 0.0
        self.assertTrue(app.STORE.blacklist_hit(ip))
        with app.STORE.connect() as db:
            db.execute("UPDATE blacklist SET expires_at='2000-01-01T00:00:00+00:00' WHERE ip=?", (ip,))
        app.BLACKLIST_LOADED_AT = 0.0
        self.assertFalse(app.STORE.blacklist_hit(ip))
        # 清零逻辑：中途放行后连续计数重来
        for _ in range(app.STREAK_LIMIT - 1):
            self.assertFalse(app.STORE.reject_streak_hit(ip))
        app.STORE.reject_streak_clear(ip)
        self.assertFalse(app.STORE.reject_streak_hit(ip))


    def test_events_ip_time_index_exists(self):
        """改5：轮换检测查询用的 (ip, created_at) 索引存在。"""
        with app.STORE.connect() as db:
            row = db.execute(
                "SELECT name FROM sqlite_master WHERE type='index' AND name='idx_events_ip_time'"
            ).fetchone()
        self.assertIsNotNone(row)

    # ---- 2026-12-15 大哥定稿：中转域名 = 防护+验证+分流；落地页只防护不验证 ----

    def _make_redirect_domain(self, domain: str, slug: str):
        public_root = Path(self.temp.name) / slug
        public_root.mkdir(parents=True, exist_ok=True)
        (public_root / "logo.gif").write_text("<html><body>ok</body></html>", encoding="utf-8")
        project_id = app.STORE.add_project(slug, slug, str(public_root))
        app.STORE.add_domain(domain, 80, project_id, "logo.gif", "redirect")

    def _base_blockless(self, extra=None):
        values = {
            "block_desktop": False, "block_ios": False, "block_android": False,
            "ipregistry_enabled": False, "country_whitelist": "", "country_blacklist": "",
            "redirect_links": [], "redirect_url": "", "client_redirect_enabled": False,
            "browser_tz_check": False, "browser_tz_whitelist": [],
            "captcha_enabled": False,
        }
        values.update(extra or {})
        app.STORE.save_settings(values)

    def test_redirect_domain_runs_guard(self):
        """中转域名也要过防护：矛盾 UA 打中转 → 403。"""
        self._make_redirect_domain("mid.example.com", "mid-project")
        self._base_blockless()
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={
                "Host": "mid.example.com",
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/27.2 Mobile/15E148 Safari/604.1",
                "X-Forwarded-For": "203.0.113.31",
            },
        )
        blocked = False
        try:
            with self.opener.open(request):
                pass
        except urllib.error.HTTPError as error:
            blocked = error.code == 403
        self.assertTrue(blocked)

    def test_redirect_domain_split_to_client_pool(self):
        """中转域名验证通过后按客户端分流：iOS → 池地址。"""
        self._make_redirect_domain("mid2.example.com", "mid2-project")
        self._base_blockless({
            "client_redirect_enabled": True,
            "client_redirect_rules": {
                "ios": {"urls": ["https://pool-target.example/"], "limit": 0},
            },
        })
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, new):
                return None
        click_opener = urllib.request.build_opener(NoRedirect())
        request = urllib.request.Request(
            self.base + "/whatever-path",
            headers={
                "Host": "mid2.example.com",
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
                "X-Forwarded-For": "203.0.113.32",
            },
        )
        try:
            click_opener.open(request)
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 302)
            self.assertEqual(error.headers["Location"], "https://pool-target.example/")

    def test_redirect_domain_falls_back_to_landing(self):
        """中转域名没有该客户端的分流地址 → 302 到健康落地域名。"""
        self._make_redirect_domain("mid3.example.com", "mid3-project")
        landing_root = Path(self.temp.name) / "land3-project"
        landing_root.mkdir(parents=True, exist_ok=True)
        (landing_root / "logo.gif").write_text("<html><body>landing</body></html>", encoding="utf-8")
        project_id = app.STORE.add_project("land3", "land3-project", str(landing_root))
        app.STORE.add_domain("land3.example.com", 80, project_id, "logo.gif", "landing")
        self._base_blockless({"client_redirect_enabled": False})
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, req, fp, code, msg, headers, new):
                return None
        click_opener = urllib.request.build_opener(NoRedirect())
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={
                "Host": "mid3.example.com",
                "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1",
                "X-Forwarded-For": "203.0.113.33",
            },
        )
        try:
            click_opener.open(request)
        except urllib.error.HTTPError as error:
            self.assertEqual(error.code, 302)
            self.assertIn("land3.example.com", error.headers["Location"])

    def test_landing_skips_captcha(self):
        """开启验证时：落地页不弹验证直接发页面；中转域名弹验证页。"""
        self._make_public("land4.example.com", "land4-project")
        self._make_redirect_domain("mid4.example.com", "mid4-project")
        self._base_blockless({"captcha_enabled": True})
        ios_ua = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1"
        # 落地页：直接放行页面（不弹验证）
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "land4.example.com", "User-Agent": ios_ua, "X-Forwarded-For": "203.0.113.34"},
        )
        with self.opener.open(request) as response:
            self.assertEqual(response.status, 200)
        # 中转域名：弹验证页（captcha 页面 HTML 含盾牌提示）
        request = urllib.request.Request(
            self.base + "/logo.gif",
            headers={"Host": "mid4.example.com", "User-Agent": ios_ua, "X-Forwarded-For": "203.0.113.35"},
        )
        with self.opener.open(request) as response:
            html = response.read().decode()
        self.assertIn("captcha", html.lower())


if __name__ == "__main__":
    unittest.main()
