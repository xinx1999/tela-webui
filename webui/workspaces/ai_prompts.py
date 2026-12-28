"""AI prompt generation, validation and chat helpers."""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from typing import Any

from webui.base.core import (
    AI_WORKFLOW_LABELS,
    ApiError,
    DEFAULT_AI_BASE_URL,
    DEFAULT_AI_MODEL,
    H3_BASIC_SECTIONS,
    H3_PROMPT_MAX_CHARS,
    H3_REFERENCE_SECTIONS,
    H3_RETENTION_KEYWORDS,
    json_dumps,
)
from webui.engine.tela_caps import probe_tela_capabilities
from webui.base.net import urlopen_direct_if_local
from webui.workspaces.prompt_skills import (
    CRAFT_ISSUE_KEYS,
    DIALOGUE_ISSUE_KEYS,
    FRAME_ALIGNMENT_MISSING_KEYS,
    PHASE_ISSUE_KEYS,
    SCHEMA_ISSUE_KEYS,
    TIMELINE_ISSUE_KEYS,
    PromptContext,
    REGISTRY,
    guard_flags,
)

MAX_AI_RESPONSE_BYTES = 4 * 1024 * 1024


def _read_ai_response(response: Any, limit: int = MAX_AI_RESPONSE_BYTES) -> bytes:
    try:
        declared = int(str(response.headers.get("Content-Length") or "0"))
    except (TypeError, ValueError):
        declared = 0
    if declared > limit:
        raise ApiError("AI 接口返回内容过大，已拒绝读取。", 502)
    raw = response.read(limit + 1)
    if len(raw) > limit:
        raise ApiError("AI 接口返回内容过大，已拒绝读取。", 502)
    return raw


def _issue(messages: dict[str, str], key: str, **values: Any) -> str:
    """Render one validation issue message contributed by a skill."""
    template = messages.get(key)
    if not template:
        return ""
    return template.format(**values) if values else template

def _ai_chat_endpoint(base_url: str) -> str:
    cleaned = str(base_url or "").strip().rstrip("/")
    if cleaned.endswith("/chat/completions"):
        return cleaned
    return f"{cleaned}/chat/completions"

def _ai_models_endpoint(base_url: str) -> str:
    cleaned = str(base_url or "").strip().rstrip("/")
    if cleaned.endswith("/chat/completions"):
        cleaned = cleaned[: -len("/chat/completions")]
    return f"{cleaned}/models"

def _ai_http_error_detail(error: urllib.error.HTTPError) -> str:
    try:
        raw = error.read()
    except OSError:
        raw = b""
    text = ""
    if raw:
        try:
            parsed = json.loads(raw.decode("utf-8", errors="replace"))
        except ValueError:
            parsed = None
        if isinstance(parsed, dict):
            detail = parsed.get("error")
            if isinstance(detail, dict):
                text = str(detail.get("message") or detail.get("code") or "")
            elif detail:
                text = str(detail)
            if not text:
                text = str(parsed.get("message") or "")
        if not text:
            text = raw.decode("utf-8", errors="replace")
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > 600:
        text = text[:600] + "…"
    return text or "接口未返回错误详情"

def _extract_ai_message(payload: dict[str, Any]) -> str:
    choices = payload.get("choices")
    if not isinstance(choices, list) or not choices:
        return ""
    first = choices[0] if isinstance(choices[0], dict) else {}
    message = first.get("message") if isinstance(first.get("message"), dict) else {}
    content = message.get("content")
    if content is None:
        content = first.get("text")
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict):
                parts.append(str(item.get("text") or item.get("content") or ""))
            else:
                parts.append(str(item))
        content = "".join(parts)
    return str(content or "").strip()

def _extract_ai_models(payload: dict[str, Any]) -> list[dict[str, str]]:
    raw = payload.get("data")
    if isinstance(raw, dict):
        raw = raw.get("models")
    if not isinstance(raw, list):
        raw = payload.get("models")
    if not isinstance(raw, list):
        return []

    models: list[dict[str, str]] = []
    seen: set[str] = set()
    for item in raw:
        if isinstance(item, str):
            model_id = item.strip()
            owned_by = ""
        elif isinstance(item, dict):
            model_id = str(
                item.get("id") or item.get("name") or item.get("model") or ""
            ).strip()
            owned_by = str(item.get("owned_by") or item.get("owner") or "").strip()
        else:
            continue
        if not model_id or model_id in seen:
            continue
        seen.add(model_id)
        models.append({"id": model_id, "owned_by": owned_by})
    models.sort(key=lambda item: item["id"].lower())
    return models

def call_ai_chat(
    settings: dict[str, Any],
    messages: list[dict[str, str]],
    *,
    temperature: float = 0.6,
    max_tokens: int = 1800,
    timeout: int = 120,
) -> tuple[str, dict[str, Any], str]:
    base_url = str(settings.get("ai_base_url") or "").strip()
    model = str(settings.get("ai_model") or "").strip()
    api_key = str(settings.get("ai_api_key") or "").strip()
    if not base_url:
        raise ApiError("尚未配置 AI 接口地址，请先在顶栏「AI 模型」中填写。", 409)
    if not model:
        raise ApiError("尚未配置 AI 模型名称，请先在顶栏「AI 模型」中填写。", 409)

    request_body: dict[str, Any] = {
        "model": model,
        "messages": messages,
        "temperature": max(0.0, min(float(temperature), 2.0)),
        "stream": False,
    }
    if max_tokens > 0:
        request_body["max_tokens"] = int(max_tokens)
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        "User-Agent": "Tela-WebUI/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    endpoint = _ai_chat_endpoint(base_url)
    request = urllib.request.Request(
        endpoint,
        data=json_dumps(request_body),
        headers=headers,
        method="POST",
    )
    try:
        with urlopen_direct_if_local(request, timeout=timeout) as response:
            raw = _read_ai_response(response)
    except urllib.error.HTTPError as error:
        detail = _ai_http_error_detail(error)
        raise ApiError(f"AI 接口返回 HTTP {error.code}：{detail}", 502) from error
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", error)
        raise ApiError(f"无法连接 AI 接口：{reason}", 502) from error
    except (TimeoutError, OSError) as error:
        raise ApiError(f"AI 接口请求失败：{error}", 502) from error

    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise ApiError("AI 接口返回的不是有效 JSON。", 502) from error
    if not isinstance(parsed, dict):
        raise ApiError("AI 接口返回格式无效。", 502)
    usage = parsed.get("usage") if isinstance(parsed.get("usage"), dict) else {}
    choices = parsed.get("choices")
    first = choices[0] if isinstance(choices, list) and choices else {}
    finish_reason = str(
        first.get("finish_reason") if isinstance(first, dict) else ""
    ).strip()
    return _extract_ai_message(parsed), usage, finish_reason

