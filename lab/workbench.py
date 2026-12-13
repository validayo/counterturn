"""Loopback-only reader for built assets and the lab's versioned evidence files."""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import shutil
import subprocess
from urllib.parse import urlsplit

from benchmark import artifact, minimize
from model import Policy, Run, workload

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"
DATA = ROOT / ".local" / "evidence"
LIMIT = 16 * 1024 * 1024


def investigations():
    trace = workload(0)
    fork = 2

    def pair(tr, base, alternative):
        prefix = Run(tr).advance(fork)
        return {
            "trace": tr,
            "fork": fork,
            "before": artifact(prefix.branch(base).advance()),
            "after": artifact(prefix.branch(alternative).advance()),
        }

    stale = Policy(False, 2, 1)
    guarded = Policy(True, 2, 1)
    initial = Run(trace).advance(fork).branch(stale).advance()
    signature = next(
        v for v in initial.metrics()["violations"] if v[0] == "slot_conflict"
    )
    double = pair(minimize(trace, stale, signature), stale, guarded)
    immediate, spaced = Policy(True, 6, 1), Policy(True, 6, 24)
    full = pair(trace, immediate, spaced)
    target = next(
        i
        for i in full["before"]["metrics"]["missing"]
        if i not in full["after"]["metrics"]["missing"]
    )
    # Minimize to one payment and one delivery, preserving the outage and service.
    single = pair(
        dict(
            trace,
            jobs=[dict(j, duplicate=None) for j in trace["jobs"] if j["id"] == target],
        ),
        immediate,
        spaced,
    )
    if (
        target not in single["before"]["metrics"]["missing"]
        or single["after"]["metrics"]["missing"]
    ):
        raise ValueError("Retry witness no longer reproduces")
    return dict(double=double, retry=single, original=full, target=target)


def sources():
    return {
        p.parent.name: p
        for p in sorted(DATA.glob("*/experiment-v1.json"))
        if re.fullmatch(r"[a-zA-Z0-9_-]{1,64}", p.parent.name)
        and p.resolve().is_relative_to(DATA.resolve())
        and p.is_file()
        and p.stat().st_size <= LIMIT
    }


class Handler(BaseHTTPRequestHandler):
    def send_body(self, body, mime, status=200):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        )
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        port = self.server.server_port
        host = self.headers.get("Host")
        if (
            host not in {f"localhost:{port}", f"127.0.0.1:{port}"}
            or self.headers.get("Origin", f"http://{host}") != f"http://{host}"
        ):
            return self.send_body(b"Forbidden", "text/plain", 403)
        name = urlsplit(self.path).path
        if name == "/api/list":
            return self.send_body(
                json.dumps(list(sources())).encode(), "application/json"
            )
        if name == "/api/cases":
            return self.send_body(self.server.cases, "application/json")
        if name.startswith("/api/run/"):
            path = sources().get(name.removeprefix("/api/run/"))
            if path:
                with path.open("rb") as f:
                    data = f.read(LIMIT + 1)
                if len(data) <= LIMIT:
                    return self.send_body(data, "application/json")
        if name == "/" or re.fullmatch(r"/assets/[\w.-]+\.(?:js|css|woff2)", name):
            dist = WEB / "dist"
            path = dist / ("index.html" if name == "/" else name[1:])
            if path.is_file() and path.resolve().is_relative_to(dist.resolve()):
                mime = {
                    ".html": "text/html; charset=utf-8",
                    ".js": "text/javascript",
                    ".css": "text/css",
                    ".woff2": "font/woff2",
                }
                return self.send_body(path.read_bytes(), mime[path.suffix])
        self.send_body(b"Not found", "text/plain", 404)


def server(port):
    listener = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    listener.cases = json.dumps(investigations()).encode()
    return listener


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=4173)
    parser.add_argument("--watch", action="store_true")
    args = parser.parse_args()
    with server(args.port) as listener:
        watcher = None
        if args.watch:
            watcher = subprocess.Popen(
                [
                    shutil.which("node"),
                    "node_modules/vite/bin/vite.js",
                    "build",
                    "--watch",
                ],
                cwd=WEB,
                creationflags=subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0,
            )
        try:
            host = "localhost"
            print(f"http://{host}:{listener.server_port}", flush=True)
            listener.serve_forever()
        finally:
            if watcher is not None:
                watcher.terminate()
                watcher.wait()
