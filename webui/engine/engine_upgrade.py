"""Check and install official Tela engine releases from GitHub.

The updater downloads the signed release archive, verifies its SHA-256 against
the release's SHA256SUMS.txt, stages the extraction, and only then replaces the
installed runtime files.  Models are never touched.  The old executable is
backed up during installation and that backup is removed once the new version
has been verified.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

try:
    from webui.engine.tela_caps import probe_tela_capabilities
except ImportError:
    from webui.engine.tela_caps import probe_tela_capabilities

RELEASE_API = "https://api.github.com/repos/sfumato-ai/tela/releases/latest"
RELEASES_URL = "https://github.com/sfumato-ai/tela/releases"
ASSET_NAME = "tela-windows-x86_64.zip"
SUMS_NAME = "SHA256SUMS.txt"
CACHE_SECONDS = 300

# v0.5.26+ ships CUDA-suffixed Windows archives: cu134 is recommended for
# CUDA 13.0+ (R580+) drivers, cu128 for CUDA 12.8+ (R570+); the suffix-less
# archive is a backwards-compatible alias for cu128.
WINDOWS_ASSETS = {
    "cu134": "tela-windows-x86_64-cu134.zip",
    "cu128": "tela-windows-x86_64-cu128.zip",
    "default": "tela-windows-x86_64.zip",
}
CUDA13_DRIVER_VERSION = 13000

_lock = threading.RLock()
_state: dict[str, Any] = {
    "status": "idle",
    "percent": 0,
    "downloaded": 0,
    "total": 0,
    "message": "",
    "version": "",
    "error": "",
}
_check_cache: dict[str, Any] = {"at": 0.0, "value": None}


def _set(**values: Any) -> None:
    with _lock:
        _state.update(values)


def status() -> dict[str, Any]:
    with _lock:
        return dict(_state)


def _http_get(url: str, timeout: float = 20.0) -> bytes:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "tela-webui-upgrade",
            "Accept": "application/vnd.github+json",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.read()
    except Exception:
        # WorkBuddy's local proxy can reject Python's tunnel on Windows; the
        # system curl uses the same proxy but negotiates it successfully.
        result = subprocess.run(
            ["curl.exe", "-sSL", "--max-time", str(int(timeout)), url],
            capture_output=True,
            check=True,
        )
        return result.stdout


def select_windows_asset(assets: dict[str, Any], driver_version: int = 0) -> str:
    """Pick the best Windows archive for the installed CUDA driver version.

    ``driver_version`` is the raw CUDA driver version from ``tela doctor --json``
    (for example ``13000`` for CUDA 13.0). Drivers below CUDA 13 stay on cu128;
    the suffix-less archive is only used as a last-resort fallback.
    """
    try:
        version = int(driver_version or 0)
    except (TypeError, ValueError):
        version = 0
    order = (
        ("cu134", "cu128", "default")
        if version >= CUDA13_DRIVER_VERSION
        else ("cu128", "default")
    )
    for key in order:
        name = WINDOWS_ASSETS[key]
        if name in assets:
            return name
    raise RuntimeError("最新发布缺少 Windows 安装包。")


def _asset_sha256(name: str, release: dict[str, Any]) -> str:
    assets = release["assets"]
    # GitHub 已在 release asset 上提供 digest，优先使用，避免额外下载
    # SHA256SUMS.txt 时受本地代理影响。
    expected = str(assets.get(name, {}).get("digest") or "").strip().lower()
    if expected.startswith("sha256:"):
        expected = expected.split(":", 1)[1]
    if not re.fullmatch(r"[0-9a-f]{64}", expected or ""):
        sums_asset = assets.get(SUMS_NAME)
        if not sums_asset:
            raise RuntimeError("最新发布缺少校验文件。")
        sums_text = _http_get(str(sums_asset["url"])).decode("utf-8", errors="replace")
        for line in sums_text.splitlines():
            parts = line.split()
            if len(parts) >= 2 and parts[1].strip() == name:
                expected = parts[0].strip().lower()
                break
    if not re.fullmatch(r"[0-9a-f]{64}", expected or ""):
        raise RuntimeError("未找到 Windows 安装包的 SHA-256。")
    return expected


def _fetch_release(force: bool = False) -> dict[str, Any]:
    """Fetch the latest release metadata (all Windows assets), short-cached."""
    with _lock:
        cached = _check_cache["value"]
        if not force and cached and time.time() - float(_check_cache["at"]) < CACHE_SECONDS:
            return cached
    try:
        release = json.loads(_http_get(RELEASE_API).decode("utf-8"))
        tag = str(release.get("tag_name") or "").strip()
        if not tag:
            raise RuntimeError("最新发布缺少版本标签。")
        assets: dict[str, dict[str, Any]] = {}
        for item in release.get("assets", []):
            if not isinstance(item, dict):
                continue
            name = str(item.get("name") or "")
            if not name:
                continue
            assets[name] = {
                "url": str(item.get("browser_download_url") or ""),
                "size": int(item.get("size") or 0),
                "digest": str(item.get("digest") or "").strip().lower(),
            }
        value = {
            "ok": True,
            "tag": tag,
            "version": tag.lstrip("v"),
            "assets": assets,
            "release_url": str(release.get("html_url") or RELEASES_URL),
            "notes": str(release.get("body") or "")[:2000],
        }
    except Exception as error:
        value = {"ok": False, "error": str(error)}
    with _lock:
        _check_cache["at"] = time.time()
        _check_cache["value"] = value
    return value


def check_latest(force: bool = False, driver_version: int = 0) -> dict[str, Any]:
    """Return the newest Windows release and its checksum, using a short cache."""
    release = _fetch_release(force)
    if not release.get("ok"):
        return {
            "ok": False,
            "error": f"检查最新版本失败：{release.get('error') or '未知错误'}",
            "release_url": RELEASES_URL,
        }
    try:
        assets = release["assets"]
        asset_name = select_windows_asset(assets, driver_version)
        asset = assets[asset_name]
        expected = _asset_sha256(asset_name, release)
    except Exception as error:
        return {
            "ok": False,
            "error": f"检查最新版本失败：{error}",
            "release_url": RELEASES_URL,
        }
    return {
        "ok": True,
        "version": release["version"],
        "tag": release["tag"],
        "asset": asset_name,
        "url": asset["url"],
        "size": asset["size"],
        "sha256": expected,
        "release_url": release["release_url"],
        "notes": release["notes"],
    }


def compare(current: str, latest: str) -> bool:
    """True when latest is newer than current (both dotted numeric versions)."""
    def parse(value: str) -> tuple[int, ...]:
        parts = []
        for item in str(value or "").lstrip("v").split("."):
            try:
                parts.append(int(item))
            except ValueError:
                parts.append(0)
        return tuple(parts)

    left, right = parse(current), parse(latest)
    return right > left


def _sha256_file(path: Path) -> str:
    """Hash a file in chunks so large archives never load fully into RAM."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while True:
            chunk = handle.read(1024 * 1024)
            if not chunk:
                break
            digest.update(chunk)
    return digest.hexdigest()