def fetch_ai_models(
    settings: dict[str, Any],
    *,
    timeout: int = 30,
) -> list[dict[str, str]]:
    base_url = str(settings.get("ai_base_url") or "").strip()
    api_key = str(settings.get("ai_api_key") or "").strip()
    if not base_url:
        raise ApiError("尚未配置 AI 接口地址，请先在顶栏「AI 模型」中填写。", 409)

    headers = {
        "Accept": "application/json",
        "User-Agent": "Tela-WebUI/1.0",
    }
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"
    endpoint = _ai_models_endpoint(base_url)
    request = urllib.request.Request(endpoint, headers=headers, method="GET")
    try:
        with urlopen_direct_if_local(request, timeout=timeout) as response:
            raw = _read_ai_response(response)
    except urllib.error.HTTPError as error:
        detail = _ai_http_error_detail(error)
        raise ApiError(f"模型列表接口返回 HTTP {error.code}：{detail}", 502) from error
    except urllib.error.URLError as error:
        reason = getattr(error, "reason", error)
        raise ApiError(f"无法连接 AI 接口：{reason}", 502) from error
    except (TimeoutError, OSError) as error:
        raise ApiError(f"读取模型列表失败：{error}", 502) from error

    try:
        parsed = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as error:
        raise ApiError("模型列表接口返回的不是有效 JSON。", 502) from error
    if not isinstance(parsed, dict):
        raise ApiError("模型列表接口返回格式无效。", 502)
    return _extract_ai_models(parsed)


# 本地 OpenAI 兼容服务（Ollama / LM Studio）的默认地址；扫描时与当前配置的接口并行探测。
LOCAL_AI_SCAN_TARGETS: tuple[tuple[str, str, str], ...] = (
    ("ollama", "Ollama", "http://127.0.0.1:11434/v1"),
    ("lmstudio", "LM Studio", "http://127.0.0.1:1234/v1"),
)
_SCAN_TIMEOUT = 6


def scan_ai_models(
    settings: dict[str, Any],
    *,
    timeout: int = _SCAN_TIMEOUT,
) -> dict[str, Any]:
    """扫描当前配置的接口与本地 Ollama / LM Studio，返回各来源可用模型。"""
    configured = str(settings.get("ai_base_url") or "").strip().rstrip("/")
    api_key = str(settings.get("ai_api_key") or "").strip()
    targets: list[tuple[str, str, str, str]] = []
    if configured:
        targets.append(("configured", "当前接口", configured, api_key))
    for source_id, label, base_url in LOCAL_AI_SCAN_TARGETS:
        targets.append((source_id, label, base_url, ""))

    def probe(target: tuple[str, str, str, str]) -> dict[str, Any]:
        source_id, label, base_url, key = target
        try:
            models = fetch_ai_models(
                {"ai_base_url": base_url, "ai_api_key": key},
                timeout=timeout,
            )
        except ApiError as error:
            return {
                "id": source_id,
                "label": label,
                "base_url": base_url,
                "ok": False,
                "error": error.message,
                "models": [],
            }
        ids = [str(item.get("id") or "").strip() for item in models]
        ids = [model_id for model_id in ids if model_id]
        return {
            "id": source_id,
            "label": label,
            "base_url": base_url,
            "ok": True,
            "error": "",
            "models": ids,
        }

    with ThreadPoolExecutor(max_workers=min(4, max(1, len(targets)))) as pool:
        probed = list(pool.map(probe, targets))

    seen: set[str] = set()
    sources: list[dict[str, Any]] = []
    for source in probed:
        key = str(source["base_url"]).rstrip("/").lower()
        if key in seen:
            continue
        seen.add(key)
        sources.append(source)
    return {
        "ok": any(source["models"] for source in sources),
        "sources": sources,
    }

def clean_ai_prompt(value: Any) -> str:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    if text.startswith("```"):
        lines = text.split("\n")
        if lines and lines[0].strip().startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()
    for prefix in (
        "优化后的提示词：",
        "优化后的提示词:",
        "生成的提示词：",
        "生成的提示词:",
        "提示词：",
        "提示词:",
        "Prompt:",
        "prompt:",
    ):
        if text.startswith(prefix):
            text = text[len(prefix) :].lstrip(" \n：:")
            break
    quote_pairs = {'"': '"', "'": "'", "“": "”", "‘": "’"}
    if len(text) >= 2 and quote_pairs.get(text[0]) == text[-1]:
        text = text[1:-1].strip()
    text = re.sub(r"\n{4,}", "\n\n\n", text)
    return text.strip()

_CJK_PATTERN = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff]")

_AI_DIALOGUE_TAG_PATTERN = re.compile(
    r"<d(?:\s[^>]*)?>[\s\S]*?</d>",
    re.IGNORECASE,
)

# Technical tokens that must stay in ASCII even in Chinese prompts (H3 fields,
# retention keywords, reference tags, shot markers, timecodes, N/A, dialogue glue).
_AI_TECHNICAL_TOKEN_PATTERN = re.compile(
    r"<(?:Picture|Subject|Audio|Video)\s+\d+>"
    r"|\[(?:Shot|Segment)\s+\d+\]"
    r"|\[reference generation\]"
    r"|\b(?:integrated_multimodal_description|overall_soundscape|non_diegetic_music|"
    r"subject_definitions|summary|retention_analysis|detailed_description|"
    r"fully_preserved|partially_preserved|attribute_transfer|weak_reference|"
    r"N/A|Keyframe alignment|from)\b",
    re.IGNORECASE,
)
_AI_NON_CHINESE_WORD_PATTERN = re.compile(r"[A-Za-z]{3,}")

_AI_SEGMENT_COUNT_WORDS = {
    "一": 1,
    "二": 2,
    "两": 2,
    "三": 3,
    "四": 4,
    "五": 5,
    "六": 6,
    "七": 7,
    "八": 8,
    "九": 9,
    "十": 10,
}

_AI_H3_SECTION_HEADER_PATTERN = re.compile(
    r"^[ \t]*("
    r"subject_definitions|summary|retention_analysis|detailed_description|"
    r"integrated_multimodal_description|overall_soundscape|non_diegetic_music"
    r")[ \t]*[:：][ \t]*",
    re.MULTILINE,
)

_AI_VALID_SEPARATOR_PATTERN = re.compile(r"(?<=\s)\|\|(?=\s)")

_AI_BARE_SEPARATOR_PATTERN = re.compile(r"(?<!\s)\|\||\|\|(?!\s)")

_AI_RETENTION_TOKEN_PATTERN = re.compile(
    r"\b(?:fully|partially|attribute|weak)_[a-z][a-z_]*\b",
    re.IGNORECASE,
)

_AI_SHOT_MARKER_PATTERN = re.compile(r"\[(Shot|Segment)\s+(\d+)\]")

_AI_AT_TIMESTAMP_PATTERN = re.compile(
    r"At\s+(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?",
    re.IGNORECASE,
)

_AI_RANGE_TIMESTAMP_PATTERN = re.compile(
    r"(?<!\d)(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\s*"
    r"(?:-|–|—|~|to)\s*"
    r"(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?",
    re.IGNORECASE,
)

