from __future__ import annotations

import ctypes
import json
import os
import shutil
import tempfile
import time
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Iterable

from webui.base.core import DATA_DIR


_PATH_FLAGS = {
    "--checkpoint",
    "--text-encoder",
    "--image-vae",
    "--canvas",
    "--control",
    "--first-frame",
    "--last-frame",
    "--ref-mask",
    "--plato-key",
    "--dwd-adapter",
    "--dub",
    "--input",
    "-i",
}
_SPEC_FLAGS = {
    "--ref",
    "--mask",
    "--controlnet",
    "--upscaler",
    "--lora",
    "--dial",
    "--refmod",
    "--extend",
}
_DIRECTORY_FLAGS = {"--models", "--spill-dir"}
_PROMPT_FLAGS = {"--prompt", "--prompt-neg"}
_OUTPUT_FLAGS = {"-o", "--output"}
_VALUELESS_FLAGS = frozenset({"--offline", "--facefix"})

# Prompts longer than this go through ``@file`` on Windows even when ASCII so
# CreateProcess never approaches the 32K command-line ceiling.  Storyboard
# shots use the same threshold so a multi-shot JSON stays small.
LONG_PROMPT_CHARS = 400
# When the whole command line grows past this, stage values that can be
# externalised (prompt files / storyboard) before spawning tela.exe.
WINDOWS_COMMAND_SOFT_LIMIT = 7000


@dataclass
class PreparedTelaCommand:
    arguments: list[str]
    warnings: list[str] = field(default_factory=list)
    staged_output: Path | None = None
    final_output: Path | None = None
    _stage_root: Path | None = None

    def finalize(self) -> None:
        if self.staged_output is None or self.final_output is None:
            return
        if not self.staged_output.is_file():
            return
        self.final_output.parent.mkdir(parents=True, exist_ok=True)
        try:
            os.replace(self.staged_output, self.final_output)
        except OSError:
            shutil.move(str(self.staged_output), str(self.final_output))
        # Tela's --metadata sidecar writes beside the staged output; move those
        # JSON files with the finished media instead of deleting them.
        for source, destination in _sidecar_pairs(self.staged_output, self.final_output):
            if not source.is_file():
                continue
            destination.parent.mkdir(parents=True, exist_ok=True)
            try:
                os.replace(source, destination)
            except OSError:
                try:
                    shutil.copy2(source, destination)
                    source.unlink(missing_ok=True)
                except OSError:
                    pass
        self.staged_output = None

    def cleanup(self) -> None:
        if self._stage_root is not None:
            shutil.rmtree(self._stage_root, ignore_errors=True)
        self._stage_root = None
        self.staged_output = None


def _short_path(path: Path) -> str:
    if os.name != "nt":
        return ""
    try:
        buffer = ctypes.create_unicode_buffer(32768)
        length = ctypes.windll.kernel32.GetShortPathNameW(
            str(path), buffer, len(buffer)
        )
        if 0 < length < len(buffer):
            value = buffer.value
            return value if value.isascii() else ""
    except (AttributeError, OSError):
        pass
    return ""


def _split_path_suffix(value: str) -> tuple[str, str]:
    """Split a Windows path from Tela's colon-separated modifiers."""
    text = str(value or "").strip()
    start = 2 if len(text) >= 2 and text[1] == ":" and text[0].isalpha() else 0
    index = text.find(":", start)
    if index < 0:
        return text, ""
    return text[:index], text[index:]


def cleanup_stale_staging(
    max_age_hours: float = 24.0,
    staging_root: Path | None = None,
) -> list[str]:
    """Remove leftover ``tela-webui-*`` staging dirs from interrupted runs.

    Only directories older than ``max_age_hours`` inside the dedicated staging
    root are removed, so in-flight renders from this or a parallel session keep
    their temporary files.
    """
    root = (
        Path(staging_root)
        if staging_root is not None
        else DATA_DIR / "tela-staging"
    )
    if not root.is_dir():
        return []
    cutoff = time.time() - max(0.0, max_age_hours) * 3600
    try:
        entries = sorted(root.iterdir())
    except OSError:
        return []
    removed: list[str] = []
    for entry in entries:
        if (
            not entry.name.startswith("tela-webui-")
            or entry.is_symlink()
            or not entry.is_dir()
        ):
            continue
        try:
            if entry.stat().st_mtime > cutoff:
                continue
        except OSError:
            continue
        shutil.rmtree(entry, ignore_errors=True)
        if not entry.exists():
            removed.append(entry.name)
    return removed


def _ascii_stage_root() -> Path:
    candidates = [
        os.environ.get("TELA_WEBUI_STAGING", ""),
        str(DATA_DIR / "tela-staging"),
        str(Path.home()),
        tempfile.gettempdir(),
        os.environ.get("PUBLIC", ""),
        "C:/Windows/Temp",
    ]
    for raw in candidates:
        if not raw:
            continue
        candidate = Path(raw)
        if not str(candidate).isascii():
            continue
        try:
            candidate.mkdir(parents=True, exist_ok=True)
            return Path(tempfile.mkdtemp(prefix="tela-webui-", dir=candidate))
        except OSError:
            continue
    raise OSError("无法创建可用的 ASCII 临时目录。")


