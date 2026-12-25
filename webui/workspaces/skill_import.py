"""Import a prompt skill from pasted Markdown or a GitHub SKILL.md URL.

External skills usually use Claude/Agent Skill frontmatter (``name`` +
``description``). This module converts them into this app's declarative skill
format (``id`` + ``layer`` + ``priority`` + ``when_all``) and saves through
``SkillRegistry.save_user_skill`` so all existing validation still applies.

Only GitHub HTTPS URLs are fetched; arbitrary hosts are rejected to avoid SSRF.
"""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Callable

from webui.base.core import ApiError
from webui.workspaces.prompt_skills import (
    LAYER_ORDER,
    MAX_SKILL_BODY_CHARS,
    REGISTRY,
    SKILL_ID_PATTERN,
    parse_skill_doc,
)

MAX_FETCH_BYTES = 200_000
FETCH_TIMEOUT = 8
_SEGMENT_PATTERN = re.compile(r"^[A-Za-z0-9_.-]+$")
_REF_PATTERN = re.compile(r"^[A-Za-z0-9_./-]+$")
_META_LEAK_PATTERN = re.compile(
    r"negative_prompt\s*:|additional_\w+\s*:|^##\s*参数锁定结果|优化后的提示词|\[Shot\s*\d+\]",
    re.IGNORECASE | re.MULTILINE,
)


def github_raw_url(url: str) -> str:
    """Convert a GitHub blob/tree/raw URL into a raw.githubusercontent.com URL."""
    text = str(url or "").strip()
    if not text:
        raise ApiError("请填写 GitHub 链接或粘贴 SKILL.md 原文。")
    parsed = urllib.parse.urlparse(text)
    if parsed.scheme != "https" or parsed.username or parsed.password or parsed.port:
        raise ApiError("仅支持 https:// 开头的 GitHub 链接。")
    host = (parsed.hostname or "").lower()
    parts = [part for part in parsed.path.split("/") if part]
    if any(part in {".", ".."} for part in parts):
        raise ApiError("GitHub 链接包含无效路径。")

    if host == "raw.githubusercontent.com":
        if len(parts) < 4 or not all(_SEGMENT_PATTERN.match(p) for p in parts[:3]):
            raise ApiError("GitHub raw 链接格式无效。")
        if not _REF_PATTERN.match(parts[2]) or not parts[-1].endswith(".md"):
            raise ApiError("请指向 .md 文件（例如 SKILL.md）。")
        return urllib.parse.urlunparse(
            ("https", host, "/" + "/".join(parts), "", "", "")
        )

    if host in {"github.com", "www.github.com"}:
        if len(parts) < 5 or parts[2] not in {"blob", "tree"}:
            raise ApiError("请填写 GitHub 上具体 SKILL.md 文件的链接。")
        owner, repo, kind, ref = parts[:4]
        path_parts = parts[4:]
        if not all(_SEGMENT_PATTERN.match(p) for p in (owner, repo)):
            raise ApiError("GitHub 仓库地址无效。")
        if not _REF_PATTERN.match(ref) or any(not _SEGMENT_PATTERN.match(p) for p in path_parts):
            raise ApiError("GitHub 文件路径无效。")
        if kind == "tree" or not path_parts[-1].endswith(".md"):
            path_parts.append("SKILL.md")
        return (
            f"https://raw.githubusercontent.com/{owner}/{repo}/{ref}/"
            + "/".join(path_parts)
        )

    raise ApiError("仅支持 github.com 与 raw.githubusercontent.com 的链接。")


def _default_api_fetcher(url: str) -> str:
    request = urllib.request.Request(
        url,
        headers={
            "User-Agent": "tela-webui-skill-import/1.0",
            "Accept": "application/vnd.github+json",
        },
    )
    with urllib.request.urlopen(request, timeout=FETCH_TIMEOUT) as response:
        raw = response.read(MAX_FETCH_BYTES + 1)
    if len(raw) > MAX_FETCH_BYTES:
        raise ApiError("GitHub 仓库信息过大，无法导入。")
    return raw.decode("utf-8", errors="replace")


def _api_json(url: str, api_fetcher: Callable[[str], str] | None = None) -> Any:
    try:
        return json.loads((api_fetcher or _default_api_fetcher)(url))
    except urllib.error.HTTPError as exc:
        if exc.code == 404:
            raise ApiError("未找到该 GitHub 仓库或分支，请检查链接。") from exc
        if exc.code == 403:
            raise ApiError("GitHub API 访问受限（可能触发限流），请直接贴 SKILL.md 文件链接或原文。") from exc
        raise ApiError(f"读取 GitHub 仓库信息失败：HTTP {exc.code}。") from exc
    except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as exc:
        raise ApiError(f"读取 GitHub 仓库信息失败：{exc}") from exc
    except ApiError:
        raise