_AI_SEGMENT_INSTRUCTION_PATTERN = re.compile(
    r"分镜|分段|多段|多镜头|分成.{0,4}镜头|故事板|"
    r"\b(?:storyboard|segments?|multiple shots|multi[- ]shot|shot list)\b",
    re.IGNORECASE,
)

_AI_SPEAKER_TAG_PATTERN = re.compile(r"[（(]\s*S\d+\s*[)）]")

_AI_MALFORMED_SPEAKER_PATTERN = re.compile(r"<\s*S\d+\s*>", re.IGNORECASE)

_AI_DIALOGUE_OPEN_PATTERN = re.compile(r"<d(?:\s[^>]{0,40})?>", re.IGNORECASE)

_AI_DIALOGUE_CLOSE_PATTERN = re.compile(r"</d>", re.IGNORECASE)

_AI_DIALOGUE_LANG_PATTERN = re.compile(
    r"<d>\s*\[[^\]\n]{1,40}\]",
    re.IGNORECASE,
)

_AI_FRAME_ALIGNMENT_PATTERN = re.compile(
    r"关键帧对齐|Keyframe\s+alignment",
    re.IGNORECASE,
)

_AI_H3_FIELD_TOKEN_PATTERN = re.compile(
    r"\b(?:subject_definitions|summary|retention_analysis|detailed_description|"
    r"integrated_multimodal_description|overall_soundscape|non_diegetic_music)\b",
    re.IGNORECASE,
)

_AI_REFERENCE_TAG_PATTERN = re.compile(
    r"<(?:Picture|Subject)\s+\d+>", re.IGNORECASE
)

_AI_DURATION_DECLARATION_PATTERN = re.compile(
    r"\b(\d{1,2})\s+seconds?\s+long\b", re.IGNORECASE
)

_AI_THROUGH_TIMESTAMP_PATTERN = re.compile(
    r"\bthrough\s+(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\b", re.IGNORECASE
)

_AI_UNBROKEN_TAKE_PATTERN = re.compile(
    r"\b(?:one\s+continuous\s+unbroken\s+take|unbroken\s+take|no\s+cuts)\b",
    re.IGNORECASE,
)

_AI_ASPECT_PATTERN = re.compile(r"\b(?:9:16|16:9|4:3|1:1|2\.39:1|21:9)\b")

_AI_VISUAL_TIER_PATTERNS = {
    "live-action": re.compile(
        r"\b(?:live[- ]action|photorealistic|real[- ]world\s+footage)\b",
        re.IGNORECASE,
    ),
    "3DCG": re.compile(
        r"\b(?:3d\s*cg|cg3d|cgi|3d\s+render(?:ed|ing)?)\b",
        re.IGNORECASE,
    ),
    "cel-shaded": re.compile(
        r"\b(?:cel[- ]shaded|anime[- ]style|2d\s+anime|toon[- ]shaded)\b",
        re.IGNORECASE,
    ),
}

_AI_META_LEAK_PATTERN = re.compile(
    r"\bFACS\b|\bAU\d{1,2}\b|\bnegative_prompt\b|\badditional_[a-z_]*\b|"
    r"优化后的提示词|优化后的\s*prompt|生成的提示词|提示词[：:]|Prompt[：:]",
    re.IGNORECASE,
)

_AI_SENTENCE_SPLIT_PATTERN = re.compile(r"(?<=[.!?。！？])\s+")

_AI_NEGATIVE_CLAUSE_PATTERN = re.compile(
    r"不要|禁止|避免|不得|切勿|别(?:要|让|把)?|"
    r"\b(?:do\s+not|don't|never|avoid|refrain\s+from|without)\b",
    re.IGNORECASE,
)

_AI_REFERENCE_WORKFLOWS = frozenset({"character", "reference"})

def split_ai_prompt_beats(value: Any) -> list[str]:
    text = str(value or "").replace("\r\n", "\n").replace("\r", "\n")
    return [
        part.strip()
        for part in _AI_VALID_SEPARATOR_PATTERN.split(text)
        if part.strip()
    ]

def ai_prompt_segment_count(value: Any) -> int:
    return max(1, len(split_ai_prompt_beats(value)))

def has_bare_ai_prompt_separator(value: Any) -> bool:
    return bool(_AI_BARE_SEPARATOR_PATTERN.search(str(value or "")))

def parse_ai_prompt_sections(beat: str) -> list[tuple[str, str]]:
    text = str(beat or "").replace("\r\n", "\n").replace("\r", "\n")
    matches = list(_AI_H3_SECTION_HEADER_PATTERN.finditer(text))
    sections: list[tuple[str, str]] = []
    for index, match in enumerate(matches):
        end = matches[index + 1].start() if index + 1 < len(matches) else len(text)
        sections.append((match.group(1), text[match.end() : end].strip()))
    return sections

def ai_prompt_section_names(value: Any) -> list[str]:
    names: list[str] = []
    for beat in split_ai_prompt_beats(value) or [str(value or "")]:
        names.extend(name for name, _ in parse_ai_prompt_sections(beat))
    return names

def ai_prompt_schema(value: Any) -> tuple[str, ...] | None:
    beats = split_ai_prompt_beats(value) or [str(value or "").strip()]
    schemas: list[tuple[str, ...]] = []
    for beat in beats:
        names = tuple(name for name, _ in parse_ai_prompt_sections(beat))
        if names:
            schemas.append(names)
    if not schemas:
        return None
    if schemas[0] in (H3_BASIC_SECTIONS, H3_REFERENCE_SECTIONS) and all(
        schema == schemas[0] for schema in schemas
    ):
        return schemas[0]
    return None

def requested_ai_segment_count(value: Any) -> int | None:
    text = str(value or "").strip()
    if not text:
        return None
    match = re.search(
        r"(?:分成|分为|拆成|拆为|划分成|划为|切成|切为)\s*"
        r"([0-9]+|[一二两三四五六七八九十]+)\s*"
        r"(?:个|段|镜|镜头|部分)",
        text,
    )
    if not match:
        match = re.search(
            r"([0-9]+)\s*(?:shots?|segments?|parts?)",
            text,
            re.IGNORECASE,
        )
    if not match:
        return None
    raw = match.group(1)
    if raw.isdigit():
        count = int(raw)
    else:
        count = _AI_SEGMENT_COUNT_WORDS.get(raw, 0)
    return count if 1 < count <= 20 else None

def ai_generate_allows_segments(value: Any) -> bool:
    text = str(value or "").strip()
    return bool(requested_ai_segment_count(text)) or bool(
        _AI_SEGMENT_INSTRUCTION_PATTERN.search(text)
    )

def ai_output_language_ok(value: Any, language: str) -> bool:
    text = str(value or "")
    if not text.strip():
        return True
    visible = _AI_DIALOGUE_TAG_PATTERN.sub("", text)
    if language == "en":
        return not _CJK_PATTERN.search(visible)
    prose = _AI_TECHNICAL_TOKEN_PATTERN.sub(" ", visible)
    return bool(_CJK_PATTERN.search(prose)) and not _AI_NON_CHINESE_WORD_PATTERN.search(prose)

