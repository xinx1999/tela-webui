"""启动路径冒烟测试：防 `python webui/server.py` 直接运行时的循环导入与启动失败。"""
from __future__ import annotations

import socket
import subprocess
import sys
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
SERVER = ROOT / "webui" / "server.py"


def _free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class StartupSmokeTests(unittest.TestCase):
    def test_server_starts_directly_and_serves_index(self) -> None:
        """启动脚本走 `python webui/server.py`（__main__），不能只靠 import webui.server 通过。"""
        port = _free_port()
        proc = subprocess.Popen(
            [sys.executable, "-X", "utf8", str(SERVER), "--port", str(port)],
            cwd=str(ROOT),
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
        )
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        try:
            deadline = time.monotonic() + 20
            body = ""
            last_error = ""
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    output = proc.stdout.read() if proc.stdout else ""
                    self.fail(f"server.py 启动即退出（code={proc.returncode}）：\n{output}")
                try:
                    with opener.open(f"http://127.0.0.1:{port}/", timeout=1) as resp:
                        if resp.status == 200:
                            body = resp.read().decode("utf-8", "replace")
                            break
                except (urllib.error.URLError, TimeoutError, OSError) as error:
                    last_error = str(error)
                    time.sleep(0.2)
            else:
                self.fail(f"server.py 在 20 秒内未就绪：{last_error}")
            self.assertIn("Tela WebUI", body)
        finally:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait(timeout=5)
            if proc.stdout is not None:
                proc.stdout.close()


if __name__ == "__main__":
    unittest.main()
