"""Loopback-only dashboard and Jetson command relay."""

import argparse
import os
import secrets
from threading import Lock
import json
import re
import shlex
import subprocess
import time
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from threading import Thread, Timer
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
MAPS = sorted((ROOT.parent / "mapping/maps").glob("map_*/map.pgm"), reverse=True)
remote = os.environ.get("BOONG_SSH_TARGET", "boong-jetson")
latest = None
cached = {
    f.name: f
    for f in (ROOT / "logs").glob("*.jsonl")
    if re.fullmatch(r"[0-9-]+ftg-(?:preview-)?[0-9]+\.jsonl", f.name)
}
logs = sorted(cached, reverse=True)
token = secrets.token_urlsafe(32)
lock = Lock()
status = "connecting"
proc = None


def ssh(cmd):
    return [
        "ssh",
        "-T",
        "-oBatchMode=yes",
        "-oConnectTimeout=4",
        "-oServerAliveInterval=3",
        "-oServerAliveCountMax=2",
        "-oClearAllForwardings=yes",
        "--",
        remote,
        cmd,
    ]


def connect():
    global proc, latest, status
    script = (ROOT / "collector.py").read_text()
    cmd = (
        "source ~/f1tenth_ws/install/setup.bash >/dev/null && exec python3 -u -c "
        + shlex.quote(script)
    )
    while True:
        try:
            proc = subprocess.Popen(
                ssh(cmd), stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True
            )
            for line in proc.stdout:
                latest = time.monotonic(), json.loads(line)
                status = "online"
            status = "offline" if proc.wait() == 255 else "ros_error"
        except (OSError, ValueError):
            status = "offline"
            if proc is not None:
                proc.kill()
                proc.wait()
        latest = None
        time.sleep(5)


def list_logs():
    global logs
    while True:
        if latest:
            try:
                out = subprocess.check_output(
                    ssh("cd ~/boongboong-race/logs/ftg && ls -1t *.jsonl | head -50"),
                    timeout=8,
                    text=True,
                )
                logs = [
                    x
                    for x in out.splitlines()
                    if re.fullmatch(r"[0-9-]+ftg-(?:preview-)?[0-9]+\.jsonl", x)
                ]
            except (OSError, subprocess.SubprocessError):
                pass
        logs = sorted(set(logs) | set(cached), reverse=True)
        time.sleep(15)


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, data, typ="application/json", code=200):
        if not isinstance(data, bytes):
            data = json.dumps(data, allow_nan=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", typ)
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        host = self.headers.get("Host", "")
        if (
            host not in (f"127.0.0.1:{args.port}", f"localhost:{args.port}")
            or self.headers.get("Origin") != "http://" + host
            or self.path != "/command"
            or self.headers.get("X-Boong-Token") != token
        ):
            return self.send_error(403)
        try:
            n = int(self.headers["Content-Length"])
            if not 0 < n < 1024:
                raise ValueError()
            req = json.loads(self.rfile.read(n))
            if (
                not isinstance(req, dict)
                or req.get("action") not in ("start", "stop", "beat", "reset")
                or not re.fullmatch("[a-f0-9-]{36}", req.get("id", ""))
            ):
                raise ValueError()
        except (ValueError, TypeError):
            return self.send_error(400)
        with lock:
            snap = latest
            if not snap or not proc or proc.poll() is not None:
                return self.send_error(503)
            frame = snap[1]
            if req["action"] != "stop":
                if (
                    time.monotonic() - snap[0] > 0.5
                    or req.get("nonce") != frame["nonce"]
                ):
                    return self.send_error(409)
                if req["action"] == "start" and (
                    frame["issues"]
                    or frame["stopped"]
                    or frame["active"]
                    or not frame["ready"]
                ):
                    return self.send_error(409)
            cmd = dict(
                action=req["action"],
                id=req["id"],
                nonce=frame["nonce"],
                tick=frame["tick"],
            )
            try:
                os.write(proc.stdin.fileno(), (json.dumps(cmd) + "\n").encode())
            except (OSError, ValueError):
                return self.send_error(503)
        return self.send({"sent": True}, code=202)

    def do_GET(self):
        path = urlsplit(self.path).path
        if self.headers.get("Host", "").split(":")[0] not in ("127.0.0.1", "localhost"):
            return self.send_error(403)
        if path == "/state":
            snap = latest
            age = time.monotonic() - snap[0] if snap else None
            return self.send(
                dict(
                    token=token,
                    target=remote.split("@")[-1],
                    status=("stale" if age is not None and age > 0.65 else status),
                    frame=snap[1] if age is not None and age <= 0.65 else None,
                    logs=logs,
                    maps=[m.parent.name for m in MAPS],
                )
            )
        if path.startswith("/map/") and path[5:] in [m.parent.name for m in MAPS]:
            f = next(m for m in MAPS if m.parent.name == path[5:])
            raw = f.read_bytes()
            h = re.match(rb"P5\s+(?:#[^\n]*\n)*(\d+)\s+(\d+)\s+255\s", raw)
            res = float(
                re.search(
                    r"resolution:\s*([\d.]+)", f.with_suffix(".yaml").read_text()
                )[1]
            )
            return self.send(
                dict(w=int(h[1]), h=int(h[2]), res=res, pixels=list(raw[h.end() :]))
            )
        if path.startswith("/log/") and path[5:] in logs:
            try:
                if path[5:] in cached:
                    if cached[path[5:]].stat().st_size > 67108864:
                        return self.send_error(413)
                    return self.send(
                        cached[path[5:]].read_bytes(), "application/x-ndjson"
                    )
                cmd = (
                    "cd ~/boongboong-race/logs/ftg && head -c 67108865 "
                    + shlex.quote(path[5:])
                )
                raw = subprocess.check_output(ssh(cmd), timeout=40)
                if len(raw) > 67108864:
                    return self.send_error(413)
                return self.send(raw, "application/x-ndjson")
            except (OSError, subprocess.SubprocessError):
                return self.send_error(502)
        files = {
            "/": ("index.html", "text/html; charset=utf-8"),
            "/app.js": ("app.js", "text/javascript; charset=utf-8"),
            "/style.css": ("style.css", "text/css"),
        }
        if path in files:
            name, typ = files[path]
            return self.send((ROOT / name).read_bytes(), typ)
        self.send_error(404)


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("--port", type=int, default=8766)
    p.add_argument("--open", action="store_true")
    p.add_argument("--offline", action="store_true")
    args = p.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    if not args.offline:
        for task in (connect, list_logs):
            Thread(target=task, daemon=True).start()
    else:
        status = "offline"
    url = f"http://127.0.0.1:{args.port}/"
    print(url, flush=True)
    if args.open:
        Timer(0.5, webbrowser.open, args=(url,)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        if proc and proc.poll() is None:
            proc.terminate()
        server.server_close()