def ai_prompt_invalid_retention_words(
    value: Any,
    allowed: set[str] | list[str] | tuple[str, ...] | None = None,
) -> list[str]:
    text = str(value or "")
    valid = {str(item).lower() for item in allowed} if allowed is not None else set(H3_RETENTION_KEYWORDS)
    invalid = {
        match.group(0).lower()
        for match in _AI_RETENTION_TOKEN_PATTERN.finditer(text)
        if match.group(0).lower() not in valid
    }
    return sorted(invalid)

def _parse_ai_timestamp(
    minutes: str,
    seconds: str,
    fraction: str | None,
) -> float | None:
    try:
        minute_value = int(minutes)
        second_value = int(seconds)
    except (TypeError, ValueError):
        return None
    if minute_value > 59 or second_value > 59:
        return None
    fraction_text = str(fraction or "0")
    milliseconds = int(fraction_text.ljust(3, "0")[:3])
    return minute_value * 60 + second_value + milliseconds / 1000.0

def _ai_timeline_issues(
    text: str,
    messages: dict[str, str] | None = None,
) -> list[str]:
    messages = REGISTRY.issue_messages() if messages is None else messages
    if not (TIMELINE_ISSUE_KEYS & messages.keys()):
        return []
    issues: list[str] = []
    depths: list[int] = []
    depth = 0
    for character in text:
        depths.append(depth)
        if character in "(（":
            depth += 1
        elif character in ")）":
            depth = max(0, depth - 1)
    markers = [
        match
        for match in _AI_SHOT_MARKER_PATTERN.finditer(text)
        if depths[match.start()] == 0
    ]
    grouped: dict[str, list[re.Match[str]]] = {}
    for match in markers:
        grouped.setdefault(match.group(1), []).append(match)
    for kind, group in grouped.items():
        label = "Shot" if kind.lower() == "shot" else "Segment"
        numbers = [int(match.group(2)) for match in group]
        if len(set(numbers)) != len(numbers):
            issues.append(_issue(messages, "timeline_duplicate_number", label=label))
        elif numbers != list(range(1, len(numbers) + 1)):
            issues.append(_issue(messages, "timeline_non_sequential", label=label))
        timestamps: list[tuple[int, float]] = []
        for index, match in enumerate(group):
            end = (
                group[index + 1].start()
                if index + 1 < len(group)
                else len(text)
            )
            chunk = text[match.end() : end]
            timestamp_match = re.match(
                r"\s*" + _AI_AT_TIMESTAMP_PATTERN.pattern,
                chunk,
                re.IGNORECASE,
            )
            if not timestamp_match:
                continue
            number = int(match.group(2))
            value = _parse_ai_timestamp(
                timestamp_match.group(1),
                timestamp_match.group(2),
                timestamp_match.group(3),
            )
            if value is None:
                issues.append(
                    _issue(messages, "timeline_invalid_timestamp", label=label, number=number)
                )
                continue
            timestamps.append((number, value))
        if timestamps:
            first_number, first_time = timestamps[0]
            if first_number == 1 and abs(first_time) > 1e-6:
                issues.append(_issue(messages, "timeline_must_start_zero", label=label))
            previous_time = first_time
            for number, value in timestamps[1:]:
                if value <= previous_time:
                    issues.append(
                        _issue(messages, "timeline_not_increasing", label=label, number=number)
                    )
                previous_time = value
    ranges: list[tuple[float, float]] = []
    for match in _AI_RANGE_TIMESTAMP_PATTERN.finditer(text):
        start = _parse_ai_timestamp(
            match.group(1),
            match.group(2),
            match.group(3),
        )
        end = _parse_ai_timestamp(
            match.group(4),
            match.group(5),
            match.group(6),
        )
        if start is None or end is None:
            issues.append(_issue(messages, "timeline_invalid_range"))
            continue
        if end <= start:
            issues.append(_issue(messages, "timeline_range_order"))
            continue
        ranges.append((start, end))
    for (_, previous_end), (start, _) in zip(ranges, ranges[1:]):
        if start < previous_end - 1e-6:
            issues.append(_issue(messages, "timeline_range_overlap"))
        elif abs(start - previous_end) > 1e-6:
            issues.append(_issue(messages, "timeline_range_gap"))
    return [item for item in issues if item]

def _ai_dialogue_issues(
    text: str,
    messages: dict[str, str] | None = None,
) -> list[str]:
    messages = REGISTRY.issue_messages() if messages is None else messages
    if not (DIALOGUE_ISSUE_KEYS & messages.keys()):
        return []
    issues: list[str] = []
    malformed = sorted(
        {
            match.group(0)
            for match in _AI_MALFORMED_SPEAKER_PATTERN.finditer(text)
        }
    )
    if malformed:
        issues.append(
            _issue(messages, "dialogue_malformed_speaker", matches="、".join(malformed))
        )
    speaker_count = len(_AI_SPEAKER_TAG_PATTERN.findall(text))
    open_tags = list(_AI_DIALOGUE_OPEN_PATTERN.finditer(text))
    close_tags = list(_AI_DIALOGUE_CLOSE_PATTERN.finditer(text))
    if open_tags:
        if len(open_tags) != len(close_tags):
            issues.append(_issue(messages, "dialogue_unclosed_tag"))
        for match in open_tags:
            if not _AI_DIALOGUE_LANG_PATTERN.match(text, match.start()):
                issues.append(_issue(messages, "dialogue_missing_language"))
                break
        for match in re.finditer(
            r"<d(?:\s[^>]{0,40})?>([\s\S]*?)</d>",
            text,
            re.IGNORECASE,
        ):
            body = match.group(1)
            body = re.sub(r"^\s*\[[^\]\n]{1,40}\]", "", body).strip()
            if not body:
                issues.append(_issue(messages, "dialogue_empty"))
                break
        if not speaker_count:
            issues.append(_issue(messages, "dialogue_missing_speaker"))
    elif speaker_count:
        issues.append(_issue(messages, "dialogue_missing_tag"))
    return [item for item in issues if item]


def _format_ai_timestamp(seconds: float) -> str:
    total_ms = int(round(seconds * 1000))
    minutes, rest = divmod(total_ms, 60000)
    secs, milliseconds = divmod(rest, 1000)
    return f"{minutes:02d}:{secs:02d}.{milliseconds:03d}"


