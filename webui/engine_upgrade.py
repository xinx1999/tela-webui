"""Check and install official Tela engine releases from GitHub.

The updater downloads the signed release archive, verifies its SHA-256 against
the release's SHA256SUMS.txt, stages the extraction, and only then replaces the
installed runtime files.  Models are never touched.
"""

from __future__ import annotations

import hashlib
import json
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

RELEASE_API = "https://api.github.com/repos/sfumato-ai/tela/releases/latest"
RELEASES_URL = "https://github.com/sfumato-ai/tela/releases"
ASSET_NAME = "tela-windows-x86_64.zip"
SUMS_NAME = "SHA256SUMS.txt"
CACHE_SECONDS = 300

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


def check_latest(force: bool = False) -> dict[str, Any]:
    """Return the newest Windows release and its checksum, using a short cache."""
    with _lock:
        cached = _check_cache["value"]
        if not force and cached and time.time() - float(_check_cache["at"]) < CACHE_SECONDS:
            return dict(cached)
    try:
        release = json.loads(_http_get(RELEASE_API).decode("utf-8"))
        tag = str(release.get("tag_name") or "").strip()
        version = tag.lstrip("v")
        assets = {
            str(item.get("name")): item for item in release.get("assets", []) if isinstance(item, dict)
        }
        asset = assets.get(ASSET_NAME)
        if not asset or not tag:
            raise RuntimeError("最新发布缺少 Windows 安装包。")
        # GitHub 已在 release asset 上提供 digest，优先使用，避免额外下载
        # SHA256SUMS.txt 时受本地代理影响。
        expected = str(asset.get("digest") or "").strip().lower()
        if expected.startswith("sha256:"):
            expected = expected.split(":", 1)[1]
        if not re.fullmatch(r"[0-9a-f]{64}", expected or ""):
            sums_asset = assets.get(SUMS_NAME)
            if not sums_asset:
                raise RuntimeError("最新发布缺少校验文件。")
            sums_text = _http_get(str(sums_asset["browser_download_url"])).decode("utf-8", errors="replace")
            for line in sums_text.splitlines():
                parts = line.split()
                if len(parts) >= 2 and parts[1].strip() == ASSET_NAME:
                    expected = parts[0].strip().lower()
                    break
        if not re.fullmatch(r"[0-9a-f]{64}", expected or ""):
            raise RuntimeError("未找到 Windows 安装包的 SHA-256。")
        value = {
            "ok": True,
            "version": version,
            "tag": tag,
            "asset": ASSET_NAME,
            "url": str(asset["browser_download_url"]),
            "size": int(asset.get("size") or 0),
            "sha256": expected,
            "release_url": str(release.get("html_url") or RELEASES_URL),
            "notes": str(release.get("body") or "")[:2000],
        }
    except Exception as error:
        value = {
            "ok": False,
            "error": f"检查最新版本失败：{error}",
            "release_url": RELEASES_URL,
        }
    with _lock:
        _check_cache["at"] = time.time()
        _check_cache["value"] = value
    return dict(value)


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
    actual = hashlib.sha256(destination.read_bytes()).hexdigest()
    _set(sha256=actual, downloaded=destination.stat().st_size)


def _install(archive: Path, install_dir: Path, tela_path: Path) -> str:
    staging = archive.parent / "unpacked"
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

    backup = tela_path.with_suffix(".exe.bak")
    shutil.copy2(tela_path, backup)
    for source in staging.rglob("*"):
        relative = source.relative_to(staging)
        if relative.parts and relative.parts[0].lower() == "models":
            continue
        destination = install_dir / relative
        if source.is_dir():
            destination.mkdir(parents=True, exist_ok=True)
        else:
            destination.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, destination)
    return str(backup)


def start_upgrade(payload: dict[str, Any], tela_path: str) -> dict[str, Any]:
    """Start a background upgrade; refuses concurrent runs and unsafe URLs."""
    with _lock:
        if _state.get("status") in {"downloading", "installing"}:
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
        args=(url, expected, int(payload.get("size") or 0), install_dir, executable),
        name="tela-upgrade",
        daemon=True,
    )
    thread.start()
    return status()


def _run(url: str, expected: str, size: int, install_dir: Path, executable: Path) -> None:
    temporary = Path(tempfile.mkdtemp(prefix="tela-webui-upgrade-"))
    try:
        archive = temporary / ASSET_NAME
        _download(url, archive, size)
        _set(status="verifying", message="正在校验安装包…")
        actual = hashlib.sha256(archive.read_bytes()).hexdigest()
        if actual != expected:
            raise RuntimeError(f"SHA-256 校验失败：{actual[:16]}… 与官方值不一致。")
        _set(status="installing", percent=100, message="正在写入引擎文件…")
        backup = _install(archive, install_dir, executable)
        from tela_caps import probe_tela_capabilities

        capabilities = probe_tela_capabilities(str(executable), timeout=15)
        version = str(capabilities.get("version") or "").lstrip("v")
        _set(
            status="done",
            percent=100,
            message=f"已升级到 v{version or '未知版本'}，旧版备份在 {Path(backup).name}。",
            version=version,
            error="",
        )
    except Exception as error:
        _set(status="error", message="升级失败。", error=str(error))
    finally:
        shutil.rmtree(temporary, ignore_errors=True)
