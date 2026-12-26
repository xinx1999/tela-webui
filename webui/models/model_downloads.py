from __future__ import annotations

import json
import hashlib
import os
import queue
import re
import secrets
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

try:
    from webui.models.model_files import read_safetensors_header
except ImportError:
    from webui.models.model_files import read_safetensors_header


CATEGORY_DIRS = {
    "checkpoints": "diffusion_models",
    "loras": "loras",
    "text_encoders": "text_encoders",
    "vaes": "vae",
    "upscalers": "upscale_models",
    "latent_upscalers": "latent_upscale_models",
    "model_patches": "model_patches",
}

CATEGORY_LABELS = {
    "checkpoints": "DiT 主模型",
    "loras": "LoRA",
    "text_encoders": "文本编码器",
    "vaes": "VAE",
    "upscalers": "超分模型",
    "latent_upscalers": "潜空间超分",
    "model_patches": "ControlNet / 补丁",
}

MAX_DOWNLOAD_BYTES = 64 * 1024 * 1024 * 1024
CHUNK_BYTES = 1024 * 1024
ALLOWED_MODEL_SUFFIXES = {".safetensors", ".pth", ".pt", ".gguf"}


class ModelDownloadError(ValueError):
    pass


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def _write_json_atomic(path: Path, value: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(
        json.dumps(value, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    os.replace(temporary, path)


def _read_json(path: Path, fallback: Any) -> Any:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return fallback


def _safe_filename(raw: str) -> str:
    name = urllib.parse.unquote(str(raw or "").strip())
    name = name.replace("\\", "/").split("/")[-1]
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).strip(" .")
    if not name:
        raise ModelDownloadError("下载文件名不能为空。")
    if len(name) > 160:
        stem, suffix = Path(name).stem[:140], Path(name).suffix[:20]
        name = f"{stem}{suffix}"
    if Path(name).suffix.lower() not in ALLOWED_MODEL_SUFFIXES:
        raise ModelDownloadError(
            "在线下载仅支持 .safetensors、.pth、.pt 或 .gguf 模型文件。"
        )
    return name


def _file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(CHUNK_BYTES), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _validate_https_url(raw: str) -> str:
    text = str(raw or "").strip()
    if not text:
        raise ModelDownloadError("请填写模型下载地址。")
    parsed = urllib.parse.urlsplit(text)
    if parsed.scheme.lower() != "https":
        raise ModelDownloadError("模型下载只允许 HTTPS 地址。")
    if not parsed.hostname:
        raise ModelDownloadError("下载地址缺少有效域名。")
    if parsed.username or parsed.password:
        raise ModelDownloadError("下载地址不能包含用户名或密码。")
    if parsed.port is not None and not (1 <= parsed.port <= 65535):
        raise ModelDownloadError("下载地址端口无效。")
    return text


def plan_download(
    models_dir: str | Path,
    category: str,
    url: str,
    filename: str = "",
) -> dict[str, str]:
    normalized_category = str(category or "").strip().lower()
    if normalized_category not in CATEGORY_DIRS:
        raise ModelDownloadError("未知模型类别。")
    normalized_url = _validate_https_url(url)
    root = Path(models_dir).expanduser()
    if not str(root).strip():
        raise ModelDownloadError("请先在设置中配置模型根目录。")
    if not root.is_dir():
        raise ModelDownloadError(f"模型根目录不存在：{root}")
    root = root.resolve()
    target_dir = (root / CATEGORY_DIRS[normalized_category]).resolve()
    if target_dir != root and root not in target_dir.parents:
        raise ModelDownloadError("模型下载目录越界。")
    name = _safe_filename(filename or urllib.parse.urlsplit(normalized_url).path)
    target = (target_dir / name).resolve()
    if target.parent != target_dir:
        raise ModelDownloadError("模型文件名越界。")
    return {
        "url": normalized_url,
        "category": normalized_category,
        "filename": name,
        "directory": str(target_dir),
        "target_path": str(target),
    }


class ModelDownloadManager:
    """Background HTTPS downloader restricted to known model directories."""

    def __init__(
        self,
        settings_store: Any,
        downloads_file: Path,
    ) -> None:
        self.settings_store = settings_store
        self.downloads_file = downloads_file
        self.lock = threading.RLock()
        self.downloads: dict[str, dict[str, Any]] = {}
        self.queue: queue.Queue[str | None] = queue.Queue()
        self.stop_event = threading.Event()
        self._load()
        self.worker = threading.Thread(
            target=self._worker_loop,
            name="tela-model-downloader",
            daemon=True,
        )
        self.worker.start()

    def _load(self) -> None:
        loaded = _read_json(self.downloads_file, [])
        if not isinstance(loaded, list):
            return
        changed = False
        for job in loaded[-80:]:
            if not isinstance(job, dict) or not job.get("id"):
                continue
            if job.get("status") in {"queued", "downloading", "verifying"}:
                job["status"] = "interrupted"
                job["error"] = "WebUI 上次关闭时下载尚未完成。"
                job["finished_at"] = _utc_now()
                changed = True
            self.downloads[str(job["id"])] = job
        if changed:
            self._persist()

    def _persist(self) -> None:
        with self.lock:
            ordered = sorted(
                self.downloads.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            _write_json_atomic(self.downloads_file, ordered[:80])

    @staticmethod
    def public(job: dict[str, Any]) -> dict[str, Any]:
        value = {
            key: item
            for key, item in job.items()
            if key not in {"cancel_requested"}
        }
        value["category_label"] = CATEGORY_LABELS.get(
            str(job.get("category") or ""),
            str(job.get("category") or ""),
        )
        value["progress"] = round(max(0.0, min(100.0, float(job.get("progress") or 0))), 1)
        return value

    def list(self) -> dict[str, Any]:
        with self.lock:
            ordered = sorted(
                self.downloads.values(),
                key=lambda job: job.get("created_at") or "",
                reverse=True,
            )
            return {
                "downloads": [self.public(job) for job in ordered],
                "categories": [
                    {
                        "value": key,
                        "label": label,
                        "directory": CATEGORY_DIRS[key],
                    }
                    for key, label in CATEGORY_LABELS.items()
                ],
            }

    def start(self, payload: dict[str, Any]) -> dict[str, Any]:
        settings = self.settings_store.snapshot()
        models_dir = str(settings.get("models_dir") or "").strip()
        try:
            plan = plan_download(
                models_dir,
                str(payload.get("category") or ""),
                str(payload.get("url") or ""),
                str(payload.get("filename") or ""),
            )
        except ModelDownloadError as error:
            raise ValueError(str(error)) from error
        target = Path(plan["target_path"])
        resume_existing = bool(payload.get("resume_existing"))
        try:
            expected_bytes = max(0, int(payload.get("expected_bytes") or 0))
        except (TypeError, ValueError):
            expected_bytes = 0
        expected_sha256 = str(payload.get("sha256") or "").strip().lower()
        if expected_sha256 and not re.fullmatch(r"[0-9a-f]{64}", expected_sha256):
            raise ValueError("模型 SHA-256 校验值格式无效。")
        if target.exists():
            if not resume_existing:
                raise ValueError(f"目标文件已存在：{target.name}。请先手动删除或重命名。")
            # 清单里的「不完整」目标文件：挪到 .part 走断点续传，不直接删除数据。
            part_existing = target.with_name(f".{target.name}.part")
            part_existing.parent.mkdir(parents=True, exist_ok=True)
            if part_existing.exists():
                if part_existing.stat().st_size >= target.stat().st_size:
                    target.unlink()
                else:
                    os.replace(part_existing, part_existing.with_name(part_existing.name + ".bak"))
                    os.replace(target, part_existing)
            else:
                os.replace(target, part_existing)
        with self.lock:
            active_duplicate = next(
                (
                    job
                    for job in self.downloads.values()
                    if str(job.get("target_path") or "") == plan["target_path"]
                    and str(job.get("status") or "")
                    in {"queued", "downloading", "verifying"}
                ),
                None,
            )
        if active_duplicate:
            raise ValueError(
                f"该模型已有进行中的下载任务：{active_duplicate.get('filename')}"
            )
        job_id = datetime.now().strftime("%Y%m%d-%H%M%S") + "-" + secrets.token_hex(3)
        part_path = target.with_name(f".{target.name}.part")
        job: dict[str, Any] = {
            "id": job_id,
            "url": plan["url"],
            "expected_bytes": expected_bytes,
            "sha256": expected_sha256,
            "host": urllib.parse.urlsplit(plan["url"]).hostname or "",
            "category": plan["category"],
            "filename": plan["filename"],
            "directory": plan["directory"],
            "target_path": plan["target_path"],
            "part_path": str(part_path),
            "status": "queued",
            "progress": 0.0,
            "bytes_received": 0,
            "total_bytes": 0,
            "speed_bps": 0,
            "eta_s": 0,
            "error": "",
            "created_at": _utc_now(),
            "started_at": "",
            "finished_at": "",
            "cancel_requested": False,
        }
        with self.lock:
            self.downloads[job_id] = job
        self._persist()
        self.queue.put(job_id)
        return self.public(job)

    def cancel(self, job_id: str) -> dict[str, Any]:
        with self.lock:
            job = self.downloads.get(job_id)
            if not job:
                raise ValueError("下载任务不存在。")
            status = str(job.get("status") or "")
            if status == "queued":
                job["status"] = "canceled"
                job["finished_at"] = _utc_now()
                self._persist()
                return self.public(job)
            if status not in {"downloading", "verifying"}:
                raise ValueError("该下载当前无法取消。")
            job["cancel_requested"] = True
            return self.public(job)

    def _update(self, job_id: str, patch: dict[str, Any]) -> None:
        with self.lock:
            job = self.downloads.get(job_id)
            if job:
                job.update(patch)

    def _run(self, job_id: str) -> None:
        with self.lock:
            job = self.downloads.get(job_id)
            if not job or job.get("status") != "queued":
                return
            job["status"] = "downloading"
            job["started_at"] = _utc_now()
            url = str(job["url"])
            part_path = Path(job["part_path"])
            target_path = Path(job["target_path"])
        self._persist()
        part_path.parent.mkdir(parents=True, exist_ok=True)
        headers = {
            "User-Agent": "Tela-WebUI/1.0 model-downloader",
            "Accept": "application/octet-stream,*/*",
        }
        hf_token = os.environ.get("HF_TOKEN", "").strip()
        if hf_token:
            headers["Authorization"] = f"Bearer {hf_token}"
        total = 0
        received = part_path.stat().st_size if part_path.is_file() else 0
        session_started = time.monotonic()
        session_bytes = 0
        last_error: Exception | None = None
        completed = False
        discard_part = False
        try:
            max_attempts = 120
            stalled_attempts = 0
            for attempt in range(max_attempts):
                before = part_path.stat().st_size if part_path.is_file() else 0
                request_headers = dict(headers)
                if before > 0:
                    request_headers["Range"] = f"bytes={before}-"
                request = urllib.request.Request(url, headers=request_headers)
                try:
                    with urllib.request.urlopen(request, timeout=90) as response:
                        final_url = response.geturl()
                        if urllib.parse.urlsplit(final_url).scheme.lower() != "https":
                            raise ModelDownloadError("下载重定向到了非 HTTPS 地址，已拒绝。")
                        status = int(getattr(response, "status", 200) or 200)
                        content_length = 0
                        try:
                            content_length = max(
                                0, int(response.headers.get("Content-Length") or 0)
                            )
                        except ValueError:
                            content_length = 0
                        if status == 206:
                            content_range = str(
                                response.headers.get("Content-Range") or ""
                            )
                            match = re.match(
                                r"bytes\s+(\d+)-(\d+)/(\d+|\*)",
                                content_range,
                            )
                            if not match:
                                raise ModelDownloadError("服务器返回了无效的断点续传范围。")
                            range_start = int(match.group(1))
                            if range_start != before:
                                raise ModelDownloadError(
                                    "服务器返回的断点位置与本地临时文件不一致。"
                                )
                            total = (
                                int(match.group(3))
                                if match.group(3) != "*"
                                else 0
                            )
                            mode = "ab"
                            received = before
                        else:
                            if before > 0:
                                raise ModelDownloadError(
                                    "服务器未接受断点续传请求，已保留本地临时文件。"
                                )
                            total = content_length
                            received = 0
                            mode = "wb"
                        if total > MAX_DOWNLOAD_BYTES:
                            raise ModelDownloadError("模型文件超过 64 GB 下载上限。")
                        self._update(
                            job_id,
                            {
                                "total_bytes": total,
                                "status": "downloading",
                                "error": "",
                                "bytes_received": received,
                                "progress": (
                                    received / total * 100.0 if total else 0.0
                                ),
                            },
                        )
                        last_update = time.monotonic()
                        with part_path.open(mode) as handle:
                            while True:
                                with self.lock:
                                    current = self.downloads.get(job_id) or {}
                                    canceled = bool(current.get("cancel_requested"))
                                if canceled or self.stop_event.is_set():
                                    raise InterruptedError("下载已取消。")
                                chunk = response.read(CHUNK_BYTES)
                                if not chunk:
                                    break
                                handle.write(chunk)
                                received += len(chunk)
                                session_bytes += len(chunk)
                                if received > MAX_DOWNLOAD_BYTES:
                                    raise ModelDownloadError(
                                        "模型文件超过 64 GB 下载上限。"
                                    )
                                now = time.monotonic()
                                if now - last_update >= 0.4:
                                    elapsed = max(0.001, now - session_started)
                                    speed = session_bytes / elapsed
                                    remaining = (
                                        max(0, total - received) if total else 0
                                    )
                                    progress = (
                                        received / total * 100.0 if total else 0.0
                                    )
                                    self._update(
                                        job_id,
                                        {
                                            "bytes_received": received,
                                            "progress": progress,
                                            "speed_bps": int(speed),
                                            "eta_s": (
                                                int(remaining / speed)
                                                if speed > 0
                                                else 0
                                            ),
                                        },
                                    )
                                    last_update = now
                            handle.flush()
                            os.fsync(handle.fileno())
                        if total and received != total:
                            raise ModelDownloadError(
                                f"下载不完整：收到 {received} / {total} 字节。"
                            )
                        with self.lock:
                            expected = int((self.downloads.get(job_id) or {}).get("expected_bytes") or 0)
                        if expected and received != expected:
                            raise ModelDownloadError(
                                f"文件大小与上游不符：收到 {received} / 应为 {expected} 字节。"
                            )
                        completed = True
                        break
                except urllib.error.HTTPError as error:
                    if error.code == 416 and before > 0:
                        total = before
                        received = before
                        completed = True
                        break
                    last_error = error
                except InterruptedError:
                    raise
                except (
                    OSError,
                    urllib.error.URLError,
                    ModelDownloadError,
                ) as error:
                    last_error = error
                current = part_path.stat().st_size if part_path.is_file() else 0
                if current > before:
                    stalled_attempts = 0
                else:
                    stalled_attempts += 1
                if stalled_attempts >= 6 or attempt >= max_attempts - 1:
                    raise last_error or ModelDownloadError("模型下载失败。")
                time.sleep(min(15, 2 + stalled_attempts * 2))
            if not completed:
                raise last_error or ModelDownloadError("模型下载失败。")
            with self.lock:
                expected = int((self.downloads.get(job_id) or {}).get("expected_bytes") or 0)
            if expected and received != expected:
                discard_part = True
                raise ModelDownloadError(
                    f"文件大小与上游不符：收到 {received} / 应为 {expected} 字节。"
                )
            self._update(
                job_id,
                {
                    "status": "verifying",
                    "bytes_received": received,
                    "progress": 100.0,
                },
            )
            self._persist()
            expected_sha256 = str(job.get("sha256") or "").strip().lower()
            if expected_sha256:
                actual_sha256 = _file_sha256(part_path)
                if actual_sha256 != expected_sha256:
                    discard_part = True
                    raise ModelDownloadError(
                        "文件 SHA-256 校验失败：内容与模型清单不一致。"
                    )
            if target_path.suffix.lower() == ".safetensors":
                inspected = read_safetensors_header(part_path)
                if not inspected.get("valid"):
                    discard_part = True
                    raise ModelDownloadError(
                        f"文件校验失败：{inspected.get('reason') or '不是有效的 safetensors 文件。'}"
                    )
            elif received <= 0:
                discard_part = True
                raise ModelDownloadError("文件校验失败：下载内容为空。")
            os.replace(part_path, target_path)
            self._update(
                job_id,
                {
                    "status": "completed",
                    "progress": 100.0,
                    "finished_at": _utc_now(),
                    "bytes_received": received,
                    "total_bytes": total or received,
                    "speed_bps": 0,
                    "eta_s": 0,
                    "error": "",
                },
            )
        except InterruptedError:
            try:
                part_path.unlink(missing_ok=True)
            except OSError:
                pass
            self._update(
                job_id,
                {
                    "status": "canceled",
                    "error": "下载已取消。",
                    "finished_at": _utc_now(),
                    "speed_bps": 0,
                    "eta_s": 0,
                },
            )
        except (OSError, urllib.error.URLError, ModelDownloadError) as error:
            if discard_part:
                try:
                    part_path.unlink(missing_ok=True)
                    detail = "损坏的临时文件已清除，请重新下载。"
                except OSError as cleanup_error:
                    detail = f"损坏的临时文件删除失败，请手动删除 {part_path} 后重新下载：{cleanup_error}"
            else:
                try:
                    kept = part_path.stat().st_size if part_path.is_file() else 0
                except OSError:
                    kept = 0
                detail = f"{error}（已保留 {kept} 字节，再次下载会断点续传）" if kept else str(error)
            self._update(
                job_id,
                {
                    "status": "failed",
                    "error": f"{error}；{detail}" if discard_part else detail,
                    "finished_at": _utc_now(),
                    "speed_bps": 0,
                    "eta_s": 0,
                },
            )
        finally:
            with self.lock:
                if job_id in self.downloads:
                    self.downloads[job_id]["cancel_requested"] = False
            self._persist()

    def _worker_loop(self) -> None:
        while not self.stop_event.is_set():
            try:
                job_id = self.queue.get(timeout=0.5)
            except queue.Empty:
                continue
            if job_id is None:
                break
            try:
                self._run(job_id)
            except Exception as error:
                self._update(
                    job_id,
                    {
                        "status": "failed",
                        "error": f"下载任务异常：{error}",
                        "finished_at": _utc_now(),
                        "speed_bps": 0,
                        "eta_s": 0,
                    },
                )
                self._persist()
            finally:
                self.queue.task_done()

    def shutdown(self) -> None:
        self.stop_event.set()
        with self.lock:
            for job in self.downloads.values():
                if job.get("status") in {"downloading", "verifying"}:
                    job["cancel_requested"] = True
        self.queue.put(None)
        self.worker.join(timeout=5)