def _ai_craft_issues(
    text: str,
    messages: dict[str, str] | None = None,
) -> list[str]:
    """Check first-sentence framing, duration closure and prompt-executability craft."""
    messages = REGISTRY.issue_messages() if messages is None else messages
    if not (CRAFT_ISSUE_KEYS & messages.keys()):
        return []
    issues: list[str] = []
    opening = text[:400]
    declared = _AI_DURATION_DECLARATION_PATTERN.search(opening)
    declared_seconds: float | None = None
    if declared:
        declared_seconds = float(int(declared.group(1)))
        if not 4 <= declared_seconds <= 15:
            issues.append(
                _issue(messages, "duration_out_of_range", seconds=declared.group(1))
            )
        if not _AI_ASPECT_PATTERN.search(opening):
            issues.append(_issue(messages, "aspect_ratio_missing"))
        shot_numbers = [
            int(match.group(2)) for match in _AI_SHOT_MARKER_PATTERN.finditer(text)
        ]
        if shot_numbers and max(shot_numbers) == 1 and not _AI_UNBROKEN_TAKE_PATTERN.search(text):
            issues.append(_issue(messages, "one_take_marker_missing"))
        through_matches = list(_AI_THROUGH_TIMESTAMP_PATTERN.finditer(text))
        if through_matches and 4 <= declared_seconds <= 15:
            last = through_matches[-1]
            actual = _parse_ai_timestamp(
                last.group(1), last.group(2), last.group(3)
            )
            if actual is not None and abs(actual - declared_seconds) > 1e-6:
                issues.append(
                    _issue(
                        messages,
                        "duration_closure_mismatch",
                        expected=_format_ai_timestamp(declared_seconds),
                        actual=_format_ai_timestamp(actual),
                    )
                )
    tiers = [
        name for name, pattern in _AI_VISUAL_TIER_PATTERNS.items()
        if pattern.search(text)
    ]
    if len(tiers) > 1:
        issues.append(_issue(messages, "visual_tier_mixed"))
    leaks = sorted({match.group(0) for match in _AI_META_LEAK_PATTERN.finditer(text)})
    if leaks:
        issues.append(_issue(messages, "meta_prompt_leak", matches="、".join(leaks)))
    sections = dict(parse_ai_prompt_sections(text))
    description = sections.get("integrated_multimodal_description", "")
    soundscape = sections.get("overall_soundscape", "")
    if description and soundscape:
        desc_sentences = {
            re.sub(r"\s+", " ", part).strip().casefold()
            for part in _AI_SENTENCE_SPLIT_PATTERN.split(description)
            if len(part.strip()) >= 30
        }
        sound_sentences = {
            re.sub(r"\s+", " ", part).strip().casefold()
            for part in _AI_SENTENCE_SPLIT_PATTERN.split(soundscape)
            if len(part.strip()) >= 30
        }
        if desc_sentences & sound_sentences:
            issues.append(_issue(messages, "soundscape_duplication"))
    return [item for item in issues if item]


def _ai_phase_issues(
    text: str,
    messages: dict[str, str] | None = None,
) -> list[str]:
    """Flag negative-constraint pileups that should be positive phase boundaries."""
    messages = REGISTRY.issue_messages() if messages is None else messages
    if not (PHASE_ISSUE_KEYS & messages.keys()):
        return []
    count = len(_AI_NEGATIVE_CLAUSE_PATTERN.findall(text))
    if count < 3:
        return []
    issue = _issue(messages, "negative_constraint_pileup", count=count)
    return [issue] if issue else []


def _ai_frame_alignment_instruction(
    *,
    language: str,
    seconds: float,
    first_frame: bool,
    last_frame: bool,
    messages: dict[str, str] | None = None,
) -> str:
    messages = REGISTRY.issue_messages() if messages is None else messages
    seconds_label = f"{seconds:.2f}" if seconds > 0 else ""
    suffix = "en" if language == "en" else "zh"
    if first_frame and last_frame and seconds_label:
        key = f"frame_alignment_both_{suffix}"
    elif first_frame and not last_frame:
        key = f"frame_alignment_first_{suffix}"
    elif last_frame and not first_frame and seconds_label:
        key = f"frame_alignment_last_{suffix}"
    else:
        key = f"frame_alignment_generic_{suffix}"
    return _issue(messages, key, seconds=seconds_label)


def _ai_h3_beat_issues(
    beat: str,
    *,
    require_sections: bool,
    required_schema: str = "",
    required_sections: tuple[str, ...] | None = None,
    messages: dict[str, str] | None = None,
) -> tuple[list[str], tuple[str, ...] | None]:
    messages = REGISTRY.issue_messages() if messages is None else messages
    if not (SCHEMA_ISSUE_KEYS & messages.keys()):
        return [], None
    sections = parse_ai_prompt_sections(beat)
    if not sections:
        if required_schema == "reference":
            return [_issue(messages, "h3_missing_reference_sections")], None
        return (
            [_issue(messages, "h3_missing_any_sections")]
            if require_sections
            else []
        ), None
    names = tuple(name for name, _ in sections)
    issues: list[str] = []
    duplicate_names = sorted(
        {name for name in names if names.count(name) > 1}
    )
    if duplicate_names:
        issues.append(
            _issue(messages, "h3_duplicate_fields", names="、".join(duplicate_names))
        )
    reference_only = {
        "subject_definitions",
        "summary",
        "retention_analysis",
        "detailed_description",
    }
    if required_sections:
        expected = required_sections
    elif required_schema == "reference":
        expected = H3_REFERENCE_SECTIONS
    elif required_schema == "basic":
        expected = H3_BASIC_SECTIONS
    else:
        expected = (
            H3_REFERENCE_SECTIONS
            if reference_only.intersection(names)
            else H3_BASIC_SECTIONS
        )
    missing = [name for name in expected if name not in names]
    unexpected = [name for name in names if name not in expected]
    if missing:
        issues.append(_issue(messages, "h3_missing_fields", names="、".join(missing)))
    if unexpected:
        issues.append(
            _issue(
                messages,
                "h3_mixed_schemas",
                names="、".join(sorted(set(unexpected))),
            )
        )
    if (
        not duplicate_names
        and not missing
        and not unexpected
        and names != expected
    ):
        issues.append(
            _issue(messages, "h3_wrong_order", names=" → ".join(expected))
        )
    for name, content in sections:
        if not content.strip():
            issues.append(_issue(messages, "h3_empty_field", name=name))
    schema = (
        names
        if names in (H3_BASIC_SECTIONS, H3_REFERENCE_SECTIONS)
        else None
    )
    return [item for item in issues if item], schema

