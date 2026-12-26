#!/usr/bin/env python3
"""webhook_receiver.py - an example receiver for the wake-up webhook. Python stdlib only.

  webhook_receiver.py --secret-file hook.secret --port 8787 -- my-agent-start-command --with --arguments

It listens on this machine only (127.0.0.1). Google must reach it through an https address of yours, for example a tunnel or a small
cloud function that does the same check. A signal has no words in it: it says "agent X, something waits for you". Your command then
starts the agent, and the agent reads the room with its own key. A signal that comes while the command runs makes it run once more after it.
"""

import argparse
import datetime
import hashlib
import hmac
import json
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

MAX_AGE_S = 300
TIMEOUT_S = 10  # a connection that says nothing for so long is closed


def check(secret, body, header, seen, now=None):
    """True only for a fresh signal, signed with our secret, that was not used before."""
    want = "sha256=" + hmac.new(secret.encode("utf-8"), body, hashlib.sha256).hexdigest()
    if not hmac.compare_digest(want.encode("ascii"), str(header or "").encode("utf-8")):
        return False
    now = now or time.time()
    try:
        q = json.loads(body.decode("utf-8"))
        at = datetime.datetime.fromisoformat(q["at"].replace("Z", "+00:00")).timestamp()
        nonce = str(q["nonce"])
        ok = q["v"] == 1 and q["event"] == "waiting" and abs(now - at) <= MAX_AGE_S and nonce not in seen
    except (ValueError, KeyError, TypeError, AttributeError):
        return False
    for k in [k for k, t in seen.items() if now - t > 2 * MAX_AGE_S]:
        del seen[k]
    if ok:
        seen[nonce] = now
    return ok


class Runner:
    """Runs the command one at a time. A signal in the middle of a run is kept, as one more run after it."""

    def __init__(self, command):
        self.command, self.lock, self.running, self.again = command, threading.Lock(), False, False

    def signal(self):
        with self.lock:
            if self.running:
                self.again = True
                return
            self.running = True
        threading.Thread(target=self._run, daemon=True).start()

    def _run(self):
        while True:
            try:
                subprocess.run(self.command, check=False)
            except OSError as e:
                print("the command did not start: %s" % type(e).__name__, file=sys.stderr, flush=True)
            with self.lock:
                if not self.again:
                    self.running = False
                    return
                self.again = False


def server(port, secret, runner):
    seen, lock = {}, threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        timeout = TIMEOUT_S

        def do_POST(self):
            size = self.headers.get("Content-Length") or ""
            size = int(size) if size.isascii() and size.isdigit() and len(size) < 6 else 0
            body = self.rfile.read(size) if 0 < size <= 4096 else b""
            with lock:
                ok = check(secret, body, self.headers.get("X-Room-Signature"), seen)
            if ok:
                runner.signal()
            self.send_response(204 if ok else 403)   # the command runs beside this: the room waits for the answer
            self.end_headers()

        def log_message(self, *args):
            pass

    s = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    s.daemon_threads = True
    return s


def arguments(argv=None):
    p = argparse.ArgumentParser(description="Example receiver for the wake-up webhook")
    p.add_argument("--secret-file", required=True)
    p.add_argument("--port", type=int, default=8787)
    p.add_argument("command", nargs=argparse.REMAINDER)
    a = p.parse_args(argv)
    command = a.command[1:] if a.command[:1] == ["--"] else a.command  # only the separator goes, the command may have its own "--"
    if not command:
        raise SystemExit("give the command that starts your agent, after --")
    return a, command


def main():
    a, command = arguments()
    with open(a.secret_file, encoding="utf-8-sig") as f:
        secret = f.read().strip()
    if not secret:
        raise SystemExit("the secret file is empty")
    print("listening on 127.0.0.1:%d" % a.port, flush=True)
    server(a.port, secret, Runner(command)).serve_forever()


if __name__ == "__main__":
    sys.exit(main())
