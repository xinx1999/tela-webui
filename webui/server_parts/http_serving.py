"""Static files, media thumbs, SSE stream and uploads."""
from __future__ import annotations

import mimetypes
import queue
import re
import secrets
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any

from webui.base.core import ALLOWED_EXTENSIONS, MAX_UPLOAD_BYTES, STATIC_DIR, ApiError
from webui.base.events import EventStreamClosed, format_sse
from webui.models import thumbnails
from webui.server_parts.http_base import _COMPRESSIBLE_SUFFIXES, _accepts_gzip, _etag_matches, _uploads_dir


class HttpServingMixin:
    """Static files, media thumbs, SSE stream and uploads."""

    def _serve_path(
        self,
        path: Path,
        content_type: str | None = None,
        cache_control: str = "no-store",
        head_only: bool = False,
    ) -> None:
        if not path.is_file():
            raise ApiError("文件不存在。", 404)
        stat = path.stat()
        mime = content_type or mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        range_header = self.headers.get("Range")

        # E7: 优先直出预压缩的 .gz（与 Range 互斥，避免字节区间语义错位）。
        body_path = path
        body_stat = stat
        content_encoding = ""
        if (
            _accepts_gzip(self.headers.get("Accept-Encoding"))
            and not range_header
            and path.suffix.lower() in _COMPRESSIBLE_SUFFIXES
        ):
            gz_path = Path(f"{path}.gz")
            try:
                gz_stat = gz_path.stat()
            except OSError:
                gz_stat = None
            if gz_stat is not None and gz_stat.st_mtime_ns >= stat.st_mtime_ns:
                body_path = gz_path
                body_stat = gz_stat
                content_encoding = "gzip"

        size = body_stat.st_size
        etag = f'"{body_stat.st_size:x}-{body_stat.st_mtime_ns:x}"'
        if _etag_matches(self.headers.get("If-None-Match"), etag):
            self.send_response(304)
            self.send_header("ETag", etag)
            self.send_header("Cache-Control", cache_control)
            self.send_header("Vary", "Accept-Encoding")
            self.end_headers()
            return

        start = 0
        end = size - 1
        status = 200
        if range_header and size > 0:
            match = re.match(r"bytes=(\d*)-(\d*)", range_header)
            if match:
                start_text, end_text = match.groups()
                if start_text:
                    start = int(start_text)
                    end = int(end_text) if end_text else size - 1
                elif end_text:
                    suffix = int(end_text)
                    start = max(0, size - suffix)
                if start < 0 or end < start or start >= size:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                end = min(end, size - 1)
                status = 206
        length = max(0, end - start + 1)
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(length))
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Cache-Control", cache_control)
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("ETag", etag)
        self.send_header("Vary", "Accept-Encoding")
        if content_encoding:
            self.send_header("Content-Encoding", content_encoding)
        if status == 206:
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
        self.end_headers()
        if head_only:
            return
        with body_path.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(1024 * 1024, remaining))
                if not chunk:
                    break
                self.wfile.write(chunk)
                remaining -= len(chunk)

    def _serve_static(self, relative: str, head_only: bool = False) -> None:
        candidate = (STATIC_DIR / relative).resolve()
        if candidate != STATIC_DIR and STATIC_DIR not in candidate.parents:
            raise ApiError("禁止访问该路径。", 403)
        self._serve_path(candidate, cache_control="no-cache", head_only=head_only)

    def _serve_job_thumb(self, job_id: str, width: int, head_only: bool) -> None:
        """Serve a cached JPEG thumbnail for a completed job's output."""
        if not job_id:
            raise ApiError("缺少任务编号。", 400)
        manager = getattr(self.app, "jobs", None)
        job = None
        if manager is not None:
            with manager.lock:
                job = manager.jobs.get(job_id)
        if not job:
            raise ApiError("任务不存在。", 404)
        output = Path(str(job.get("output_path") or ""))
        if not output.is_file():
            raise ApiError("任务暂无可用输出。", 404)
        cached = thumbnails.thumbnail_for(output, width)
        self._serve_path(
            cached,
            "image/jpeg",
            cache_control="no-cache",
            head_only=head_only,
        )

    def _handle_events(self) -> None:
        """Stream job snapshots, progress and log lines over Server-Sent Events."""
        events = self.app.jobs.events
        subscriber = events.subscribe()
        # No Content-Length: HTTP/1.1 requires an explicit close to delimit the stream.
        self.close_connection = True
        try:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "close")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            with self.app.jobs.lock:
                snapshot = self.app.jobs._jobs_snapshot_locked()
            self.wfile.write(format_sse("snapshot", snapshot))
            self.wfile.flush()
            while not self.app.jobs.stop_event.is_set():
                try:
                    message = subscriber.get(timeout=15.0)
                except EventStreamClosed:
                    break
                except queue.Empty:
                    self.wfile.write(b": ping\n\n")
                    self.wfile.flush()
                    continue
                self.wfile.write(format_sse(message["event"], message["data"]))
                self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError, OSError):
            pass
        finally:
            events.unsubscribe(subscriber)

    def _upload(self) -> dict[str, Any]:
        query = urllib.parse.parse_qs(urllib.parse.urlsplit(self.path).query)
        original_name = (query.get("filename") or [""])[0]
        original_name = original_name.replace("\\", "/").split("/")[-1].strip()
        if not original_name:
            raise ApiError("缺少文件名。")
        extension = Path(original_name).suffix.lower()
        kind = ALLOWED_EXTENSIONS.get(extension)
        if not kind and extension == ".safetensors":
            # Tela 0.6+ 的 --extend 可直接衔接 tela_av_latent_v1 潜变量，
            # 续写素材上传需要允许这类 .safetensors（其他入口仍按原白名单校验）。
            kind = "latent"
        if not kind:
            raise ApiError("仅支持常见图片、视频与音频格式。")
        length = self._content_length()
        if length <= 0:
            raise ApiError("上传文件为空。")
        if length > MAX_UPLOAD_BYTES:
            raise ApiError("单个素材不能超过 2 GB。", 413)
        cleaned = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", original_name)
        cleaned = cleaned.strip(" .")[:100] or f"upload{extension}"
        if not cleaned.lower().endswith(extension):
            cleaned = Path(cleaned).stem[:80] + extension
        stored_name = datetime.now().strftime("%Y%m%d-%H%M%S-") + secrets.token_hex(4) + "-" + cleaned
        destination = _uploads_dir() / stored_name
        remaining = length
        try:
            with destination.open("wb") as handle:
                while remaining > 0:
                    chunk = self.rfile.read(min(1024 * 1024, remaining))
                    if not chunk:
                        raise ApiError("上传中断，收到的数据不完整。")
                    handle.write(chunk)
                    remaining -= len(chunk)
        except Exception:
            try:
                destination.unlink(missing_ok=True)
            except OSError:
                pass
            raise
        return {
            "name": original_name,
            "stored_name": stored_name,
            "path": str(destination.resolve()),
            "url": "/api/uploads/" + urllib.parse.quote(stored_name),
            "kind": kind,
            "size": length,
        }