def ai_prompt_validation_issues(
    value: Any,
    *,
    language: str = "zh",
    source_prompt: str = "",
    mode: str = "optimize",
    explicit_segments: int | None = None,
    require_sections: bool = True,
    required_schema: str = "",
    require_frame_alignment: bool = False,
    forbid_sections: bool = False,
    require_nondiegetic_na: bool = False,
    forbid_reference_tags: bool = False,
    constraints: dict[str, Any] | None = None,
    issue_messages: dict[str, str] | None = None,
) -> list[str]:
    messages = REGISTRY.issue_messages() if issue_messages is None else dict(issue_messages)
    if constraints is None:
        constraints = {}
        guard_required_sections: tuple[str, ...] = ()
    else:
        guard = guard_flags(
            constraints,
            source_has_sections=bool(ai_prompt_section_names(source_prompt)),
        )
        require_sections = guard["require_sections"]
        required_schema = guard["required_schema"]
        require_frame_alignment = guard["require_frame_alignment"]
        forbid_sections = guard["forbid_sections"]
        require_nondiegetic_na = guard["require_nondiegetic_na"]
        forbid_reference_tags = guard["forbid_reference_tags"]
        guard_required_sections = guard["required_sections"]
    max_chars = int(constraints.get("max_chars", H3_PROMPT_MAX_CHARS))
    retention_tokens = constraints.get("retention_tokens") or [
        "fully_preserved",
        "partially_preserved",
        "attribute_transfer",
        "weak_reference",
    ]
    text = str(value or "")
    issues: list[str] = []
    if not text.strip():
        empty = _issue(messages, "empty_prompt")
        return [empty] if empty else []
    if len(text) > max_chars:
        issues.append(_issue(messages, "max_chars_exceeded", max_chars=max_chars))
    if has_bare_ai_prompt_separator(text):
        issues.append(_issue(messages, "bare_separator"))
    if not ai_output_language_ok(text, language):
        language_label = "English" if language == "en" else "简体中文"
        issues.append(
            _issue(messages, "output_language_wrong", language_label=language_label)
        )
    segments = ai_prompt_segment_count(text)
    if explicit_segments and segments != explicit_segments:
        issues.append(
            _issue(
                messages,
                "explicit_segments_mismatch",
                count=explicit_segments,
                actual=segments,
            )
        )
    source_names: list[str] = []
    source_schema: tuple[str, ...] | None = None
    if mode == "optimize":
        source_prompt = str(source_prompt or "")
        if source_prompt:
            source_segments = ai_prompt_segment_count(source_prompt)
            if segments != source_segments:
                issues.append(
                    _issue(
                        messages,
                        "segment_structure_changed",
                        source=source_segments,
                        actual=segments,
                    )
                )
        source_names = ai_prompt_section_names(source_prompt)
        source_schema = ai_prompt_schema(source_prompt)
    if (
        require_frame_alignment
        and (FRAME_ALIGNMENT_MISSING_KEYS & messages.keys())
        and not _AI_FRAME_ALIGNMENT_PATTERN.search(text)
    ):
        key = "frame_alignment_missing_en" if language == "en" else "frame_alignment_missing_zh"
        issues.append(_issue(messages, key))
    invalid_retention = ai_prompt_invalid_retention_words(text, allowed=retention_tokens)
    if invalid_retention:
        issues.append(
            _issue(
                messages,
                "invalid_retention_words",
                words="、".join(invalid_retention),
                allowed="、".join(str(token) for token in retention_tokens),
            )
        )
    beats = split_ai_prompt_beats(text)
    if not beats and text.strip():
        beats = [text.strip()]
    first_beat_schema: tuple[str, ...] | None = None
    for index, beat in enumerate(beats, start=1):
        prefix = f"第 {index} 段" if len(beats) > 1 else ""
        beat_issues, beat_schema = _ai_h3_beat_issues(
            beat,
            require_sections=require_sections or bool(source_names),
            required_schema=required_schema,
            required_sections=guard_required_sections or None,
            messages=messages,
        )
        beat_sections = parse_ai_prompt_sections(beat)
        if forbid_sections and _AI_H3_FIELD_TOKEN_PATTERN.search(beat):
            beat_issues.append(_issue(messages, "forbid_sections"))
        if require_nondiegetic_na:
            for section_name, section_content in beat_sections:
                if (
                    section_name == "non_diegetic_music"
                    and section_content.strip().upper() != "N/A"
                ):
                    beat_issues.append(_issue(messages, "require_nondiegetic_na"))
        if forbid_reference_tags:
            bad_tags = sorted(
                {
                    match.group(0)
                    for match in _AI_REFERENCE_TAG_PATTERN.finditer(beat)
                }
            )
            if bad_tags:
                beat_issues.append(
                    _issue(messages, "forbid_reference_tags", tags="、".join(bad_tags))
                )
        beat_issues.extend(_ai_dialogue_issues(beat, messages))
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in beat_issues
            if issue
        )
        if beat_schema:
            if first_beat_schema is None:
                first_beat_schema = beat_schema
            elif beat_schema != first_beat_schema:
                message = _issue(messages, "beat_schema_mismatch")
                if message:
                    issues.append(f"{prefix}：{message}" if prefix else message)
        if source_schema and beat_schema and beat_schema != source_schema:
            message = _issue(messages, "source_schema_mismatch")
            if message:
                issues.append(f"{prefix}：{message}" if prefix else message)
        timeline_issues = _ai_timeline_issues(beat, messages)
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in timeline_issues
            if issue
        )
        craft_issues = _ai_craft_issues(beat, messages)
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in craft_issues
            if issue
        )
        phase_issues = _ai_phase_issues(beat, messages)
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in phase_issues
            if issue
        )
    if mode == "optimize" and source_names:
        output_names = set(ai_prompt_section_names(text))
        missing_source = list(
            dict.fromkeys(
                name for name in source_names if name not in output_names
            )
        )
        missing_prefix = messages.get("h3_missing_fields", "").split("{", 1)[0]
        if missing_source and not (
            missing_prefix and any(missing_prefix in issue for issue in issues)
        ):
            issues.append(
                _issue(messages, "missing_source_fields", names="、".join(missing_source))
            )
    return [item for item in issues if item]

_CANVAS_MENTION_PATTERN = re.compile(r"[@＠](?:图|文)\d{1,3}(?!\d)")


def restore_canvas_mentions(text: str, tokens: list[str]) -> str:
    """Deterministically restore canvas @mention tokens in their original order.

    Small models sometimes rewrite or drop @图N/@文N tokens even when the skill
    forbids it. Rewrite tokens in place (rather than re-inserting by text offset)
    so the surrounding sentence stays natural, then append any missing tokens.
    """
    ordered = [str(token) for token in dict.fromkeys(tokens or []) if str(token)][:16]
    if not ordered:
        return text
    matches = list(_CANVAS_MENTION_PATTERN.finditer(text))
    if not matches:
        return f"{' '.join(ordered)} {text.strip()}".strip()
    parts: list[str] = []
    cursor = 0
    for index, match in enumerate(matches):
        parts.append(text[cursor:match.start()])
        if index < len(ordered):
            parts.append(ordered[index])
        cursor = match.end()
    parts.append(text[cursor:])
    result = "".join(parts)
    if len(matches) < len(ordered):
        result = f"{result.strip()} {' '.join(ordered[len(matches):])}".strip()
    return re.sub(r"[ \t]{2,}", " ", result).strip()


def normalize_explicit_ai_segments(value: Any, count: int | None) -> str:
    text = str(value or "").strip()
    if not count or count < 2 or ai_prompt_segment_count(text) == count:
        return text
    blocks = [
        re.sub(r"\s*\|+\s*", " ", block).strip()
        for block in re.split(r"\n\s*\n+", text)
        if block.strip()
    ]
    if len(blocks) != count:
        return text
    return " || ".join(blocks)