def _report_download(downloaded: int, length: int) -> None:
    percent = min(99.0, downloaded / length * 100) if length else 0
    _set(
        status="downloading",
        percent=round(percent, 1),
        downloaded=downloaded,
        total=length or 0,
        message="正在下载官方引擎安装包…",
    )


def _download(url: str, destination: Path, total: int) -> None:
    request = urllib.request.Request(url, headers={"User-Agent": "tela-webui-upgrade"})
    try:
        with urllib.request.urlopen(request, timeout=90) as response, destination.open("wb") as handle:
            length = int(response.headers.get("Content-Length") or total or 0)
            downloaded = 0
            while True:
                chunk = response.read(256 * 1024)
                if not chunk:
                    break
                handle.write(chunk)
                downloaded += len(chunk)
                _report_download(downloaded, length)
    except Exception:
        process = subprocess.Popen(
            ["curl.exe", "-sSL", "--max-time", "900", "-o", str(destination), url],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
        )
        while process.poll() is None:
            downloaded = destination.stat().st_size if destination.exists() else 0
            _report_download(downloaded, total)
            time.sleep(0.4)
        if process.returncode:
            raise RuntimeError("curl 下载失败：" + (process.stderr.read().decode("utf-8", errors="replace")[:200] if process.stderr else ""))
    actual = _sha256_file(destination)
    _set(sha256=actual, downloaded=destination.stat().st_size)


