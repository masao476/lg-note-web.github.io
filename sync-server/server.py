#!/usr/bin/env python3
"""
LG-Note Local / Self-Hosted Static + Sync Server (Python 3 stdlib only)

Serves:
  - Static web app from project root (http://localhost:8787/)
  - Private Sync API at /sync (GET / PUT with optional Bearer token)

Usage:
  python3 sync-server/server.py --port 8787 --token my-secret-token
"""

import argparse
import json
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def make_handler(vault_path: Path, token: str):
    class LGNoteHandler(SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(ROOT), **kwargs)

        def _send_cors(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, PUT, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type")

        def _check_auth(self):
            if not token:
                return True
            return self.headers.get("Authorization") == f"Bearer {token}"

        def do_OPTIONS(self):
            self.send_response(204)
            self._send_cors()
            self.end_headers()

        def do_GET(self):
            if self.path.split("?")[0] == "/sync":
                if not self._check_auth():
                    self._send_json(401, {"error": "Unauthorized"})
                    return
                if not vault_path.exists():
                    self._send_json(404, {"error": "Vault not created yet"})
                    return
                raw = vault_path.read_bytes()
                self.send_response(200)
                self._send_cors()
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)
                return
            super().do_GET()

        def do_PUT(self):
            if self.path.split("?")[0] != "/sync":
                self._send_json(404, {"error": "Not Found"})
                return
            if not self._check_auth():
                self._send_json(401, {"error": "Unauthorized"})
                return
            length = int(self.headers.get("Content-Length", "0"))
            body = self.rfile.read(length)
            try:
                parsed = json.loads(body.decode("utf-8"))
                if parsed.get("format") not in ("lgwan-md-memo-e2ee-v1", "lgwan-md-memo-sync-v1"):
                    self._send_json(400, {"error": "Invalid sync bundle format"})
                    return
            except Exception as exc:
                self._send_json(400, {"error": f"Invalid JSON: {exc}"})
                return

            vault_path.parent.mkdir(parents=True, exist_ok=True)
            vault_path.write_bytes(body)
            self._send_json(200, {"ok": True, "bytes": len(body)})

        def _send_json(self, status: int, obj: dict):
            payload = json.dumps(obj, ensure_ascii=False).encode("utf-8")
            self.send_response(status)
            self._send_cors()
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

    return LGNoteHandler


def main():
    parser = argparse.ArgumentParser(description="LG-Note Static & Private Sync Server")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8787, help="Port (default: 8787)")
    parser.add_argument("--token", default="", help="Optional Bearer token for /sync")
    parser.add_argument(
        "--vault",
        default=str(ROOT / "sync-server" / "vault.json"),
        help="Path to store synced JSON vault",
    )
    args = parser.parse_args()

    handler = make_handler(Path(args.vault), args.token)
    server = ThreadingHTTPServer((args.host, args.port), handler)
    print(f"LG-Note server running at http://{args.host}:{args.port}/")
    print(f"Sync API endpoint:        http://{args.host}:{args.port}/sync")
    if args.token:
        print("Bearer authentication:    ENABLED")
    else:
        print("Bearer authentication:    DISABLED (local test mode)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopped.")


if __name__ == "__main__":
    main()
