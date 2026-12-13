"""One bounded grid, one verified input and exactly one row per requested index."""

import json
import sys

import scenario
from resources import limit_memory


def encode(row):
    data = json.dumps(row, separators=(",", ":"), allow_nan=False).encode()
    if len(data) > scenario.LIMIT:
        raise ValueError("Row size")
    return data


def serve():
    stream = sys.stdin.buffer
    body = stream.readline(2050)
    if not body.endswith(b"\n"):
        raise ValueError("Input size")
    count, rows = scenario.run(scenario.parse(body), batch=True)
    for i in range(count):
        if stream.readline(4) != str(i).encode() + b"\n":
            raise ValueError("Unexpected index")
        prefix = b"." if i + 1 == count else b"+"
        sys.stdout.buffer.write(prefix + encode(next(rows)) + b"\n")
        sys.stdout.buffer.flush()


if __name__ == "__main__":
    limit_memory()
    try:
        serve()
    except (ValueError, TypeError, RecursionError):
        sys.exit(2)