def _unique_sibling(path: Path, suffix: str) -> Path:
    """Return a not-yet-existing sibling named ``<name><suffix>[.N]``."""
    candidate = path.with_name(path.name + suffix)
    counter = 1
    while candidate.exists():
        candidate = path.with_name(f"{path.name}{suffix}.{counter}")
        counter += 1
    return candidate


def _swap_in(
    source: Path,
    destination: Path,
    retired: list[tuple[Path, Path]],
    backup_suffix: str,
) -> None:
    """Put ``source`` at ``destination`` without writing into the old file.

    Windows refuses to overwrite a running executable (WinError 32/5) but
    allows renaming it.  The new file is copied to a sibling first, the old
    file is renamed aside, then the new file is renamed into place.  The old
    file is recorded in ``retired`` so it can be restored on failure or
    deleted after the new engine has been verified.
    """
    destination.parent.mkdir(parents=True, exist_ok=True)
    incoming = _unique_sibling(destination, ".new")
    shutil.copy2(source, incoming)
    previous: Path | None = None
    try:
        if destination.exists():
            previous = _unique_sibling(destination, backup_suffix)
            os.replace(destination, previous)
        os.replace(incoming, destination)
    except BaseException:
        if previous is not None and previous.exists():
            try:
                os.replace(previous, destination)
            except OSError:
                pass
        try:
            incoming.unlink()
        except OSError:
            pass
        raise
    if previous is not None:
        retired.append((previous, destination))


def _rollback(retired: list[tuple[Path, Path]]) -> None:
    """Best-effort restore of the files moved aside by ``_install``."""
    for previous, destination in reversed(retired):
        try:
            if destination.exists():
                destination.unlink()
            os.replace(previous, destination)
        except OSError:
            pass


def _install(archive: Path, install_dir: Path, tela_path: Path) -> list[tuple[Path, Path]]:
    staging = (archive.parent / "unpacked").resolve()
    staging.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(archive) as bundle:
        if bundle.testzip() is not None:
            raise RuntimeError("安装包中有损坏的文件。")
        for info in bundle.infolist():
            target = (staging / info.filename).resolve()
            if target != staging and staging not in target.parents:
                raise RuntimeError("安装包包含不安全的路径，已停止升级。")
        bundle.extractall(staging)
    new_exe = staging / "bin" / "tela.exe"
    if not new_exe.is_file():
        raise RuntimeError("安装包中缺少 bin/tela.exe。")

    retired: list[tuple[Path, Path]] = []
    try:
        # 旧 exe 可能正在运行（例如常驻的 tela serve）：不能原地覆盖，先改名备份。
        try:
            _swap_in(new_exe, tela_path, retired, ".bak")
        except OSError as error:
            raise RuntimeError(
                f"无法替换 {tela_path.name}：{error}。"
                "请关闭正在使用它的程序（如 tela serve 或其它终端里的 Tela）后重试。"
            ) from error
        for source in sorted(staging.rglob("*")):
            relative = source.relative_to(staging)
            if relative.parts and relative.parts[0].lower() == "models":
                continue
            destination = install_dir / relative
            if destination.absolute() == tela_path.absolute():
                continue
            if source.is_dir():
                destination.mkdir(parents=True, exist_ok=True)
            else:
                try:
                    _swap_in(source, destination, retired, ".old")
                except OSError as error:
                    raise RuntimeError(f"写入 {destination} 失败：{error}") from error
    except BaseException:
        _rollback(retired)
        raise
    return retired


def _remove_retired(retired: list[tuple[Path, Path]]) -> str:
    """Delete old files after a verified upgrade; keep locked ones for next cleanup."""
    blocked = False
    for previous, _destination in retired:
        try:
            previous.unlink()
        except FileNotFoundError:
            continue
        except OSError:
            blocked = True
    if blocked:
        return "旧版文件仍被占用，将在下次启动时自动清理"
    return "旧版已清理"