def _link_file(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.link(source, destination)
    except OSError:
        shutil.copy2(source, destination)


def _link_tree(source: Path, destination: Path) -> None:
    destination.mkdir(parents=True, exist_ok=True)
    for index, child in enumerate(sorted(source.iterdir(), key=lambda item: item.name)):
        if child.name in {".", ".."}:
            continue
        if child.name.isascii():
            target = destination / child.name
        else:
            suffix = Path(child.name).suffix
            if not suffix.isascii():
                suffix = ""
            target = destination / f"item-{index:04d}{suffix}"
            if target.exists():
                target = destination / f"item-{index:04d}-{uuid.uuid4().hex[:6]}{suffix}"
        if child.is_dir():
            _link_tree(child, target)
        elif child.is_file():
            _link_file(child, target)


def _stage_input(
    raw: str,
    *,
    root: Path,
    prefix: str,
    directory: bool = False,
) -> tuple[str, bool]:
    text = str(raw or "").strip()
    if not text:
        return raw, False
    path = Path(text)
    if not path.exists():
        return raw, False
    short = _short_path(path.resolve())
    if short:
        return short, False
    if path.is_dir():
        if not directory:
            return raw, False
        destination = root / f"{prefix}-{uuid.uuid4().hex[:10]}"
        _link_tree(path, destination)
        return str(destination), True
    if directory:
        return raw, False
    suffix = path.suffix if path.suffix.isascii() else ".bin"
    destination = root / f"{prefix}-{uuid.uuid4().hex[:10]}{suffix}"
    _link_file(path, destination)
    return str(destination), True


def _stage_spec(
    raw: str,
    *,
    root: Path,
    prefix: str,
    directory: bool = False,
) -> tuple[str, bool]:
    path_text, suffix = _split_path_suffix(raw)
    staged, changed = _stage_input(
        path_text,
        root=root,
        prefix=prefix,
        directory=directory,
    )
    if not changed:
        return raw, False
    return f"{staged}{suffix}", True


def _sidecar_pairs(source: Path, destination: Path) -> list[tuple[Path, Path]]:
    """Candidate Tela ``--metadata sidecar`` JSON paths next to media files."""
    src_meta = source.with_suffix(".meta.json")
    dst_meta = destination.with_suffix(".meta.json")
    pairs: list[tuple[Path, Path]] = []
    for src_sc, dst_sc in (
        (Path(f"{source}.json"), Path(f"{destination}.json")),
        (source.with_suffix(".json"), destination.with_suffix(".json")),
    ):
        if (
            src_sc == src_meta
            or dst_sc == dst_meta
            or src_sc.name.lower().endswith(".meta.json")
            or dst_sc.name.lower().endswith(".meta.json")
        ):
            continue
        if (src_sc, dst_sc) not in pairs:
            pairs.append((src_sc, dst_sc))
    return pairs


def _write_prompt_file(raw: str, root: Path, prefix: str) -> str:
    cleaned = (
        str(raw)
        .lstrip("\ufeff")
        .replace("\x00", "")
        .replace("\r\n", "\n")
        .replace("\r", "\n")
        .strip()
    )
    path = root / f"{prefix}-{uuid.uuid4().hex[:10]}.txt"
    path.write_text(cleaned, encoding="utf-8", newline="\n")
    return f"@{path}"


def _prompt_needs_file(value: str) -> bool:
    return bool(value) and not value.startswith("@") and (
        not value.isascii() or len(value) > LONG_PROMPT_CHARS
    )


def _storyboard_needs_staging(path: Path) -> bool:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    shots = payload.get("shots") if isinstance(payload, dict) else None
    if not isinstance(shots, list):
        return False
    for shot in shots:
        if not isinstance(shot, dict):
            continue
        for key in ("prompt", "prompt_neg"):
            prompt = shot.get(key)
            if isinstance(prompt, str) and _prompt_needs_file(prompt.strip()):
                return True
    return False


def _needs_staging(arguments: Iterable[str]) -> bool:
    values = [str(item) for item in arguments]
    if any(not item.isascii() for item in values):
        return True
    for index, item in enumerate(values[:-1]):
        if item in _PROMPT_FLAGS and _prompt_needs_file(values[index + 1]):
            return True
        if item == "--shots":
            value = values[index + 1]
            if value.startswith("@") and _storyboard_needs_staging(Path(value[1:])):
                return True
    total = sum(len(item) + 3 for item in values)
    return total > WINDOWS_COMMAND_SOFT_LIMIT


def _stage_storyboard(raw: str, root: Path, *, force: bool = False) -> tuple[str, bool]:
    value = str(raw or "").strip()
    if not value.startswith("@"):
        return raw, False
    source = Path(value[1:])
    if not source.is_file():
        return raw, False
    try:
        payload = json.loads(source.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return raw, False
    shots = payload.get("shots") if isinstance(payload, dict) else None
    if not isinstance(shots, list):
        return raw, False

    changed = False
    prepared: list[dict[str, object]] = []
    for index, shot in enumerate(shots, 1):
        if not isinstance(shot, dict):
            prepared.append(shot)
            continue
        obj = dict(shot)
        for key in ("prompt", "prompt_neg"):
            prompt = obj.get(key)
            if (
                isinstance(prompt, str)
                and prompt.strip()
                and (force or _prompt_needs_file(prompt.strip()))
            ):
                obj[key] = _write_prompt_file(prompt, root, f"shot{index}-{key}")
                changed = True
        for key in ("first_frame", "last_frame"):
            path_value = obj.get(key)
            if not isinstance(path_value, str) or not path_value.strip():
                continue
            staged, did_change = _stage_spec(path_value, root=root, prefix=f"shot{index}-{key}")
            if did_change:
                obj[key] = staged
                changed = True
        prepared.append(obj)

    if not changed:
        return raw, False
    destination = root / f"storyboard-{uuid.uuid4().hex[:10]}.json"
    destination.write_text(
        json.dumps({"shots": prepared}, ensure_ascii=True, indent=2),
        encoding="utf-8",
        newline="\n",
    )
    return f"@{destination}", True


def prepare_tela_command(
    arguments: list[str],
    *,
    force_windows: bool | None = None,
) -> PreparedTelaCommand:
    """Make non-ASCII Windows paths and prompts safe for tela.exe."""
    use_windows = os.name == "nt" if force_windows is None else bool(force_windows)
    result = PreparedTelaCommand(arguments=list(arguments))
    if not use_windows or not arguments or not _needs_staging(arguments):
        return result

    try:
        root = _ascii_stage_root()
    except OSError as error:
        result.warnings.append(
            f"无法创建 ASCII 临时目录，中文路径将直接传给 Tela：{error}"
        )
        return result

    long_command = (
        sum(len(str(item)) + 3 for item in arguments)
        > WINDOWS_COMMAND_SOFT_LIMIT
    )
    result._stage_root = root
    output: list[str] = []
    index = 0
    try:
        while index < len(arguments):
            item = arguments[index]
            if (
                not str(item).startswith("-")
                or item in _VALUELESS_FLAGS
                or index + 1 >= len(arguments)
            ):
                output.append(item)
                index += 1
                continue
            value = arguments[index + 1]
            changed = False
            custom_warning = False

            if item in _DIRECTORY_FLAGS:
                value, changed = _stage_input(
                    value,
                    root=root,
                    prefix="dir",
                    directory=True,
                )
            elif item in _PATH_FLAGS:
                value, changed = _stage_input(value, root=root, prefix="in")
            elif item in _SPEC_FLAGS:
                value, changed = _stage_spec(value, root=root, prefix="spec")
            elif item in _PROMPT_FLAGS:
                if value and not value.startswith("@") and (
                    long_command or _prompt_needs_file(value)
                ):
                    value = _write_prompt_file(value, root, "prompt")
                    changed = True
                    result.warnings.append(
                        f"已将提示词写入 @ 文件传给 Tela（{item}，避免 Windows 命令行超长）"
                    )
                    custom_warning = True
            elif item == "--shots":
                staged_shots = value.startswith("@")
                value, changed = _stage_storyboard(value, root, force=long_command)
                if changed and staged_shots:
                    result.warnings.append(
                        "已验证分镜脚本：长提示词/中文提示词改用 @ 文件引用，避免 Windows 命令行超长"
                    )
                    custom_warning = True
            elif item in _OUTPUT_FLAGS:
                final = Path(value)
                if not str(final).isascii():
                    suffix = final.suffix if final.suffix.isascii() else ".bin"
                    staged = root / f"out-{uuid.uuid4().hex[:10]}{suffix}"
                    value = str(staged)
                    changed = True
                    result.staged_output = staged
                    result.final_output = final
            elif item == "--audio":
                if value.lower() not in {"forced", "generate", "none"}:
                    value, changed = _stage_spec(value, root=root, prefix="audio")

            output.extend([item, value])
            if changed and not custom_warning:
                result.warnings.append(f"已为中文路径创建 ASCII 临时映射：{item}")
            index += 2
    except OSError as error:
        shutil.rmtree(root, ignore_errors=True)
        result._stage_root = None
        result.staged_output = None
        result.final_output = None
        result.arguments = list(arguments)
        result.warnings.append(
            f"中文路径临时映射失败，已回退为原始参数：{error}"
        )
        return result

    result.arguments = output
    return result
