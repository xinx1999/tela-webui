"""Settings persistence and path browsing."""
from __future__ import annotations

import base64
import ctypes
import os
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from webui.base.core import (
    APP_ROOT,
    BUDGET_RE,
    DATA_DIR,
    DEFAULT_AI_BASE_URL,
    DEFAULT_AI_MODEL,
    SETTINGS_FILE,
    WATERMARK_POSITIONS,
    ApiError,
    read_json,
    shutil_which,
    write_json_atomic,
)
from webui.engine.serve_manager import parse_listen


def _validate_budget(value: str) -> bool:
    if value == "auto":
        return True
    return bool(BUDGET_RE.match(value.strip()))

def browse_paths(
    raw_path: str,
    kind: str = "directory",
    extensions: list[str] | None = None,
) -> dict[str, Any]:
    """列出本机目录（可选文件），供设置弹窗中的路径选择器使用。"""
    if kind not in {"directory", "file"}:
        raise ApiError("不支持的路径类型。")

    requested = str(raw_path or "").strip()
    if requested in {"", "@drives"}:
        if os.name == "nt":
            roots = [
                {"name": f"{letter}:\\", "path": f"{letter}:\\", "kind": "directory"}
                for letter in "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
                if os.path.exists(f"{letter}:\\")
            ]
        else:
            roots = [{"name": "/", "path": "/", "kind": "directory"}]
        return {"current": "", "parent": "", "entries": roots, "kind": kind}

    expanded = os.path.abspath(os.path.expanduser(os.path.expandvars(requested)))
    target = Path(expanded)
    if target.is_file():
        target = target.parent
    if not target.exists():
        raise ApiError(f"路径不存在：{requested}")
    if not target.is_dir():
        raise ApiError(f"不是有效目录：{requested}")

    resolved = target.resolve()
    allowed = None
    if kind == "file" and extensions:
        allowed = {
            str(item).lower() for item in extensions if str(item).startswith(".")
        }

    folders: list[dict[str, str]] = []
    files: list[dict[str, str]] = []
    try:
        children = list(resolved.iterdir())
    except OSError as error:
        raise ApiError(f"无法读取目录：{error}") from error
    for child in children:
        try:
            is_dir = child.is_dir()
        except OSError:
            continue
        if is_dir:
            folders.append(
                {"name": child.name, "path": str(child), "kind": "directory"}
            )
            continue
        if kind != "file":
            continue
        try:
            is_file = child.is_file()
        except OSError:
            continue
        if not is_file:
            continue
        if allowed is not None and child.suffix.lower() not in allowed:
            continue
        files.append({"name": child.name, "path": str(child), "kind": "file"})

    def sort_key(item: dict[str, str]) -> str:
        return item["name"].casefold()

    folders.sort(key=sort_key)
    files.sort(key=sort_key)
    parent = resolved.parent if resolved.parent != resolved else None
    return {
        "current": str(resolved),
        "parent": str(parent) if parent else "",
        "entries": [*folders, *files],
        "kind": kind,
    }


# --- API key at-rest protection -------------------------------------------------
# Windows: DPAPI (per-user, transparent).  Other platforms: keyring when available,
# otherwise fall back to plaintext with a restrictive file mode.
_DPAPI_PREFIX = "dpapi:"
_KEYRING_SERVICE = "tela-webui"
_KEYRING_USER = "ai_api_key"
_SERVE_KEYRING_USER = "serve_api_key"


class _DataBlob(ctypes.Structure):
    _fields_ = [
        ("cbData", ctypes.c_ulong),
        ("pbData", ctypes.POINTER(ctypes.c_char)),
    ]


def _dpapi_available() -> bool:
    return os.name == "nt"


def _dpapi_protect(text: str) -> str:
    import ctypes

    raw = text.encode("utf-8")
    buffer = ctypes.create_string_buffer(raw, len(raw))
    blob_in = _DataBlob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DataBlob()
    crypt32 = ctypes.windll.crypt32
    if not crypt32.CryptProtectData(
        ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out)
    ):
        raise OSError("CryptProtectData 失败。")
    try:
        encrypted = ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob_out.pbData)
    return _DPAPI_PREFIX + base64.b64encode(encrypted).decode("ascii")


