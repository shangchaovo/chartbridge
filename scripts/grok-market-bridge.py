"""User-scoped Grok relay. Pair an Ed25519 client with the exchange GET worker."""
import base64
import fcntl
import json
import os
import re
import secrets
import signal
import socketserver
import subprocess
import sys
import threading
import time
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives.serialization import load_der_public_key
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey


ROOT = Path(__file__).resolve().parent
CHALLENGE_PREFIX = b"chartbridge-market-peer-v1:"
SLOTS = threading.BoundedSemaphore(8)


class PriceConnection(socketserver.BaseRequestHandler):
    def handle(self):
        if not SLOTS.acquire(blocking=False):
            return
        try:
            conn = self.request
            conn.settimeout(8)
            nonce = secrets.token_hex(32)
            conn.sendall(json.dumps({"challenge": nonce}).encode() + b"\n")
            with conn.makefile("rb", buffering=0) as reader:
                line = reader.readline(512)
            if not line.endswith(b"\n"):
                return
            value = json.loads(line)
            signature = base64.b64decode(value["signature"], validate=True)
            self.server.client_key.verify(signature, CHALLENGE_PREFIX + nonce.encode())
            conn.settimeout(None)
            subprocess.run([sys.executable, "-I", "-u", str(ROOT / "market-peer.py")],
                           stdin=conn, stdout=conn, stderr=subprocess.DEVNULL, check=False)
        except (InvalidSignature, KeyError, ValueError, TypeError, OSError):
            return
        finally:
            SLOTS.release()


class PriceSocket(socketserver.ThreadingUnixStreamServer):
    daemon_threads = True


def load_identity():
    path = ROOT / "transport.key"
    if not path.exists():
        with path.open("x") as f:
            f.write(secrets.token_hex(32))
    secret = path.read_text().strip()
    if not re.fullmatch(r"[0-9a-f]{64}", secret):
        raise ValueError("Invalid relay identity")
    return secret


def main():
    os.umask(0o077)
    lock = (ROOT / "relay.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    pub = load_der_public_key(base64.b64decode((ROOT / "client.pub").read_text().strip(), validate=True))
    if not isinstance(pub, Ed25519PublicKey):
        raise ValueError("Expected an Ed25519 public key")
    sock = ROOT / "market.sock"
    if sock.exists() and not sock.is_socket():
        raise ValueError("Market socket path is occupied")
    sock.unlink(missing_ok=True)
    env = {**os.environ, "IROH_SECRET": load_identity()}
    runner = None
    def stop(*_):
        if runner is not None:
            runner.terminate()
        raise SystemExit(0)
    signal.signal(signal.SIGTERM, stop)
    try:
        with PriceSocket(str(sock), PriceConnection) as server:
            server.client_key = pub
            threading.Thread(target=server.serve_forever, daemon=True).start()
            while True:
                args = [str(ROOT / "dumbpipe"), "listen-unix", "--socket-path", str(sock), "-v"]
                with subprocess.Popen(args, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, text=True) as runner:
                    seen = []
                    for line in runner.stderr:
                        if not line.startswith("dumbpipe connect-"):
                            continue
                        token = line.split()[-1]
                        if re.fullmatch(r"[a-z0-9]{40,4096}", token) and token not in seen:
                            seen.append(token)
                            name = "ticket.txt" if len(seen) == 1 else "short-ticket.txt"
                            (ROOT / name).write_text(token + "\n")
                time.sleep(4)
    finally:
        sock.unlink(missing_ok=True)
        lock.close()


if __name__ == "__main__":
    main()