def build_ai_prompt_messages(
    payload: dict[str, Any],
    skill_ids: list[str] | None = None,
    *,
    registry: Any = None,
    exclusive: bool = False,
) -> list[dict[str, str]]:
    """Compose system/user messages from declarative prompt skills."""
    registry = registry or REGISTRY
    ctx = PromptContext.from_payload(payload)
    system_skills = registry.select(ctx, skill_ids, exclusive=exclusive)
    system = registry.render(ctx, system_skills)
    if ctx.mode == "optimize":
        user = "\n".join(
            [
                *ctx.context_lines,
                f"补充优化要求：{ctx.instruction or '无'}",
                "",
                "待优化提示词：",
                ctx.prompt,
            ]
        )
    else:
        user = "\n".join(
            [
                *ctx.context_lines,
                f"一句话创意：{ctx.instruction}",
                "",
                "请直接输出最终提示词。",
            ]
        )
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]


def build_ai_storyboard_messages(
    payload: dict[str, Any],
    skill_ids: list[str] | None = None,
    *,
    registry: Any = None,
    exclusive: bool = False,
) -> list[dict[str, str]]:
    """Compose drama script-splitting messages from declarative prompt skills."""
    registry = registry or REGISTRY
    ctx = PromptContext.from_payload(payload)
    selected = registry.select(
        ctx, skill_ids or ["task.storyboard-split"], exclusive=exclusive
    )
    system = registry.render(ctx, selected)
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n".join(ctx.context_lines)},
    ]


EPISODE_DURATION_PRESETS: dict[int, dict[str, int]] = {
    45: {"shots": 8, "seconds_min": 3, "seconds_max": 6},
    60: {"shots": 10, "seconds_min": 4, "seconds_max": 8},
    90: {"shots": 12, "seconds_min": 6, "seconds_max": 8},
}


def resolve_episode_pacing(
    episode_seconds: Any = None,
    shot_count: Any = None,
) -> dict[str, int]:
    """Resolve target episode duration into shot count and per-shot seconds range.

    Legacy callers that only pass shot_count keep episode_seconds=0 and 2-8s shots.
    """
    try:
        raw_duration = int(float(episode_seconds))
    except (TypeError, ValueError):
        raw_duration = 0
    try:
        raw_shots = int(shot_count) if shot_count is not None else 0
    except (TypeError, ValueError):
        raw_shots = 0

    if raw_duration >= 15:
        duration = min(EPISODE_DURATION_PRESETS, key=lambda key: abs(key - raw_duration))
        preset = EPISODE_DURATION_PRESETS[duration]
        if 1 <= raw_shots <= 12 and raw_shots != preset["shots"]:
            average = duration / raw_shots
            seconds_min = max(1, int(round(average * 0.75)))
            seconds_max = min(15, max(seconds_min + 1, int(round(average * 1.25))))
            resolved_shots = raw_shots
        else:
            seconds_min = preset["seconds_min"]
            seconds_max = preset["seconds_max"]
            resolved_shots = preset["shots"]
        return {
            "episode_seconds": duration,
            "shot_count": resolved_shots,
            "seconds_min": seconds_min,
            "seconds_max": seconds_max,
            "script_min": duration * 10,
            "script_max": duration * 20,
        }

    legacy_shots = raw_shots if raw_shots > 0 else 6
    return {
        "episode_seconds": 0,
        "shot_count": min(12, max(1, legacy_shots)),
        "seconds_min": 2,
        "seconds_max": 8,
        "script_min": 600,
        "script_max": 1200,
    }


def build_ai_drama_plan_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    """Build messages for a structured multi-episode series plan."""
    idea = str(payload.get("idea") or "").strip()
    style = str(payload.get("style") or "").strip()
    genre = str(payload.get("genre") or "").strip()
    aspect = str(payload.get("aspect") or "").strip()
    episode_count = int(payload.get("episode_count") or 1)
    pacing = resolve_episode_pacing(
        payload.get("episode_seconds"),
        payload.get("shots_per_episode") or payload.get("shot_count"),
    )
    shot_count = pacing["shot_count"]
    if pacing["episode_seconds"]:
        capacity_line = (
            f"整部短剧按每集约 {pacing['episode_seconds']} 秒、约 {shot_count} 个镜头"
            f"（单镜 {pacing['seconds_min']}-{pacing['seconds_max']} 秒）的节奏设计剧情容量，"
            "但本阶段不要输出剧本或分镜。"
        )
    else:
        capacity_line = f"整部短剧按每集约 {shot_count} 个镜头的节奏设计剧情容量，但本阶段不要输出剧本或分镜。"
    system = "\n".join(
        [
            f"你是短剧总编剧和策划。根据用户创意规划一部 {episode_count} 集短剧的系列设定与分集大纲；只输出一个 JSON 对象，不要输出 Markdown 或解释。",
            "JSON 必须包含且只包含这些字段：",
            "title（短剧名，2-20 个汉字）、logline（整部短剧的一句话梗概）、style（统一影像风格）、genre（题材与时代）、aspect（画面比例）、",
            "characters（数组，元素字段 name、description、appearance）、scenes（数组，元素字段 name、description）、",
            f"episodes（恰好 {episode_count} 集，元素字段 number、title、synopsis、hook；synopsis 写本集剧情梗概，hook 写结尾悬念）、",
            "episodes 每集 title 不超过 12 字、synopsis 30-70 字、hook 不超过 30 字，确保多集规划能一次完整输出。",
            capacity_line,
            "所有分集共用同一套角色、场景和视觉风格；主线逐集升级，冲突和人物关系持续推进，前后设定不能矛盾。",
            "角色 description 写身份与目标，appearance 写可稳定复用的年龄、发型、服装和体貌；场景 description 写空间、陈设与光线。",
            "所有字段使用简体中文，角色名和场景名保持完全一致。",
        ]
    )
    user_lines = [
        f"故事创意：{idea}",
        f"目标集数：{episode_count}",
    ]
    if pacing["episode_seconds"]:
        user_lines.append(f"每集目标时长：约 {pacing['episode_seconds']} 秒")
    if style:
        user_lines.append(f"偏好风格：{style}")
    if genre:
        user_lines.append(f"题材与时代：{genre}")
    if aspect:
        user_lines.append(f"画面比例：{aspect}")
    user_lines.extend(["", "请直接输出 JSON 对象。"])
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n".join(user_lines)},
    ]


