"""Checks saving and loading in a real, hidden Chrome against a pretend GitHub. Never touches real tasks.

  python tests/sync_test.py                 run the checks
  python tests/sync_test.py --measure REF   time the page as it is in git ref REF ("." for this folder)
"""
import http.server
import subprocess
import sys
import tempfile
import threading
import time
import winreg
from pathlib import Path

ROOT, HERE = Path(__file__).resolve().parent.parent, Path(__file__).resolve().parent
measure = sys.argv[2] if sys.argv[1:2] == ["--measure"] else None


def page_file(name):
    if measure and measure != ".":
        return subprocess.run(["git", "-C", str(ROOT), "show", f"{measure}:{name}"], capture_output=True, check=True).stdout
    return (ROOT / name).read_bytes()


files = {
    "/": page_file("index.html").replace(b"<head>", b'<head><script src="/fake-github.js"></script>', 1)
                                .replace(b"</body>", b'<script src="/sync-test.js"></script></body>', 1),
    "/app.js": page_file("app.js"), "/request-change.js": (ROOT / "request-change.js").read_bytes(), "/style.css": page_file("style.css"),
    "/fake-github.js": (HERE / "fake-github.js").read_bytes(), "/sync-test.js": (HERE / "sync-test.js").read_bytes(),
}
log, done = [], threading.Event()


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        path = self.path.split("?")[0]
        body = files.get(path)
        self.send_response(200 if body else 404)
        self.send_header("Content-Type", {"js": "text/javascript", "ss": "text/css"}.get(path[-2:], "text/html; charset=utf-8"))
        self.end_headers()
        self.wfile.write(body or b"")

    def do_POST(self):
        line = self.rfile.read(int(self.headers["Content-Length"])).decode()
        self.send_response(204)
        self.end_headers()
        if line == "DONE":
            done.set()
        else:
            log.append(line)
            print(line, flush=True)

    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
threading.Thread(target=server.serve_forever, daemon=True).start()
chrome = winreg.QueryValue(winreg.HKEY_LOCAL_MACHINE, r"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\chrome.exe")
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
    proc = subprocess.Popen([chrome, "--headless=new", f"--user-data-dir={profile}", "--no-first-run", "--window-size=1250,850",
                             f"http://127.0.0.1:{server.server_port}/" + ("?measure" if measure else "")],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    finished = done.wait(240)
    proc.kill()
    time.sleep(.5)
bad = [x for x in log if x.startswith("FAIL")]
print("timed out" if not finished else f"{len(bad)} failed" if bad else "all good")
sys.exit(bool(bad) or not finished)
