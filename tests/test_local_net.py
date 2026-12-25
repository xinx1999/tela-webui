import json
import os
import threading
import unittest
import urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest.mock import patch

from webui.base.net import is_loopback_url, urlopen_direct_if_local


class _Handler(BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802 - http.server API
        body = json.dumps({"ok": True}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *args):  # silence test output
        return


class LocalBypassTests(unittest.TestCase):
    def test_is_loopback_url(self):
        self.assertTrue(is_loopback_url("http://127.0.0.1:11434/v1"))
        self.assertTrue(is_loopback_url("http://localhost:3425/v1/chat/completions"))
        self.assertTrue(is_loopback_url("http://[::1]:8080/models"))
        self.assertFalse(is_loopback_url("https://api.openai.com/v1"))

    def test_loopback_request_ignores_dead_proxy_env(self):
        server = HTTPServer(("127.0.0.1", 0), _Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            port = server.server_address[1]
            dead_proxy = "http://127.0.0.1:1"
            with patch.dict(
                os.environ,
                {"HTTP_PROXY": dead_proxy, "HTTPS_PROXY": dead_proxy, "NO_PROXY": "", "no_proxy": ""},
                clear=False,
            ):
                request = urllib.request.Request(f"http://127.0.0.1:{port}/v1/models")
                with urlopen_direct_if_local(request, timeout=5) as response:
                    payload = json.loads(response.read().decode("utf-8"))
                self.assertEqual(response.status, 200)
                self.assertTrue(payload["ok"])
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