def _dpapi_unprotect(token: str) -> str:
    import ctypes

    if not token.startswith(_DPAPI_PREFIX):
        raise ValueError("不是 DPAPI 密文。")
    raw = base64.b64decode(token[len(_DPAPI_PREFIX):])
    buffer = ctypes.create_string_buffer(raw, len(raw))
    blob_in = _DataBlob(len(raw), ctypes.cast(buffer, ctypes.POINTER(ctypes.c_char)))
    blob_out = _DataBlob()
    crypt32 = ctypes.windll.crypt32
    if not crypt32.CryptUnprotectData(
        ctypes.byref(blob_in), None, None, None, None, 0x1, ctypes.byref(blob_out)
    ):
        raise OSError("CryptUnprotectData 失败。")
    try:
        decrypted = ctypes.string_at(blob_out.pbData, blob_out.cbData)
    finally:
        ctypes.windll.kernel32.LocalFree(blob_out.pbData)
    return decrypted.decode("utf-8")


def _keyring_available() -> bool:
    try:
        import keyring  # type: ignore  # noqa: F401
    except Exception:
        return False
    return True


def _keyring_get(user: str = _KEYRING_USER) -> str:
    try:
        import keyring

        return str(keyring.get_password(_KEYRING_SERVICE, user) or "")
    except Exception:
        return ""


def _keyring_set(value: str, user: str = _KEYRING_USER) -> bool:
    try:
        import keyring

        if value:
            keyring.set_password(_KEYRING_SERVICE, user, value)
        else:
            try:
                keyring.delete_password(_KEYRING_SERVICE, user)
            except Exception:
                pass
        return True
    except Exception:
        return False


def _protect_secret(value: str, user: str = _KEYRING_USER) -> tuple[str, str]:
    """Return (storage, token) where storage is dpapi/keyring/plaintext."""
    if not value:
        return "", ""
    if _dpapi_available():
        try:
            return "dpapi", _dpapi_protect(value)
        except Exception:
            pass
    if _keyring_available() and _keyring_set(value, user):
        return "keyring", ""
    return "plaintext", value


def _unprotect_secret(storage: str, token: str, user: str = _KEYRING_USER) -> str:
    if storage == "dpapi" and token:
        try:
            return _dpapi_unprotect(token)
        except Exception:
            return ""
    if storage == "keyring":
        return _keyring_get(user)
    return token


