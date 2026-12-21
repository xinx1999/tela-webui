"""Settings persistence and path browsing."""
from __future__ import annotations

import base64
import ctypes
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

from .core import (
    APP_ROOT,
    ApiError,
    BUDGET_RE,
    DATA_DIR,
    DEFAULT_AI_BASE_URL,
    DEFAULT_AI_MODEL,
    SETTINGS_FILE,
    read_json,
    shutil_which,
    write_json_atomic,
)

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


def _keyring_get() -> str:
    try:
        import keyring

        return str(keyring.get_password(_KEYRING_SERVICE, _KEYRING_USER) or "")
    except Exception:
        return ""


def _keyring_set(value: str) -> bool:
    try:
        import keyring

        if value:
            keyring.set_password(_KEYRING_SERVICE, _KEYRING_USER, value)
        else:
            try:
                keyring.delete_password(_KEYRING_SERVICE, _KEYRING_USER)
            except Exception:
                pass
        return True
    except Exception:
        return False


def _protect_secret(value: str) -> tuple[str, str]:
    """Return (storage, token) where storage is dpapi/keyring/plaintext."""
    if not value:
        return "", ""
    if _dpapi_available():
        try:
            return "dpapi", _dpapi_protect(value)
        except Exception:
            pass
    if _keyring_available() and _keyring_set(value):
        return "keyring", ""
    return "plaintext", value


def _unprotect_secret(storage: str, token: str) -> str:
    if storage == "dpapi" and token:
        try:
            return _dpapi_unprotect(token)
        except Exception:
            return ""
    if storage == "keyring":
        return _keyring_get()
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
        # 旧配置里的空字符串代表 auto，会重新踩到解码阶段 headroom 归零的问题；
        # 迁移到按物理内存计算出的默认档位。用户显式填 "auto" 时保持不动。
        if not self.values.get("ram_budget"):
            self.values["ram_budget"] = self._default_ram_budget()

    def _persist_locked(self) -> None:
        """Write settings, protecting the AI API key at rest when possible."""
        payload = dict(self.values)
        key = str(payload.pop("ai_api_key", "") or "")
        storage, token = _protect_secret(key)
        payload.pop("ai_api_key_enc", None)
        payload.pop("ai_api_key_storage", None)
        if storage == "dpapi":
            payload["ai_api_key_enc"] = token
            payload["ai_api_key_storage"] = "dpapi"
        elif storage == "keyring":
            payload["ai_api_key_storage"] = "keyring"
        elif storage == "plaintext":
            payload["ai_api_key"] = token
        write_json_atomic(SETTINGS_FILE, payload)
        if os.name != "nt" and storage == "plaintext":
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

    @staticmethod
    def _default_ram_budget() -> str:
        """给 Tela 的内存预算留出系统余量。

        ``--ram-budget`` 是 Tela 允许使用的 host RAM 上限，不是"越大越好"：
        Tela 会按这个上限的 12.5% 预留 headroom，上限设成物理内存满值时，
        解码前进程 RSS 很容易顶满预算，可用余量反而小于预留量而失败。
        桌面系统要留出 OS/浏览器余量；16 GiB 机器默认给 8gb 更稳，低内存机器再配合 spill-dir。
        """
        total_gb = 0.0
        try:
            if os.name == "nt":
                import ctypes

                class _MemoryStatus(ctypes.Structure):
                    _fields_ = [
                        ("dwLength", ctypes.c_ulong),
                        ("dwMemoryLoad", ctypes.c_ulong),
                        ("ullTotalPhys", ctypes.c_ulonglong),
                        ("ullAvailPhys", ctypes.c_ulonglong),
                        ("ullTotalPageFile", ctypes.c_ulonglong),
                        ("ullAvailPageFile", ctypes.c_ulonglong),
                        ("ullTotalVirtual", ctypes.c_ulonglong),
                        ("ullAvailVirtual", ctypes.c_ulonglong),
                        ("ullAvailExtendedVirtual", ctypes.c_ulonglong),
                    ]

                status = _MemoryStatus()
                status.dwLength = ctypes.sizeof(_MemoryStatus)
                ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(status))
                total_gb = status.ullTotalPhys / (1024 ** 3)
            else:
                pages = os.sysconf("SC_PHYS_PAGES")
                page_size = os.sysconf("SC_PAGE_SIZE")
                total_gb = float(pages * page_size) / (1024 ** 3)
        except (AttributeError, OSError, TypeError, ValueError):
            return ""
        # (物理内存上限, 给 Tela 的预算)。预算明显低于物理内存，留出 OS 余量。
        # 16 GiB 桌面机默认 8gb，给系统/浏览器留足空间，避免 decode 阶段 headroom 归零。
        for limit_gb, budget_gb in (
            (4.5, 3),
            (8.5, 6),
            (16.5, 8),
            (24.5, 16),
            (34.0, 24),
            (68.0, 48),
        ):
            if total_gb <= limit_gb:
                return f"{budget_gb}gb"
        return "64gb"

    def _defaults(self) -> dict[str, Any]:
        models_dir = os.environ.get("TELA_MODELS")
        if not models_dir:
            models_dir = str(Path.home() / ".tela" / "models")
        return {
            "tela_path": self._default_tela(),
            "models_dir": os.path.abspath(os.path.expanduser(models_dir)),
            "output_dir": str(DATA_DIR / "outputs"),
            "offline": os.environ.get("TELA_OFFLINE", "") == "1",
            "device": os.environ.get("TELA_DEVICE", "0"),
            "vram_budget": os.environ.get("TELA_VRAM_BUDGET", ""),
            "ram_budget": os.environ.get("TELA_RAM_BUDGET") or self._default_ram_budget(),
            "spill_dir": "",
            "ai_base_url": os.environ.get("TELA_AI_BASE_URL", DEFAULT_AI_BASE_URL),
            "ai_api_key": os.environ.get("TELA_AI_API_KEY", ""),
            "ai_model": os.environ.get("TELA_AI_MODEL", DEFAULT_AI_MODEL),
            "ai_auto_unload": os.environ.get("TELA_AI_AUTO_UNLOAD", "") == "1",
            "auto_shutdown": os.environ.get("TELA_AUTO_SHUTDOWN", ""),
            "shutdown_delay_s": "60",
            "desktop_notify": True,
            "notify_sound": True,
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
