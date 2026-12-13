"""Create a fresh loopback-only cluster. No external DSN or existing service is accepted."""

import os
from pathlib import Path
import secrets
import shutil
import socket
import subprocess
import tempfile
from contextlib import contextmanager
import psycopg


def binaries():
    found = shutil.which("pg_ctl")
    if found:
        return Path(found).parent
    if os.name == "nt":
        return Path(os.environ["ProgramFiles"]) / "PostgreSQL/18/bin"
    return Path(subprocess.check_output(["pg_config", "--bindir"], text=True).strip())


class Cluster:
    def __init__(self, base):
        self.base = base
        self.data = base / "data"
        self.bin = binaries()
        self.running = False
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        self.params = dict(
            host="127.0.0.1",
            port=port,
            user="laboratory",
            password=secrets.token_hex(24),
            connect_timeout=3,
            sslmode="disable",
        )
        pw = base / "pw"
        pw.write_text(self.params["password"] + "\n", encoding="ascii")
        self.command(
            "initdb",
            "-U",
            "laboratory",
            "-A",
            "scram-sha-256",
            "--pwfile",
            str(pw),
            "--no-locale",
            "-E",
            "UTF8",
        )
        pw.unlink()
        with (self.data / "postgresql.conf").open("a", encoding="ascii") as f:
            f.write(
                f"\nlisten_addresses='127.0.0.1'\nport={port}\nshared_buffers='24MB'\n"
            )
            if os.name != "nt":
                f.write("unix_socket_directories=''\n")

    def command(self, binary, *args):
        cmd = self.bin / (binary + (".exe" if os.name == "nt" else ""))
        subprocess.run(
            [str(cmd), "-D", str(self.data), *args],
            check=True,
            env={k: v for k, v in os.environ.items() if not k.startswith("PG")},
            stdout=subprocess.DEVNULL,
            timeout=60,
        )

    def start(self):
        self.command("pg_ctl", "-l", str(self.base / "cluster.log"), "-w", "start")
        self.running = True

    def stop(self):
        self.command("pg_ctl", "-m", "fast", "-w", "stop")
        self.running = False

    def connect(self, db="postgres"):
        if db not in ("postgres", "provider"):
            raise ValueError(db)
        return psycopg.connect(**self.params, dbname=db, autocommit=True)


@contextmanager
def disposable():
    scratch = Path(".local")
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch.resolve()) as temp:
        c = Cluster(Path(temp))
        try:
            c.start()
            with c.connect() as db:
                db.execute("create database provider")
            yield c
        finally:
            if c.running:
                c.stop()