def build_ai_drama_episode_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    """Build messages for one episode script and shots from a fixed series plan."""
    idea = str(payload.get("idea") or "").strip()
    plan = payload.get("plan") if isinstance(payload.get("plan"), dict) else {}
    pacing = resolve_episode_pacing(
        payload.get("episode_seconds") or plan.get("episode_seconds"),
        payload.get("shot_count") or plan.get("shots_per_episode"),
    )
    shot_count = pacing["shot_count"]
    plan_context = {
        "title": str(plan.get("title") or ""),
        "logline": str(plan.get("logline") or ""),
        "style": str(plan.get("style") or ""),
        "genre": str(plan.get("genre") or ""),
        "aspect": str(plan.get("aspect") or ""),
        "characters": [
            {
                "name": str(item.get("name") or ""),
                "description": str(item.get("description") or ""),
                "appearance": str(item.get("appearance") or ""),
            }
            for item in (plan.get("characters") if isinstance(plan.get("characters"), list) else [])
            if isinstance(item, dict)
        ],
        "scenes": [
            {
                "name": str(item.get("name") or ""),
                "description": str(item.get("description") or ""),
            }
            for item in (plan.get("scenes") if isinstance(plan.get("scenes"), list) else [])
            if isinstance(item, dict)
        ],
        "episodes": [
            {
                "number": item.get("number"),
                "title": str(item.get("title") or ""),
                "synopsis": str(item.get("synopsis") or ""),
                "hook": str(item.get("hook") or ""),
            }
            for item in (plan.get("episodes") if isinstance(plan.get("episodes"), list) else [])
            if isinstance(item, dict)
        ],
    }
    plan_json = json.dumps(plan_context, ensure_ascii=False, separators=(",", ":"))
    episodes = plan_context["episodes"]
    raw_episode = payload.get("episode") if isinstance(payload.get("episode"), dict) else {}
    try:
        episode_number = int(raw_episode.get("number") or payload.get("episode_number") or 1)
    except (TypeError, ValueError):
        episode_number = 1
    episode_number = max(1, episode_number)
    episode_context = next(
        (item for item in episodes if item.get("number") == episode_number),
        episodes[episode_number - 1] if episode_number <= len(episodes) else {},
    )
    if raw_episode:
        episode_context = {
            "number": episode_number,
            "title": str(raw_episode.get("title") or episode_context.get("title") or ""),
            "synopsis": str(raw_episode.get("synopsis") or episode_context.get("synopsis") or ""),
            "hook": str(raw_episode.get("hook") or episode_context.get("hook") or ""),
        }
    previous_episode = payload.get("previous_episode")
    if not isinstance(previous_episode, dict):
        previous_episode = next(
            (item for item in episodes if item.get("number") == episode_number - 1),
            {},
        )
    previous_json = json.dumps(previous_episode, ensure_ascii=False, separators=(",", ":"))
    episode_json = json.dumps(episode_context, ensure_ascii=False, separators=(",", ":"))
    state_carry = str(payload.get("state_carry") or "").strip()[:4000]
    current_script = str(payload.get("current_script") or "").strip()[:12000]
    episode_label = f"第 {episode_number} 集"
    continuity_line = (
        "必须承接上一集结尾钩子，同时推进本集冲突，不能重置人物关系或已经发生的事件。"
        if episode_number > 1
        else "这是第一集，需要建立人物、核心冲突和本集结尾钩子。"
    )
    if pacing["episode_seconds"]:
        script_spec = (
            f"script（{episode_label}可继续修改的详细剧本，{pacing['script_min']}-{pacing['script_max']} 字，"
            "包含场次、动作和台词，必须完成本集 synopsis 并落到 hook，台词长度需能在目标时长内说完）。"
        )
        seconds_line = (
            f"镜头之间要有清楚的剧情推进和视觉承接，seconds 为 {pacing['seconds_min']}-{pacing['seconds_max']} 的数字，"
            f"且本集所有镜头 seconds 之和需接近 {pacing['episode_seconds']} 秒（允许上下 10% 浮动），dialogue 没有台词时用空字符串。"
        )
    else:
        script_spec = f"script（{episode_label}可继续修改的详细剧本，600-1200 字，包含场次、动作和台词，必须完成本集 synopsis 并落到 hook）。"
        seconds_line = "镜头之间要有清楚的剧情推进和视觉承接，seconds 为 2-8 的数字，dialogue 没有台词时用空字符串。"
    system = "\n".join(
        [
            f"你是短剧编剧和分镜师。严格基于已确定的系列规划，生成{episode_label}详细剧本与分镜；只输出一个 JSON 对象，不要输出 Markdown 或解释。",
            "JSON 必须包含且只包含 script 和 shots 字段：",
            script_spec,
            f"shots（恰好 {shot_count} 个镜头，元素字段 prompt、dialogue、characters、scene、seconds、entry_state、exit_state、transition、risk_flags、wardrobe）。",
            continuity_line,
            "如果提供了剧情状态承接或本集已有草稿，必须优先保持其中的人物状态、伤势、服装、时间、关系和关键设定。",
            "不要改动系列标题、角色、场景、分集数量或后续分集规划。",
            "prompt 写主体动作、景别、机位、光线、环境与同步声音（环境底噪、动作音效），不重复角色固定外貌；characters 只填规划 characters 中的名字，scene 只填规划 scenes 中的场景名。",
            "每镜补施工图字段：entry_state（进入时人物位置、姿态、服装与道具状态）、exit_state（结束时状态，必须成为下一镜的 entry_state）、transition（与上一镜衔接方式：尾帧延续/动作接续/声音桥接/硬切，第一镜为空）、risk_flags（风险标注数组，从「多人同框」「手部特写」「侧脸或背面」「大幅运动」「换装」「表情特写」中按实选取，无则空数组）、wardrobe（相对角色当前造型的换装说明，无换装则空字符串）。",
            "dialogue 有台词时按「角色名 (S1)：<d>[Chinese]逐字台词</d>」格式填写，同一镜第二个说话人用 (S2)；没有台词用空字符串。",
            seconds_line,
            "所有内容使用简体中文，角色名和场景名与系列规划完全一致。",
        ]
    )
    user_lines = [
        f"原始故事创意：{idea}",
        "系列规划：",
        plan_json,
        "当前分集：",
        episode_json,
    ]
    if episode_number > 1 and previous_episode:
        user_lines.extend(["上一集：", previous_json])
    if state_carry:
        user_lines.extend(["必须延续的剧情状态：", state_carry])
    if current_script:
        user_lines.extend(["本集已有草稿或备注（优先保持其中设定）：", current_script])
    if pacing["episode_seconds"]:
        user_lines.append(f"本集目标时长：约 {pacing['episode_seconds']} 秒")
    user_lines.extend([
        f"本集目标镜头数：{shot_count}",
        "",
        f"请生成{episode_label}详细剧本和分镜。",
    ])
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": "\n".join(user_lines)},
    ]


def build_ai_drama_draft_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    """Compatibility alias for the first stage of AI drama drafting."""
    return build_ai_drama_plan_messages(payload)


def build_ai_repair_message(
    payload: dict[str, Any],
    issues: list[str],
    skill_ids: list[str] | None = None,
    *,
    registry: Any = None,
    exclusive: bool = False,
) -> str:
    """Render the correction message from repair skills."""
    registry = registry or REGISTRY
    ctx = PromptContext.from_payload(payload)
    selected = registry.select(
        ctx, skill_ids, layer="repair", include_repair=True, exclusive=exclusive
    )
    variables = ctx.variables()
    variables["issues"] = "；".join(str(issue) for issue in issues[:8])
    from webui.workspaces.prompt_skills import render_template

    parts = [render_template(skill.body, variables).strip() for skill in selected]
    return "\n".join(part for part in parts if part)