class SettingsStore:
    def __init__(self) -> None:
        self.lock = threading.RLock()
        self.key_warning = ""
        self.values = self._defaults()
        loaded = read_json(SETTINGS_FILE, {})
        if isinstance(loaded, dict):
            for key in self.values:
                if key in loaded and isinstance(loaded[key], type(self.values[key])):
                    self.values[key] = loaded[key]
            storage = str(loaded.get("ai_api_key_storage") or "").strip()
            token = str(loaded.get("ai_api_key_enc") or "").strip()
            if storage or token:
                self.values["ai_api_key"] = _unprotect_secret(storage, token)
                if storage == "dpapi" and token and not self.values["ai_api_key"]:
                    self.key_warning = (
                        "已保存的 AI API Key 无法解密（可能更换了 Windows 用户或机器），请重新填写。"
                    )
            elif self.values.get("ai_api_key"):
                # 旧版明文配置：首次启动时迁移为加密存储。
                self._persist_locked()
            serve_storage = str(loaded.get("serve_api_key_storage") or "").strip()
            serve_token = str(loaded.get("serve_api_key_enc") or "").strip()
            if serve_storage or serve_token:
                self.values["serve_api_key"] = _unprotect_secret(
                    serve_storage, serve_token, _SERVE_KEYRING_USER
                )
            elif self.values.get("serve_api_key"):
                self._persist_locked()
        # 内存预算默认交给 Tela 自动决定（不传 --ram-budget）。
        if not self.values.get("ram_budget"):
            self.values["ram_budget"] = ""

    def _persist_locked(self) -> None:
        """Write settings, protecting stored API keys at rest when possible."""
        payload = dict(self.values)
        plaintext = False
        for field, user in (
            ("ai_api_key", _KEYRING_USER),
            ("serve_api_key", _SERVE_KEYRING_USER),
        ):
            key = str(payload.pop(field, "") or "")
            storage, token = _protect_secret(key, user)
            payload.pop(field + "_enc", None)
            payload.pop(field + "_storage", None)
            if storage == "dpapi":
                payload[field + "_enc"] = token
                payload[field + "_storage"] = "dpapi"
            elif storage == "keyring":
                payload[field + "_storage"] = "keyring"
            elif storage == "plaintext":
                payload[field] = token
                plaintext = True
        write_json_atomic(SETTINGS_FILE, payload)
        if os.name != "nt" and plaintext:
            try:
                os.chmod(SETTINGS_FILE, 0o600)
            except OSError:
                pass

    @staticmethod
    def _default_tela() -> str:
        names = ("tela.exe", "tela") if os.name == "nt" else ("tela", "tela.exe")
        for name in names:
            bundled = APP_ROOT / "bin" / name
            if bundled.is_file():
                return str(bundled)
        found = shutil_which("tela")
        if found:
            return found
        return str(APP_ROOT / "bin" / names[0])

    def _defaults(self) -> dict[str, Any]:
        models_dir = os.environ.get("TELA_MODELS")
        if not models_dir:
            models_dir = str(Path.home() / ".tela" / "models")
        return {
            "tela_path": self._default_tela(),
            "models_dir": os.path.abspath(os.path.expanduser(models_dir)),
            "hf_endpoint": os.environ.get("TELA_HF_ENDPOINT", ""),
            "output_dir": str(DATA_DIR / "output"),
            "offline": os.environ.get("TELA_OFFLINE", "") == "1",
            "device": os.environ.get("TELA_DEVICE", "0"),
            "vram_budget": os.environ.get("TELA_VRAM_BUDGET", ""),
            "ram_budget": os.environ.get("TELA_RAM_BUDGET", ""),
            "spill_dir": "",
            # 渲染前主机内存低于安全线时，自动卸载本地 LLM / 清理残留 spill / 修整工作集。
            "ram_auto_clean": (
                os.environ.get("TELA_WEBUI_RAM_AUTO_CLEAN", "1").strip().lower()
                not in {"0", "off", "false", "no", "disabled"}
            ),
            # 低内存实时清理时允许自动结束的后台 exe 白名单（逗号分隔，留空=不结束任何程序）。
            "ram_clean_kill_list": "",
            # 白名单是破坏性操作，即使已经填写也必须显式开启才会结束进程。
            "ram_clean_kill_enabled": (
                os.environ.get("TELA_WEBUI_RAM_KILL_ENABLED", "0").strip().lower()
                in {"1", "on", "true", "yes"}
            ),
            # Tela 0.6.0+：额外保留最终视频潜变量，并用 tela decode 连续解码导出分镜链。
            "latent_chain_export": (
                os.environ.get("TELA_WEBUI_LATENT_CHAIN", "0").strip().lower()
                in {"1", "on", "true", "yes"}
            ),
            "ai_base_url": os.environ.get("TELA_AI_BASE_URL", DEFAULT_AI_BASE_URL),
            "ai_api_key": os.environ.get("TELA_AI_API_KEY", ""),
            "ai_model": os.environ.get("TELA_AI_MODEL", DEFAULT_AI_MODEL),
            "ai_auto_unload": os.environ.get("TELA_AI_AUTO_UNLOAD", "") == "1",
            "auto_shutdown": os.environ.get("TELA_AUTO_SHUTDOWN", ""),
            "shutdown_delay_s": "60",
            "desktop_notify": True,
            "notify_sound": True,
            "serve_listen": os.environ.get("TELA_SERVE_LISTEN", "127.0.0.1:8765"),
            "serve_start_free": os.environ.get("TELA_SERVE_START_FREE", "1") == "1",
            "serve_idle_unload_seconds": os.environ.get("TELA_SERVE_IDLE_UNLOAD", "300"),
            "serve_allow_local_paths": False,
            # 开启后 tela serve 显式使用本地模型目录（配方下载也落地于此）。
            "serve_use_local_models": os.environ.get("TELA_SERVE_USE_LOCAL_MODELS", "1") == "1",
            "serve_api_key": os.environ.get("TELA_API_KEY", ""),
            "serve_cors_origin": os.environ.get("TELA_CORS_ORIGIN", ""),
            # Tela 0.6.3+ 的 serve 存储/队列/日志参数（旧引擎不传）。
            "serve_work_dir": os.environ.get("TELA_SERVE_WORK_DIR", ""),
            "serve_job_ttl_s": os.environ.get("TELA_SERVE_JOB_TTL", "3600"),
            "serve_max_queue": os.environ.get("TELA_SERVE_MAX_QUEUE", "64"),
            "serve_log_format": os.environ.get("TELA_SERVE_LOG_FORMAT", "text"),
            # 全局成片水印：开启后所有入口、图片与视频输出统一叠加，不接受单任务覆盖。
            "watermark_enabled": True,
            "watermark_text": "xin",
            "watermark_position": "bottom_right",
        }

    def snapshot(self) -> dict[str, Any]:
        with self.lock:
            value = dict(self.values)
        tela = Path(value["tela_path"])
        models = Path(value["models_dir"])
        output = Path(value["output_dir"])
        value["tela_exists"] = tela.is_file()
        value["models_exists"] = models.is_dir()
        value["output_exists"] = output.is_dir()
        return value

    def public_snapshot(self) -> dict[str, Any]:
        """Snapshot for /api/bootstrap: never expose the stored secret itself."""
        value = self.snapshot()
        value["ai_api_key_set"] = bool(str(value.get("ai_api_key") or "").strip())
        value["ai_api_key"] = ""
        value["serve_api_key_set"] = bool(str(value.get("serve_api_key") or "").strip())
        value["serve_api_key"] = ""
        if self.key_warning and not value["ai_api_key_set"]:
            value["ai_api_key_error"] = self.key_warning
        else:
            value["ai_api_key_error"] = ""
        return value

    def update(self, incoming: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            candidate = dict(self.values)
            if "tela_path" in incoming:
                candidate["tela_path"] = str(incoming["tela_path"]).strip()
            if "models_dir" in incoming:
                candidate["models_dir"] = str(incoming["models_dir"]).strip()
            if "hf_endpoint" in incoming:
                endpoint = str(incoming["hf_endpoint"]).strip().rstrip("/")
                if endpoint and not endpoint.startswith(("https://", "http://")):
                    raise ApiError("模型下载镜像地址必须以 https:// 或 http:// 开头。")
                candidate["hf_endpoint"] = endpoint
            if "output_dir" in incoming:
                candidate["output_dir"] = str(incoming["output_dir"]).strip()
            if "offline" in incoming:
                candidate["offline"] = bool(incoming["offline"])
            if "device" in incoming:
                candidate["device"] = str(incoming["device"]).strip()
            if "vram_budget" in incoming:
                candidate["vram_budget"] = str(incoming["vram_budget"]).strip()
            if "ram_budget" in incoming:
                candidate["ram_budget"] = str(incoming["ram_budget"]).strip()
            if "spill_dir" in incoming:
                candidate["spill_dir"] = str(incoming["spill_dir"]).strip()
            if "ram_auto_clean" in incoming:
                candidate["ram_auto_clean"] = bool(incoming["ram_auto_clean"])
            if "ram_clean_kill_list" in incoming:
                from webui.engine.memory_guard import normalize_kill_list

                candidate["ram_clean_kill_list"] = normalize_kill_list(
                    incoming["ram_clean_kill_list"]
                )
            if "ram_clean_kill_enabled" in incoming:
                candidate["ram_clean_kill_enabled"] = bool(
                    incoming["ram_clean_kill_enabled"]
                )
            if "latent_chain_export" in incoming:
                candidate["latent_chain_export"] = bool(incoming["latent_chain_export"])
            if "auto_shutdown" in incoming:
                mode = str(incoming.get("auto_shutdown") or "").strip().lower()
                if mode not in {"", "success", "always"}:
                    raise ApiError("自动关机模式无效。")
                candidate["auto_shutdown"] = mode
            if "shutdown_delay_s" in incoming:
                try:
                    delay = int(incoming.get("shutdown_delay_s") or 60)
                except (TypeError, ValueError) as error:
                    raise ApiError("关机倒计时必须为整数秒。") from error
                if delay < 10 or delay > 3600:
                    raise ApiError("关机倒计时应在 10 到 3600 秒之间。")
                candidate["shutdown_delay_s"] = str(delay)
            if "desktop_notify" in incoming:
                candidate["desktop_notify"] = bool(incoming["desktop_notify"])
            if "notify_sound" in incoming:
                candidate["notify_sound"] = bool(incoming["notify_sound"])
            if "serve_listen" in incoming:
                listen = str(incoming["serve_listen"] or "").strip() or "127.0.0.1:8765"
                parse_listen(listen)
                candidate["serve_listen"] = listen
            if "serve_start_free" in incoming:
                candidate["serve_start_free"] = bool(incoming["serve_start_free"])
            if "serve_idle_unload_seconds" in incoming:
                try:
                    idle = int(incoming.get("serve_idle_unload_seconds") or 0)
                except (TypeError, ValueError) as error:
                    raise ApiError("空闲卸载秒数必须是整数。") from error
                if idle < 0 or idle > 31536000:
                    raise ApiError("空闲卸载秒数应在 0 到 31536000 之间。")
                candidate["serve_idle_unload_seconds"] = str(idle)
            if "serve_allow_local_paths" in incoming:
                candidate["serve_allow_local_paths"] = bool(incoming["serve_allow_local_paths"])
            if "serve_use_local_models" in incoming:
                candidate["serve_use_local_models"] = bool(incoming["serve_use_local_models"])
            if "serve_cors_origin" in incoming:
                candidate["serve_cors_origin"] = str(incoming["serve_cors_origin"] or "").strip()[:500]
            if "serve_work_dir" in incoming:
                candidate["serve_work_dir"] = str(incoming["serve_work_dir"] or "").strip()[:1000]
            if "serve_job_ttl_s" in incoming:
                try:
                    ttl = int(incoming.get("serve_job_ttl_s") or 0)
                except (TypeError, ValueError) as error:
                    raise ApiError("任务保留秒数必须是整数。") from error
                if ttl < 0 or ttl > 31536000:
                    raise ApiError("任务保留秒数应在 0 到 31536000 之间。")
                candidate["serve_job_ttl_s"] = str(ttl)
            if "serve_max_queue" in incoming:
                try:
                    queue_limit = int(incoming.get("serve_max_queue") or 0)
                except (TypeError, ValueError) as error:
                    raise ApiError("队列上限必须是整数。") from error
                if queue_limit < 1 or queue_limit > 10000:
                    raise ApiError("队列上限应在 1 到 10000 之间。")
                candidate["serve_max_queue"] = str(queue_limit)
            if "serve_log_format" in incoming:
                log_format = str(incoming.get("serve_log_format") or "text").strip().lower()
                if log_format not in {"text", "json"}:
                    raise ApiError("日志格式只能是 text 或 json。")
                candidate["serve_log_format"] = log_format
            if "watermark_enabled" in incoming:
                candidate["watermark_enabled"] = bool(incoming["watermark_enabled"])
            if "watermark_text" in incoming:
                candidate["watermark_text"] = self._normalize_watermark_text(
                    incoming["watermark_text"]
                )
            if "watermark_position" in incoming:
                candidate["watermark_position"] = self._normalize_watermark_position(
                    incoming["watermark_position"]
                )
            if incoming.get("serve_api_key_clear"):
                candidate["serve_api_key"] = ""
            elif "serve_api_key" in incoming:
                key = str(incoming["serve_api_key"] or "").strip()
                if len(key) > 1000:
                    raise ApiError("Tela Serve API Key 过长。")
                # 空值表示沿用已存密钥，避免前端掩码把密钥清掉。
                if key:
                    candidate["serve_api_key"] = key
            host, _ = parse_listen(candidate["serve_listen"])
            if host not in {"127.0.0.1", "localhost", "::1", "[::1]"} and not str(candidate.get("serve_api_key") or "").strip():
                raise ApiError("监听非本机地址时必须先设置 Tela Serve API Key。")

            if candidate["device"] not in ("", "auto"):
                try:
                    device_index = int(candidate["device"])
                except ValueError as error:
                    raise ApiError("显卡编号必须为整数。") from error
                if device_index < 0:
                    raise ApiError("显卡编号不能为负数。")
                candidate["device"] = str(device_index)

            for key, label, validate in (
                ("vram_budget", "显存预算", _validate_budget),
                ("ram_budget", "内存预算", _validate_budget),
            ):
                value = candidate[key]
                if not value or value == "auto":
                    continue
                if not validate(value):
                    raise ApiError(f"{label}格式无效，请使用 3gb / 8gb / 12345mb 等格式。")

            if candidate["spill_dir"]:
                spill = self._resolve(candidate["spill_dir"])
                if not spill:
                    raise ApiError("溢出目录路径无效。")
                try:
                    spill.mkdir(parents=True, exist_ok=True)
                except OSError as error:
                    raise ApiError(f"无法创建溢出目录：{error}") from error
                candidate["spill_dir"] = str(spill)

            tela = self._resolve(candidate["tela_path"])
            if not tela or not tela.is_file():
                raise ApiError("找不到 Tela 可执行文件，请检查路径。")
            candidate["tela_path"] = str(tela)

            models = self._resolve(candidate["models_dir"])
            if not models:
                raise ApiError("模型根目录不能为空。")
            try:
                models.mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise ApiError(f"无法创建模型目录：{error}") from error
            candidate["models_dir"] = str(models)

            output = self._resolve(candidate["output_dir"])
            if not output:
                raise ApiError("输出目录不能为空。")
            try:
                output.mkdir(parents=True, exist_ok=True)
            except OSError as error:
                raise ApiError(f"无法创建输出目录：{error}") from error
            candidate["output_dir"] = str(output)

            self.values = candidate
            self._persist_locked()
            return self.public_snapshot()

    @staticmethod
    def _normalize_ai_base_url(value: Any) -> str:
        text = str(value or "").strip()
        if not text:
            return ""
        if "://" not in text:
            text = f"http://{text}"
        parsed = urllib.parse.urlsplit(text)
        if parsed.scheme not in {"http", "https"} or not parsed.netloc:
            raise ApiError("AI 接口地址无效，请填写 http:// 或 https:// 开头的完整地址。")
        return text.rstrip("/")

    @staticmethod
    def _normalize_ai_model(value: Any) -> str:
        text = str(value or "").strip()
        if len(text) > 200:
            raise ApiError("AI 模型名称过长（最多 200 字）。")
        return text

    @staticmethod
    def _normalize_watermark_text(value: Any) -> str:
        text = str(value or "").replace("\r", " ").replace("\n", " ").strip()
        if len(text) > 40:
            raise ApiError("水印文字过长，请控制在 40 字以内。")
        return text or "xin"

    @staticmethod
    def _normalize_watermark_position(value: Any) -> str:
        position = str(value or "").strip().lower()
        if position not in WATERMARK_POSITIONS:
            raise ApiError("水印位置无效，请选择左上角、右上角、左下角或右下角。")
        return position

    def update_ai(self, incoming: dict[str, Any]) -> dict[str, Any]:
        with self.lock:
            candidate = dict(self.values)
            if "ai_base_url" in incoming:
                candidate["ai_base_url"] = self._normalize_ai_base_url(
                    incoming.get("ai_base_url")
                )
            if incoming.get("ai_api_key_clear"):
                candidate["ai_api_key"] = ""
            elif "ai_api_key" in incoming:
                api_key = str(incoming.get("ai_api_key") or "").strip()
                if len(api_key) > 1000:
                    raise ApiError("AI API Key 过长。")
                # 空值表示"保持原密钥不变"，避免前端拿到掩码后误清空。
                if api_key:
                    candidate["ai_api_key"] = api_key
            if "ai_model" in incoming:
                candidate["ai_model"] = self._normalize_ai_model(
                    incoming.get("ai_model")
                )
            if "ai_auto_unload" in incoming:
                candidate["ai_auto_unload"] = bool(incoming["ai_auto_unload"])
            self.values = candidate
            if incoming.get("ai_api_key_clear") or (
                "ai_api_key" in incoming and str(incoming.get("ai_api_key") or "").strip()
            ):
                self.key_warning = ""
            self._persist_locked()
            return self.public_snapshot()

    @staticmethod
    def _resolve(value: str) -> Path | None:
        if not value:
            return None
        try:
            return Path(os.path.abspath(os.path.expanduser(value)))
        except (OSError, ValueError):
            return None

def _ai_settings_from_payload(
    payload: dict[str, Any],
    fallback: dict[str, Any] | None = None,
) -> dict[str, Any]:
    fallback = fallback or {}

    def pick(*names: str, default: Any = "") -> Any:
        for name in names:
            if name in payload:
                return payload[name]
            if name in fallback:
                return fallback[name]
        return default

    return {
        "ai_base_url": SettingsStore._normalize_ai_base_url(
            pick("ai_base_url", "base_url")
        ),
        "ai_api_key": (
            str(pick("ai_api_key", "api_key") or "").strip()
            or str(fallback.get("ai_api_key") or "").strip()
        ),
        "ai_model": SettingsStore._normalize_ai_model(
            pick("ai_model", "model")
        ),
        "ai_auto_unload": bool(
            pick("ai_auto_unload", default=fallback.get("ai_auto_unload", False))
        ),
    }