def _is_repo_or_tree_url(url: str) -> tuple[str, str, str, str] | None:
    """Return (owner, repo, ref, subtree) for repo root / tree URLs."""
    parsed = urllib.parse.urlparse(url)
    host = (parsed.hostname or "").lower()
    if host not in {"github.com", "www.github.com"}:
        return None
    parts = [part for part in parsed.path.split("/") if part]
    if any(part in {".", ".."} for part in parts):
        return None
    if len(parts) == 2 and all(_SEGMENT_PATTERN.match(p) for p in parts):
        return parts[0], parts[1], "", ""
    if (
        len(parts) >= 4
        and parts[2] == "tree"
        and all(_SEGMENT_PATTERN.match(p) for p in parts[:2])
        and _REF_PATTERN.match(parts[3])
        and all(_SEGMENT_PATTERN.match(p) for p in parts[4:])
    ):
        return parts[0], parts[1], parts[3], "/".join(parts[4:])
    return None


def resolve_skill_source(
    url: str,
    *,
    fetcher: Callable[[str], str] | None = None,
    api_fetcher: Callable[[str], str] | None = None,
) -> str:
    """Resolve a GitHub repo/tree/file URL to the raw SKILL.md URL."""
    text = str(url or "").strip()
    repo_info = _is_repo_or_tree_url(text)
    if repo_info is None:
        return github_raw_url(text)
    owner, repo, ref, subtree = repo_info
    if not ref:
        info = _api_json(f"https://api.github.com/repos/{owner}/{repo}", api_fetcher)
        ref = str(info.get("default_branch") or "").strip()
        if not ref:
            raise ApiError("无法获取仓库默认分支，请直接贴 SKILL.md 文件链接或原文。")
    tree = _api_json(
        f"https://api.github.com/repos/{owner}/{repo}/git/trees/{urllib.parse.quote(ref, safe='/.')}?recursive=1",
        api_fetcher,
    )
    entries = tree.get("tree") or []
    candidates = [
        str(item.get("path") or "")
        for item in entries
        if item.get("type") == "blob"
        and str(item.get("path") or "").split("/")[-1].lower() == "skill.md"
        and (not subtree or str(item.get("path") or "").startswith(subtree + "/"))
    ]
    if not candidates:
        raise ApiError("仓库中未找到 SKILL.md，请直接贴 SKILL.md 文件链接或原文。")

    def rank(path: str) -> tuple[int, int, str]:
        depth = path.count("/")
        preferred = 0 if path.lower() in {"skill.md", "skill/skill.md", "skills/skill.md"} else 1
        return preferred, depth, path

    chosen = sorted(candidates, key=rank)[0]
    return f"https://raw.githubusercontent.com/{owner}/{repo}/{ref}/{chosen}"


def _default_fetcher(url: str) -> str:
    request = urllib.request.Request(
        url,
        headers={"User-Agent": "tela-webui-skill-import/1.0", "Accept": "text/plain, text/markdown"},
    )
    with urllib.request.urlopen(request, timeout=FETCH_TIMEOUT) as response:
        raw = response.read(MAX_FETCH_BYTES + 1)
    if len(raw) > MAX_FETCH_BYTES:
        raise ApiError("远程 SKILL.md 超过 200 KB，无法导入。")
    text = raw.decode("utf-8", errors="replace")
    if re.match(r"\s*<(?:!doctype html|html)\b", text, re.IGNORECASE):
        raise ApiError("链接返回的不是 Markdown 文本，请确认指向原始 SKILL.md 文件。")
    return text


def _slug_from_name(name: str, url: str = "") -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", str(name or "").lower()).strip("-")
    if not slug and url:
        parts = [part for part in urllib.parse.urlparse(url).path.split("/") if part]
        if len(parts) >= 2:
            slug = re.sub(r"[^a-z0-9]+", "-", parts[1].lower()).strip("-")
    return f"custom.{slug or 'imported-skill'}"[:64]


def _split_frontmatter(text: str) -> tuple[dict[str, Any], str, bool]:
    """Leniently parse external YAML-like frontmatter (folds, nested maps, etc.)."""
    lines = text.replace("\r\n", "\n").lstrip("\ufeff").strip("\n").split("\n")
    if not lines or lines[0].strip() != "---":
        return {}, "\n".join(lines).strip(), False
    end = next((index for index in range(1, len(lines)) if lines[index].strip() == "---"), None)
    if end is None:
        return {}, "\n".join(lines).strip(), False
    meta: dict[str, Any] = {}
    for line in lines[1:end]:
        if not line.strip() or line.lstrip().startswith("#"):
            continue
        if line[0] in {" ", "\t"}:
            continue  # folded scalar continuation or nested mapping
        key, sep, raw = line.partition(":")
        if sep:
            meta[key.strip()] = raw.strip().strip('"').strip("'")
    return meta, "\n".join(lines[end + 1 :]).strip(), True


