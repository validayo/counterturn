"""A search holds one admission slot until its isolated worker has been reaped."""

from contextlib import suppress
import json
from pathlib import Path
import secrets
import subprocess
import sys
from threading import Lock, Timer

from scenario import LIMIT, parse


def close_pipes(process):
    # A crashed child may still have an unflushed input buffer.
    for pipe in (process.stdin, process.stdout):
        with suppress(OSError):
            pipe.close()


class Search:
    def __init__(self, owner, key, body):
        self.owner = owner
        self.key = key
        self.reading = Lock()
        self.cleanup = Lock()
        self.closed = False
        self.index = 0
        self.timer = Timer(5, self.close)
        self.timer.daemon = True
        self.process = subprocess.Popen(
            [
                sys.executable,
                "-B",
                "-E",
                "-s",
                str(Path(__file__).with_name("search_worker.py")),
            ],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        try:
            self.process.stdin.write(body + b"\n")
            self.process.stdin.flush()
        except BaseException:
            self.process.kill()
            self.process.wait()
            close_pipes(self.process)
            raise

    def close(self, *, completed=False):
        with self.cleanup:
            if self.closed:
                return
            self.closed = True
            self.timer.cancel()
            p = self.process
            if completed:
                try:
                    p.wait(timeout=0.25)
                except subprocess.TimeoutExpired:
                    completed = False
            if p.poll() is None:
                p.kill()
            p.wait()
            close_pipes(p)
            with self.owner.lock:
                self.owner.jobs.pop(self.key, None)
                self.owner.slots.release()
            if completed and p.returncode:
                raise ValueError("Worker failed")

    def pull(self, body):
        if not self.reading.acquire(blocking=False):
            raise ValueError("Concurrent request")
        try:
            if self.closed or body != str(self.index).encode():
                raise ValueError("Unexpected search index")
            p = self.process
            p.stdin.write(body + b"\n")
            p.stdin.flush()
            line = p.stdout.readline(LIMIT + 3)
            if (
                not line.endswith(b"\n")
                or line[:1] not in (b"+", b".")
                or len(line) > LIMIT + 2
            ):
                raise ValueError("Search interrupted")
            self.index += 1
            if line.startswith(b"."):
                self.close(completed=True)
                if p.returncode:
                    raise ValueError("Incomplete search")
            return line[1:-1]
        except BaseException:
            self.close()
            raise
        finally:
            self.reading.release()


class Searches:
    def __init__(self, slots):
        self.slots = slots
        self.lock = Lock()
        self.jobs = {}

    def start(self, body):
        # Compact the already bounded JSON so newlines cannot become pull commands.
        request = parse(body)
        if type(request) is not dict or "grid" not in request:
            raise ValueError("Expected grid")
        data = json.dumps(request, allow_nan=False, separators=(",", ":")).encode()
        if len(data) > 2048:
            raise ValueError("Input limit")
        if not self.slots.acquire(blocking=False):
            return None
        key = secrets.token_hex(16)
        try:
            job = Search(self, key, data)
        except BaseException:
            self.slots.release()
            raise
        with self.lock:
            self.jobs[key] = job
        try:
            job.timer.start()
        except BaseException:
            job.close()
            raise
        return job

    def get(self, key):
        with self.lock:
            return self.jobs.get(key)

    def stop(self):
        with self.lock:
            active = list(self.jobs.values())
        for job in active:
            job.close()
