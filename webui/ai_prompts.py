"""AI prompt generation, validation and chat helpers."""
from __future__ import annotations

import json
import re
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from .core import (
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
from .tela_caps import probe_tela_capabilities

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
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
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
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read()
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
    return bool(_CJK_PATTERN.search(visible))

def ai_prompt_invalid_retention_words(value: Any) -> list[str]:
    text = str(value or "")
    invalid = {
        match.group(0).lower()
        for match in _AI_RETENTION_TOKEN_PATTERN.finditer(text)
        if match.group(0).lower() not in H3_RETENTION_KEYWORDS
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

def _ai_timeline_issues(text: str) -> list[str]:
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
            issues.append(f"[{label} N] 编号重复")
        elif numbers != list(range(1, len(numbers) + 1)):
            issues.append(f"[{label} N] 编号必须从 1 开始连续递增")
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
                issues.append(f"[{label} {number}] 时间码格式无效")
                continue
            timestamps.append((number, value))
        if timestamps:
            first_number, first_time = timestamps[0]
            if first_number == 1 and abs(first_time) > 1e-6:
                issues.append(f"[{label} 1] 时间轴必须从 00:00.000 开始")
            previous_time = first_time
            for number, value in timestamps[1:]:
                if value <= previous_time:
                    issues.append(f"[{label} {number}] 时间轴重叠或未递增")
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
            issues.append("时间码区间格式无效")
            continue
        if end <= start:
            issues.append("时间码区间必须起点早于终点")
            continue
        ranges.append((start, end))
    for (_, previous_end), (start, _) in zip(ranges, ranges[1:]):
        if start < previous_end - 1e-6:
            issues.append("时间码区间重叠")
        elif abs(start - previous_end) > 1e-6:
            issues.append("时间码区间不连续")
    return issues

def _ai_h3_beat_issues(
    beat: str,
    *,
    require_sections: bool,
) -> tuple[list[str], tuple[str, ...] | None]:
    sections = parse_ai_prompt_sections(beat)
    if not sections:
        return (
            ["缺少 MiniMax H3 字段（基础三段式或参考六段式）"]
            if require_sections
            else []
        ), None
    names = tuple(name for name, _ in sections)
    issues: list[str] = []
    duplicate_names = sorted(
        {name for name in names if names.count(name) > 1}
    )
    if duplicate_names:
        issues.append("字段重复：" + "、".join(duplicate_names))
    reference_only = {
        "subject_definitions",
        "summary",
        "retention_analysis",
        "detailed_description",
    }
    expected = (
        H3_REFERENCE_SECTIONS
        if reference_only.intersection(names)
        else H3_BASIC_SECTIONS
    )
    missing = [name for name in expected if name not in names]
    unexpected = [name for name in names if name not in expected]
    if missing:
        issues.append("缺少字段：" + "、".join(missing))
    if unexpected:
        issues.append(
            "字段不属于同一套结构：" + "、".join(sorted(set(unexpected)))
        )
    if (
        not duplicate_names
        and not missing
        and not unexpected
        and names != expected
    ):
        issues.append("字段顺序错误，应为：" + " → ".join(expected))
    for name, content in sections:
        if not content.strip():
            issues.append(f"字段内容为空：{name}")
    schema = (
        names
        if names in (H3_BASIC_SECTIONS, H3_REFERENCE_SECTIONS)
        else None
    )
    return issues, schema

def ai_prompt_validation_issues(
    value: Any,
    *,
    language: str = "zh",
    source_prompt: str = "",
    mode: str = "optimize",
    explicit_segments: int | None = None,
    require_sections: bool = True,
) -> list[str]:
    text = str(value or "")
    issues: list[str] = []
    if not text.strip():
        return ["提示词为空"]
    if len(text) > H3_PROMPT_MAX_CHARS:
        issues.append(
            f"提示词超过 {H3_PROMPT_MAX_CHARS} 字符上限"
        )
    if has_bare_ai_prompt_separator(text):
        issues.append("|| 前后必须有空格或换行，字段内不能出现 ||")
    if not ai_output_language_ok(text, language):
        language_label = "English" if language == "en" else "简体中文"
        issues.append(
            "输出语言错误，除参考标签和明确保留的台词外"
            f"必须全部使用 {language_label}"
        )
    segments = ai_prompt_segment_count(text)
    if explicit_segments and segments != explicit_segments:
        issues.append(
            f"没有按要求输出 {explicit_segments} 个由 || 分隔的非空分段"
            f"（当前 {segments} 段）"
        )
    source_names: list[str] = []
    source_schema: tuple[str, ...] | None = None
    if mode == "optimize":
        source_prompt = str(source_prompt or "")
        if source_prompt:
            source_segments = ai_prompt_segment_count(source_prompt)
            if segments != source_segments:
                issues.append(
                    "改变了提示词的 || 分段结构"
                    f"（原文 {source_segments} 段，返回 {segments} 段）"
                )
        source_names = ai_prompt_section_names(source_prompt)
        source_schema = ai_prompt_schema(source_prompt)
    invalid_retention = ai_prompt_invalid_retention_words(text)
    if invalid_retention:
        issues.append(
            "使用了非标准保留词："
            + "、".join(invalid_retention)
            + "，只能使用 fully_preserved、partially_preserved、"
            "attribute_transfer、weak_reference"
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
        )
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in beat_issues
        )
        if beat_schema:
            if first_beat_schema is None:
                first_beat_schema = beat_schema
            elif beat_schema != first_beat_schema:
                message = "各分段的字段结构必须一致"
                issues.append(f"{prefix}：{message}" if prefix else message)
        if source_schema and beat_schema and beat_schema != source_schema:
            message = "字段结构与原文不一致，请保持原文的字段结构与顺序"
            issues.append(f"{prefix}：{message}" if prefix else message)
        timeline_issues = _ai_timeline_issues(beat)
        issues.extend(
            f"{prefix}：{issue}" if prefix else issue
            for issue in timeline_issues
        )
    if mode == "optimize" and source_names:
        output_names = set(ai_prompt_section_names(text))
        missing_source = list(
            dict.fromkeys(
                name for name in source_names if name not in output_names
            )
        )
        if missing_source and not any("缺少字段" in issue for issue in issues):
            issues.append("缺少原文已有字段：" + "、".join(missing_source))
    return issues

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

def build_ai_prompt_messages(payload: dict[str, Any]) -> list[dict[str, str]]:
    mode = str(payload.get("mode") or "optimize").strip().lower()
    if mode not in {"optimize", "generate"}:
        raise ApiError("AI 提示词模式无效。")
    language = "en" if str(payload.get("language") or "").lower() == "en" else "zh"
    language_label = "English" if language == "en" else "简体中文"
    dialogue_language = "English" if language == "en" else "Chinese"
    prompt = str(payload.get("prompt") or "").strip()
    instruction = str(payload.get("instruction") or "").strip()
    if len(prompt) > H3_PROMPT_MAX_CHARS:
        raise ApiError(
            f"当前提示词过长（{len(prompt)} 字符），"
            f"请控制在 {H3_PROMPT_MAX_CHARS} 字符以内。"
        )
    if len(instruction) > 4000:
        raise ApiError("补充要求过长，请控制在 4000 字以内。")
    if mode == "optimize" and not prompt:
        raise ApiError("当前提示词为空，请先填写提示词，或改用“一句话生成”。")
    if mode == "generate" and not instruction:
        raise ApiError("请先写一句你想生成的画面或剧情。")
    source_segments = ai_prompt_segment_count(prompt)

    workflow = str(payload.get("workflow") or "text").strip()
    is_video_prompt = workflow.lower() not in {"image", "upscale", "storyboard"}
    workflow_label = AI_WORKFLOW_LABELS.get(workflow, workflow or "文生视频")
    raw_context = payload.get("context")
    context = raw_context if isinstance(raw_context, dict) else {}
    context_lines = [f"工作流：{workflow_label}"]
    if context.get("aspect"):
        context_lines.append(f"画面比例：{context['aspect']}")
    if context.get("frames"):
        context_lines.append(f"计划时长：{context['frames']} 帧")
    if context.get("seconds"):
        try:
            seconds = float(context["seconds"])
        except (TypeError, ValueError):
            seconds = 0
        if seconds > 0:
            context_lines.append(f"约 {seconds:.2f} 秒")
    audio = str(context.get("audio") or "")
    if audio:
        context_lines.append(
            "音频："
            + {
                "generate": "自动生成声音",
                "forced": "沿用参考音频",
                "none": "静音",
            }.get(audio, audio)
        )
    reference_kinds = context.get("reference_kinds")
    if isinstance(reference_kinds, dict):
        labels = {"image": "图片", "video": "视频", "audio": "音频"}
        parts: list[str] = []
        for kind, count in reference_kinds.items():
            try:
                amount = int(count or 0)
            except (TypeError, ValueError):
                amount = 0
            if amount > 0:
                parts.append(f"{labels.get(str(kind), str(kind))} {amount} 个")
        if parts:
            context_lines.append("已提供素材：" + "、".join(parts))
    if context.get("storyboard"):
        context_lines.append("当前使用分段故事板，请保持分段结构与镜头连续性。")

    if is_video_prompt:
        structure_rule = (
            "视频提示词必须遵循 MiniMax H3 规范，只能二选一："
            "基础三段式 integrated_multimodal_description、overall_soundscape、non_diegetic_music；"
            "或参考六段式 subject_definitions、summary、retention_analysis、"
            "detailed_description、overall_soundscape、non_diegetic_music。"
            "字段顺序固定，不缺失、不重复、不留空；每个字段用行首“字段名: 内容”书写，"
            "字段之间只用换行分隔。原文已有参考六段式字段时保持参考六段式，"
            "否则使用基础三段式。"
            "标准保留词只能使用 fully_preserved、partially_preserved、attribute_transfer、"
            "weak_reference，禁止 fully_copy 等非标准保留词。"
            "参考标签必须完整：<Picture 1>、<Subject 1>、<Video 1>、<Audio 1>，"
            "用到 <Picture n>、<Subject n>、<Video n>、<Audio n> 时在对应字段中说明其定义；"
            "对白用 (S1)/(S2) 标记说话人。"
            "多个镜头或分段时，[Shot N] / [Segment N] 编号从 1 连续递增且不重复；"
            "切镜时间写成 [Shot 2] At 00:06.000，时间轴从 00:00.000 起连续递增、不重叠。"
        )
    else:
        structure_rule = (
            "图片/风格提示词使用简洁、具体的自然语言描述，不输出音频字段；"
            "若原文已经包含 MiniMax H3 字段，则保留原有字段顺序、名称与内容结构。"
        )
    rules = (
        "你是一名 MiniMax H3 / Tela 视频与图片提示词专家。"
        "只输出最终提示词正文，不要解释、不要标题、不要 Markdown 代码块、不要包在引号里。"
        "保持所有参考语法原样：<Picture 1>、<Subject 1>、<Video 1>、<Audio 1>、"
        "(S1)/(S2)。"
        f"新写对白时使用 <d>[{dialogue_language}]...</d>；"
        "如果用户原文已经明确指定台词语种，则保留其指定。"
        "保留原提示词的结构、字段名和段落标签，例如 subject_definitions、summary、"
        "retention_analysis、detailed_description、integrated_multimodal_description、"
        "overall_soundscape、non_diegetic_music 以及 [Shot N] / [Segment N] 编号。"
        f"{structure_rule}"
        "字段之间只用换行分隔，字段内不能出现 ||。"
        "|| 只能用于窗口/分段边界，前后必须有空格或换行（写成“ || ”），"
        "禁止写成裸 ||、禁止紧贴文字，每个 || 前后都必须保留空格或换行。"
        "保留用户原有的 || 分段数量和顺序；只有一段时不要擅自拆成多段。"
        "整条提示词（包含所有分段）不得超过 7000 字符。"
        "提示词要具体、可拍摄：主体外观、动作因果、景别与机位、镜头运动、光线、环境、同步声音。"
        "优化时把“第一个动作、第二个动作、the first action beat、"
        "the intended final state、a clear main action”等模板泛化词，"
        "替换成与用户主体和场景一致的具体动作、对象、材质或运动，不要原样保留。"
        "避免空泛形容词、互相冲突的描述，以及用户没有提供的新角色、品牌、文字或剧情。"
        f"本次所有叙述性正文必须使用 {language_label}，即使原文是另一种语言也要完整改写；"
        "参考标签、字段名、用户明确要求保留的台词不翻译。"
    )
    if mode == "optimize":
        system = (
            f"{rules}"
            "任务：在不改变用户创作意图的前提下优化给出的提示词。"
            "补全缺失的视觉与声音信息，去掉重复和无效描述，让结果可以直接提交渲染。"
            "优化后长度通常控制在原文的 1.5 倍以内，不要为了变长而堆砌形容词。"
            f"原文共有 {source_segments} 段；输出必须保持完全相同的 || 分段数量，"
            "单段原文不得新增 ||；每个分段都要保留完整字段结构。"
        )
        user = "\n".join(
            [
                *context_lines,
                f"补充优化要求：{instruction or '无'}",
                "",
                "待优化提示词：",
                prompt,
            ]
        )
    else:
        requested_segments = requested_ai_segment_count(instruction)
        if requested_segments:
            segment_rule = (
                f"用户明确要求输出 {requested_segments} 个镜头/分段。必须输出恰好 "
                f"{requested_segments} 个非空分段，相邻分段之间只能使用 || 分隔"
                "（前后各保留空格或换行）；"
                "不要用空行、Markdown 标题或镜头清单代替 ||。"
                "每个 || 分段内部保持一个连贯镜头。"
            )
            if is_video_prompt:
                segment_rule += (
                    "每个 || 分段都要写全基础三段式字段"
                    "（integrated_multimodal_description、overall_soundscape、"
                    "non_diegetic_music），不要只写一个字段。"
                )
        elif is_video_prompt:
            segment_rule = (
                "默认只写一个连续镜头：主体、动作、镜头、光线、环境和声音要完整，"
                "并使用基础三段式（integrated_multimodal_description、overall_soundscape、"
                "non_diegetic_music）；不要输出 subject_definitions、retention_analysis "
                "等参考分析字段，不要输出时间码、镜头清单或多个 [Shot N]，"
                "字段之间和单个镜头内都不要使用 ||。"
                "中文通常控制在 280–700 字，英文通常控制在 700–1600 个字符。"
            )
        else:
            segment_rule = (
                "默认只写一个连续画面：主体、景别、场景、光线、镜头与材质要完整；"
                "不要输出音频字段、时间码、镜头清单或多个 [Shot N]，不要使用 ||。"
                "中文通常控制在 80–300 字，英文通常控制在 200–700 个字符。"
            )
        system = (
            f"{rules}"
            "任务：根据用户的一句话创意，从零写一条可直接提交渲染的完整提示词。"
            "先在内部确定主体、场景、动作、镜头、光线和声音，再输出成片所需的提示词。"
            "不要输出分析过程，不要写“根据你的描述”等前言。"
            f"{segment_rule}"
        )
        user = "\n".join(
            [
                *context_lines,
                f"一句话创意：{instruction}",
                "",
                "请直接输出最终提示词。",
            ]
        )
    return [
        {"role": "system", "content": system},
        {"role": "user", "content": user},
    ]
