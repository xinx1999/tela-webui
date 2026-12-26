from __future__ import annotations

import hashlib
import tempfile
import unittest
from pathlib import Path

from webui.base.core import ApiError
from webui.models.model_downloads import _file_sha256
from webui.workspaces.ai_prompts import _read_ai_response


class _Response:
    def __init__(self, body: bytes, declared: int | None = None) -> None:
        self.body = body
        self.headers = {
            "Content-Length": str(len(body) if declared is None else declared)
        }
        self.read_limit = 0

    def read(self, limit: int) -> bytes:
        self.read_limit = limit
        return self.body[:limit]


class ResponseBoundTests(unittest.TestCase):
    def test_ai_response_limit_rejects_large_declared_or_actual_body(self) -> None:
        with self.assertRaises(ApiError):
            _read_ai_response(_Response(b"", declared=11), limit=10)
        response = _Response(b"x" * 11, declared=0)
        with self.assertRaises(ApiError):
            _read_ai_response(response, limit=10)
        self.assertEqual(response.read_limit, 11)
        self.assertEqual(_read_ai_response(_Response(b"1234567890"), limit=10), b"1234567890")

    def test_model_hash_helper_is_streaming_sha256(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "model.bin"
            payload = b"model-bytes" * 1000
            path.write_bytes(payload)
            self.assertEqual(_file_sha256(path), hashlib.sha256(payload).hexdigest())
