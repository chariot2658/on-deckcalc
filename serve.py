"""Serves this folder on http://localhost:8765/ and asks the browser to revalidate every file, so an edited
script is picked up on the next reload instead of an older cached copy.

POST /api/android performs a single guarded step of the optional local ADB scanner.
POST /api/roster saves the roster sent by the page (設定 → 同步到檔案) to presets/browser-roster-{profileId}.json
(presets/browser-roster.json when the page sends no profile), so tools outside the browser can read what the browser
holds. Only same-origin JSON requests are accepted: a page on another
site cannot send application/json here without a CORS preflight, which this server never approves."""
import functools
import http.server
import json
import os
import re
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = int(sys.argv[1]) if __name__ == "__main__" and len(sys.argv) > 1 else 8765
PRESETS = os.path.join(ROOT, "presets")
PROFILE_ID = re.compile(r"[A-Za-z0-9_-]{1,40}")
MAX_BODY = 4 * 1024 * 1024
ORIGINS = {f"http://localhost:{PORT}", f"http://127.0.0.1:{PORT}", f"http://[::1]:{PORT}"}
ROSTER_REPLACE_LOCK = threading.Lock()


class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store" if self.path == "/api/android" else "no-cache")
        self.send_header("X-Frame-Options", "DENY")
        super().end_headers()

    def reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_POST(self):
        android = self.path == "/api/android"
        if not android and self.path != "/api/roster":
            return self.reply(404, {"error": "not found"})
        if self.headers.get("Origin") not in ORIGINS:
            return self.reply(403, {"error": "origin not allowed"})
        if android and self.headers["Origin"] != "http://" + self.headers.get("Host", ""):
            return self.reply(403, {"error": "origin not allowed"})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "expected application/json"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if length <= 0 or length > (1024 if android else MAX_BODY):
            return self.reply(413, {"error": "bad length"})
        try:
            data = json.loads(self.rfile.read(length).decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as e:
            return self.reply(400, {"error": f"bad json: {e}"})
        if android:
            if not isinstance(data, dict):
                return self.reply(400, {"error": "bad scan request"})
            try:
                from android_scan import scanner, ScanError
            except ImportError:
                return self.reply(503, {"error": "請執行 python -m pip install opencv-python-headless numpy，再重新啟動 DeckCalc。"})
            try:
                result = scanner.request(data)
            except ScanError as exc:
                return self.reply(409, {"error": str(exc)})
            return self.reply(200, result)
        if not isinstance(data, dict) or data.get("format") != "deckcalc-roster/1":
            return self.reply(400, {"error": "not a deckcalc roster"})
        profile = data.get("profileId")
        if profile is None:
            name = "browser-roster.json"
        elif isinstance(profile, str) and PROFILE_ID.fullmatch(profile):
            name = f"browser-roster-{profile}.json"
        else:
            return self.reply(400, {"error": "bad profile id"})
        target = os.path.normpath(os.path.join(PRESETS, name))
        if not target.startswith(PRESETS + os.sep):
            return self.reply(400, {"error": "bad profile path"})
        # Each request gets its own temporary file on the destination filesystem.
        with tempfile.TemporaryDirectory(dir=PRESETS) as work:
            tmp = os.path.join(work, "roster.json")
            with open(tmp, "w", encoding="utf-8", newline="\n") as f:
                json.dump(data, f, ensure_ascii=False, indent=2)
                f.write("\n")
            # Windows can reject overlapping replacements of the same destination.
            with ROSTER_REPLACE_LOCK:
                os.replace(tmp, target)
        self.reply(200, {"saved": os.path.relpath(target, ROOT).replace(os.sep, "/")})


if __name__ == "__main__":
    handler = functools.partial(Handler, directory=ROOT)
    http.server.ThreadingHTTPServer(("127.0.0.1", PORT), handler).serve_forever()
