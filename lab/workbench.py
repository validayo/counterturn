"""Loopback-only workbench for local evidence and bounded synthetic execution."""

import argparse
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import shutil
import sys
from threading import BoundedSemaphore
from searches import Searches
from scenario import LIMIT as RESPONSE_LIMIT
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

    def setup(self):
        super().setup()
        self.connection.settimeout(6)

    def do_POST(self):
        if self.path not in ("/api/simulate", "/api/search", "/api/cancel"):
            return self.send_error(501)
        host = self.headers.get("Host")
        port = self.server.server_port
        if (
            len(self.headers.get_all("Host", [])) != 1
            or len(self.headers.get_all("Origin", [])) > 1
            or host not in {f"localhost:{port}", f"127.0.0.1:{port}"}
            or self.headers.get("Origin") != f"http://{host}"
        ):
            return self.send_body(b"Forbidden", "text/plain", 403)
        if (
            len(self.headers.get_all("Content-Type", [])) != 1
            or self.headers.get_content_type() != "application/json"
            or "Transfer-Encoding" in self.headers
        ):
            return self.send_body(b"Expected JSON", "text/plain", 415)
        size = self.headers.get("Content-Length", "")
        if (
            len(self.headers.get_all("Content-Length", [])) != 1
            or not re.fullmatch("[0-9]{1,5}", size)
            or not 0 < int(size) <= 2048
        ):
            return self.send_body(b"Invalid request size", "text/plain", 413)
        keys = self.headers.get_all("X-Search", [])
        if self.path != "/api/simulate" or keys:
            return self.search(int(size), keys)
        if not self.server.slots.acquire(blocking=False):
            return self.send_body(b"Simulation busy", "text/plain", 429)
        try:
            body = self.rfile.read(int(size))
            if len(body) != int(size):
                return self.send_body(b"Incomplete request", "text/plain", 400)
            result = subprocess.run(
                [sys.executable, "-B", "-E", "-s", str(ROOT / "lab" / "scenario.py")],
                input=body,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                timeout=5,
                cwd=ROOT,
            )
            if result.returncode or len(result.stdout) > RESPONSE_LIMIT:
                return self.send_body(
                    b"Invalid scenario or checkpoint", "text/plain", 400
                )
            return self.send_body(result.stdout, "application/json")
        except (subprocess.TimeoutExpired, TimeoutError):
            return self.send_body(b"Time limit exceeded", "text/plain", 408)
        finally:
            self.server.slots.release()

    def search(self, size, keys):
        searches = self.server.searches
        try:
            body = self.rfile.read(size)
            if len(body) != size:
                raise ValueError("Incomplete")
            if self.path == "/api/search":
                if keys:
                    raise ValueError("Unexpected key")
                job = searches.start(body)
                if job is None:
                    return self.send_body(b"Simulation busy", "text/plain", 429)
                try:
                    return self.send_body(
                        json.dumps(job.key).encode(), "application/json"
                    )
                except OSError:
                    job.close()
                    raise
            if len(keys) != 1 or not re.fullmatch("[0-9a-f]{32}", keys[0]):
                raise ValueError("Invalid search")
            job = searches.get(keys[0])
            if self.path == "/api/cancel":
                if body.strip() != b"{}":
                    raise ValueError("Expected empty object")
                if job:
                    job.close()
                return self.send_body(b"true", "application/json")
            if job is None:
                return self.send_body(b"Search expired", "text/plain", 410)
            try:
                return self.send_body(job.pull(body), "application/json")
            except OSError:
                job.close()
                raise
        except (ValueError, TypeError, RecursionError, OSError):
            return self.send_body(b"Invalid or interrupted search", "text/plain", 400)

    def do_GET(self):
        port = self.server.server_port
        host = self.headers.get("Host")
        if (
            len(self.headers.get_all("Host", [])) != 1
            or len(self.headers.get_all("Origin", [])) > 1
            or host not in {f"localhost:{port}", f"127.0.0.1:{port}"}
            or self.headers.get("Origin", f"http://{host}") != f"http://{host}"
        ):
            return self.send_body(b"Forbidden", "text/plain", 403)
        name = urlsplit(self.path).path
        if name == "/api/studies":
            path = DATA / "studies-v1.json"
            try:
                if (
                    path.is_file()
                    and not path.is_symlink()
                    and path.resolve().parent == DATA.resolve()
                ):
                    with path.open("rb") as stream:
                        raw = stream.read(4 * 1024 * 1024 + 1)
                    if len(raw) > 4 * 1024 * 1024:
                        return self.send_body(b"Study limit", "text/plain", 413)
                    return self.send_body(raw, "application/json")
            except OSError:
                return self.send_body(b"Unavailable", "text/plain", 503)
            return self.send_body(b"Not found", "text/plain", 404)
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


class WorkbenchServer(ThreadingHTTPServer):
    def server_close(self):
        if hasattr(self, "searches"):
            self.searches.stop()
        super().server_close()


def server(port):
    listener = WorkbenchServer(("127.0.0.1", port), Handler)
    listener.slots = BoundedSemaphore(2)
    listener.searches = Searches(listener.slots)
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