def normalize_skill_markdown(
    raw: str,
    *,
    url: str = "",
    id_override: str = "",
    layer: str = "",
    priority: Any = None,
    when_all: list[str] | None = None,
    auto_apply: bool | None = None,
) -> dict[str, Any]:
    """Convert pasted/fetched Markdown into a save_user_skill payload."""
    text = str(raw or "").replace("\r\n", "\n").lstrip("\ufeff")
    meta, body, has_frontmatter = _split_frontmatter(text)
    warnings: list[str] = []

    native = has_frontmatter and "id" in meta and "layer" in meta
    if native:
        try:
            skill = parse_skill_doc(text, source="user", path="")
            payload = {
                key: getattr(skill, key)
                for key in (
                    "id", "name", "version", "layer", "priority", "enabled",
                    "modes", "workflows", "languages", "when_all", "when_any",
                    "constraints", "issue_messages",
                )
            }
            payload["body"] = skill.body
        except ApiError:
            native = False
            warnings.append("本项目格式解析失败，已按外部 SKILL.md 规则正文转换导入。")
    if not native:
        if len(body) > MAX_SKILL_BODY_CHARS:
            raise ApiError(f"技能正文超过 {MAX_SKILL_BODY_CHARS} 字符，请先精简后再导入。")
        if not body:
            raise ApiError("技能正文为空，无法导入。")
        name = str(meta.get("name") or "").strip()
        skill_id = str(id_override or "").strip() or _slug_from_name(name, url)
        if not SKILL_ID_PATTERN.fullmatch(skill_id):
            raise ApiError("技能 ID 只能包含字母、数字、点、下划线和连字符（2-64 字符）。")
        ignored = [key for key in meta if key not in {"name", "description"}]
        if has_frontmatter:
            warnings.append("已自动补齐本项目所需的 frontmatter 字段。")
            if "description" in meta:
                warnings.append("已移除 description 字段（本项目不使用）。")
            if ignored:
                warnings.append("已移除不兼容字段：" + "、".join(ignored) + "。")
        else:
            warnings.append("原文没有 frontmatter，已按纯规则正文导入。")
        payload = {
            "id": skill_id,
            "name": name or skill_id,
            "version": "1.0.0",
            "layer": "constraint",
            "priority": 40,
            "enabled": True,
            "when_all": ["is_video_prompt"],
            "body": body,
        }

    if id_override:
        payload["id"] = str(id_override).strip()
    if layer:
        if layer not in LAYER_ORDER:
            raise ApiError(f"技能层级无效：{layer}")
        payload["layer"] = layer
    if priority is not None and str(priority).strip():
        try:
            payload["priority"] = int(priority)
        except (TypeError, ValueError) as exc:
            raise ApiError("技能优先级必须是整数。") from exc
    if when_all is not None:
        payload["when_all"] = [str(item).strip() for item in when_all if str(item).strip()]
    if auto_apply is not None:
        if not isinstance(auto_apply, bool):
            raise ApiError("技能 auto_apply 必须是布尔值。")
        payload["auto_apply"] = auto_apply

    if not native and _META_LEAK_PATTERN.search(payload["body"]):
        warnings.append("正文含与 H3 校验冲突的元说明字段，建议精简后再使用。")
    return {"payload": payload, "warnings": warnings}


def import_skill(
    source: str,
    *,
    registry: Any = REGISTRY,
    fetcher: Callable[[str], str] | None = None,
    api_fetcher: Callable[[str], str] | None = None,
    **overrides: Any,
) -> dict[str, Any]:
    """Fetch (if URL) and save a skill as a user skill."""
    overrides = {key: value for key, value in overrides.items() if value is not None}
    text = str(source or "").strip()
    if text.startswith(("https://", "http://")):
        raw_url = resolve_skill_source(text, fetcher=fetcher, api_fetcher=api_fetcher)
        text = (fetcher or _default_fetcher)(raw_url)
        url = raw_url
    else:
        url = ""
    result = normalize_skill_markdown(text, url=url, **overrides)
    if "auto_apply" not in overrides:
        result["payload"]["auto_apply"] = False
    warnings = list(result["warnings"])
    if not result["payload"].get("auto_apply", True):
        warnings.append("已设为仅在「指定提示词技能」中手动勾选时使用，不会自动参与匹配。")
    skill = registry.save_user_skill(result["payload"])
    return {"skill": skill.public_dict(), "warnings": warnings}