def cleanup_stale_backups(tela_path: str) -> list[str]:
    """Clean old engine copies left behind by an earlier upgrade.

    Backups are only deleted when the installed executable exists.  If it is
    missing (a crash between the two renames), the newest backup is restored.
    """
    raw = str(tela_path or "").strip()
    if not raw:
        return []
    executable = Path(raw)
    directory = executable.parent
    if not directory.is_dir():
        return []
    backup_re = re.compile(r"^" + re.escape(executable.name) + r"\.bak(?:\.(\d+))?$", re.IGNORECASE)
    incoming_re = re.compile(r"^" + re.escape(executable.name) + r"\.new(?:\.\d+)?$", re.IGNORECASE)
    backups: list[tuple[int, Path]] = []
    incoming: list[Path] = []
    try:
        for candidate in directory.iterdir():
            if not candidate.is_file():
                continue
            match = backup_re.match(candidate.name)
            if match:
                backups.append((int(match.group(1) or 0), candidate))
            elif incoming_re.match(candidate.name):
                incoming.append(candidate)
    except OSError:
        return []
    removed: list[str] = []
    if backups and not executable.is_file():
        backups.sort(key=lambda item: item[0], reverse=True)
        _number, newest = backups.pop(0)
        try:
            os.replace(newest, executable)
        except OSError:
            return removed
        removed.append(f"已恢复 {newest.name}")
    for _number, candidate in backups:
        try:
            candidate.unlink()
        except OSError:
            continue
        removed.append(candidate.name)
    for candidate in incoming:
        try:
            candidate.unlink()
        except OSError:
            continue
        removed.append(candidate.name)
    return removed


def start_upgrade(
    payload: dict[str, Any],
    tela_path: str,
    *,
    on_finish: Any = None,
) -> dict[str, Any]:
    """Start a background upgrade; refuses concurrent runs and unsafe URLs."""
    with _lock:
        if _state.get("status") in {"queued", "downloading", "verifying", "installing"}:
            raise RuntimeError("已有升级任务正在进行。")

    url = str(payload.get("url") or "")
    expected = str(payload.get("sha256") or "").strip().lower()
    if not url.startswith("https://github.com/sfumato-ai/tela/releases/download/"):
        raise RuntimeError("安装包地址不是官方发布地址，已拒绝升级。")
    if not re.fullmatch(r"[0-9a-f]{64}", expected or ""):
        raise RuntimeError("缺少有效的 SHA-256 校验值，已拒绝升级。")

    executable = Path(tela_path)
    install_dir = executable.parent.parent if executable.parent.name.lower() == "bin" else executable.parent
    if not executable.is_file():
        raise RuntimeError("找不到当前 tela.exe，无法升级。")

    _set(status="queued", percent=0, downloaded=0, total=0, message="准备升级…", error="")
    thread = threading.Thread(
        target=_run,
        args=(url, expected, int(payload.get("size") or 0), install_dir, executable, on_finish),
        name="tela-upgrade",
        daemon=True,
    )
    thread.start()
    return status()


def _run(
    url: str,
    expected: str,
    size: int,
    install_dir: Path,
    executable: Path,
    on_finish: Any = None,
) -> None:
    temporary = Path(tempfile.mkdtemp(prefix="tela-webui-upgrade-"))
    try:
        archive = temporary / ASSET_NAME
        _download(url, archive, size)
        _set(status="verifying", message="正在校验安装包…")
        actual = _sha256_file(archive)
        if actual != expected:
            raise RuntimeError(f"SHA-256 校验失败：{actual[:16]}… 与官方值不一致。")
        _set(status="installing", percent=100, message="正在写入引擎文件…")
        cleanup_stale_backups(str(executable))
        retired = _install(archive, install_dir, executable)
        try:
            capabilities = probe_tela_capabilities(str(executable), timeout=15)
            if capabilities.get("error"):
                raise RuntimeError(f"新版本引擎校验失败：{capabilities['error']}")
            version = str(capabilities.get("version") or "").lstrip("v")
        except BaseException:
            _rollback(retired)
            raise
        cleanup_detail = _remove_retired(retired)
        _set(
            status="done",
            percent=100,
            message=f"已升级到 v{version or '未知版本'}，{cleanup_detail}。",
            version=version,
            error="",
        )
    except Exception as error:
        _set(status="error", message="升级失败。", error=str(error))
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
        if on_finish is not None:
            try:
                on_finish(status())
            except Exception:
                pass
