from __future__ import annotations

import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from webui.base.core import (
    H3_BASIC_SECTIONS,
    H3_PROMPT_MAX_CHARS,
    H3_REFERENCE_SECTIONS,
)
from webui.engine.render_flags import (
    _parse_watermark_options,
    strip_prompt_placeholder_labels,
)
from webui.models.media import build_watermark_filter
from webui.server import (
    ApiError,
    App,
    SettingsStore,
    _ai_settings_from_payload,
    ai_generate_allows_segments,
    ai_prompt_section_names,
    ai_prompt_validation_issues,
    apply_watermark_to_file,
    build_ai_prompt_messages,
    clean_ai_prompt,
    normalize_explicit_ai_segments,
    parse_presets,
    requested_ai_segment_count,
)
from webui.workspaces.ai_prompts import (
    _ai_models_endpoint,
    _extract_ai_models,
    ai_output_language_ok,
    ai_prompt_invalid_retention_words,
    ai_prompt_schema,
    ai_prompt_segment_count,
    has_bare_ai_prompt_separator,
    parse_ai_prompt_sections,
    split_ai_prompt_beats,
)

try:
    from webui.support import FFMPEG, WATERMARK_FONT, MemorySettings
except ImportError:
    from support import FFMPEG, WATERMARK_FONT, MemorySettings


class AIPromptTests(unittest.TestCase):
    BASIC_PROMPT = (
        "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )
    REFERENCE_PROMPT = (
        "subject_definitions:\n"
        "<Picture 1> is a cat with grey fur.\n\n"
        "summary:\n"
        "[reference generation] The cat from <Picture 1> sits by a window.\n\n"
        "retention_analysis:\n"
        "<Subject 1> (throughout [Shot 1]): fur pattern and eye color "
        "fully_preserved from <Picture 1>.\n\n"
        "detailed_description:\n"
        "[Shot 1] The cat watches rain slide down the glass.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )

    def test_generate_prompt_uses_requested_language(self) -> None:
        chinese = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "雨夜街头，女孩撑伞回头",
                "language": "zh",
                "workflow": "text",
                "context": {"aspect": "16:9", "frames": 124, "audio": "generate"},
            }
        )
        english = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "A woman turns under a transparent umbrella",
                "language": "en",
                "workflow": "text",
            }
        )
        self.assertIn("简体中文", chinese[0]["content"])
        self.assertIn("English", english[0]["content"])
        self.assertIn("<d>[Chinese]...", chinese[0]["content"])
        self.assertIn("<d>[English]...", english[0]["content"])
        self.assertIn("雨夜街头", chinese[1]["content"])
        self.assertIn("16:9", chinese[1]["content"])

    def test_generate_prompt_honors_requested_segment_count(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "请严格用 || 分成两个镜头：街头回头，推门进店",
                "language": "zh",
                "workflow": "text",
            }
        )
        self.assertIn("恰好 2 个非空分段", messages[0]["content"])
        self.assertIn("只能使用 || 分隔", messages[0]["content"])
        self.assertEqual(requested_ai_segment_count("分成两个镜头"), 2)
        self.assertEqual(requested_ai_segment_count("please use 3 segments"), 3)
        self.assertIsNone(requested_ai_segment_count("一个连续长镜头"))

    def test_ai_prompt_language_and_segment_normalization(self) -> None:
        self.assertTrue(ai_output_language_ok("A cinematic street shot.", "en"))
        self.assertFalse(ai_output_language_ok("一条电影感街头镜头。", "en"))
        self.assertTrue(
            ai_output_language_ok(
                'Keep the line <d>[Chinese]我知道了</d> unchanged.',
                "en",
            )
        )
        self.assertTrue(ai_output_language_ok("一条电影感街头镜头。", "zh"))
        self.assertFalse(ai_output_language_ok("A cinematic street shot.", "zh"))
        self.assertEqual(ai_prompt_segment_count("first || second"), 2)
        self.assertEqual(
            normalize_explicit_ai_segments("first shot\n\nsecond shot", 2),
            "first shot || second shot",
        )
        self.assertEqual(
            normalize_explicit_ai_segments("first shot || second shot", 2),
            "first shot || second shot",
        )

    def test_ai_prompt_messages_enforce_h3_rules_and_prompt_limit(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "Rainy street",
                "language": "en",
                "workflow": "text",
            }
        )
        system = messages[0]["content"]
        for keyword in (
            "integrated_multimodal_description",
            "subject_definitions",
            "retention_analysis",
            "fully_preserved",
            "partially_preserved",
            "attribute_transfer",
            "weak_reference",
            "fully_copy",
            "7000",
            "00:06.000",
            "[Segment N]",
            "前后必须有空格或换行",
        ):
            self.assertIn(keyword, system)
        with self.assertRaises(ApiError) as context:
            build_ai_prompt_messages(
                {
                    "mode": "optimize",
                    "prompt": "a" * (H3_PROMPT_MAX_CHARS + 1),
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertIn("7000", context.exception.message)

    def test_ai_output_language_strips_all_dialogue_tags(self) -> None:
        self.assertTrue(
            ai_output_language_ok("A shot. <d>[Chinese]你好</d>", "en")
        )
        self.assertTrue(
            ai_output_language_ok("A shot. <d>[Japanese]こんにちは</d>", "en")
        )
        self.assertFalse(
            ai_output_language_ok("A shot. <d>[Chinese]你好</d>", "zh")
        )
        self.assertTrue(
            ai_output_language_ok("一条镜头。<d>[English]hello</d>", "zh")
        )
        self.assertTrue(
            ai_output_language_ok("一条镜头。<d>[Chinese]你好</d>", "zh")
        )

    def test_ai_prompt_segment_semantics_require_surrounding_whitespace(self) -> None:
        self.assertEqual(ai_prompt_segment_count("first || second"), 2)
        self.assertEqual(ai_prompt_segment_count("first||second"), 1)
        self.assertEqual(ai_prompt_segment_count("first\n||\nsecond"), 2)
        self.assertEqual(
            split_ai_prompt_beats("a || b || c"),
            ["a", "b", "c"],
        )
        self.assertTrue(has_bare_ai_prompt_separator("a||b"))
        self.assertTrue(has_bare_ai_prompt_separator("a ||b"))
        self.assertFalse(has_bare_ai_prompt_separator("a || b"))
        self.assertTrue(ai_generate_allows_segments("分成两个镜头"))
        self.assertTrue(ai_generate_allows_segments("please use 3 shots"))
        self.assertFalse(ai_generate_allows_segments("雨夜街头女孩撑伞"))
        self.assertEqual(
            ai_prompt_segment_count(
                self.BASIC_PROMPT + "||" + self.BASIC_PROMPT
            ),
            1,
        )

    def test_ai_prompt_structure_accepts_basic_reference_and_fullwidth_colons(
        self,
    ) -> None:
        self.assertEqual(
            parse_ai_prompt_sections(self.BASIC_PROMPT)[0][0],
            "integrated_multimodal_description",
        )
        self.assertEqual(ai_prompt_schema(self.BASIC_PROMPT), H3_BASIC_SECTIONS)
        self.assertEqual(
            ai_prompt_schema(self.REFERENCE_PROMPT),
            H3_REFERENCE_SECTIONS,
        )
        self.assertIsNone(ai_prompt_schema("plain prose"))
        self.assertEqual(
            ai_prompt_section_names(self.REFERENCE_PROMPT),
            list(H3_REFERENCE_SECTIONS),
        )
        self.assertEqual(
            ai_prompt_validation_issues(self.BASIC_PROMPT, language="en"),
            [],
        )
        self.assertEqual(
            ai_prompt_validation_issues(self.REFERENCE_PROMPT, language="en"),
            [],
        )
        fullwidth = self.BASIC_PROMPT.replace(": ", "：")
        self.assertEqual(
            ai_prompt_validation_issues(fullwidth, language="en"),
            [],
        )
        self.assertEqual(
            ai_prompt_schema(self.REFERENCE_PROMPT.replace(": ", "：")),
            H3_REFERENCE_SECTIONS,
        )

    def test_ai_prompt_structure_reports_missing_duplicate_order_and_empty_fields(
        self,
    ) -> None:
        missing = (
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        missing_issues = ai_prompt_validation_issues(missing, language="en")
        self.assertTrue(
            any(
                "缺少字段" in item and "overall_soundscape" in item
                for item in missing_issues
            )
        )
        duplicate_issues = ai_prompt_validation_issues(
            self.BASIC_PROMPT + "\n\noverall_soundscape: Rain again.",
            language="en",
        )
        self.assertTrue(
            any(
                "字段重复" in item and "overall_soundscape" in item
                for item in duplicate_issues
            )
        )
        order = (
            "overall_soundscape: Rain.\n\n"
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        order_issues = ai_prompt_validation_issues(order, language="en")
        self.assertTrue(any("字段顺序错误" in item for item in order_issues))
        empty = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape:   ",
        )
        empty_issues = ai_prompt_validation_issues(empty, language="en")
        self.assertTrue(
            any(
                "字段内容为空" in item and "overall_soundscape" in item
                for item in empty_issues
            )
        )
        plain = ai_prompt_validation_issues(
            "A cat sits by a window.",
            language="en",
        )
        self.assertTrue(any("缺少 MiniMax H3 字段" in item for item in plain))
        multi_beat = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        self.assertEqual(
            ai_prompt_validation_issues(
                multi_beat,
                language="en",
                mode="generate",
            ),
            [],
        )
        mixed_beats = self.BASIC_PROMPT + " || " + self.REFERENCE_PROMPT
        mixed_issues = ai_prompt_validation_issues(
            mixed_beats,
            language="en",
            mode="generate",
        )
        self.assertTrue(
            any("各分段的字段结构必须一致" in item for item in mixed_issues)
        )

    def test_ai_prompt_timeline_and_shot_numbering_validation(self) -> None:
        zh_reference = (
            "subject_definitions:\n<Picture 1> 是一只灰猫。\n\n"
            "summary:\n[reference generation] 让 <Picture 1> 的猫坐在窗边。\n\n"
            "retention_analysis:\n"
            "<Subject 1>（贯穿 [Shot 1]）：毛色 fully_preserved from <Picture 1>。\n\n"
            "detailed_description:\n[Shot 1] 猫看着窗外的雨。\n\n"
            "overall_soundscape: 雨声。\n\n"
            "non_diegetic_music: N/A"
        )
        self.assertEqual(
            ai_prompt_validation_issues(zh_reference, language="zh"),
            [],
        )
        timeline = self.REFERENCE_PROMPT.replace(
            "[Shot 1] The cat watches rain slide down the glass.",
            "[Shot 1] The cat watches rain slide down the glass.\n"
            "[Shot 2] At 00:04.000, the cat jumps onto the sill.\n"
            "[Shot 3] At 00:08.500, the cat settles down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(timeline, language="en"),
            [],
        )
        duplicate = timeline.replace(
            "[Shot 3] At 00:08.500",
            "[Shot 2] At 00:08.500",
        )
        self.assertTrue(
            any(
                "[Shot N] 编号重复" in item
                for item in ai_prompt_validation_issues(
                    duplicate,
                    language="en",
                )
            )
        )
        backwards = timeline.replace(
            "[Shot 3] At 00:08.500",
            "[Shot 3] At 00:04.000",
        )
        self.assertTrue(
            any(
                "时间轴重叠或未递增" in item
                for item in ai_prompt_validation_issues(
                    backwards,
                    language="en",
                )
            )
        )
        not_zero = timeline.replace(
            "[Shot 1] The cat watches rain slide down the glass.",
            "[Shot 1] At 00:02.000, the cat watches rain slide down the glass.",
        )
        self.assertTrue(
            any(
                "时间轴必须从 00:00.000 开始" in item
                for item in ai_prompt_validation_issues(
                    not_zero,
                    language="en",
                )
            )
        )
        ranges = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Shot 1] 00:00.000-00:04.000, a cat sits by a rainy window. "
            "00:04.000-00:08.000, the cat jumps down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(ranges, language="en"),
            [],
        )
        overlap = ranges.replace(
            "00:04.000-00:08.000",
            "00:03.000-00:08.000",
        )
        self.assertTrue(
            any(
                "时间码区间重叠" in item
                for item in ai_prompt_validation_issues(
                    overlap,
                    language="en",
                )
            )
        )
        gap = ranges.replace(
            "00:04.000-00:08.000",
            "00:05.000-00:08.000",
        )
        self.assertTrue(
            any(
                "时间码区间不连续" in item
                for item in ai_prompt_validation_issues(gap, language="en")
            )
        )
        segments = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Segment 1] A cat sits by a rainy window.\n"
            "[Segment 2] At 00:04.000, the cat jumps down.",
        )
        self.assertEqual(
            ai_prompt_validation_issues(segments, language="en"),
            [],
        )
        segment_duplicate = segments.replace(
            "[Segment 2]",
            "[Segment 1]",
        )
        self.assertTrue(
            any(
                "[Segment N] 编号重复" in item
                for item in ai_prompt_validation_issues(
                    segment_duplicate,
                    language="en",
                )
            )
        )

    def test_ai_prompt_rejects_nonstandard_retention_and_bare_separator(
        self,
    ) -> None:
        self.assertEqual(
            ai_prompt_invalid_retention_words(
                "fully_preserved partially_preserved attribute_transfer weak_reference"
            ),
            [],
        )
        bad = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape: <Audio 1> original rain fully_copy from <Audio 1>.",
        )
        retention_issues = ai_prompt_validation_issues(bad, language="en")
        self.assertTrue(
            any(
                "fully_copy" in item and "非标准保留词" in item
                for item in retention_issues
            )
        )
        bare = self.BASIC_PROMPT.replace(
            "[Shot 1] A cat sits by a rainy window.",
            "[Shot 1] A cat sits||then jumps.",
        )
        bare_issues = ai_prompt_validation_issues(bare, language="en")
        self.assertTrue(
            any("前后必须有空格或换行" in item for item in bare_issues)
        )
        self.assertEqual(normalize_explicit_ai_segments("a||b", 2), "a||b")

    @staticmethod
    def make_ai_prompt_app() -> App:
        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        return app

    def test_ai_prompt_retries_structure_failure_once(self) -> None:
        missing = (
            "integrated_multimodal_description: [Shot 1] A cat sits.\n\n"
            "non_diegetic_music: N/A"
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (missing, {}, "stop"),
                (self.BASIC_PROMPT, {}, "stop"),
            ],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "optimize",
                    "prompt": self.BASIC_PROMPT,
                    "instruction": "",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], self.BASIC_PROMPT)
        self.assertEqual(chat.call_count, 2)
        retry_messages = chat.call_args_list[1].args[1]
        self.assertIn("缺少字段", retry_messages[-1]["content"])
        self.assertIn("overall_soundscape", retry_messages[-1]["content"])

    def test_ai_prompt_raises_502_after_two_invalid_outputs(self) -> None:
        bad = self.BASIC_PROMPT.replace(
            "overall_soundscape: Steady rain and soft room tone.",
            "overall_soundscape: fully_copy rain.",
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(bad, {}, "stop"),
        ) as chat:
            with self.assertRaises(ApiError) as context:
                app.ai_prompt(
                    {
                        "mode": "optimize",
                        "prompt": self.BASIC_PROMPT,
                        "instruction": "",
                        "language": "en",
                        "workflow": "text",
                    }
                )
        self.assertEqual(context.exception.status, 502)
        self.assertIn("fully_copy", context.exception.message)
        self.assertEqual(chat.call_count, 2)

    def test_ai_prompt_rejects_overlong_output_after_retry(self) -> None:
        long_prompt = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat sits by a rainy window. " + ("rain " * 1400),
        )
        self.assertGreater(len(long_prompt), H3_PROMPT_MAX_CHARS)
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(long_prompt, {}, "stop"),
        ) as chat:
            with self.assertRaises(ApiError) as context:
                app.ai_prompt(
                    {
                        "mode": "generate",
                        "instruction": "Rainy window",
                        "language": "en",
                        "workflow": "text",
                    }
                )
        self.assertEqual(context.exception.status, 502)
        self.assertIn("7000", context.exception.message)
        self.assertEqual(chat.call_count, 2)

    def test_ai_prompt_generate_segment_handling(self) -> None:
        with_pipe = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat sits by a window || then jumps down.",
        )
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            return_value=(with_pipe, {}, "stop"),
        ):
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "A quiet rainy window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertNotIn("||", result["prompt"])
        self.assertIn(
            "A cat sits by a window\n\nthen jumps down.",
            result["prompt"],
        )
        self.assertEqual(
            ai_prompt_validation_issues(result["prompt"], language="en"),
            [],
        )
        two_beats = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        with patch(
            "webui.server.call_ai_chat",
            return_value=(two_beats, {}, "stop"),
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "please use 2 segments for a cat by a window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], two_beats)
        self.assertEqual(chat.call_count, 1)

    def test_ai_prompt_retries_bare_separator_in_generated_segments(self) -> None:
        bare = self.BASIC_PROMPT + "||" + self.BASIC_PROMPT
        spaced = self.BASIC_PROMPT + " || " + self.BASIC_PROMPT
        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[(bare, {}, "stop"), (spaced, {}, "stop")],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "please use 2 segments for a cat by a window",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], spaced)
        self.assertEqual(chat.call_count, 2)
        self.assertIn("||", chat.call_args_list[1].args[1][-1]["content"])

    def test_ai_models_helpers_normalize_standard_responses(self) -> None:
        self.assertEqual(
            _ai_models_endpoint("http://127.0.0.1:3425/v1"),
            "http://127.0.0.1:3425/v1/models",
        )
        self.assertEqual(
            _ai_models_endpoint("http://127.0.0.1:3425/v1/chat/completions"),
            "http://127.0.0.1:3425/v1/models",
        )
        models = _extract_ai_models(
            {
                "data": [
                    {"id": "group/ds", "owned_by": "gateway"},
                    {"id": "group/ds"},
                    {"name": "auto/glm"},
                    "plain/model",
                ]
            }
        )
        self.assertEqual(
            models,
            [
                {"id": "auto/glm", "owned_by": ""},
                {"id": "group/ds", "owned_by": "gateway"},
                {"id": "plain/model", "owned_by": ""},
            ],
        )

    def test_optimize_requires_existing_prompt(self) -> None:
        with self.assertRaises(ApiError):
            build_ai_prompt_messages(
                {
                    "mode": "optimize",
                    "prompt": "",
                    "language": "zh",
                }
            )
        messages = build_ai_prompt_messages(
            {
                "mode": "optimize",
                "prompt": "女孩回头看向镜头。",
                "instruction": "补全光线和环境声",
                "language": "zh",
            }
        )
        self.assertIn("女孩回头看向镜头", messages[1]["content"])
        self.assertIn("补全光线和环境声", messages[1]["content"])

    def test_clean_ai_prompt_removes_fence_and_prefix(self) -> None:
        self.assertEqual(clean_ai_prompt("```\n提示词：测试内容\n```"), "测试内容")
        self.assertEqual(clean_ai_prompt('"A cinematic shot."'), "A cinematic shot.")

    def test_ai_settings_normalize_base_url_and_aliases(self) -> None:
        settings = _ai_settings_from_payload(
            {
                "base_url": "127.0.0.1:3425/v1/",
                "api_key": "sk-test",
                "model": "group/ds",
            }
        )
        self.assertEqual(settings["ai_base_url"], "http://127.0.0.1:3425/v1")
        self.assertEqual(settings["ai_api_key"], "sk-test")
        self.assertEqual(settings["ai_model"], "group/ds")
        with self.assertRaises(ApiError):
            SettingsStore._normalize_ai_base_url("ftp://example.com")



class PromptTemplateTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for template tests")
        cls.root = Path(__file__).resolve().parents[1]
        cls.script = r"""
import fs from "node:fs";
import { buildStoryboardFromTemplate, promptFromTemplate } from "./webui/frontend/src/storyboard/storyboard.js";
import { WORKFLOW_PROMPT_TEMPLATES } from "./webui/frontend/src/storyboard/storyboardData.js";

const errors = [];
const source = fs.readFileSync("./webui/frontend/src/storyboard/storyboardData.js", "utf8");
const start = source.indexOf("const PROMPT_PLACEHOLDER_DEFAULTS = {");
const end = source.indexOf("const TEXT_BEATS = [");
const chunk = source.slice(start, end);
const zhStart = chunk.indexOf("const PROMPT_PLACEHOLDER_DEFAULTS_ZH");
const enBlock = chunk.slice(0, zhStart);
const zhBlock = chunk.slice(zhStart);
const keys = (block) => [...block.matchAll(/^\s*"([^"]+)":/gm)].map((match) => match[1]);
const enKeys = keys(enBlock);
const zhKeys = keys(zhBlock);
const duplicates = (items) => [...new Set(items.filter((item, index) => items.indexOf(item) !== index))];
if (duplicates(enKeys).length) errors.push(`EN duplicate keys: ${duplicates(enKeys)}`);
if (duplicates(zhKeys).length) errors.push(`ZH duplicate keys: ${duplicates(zhKeys)}`);
if (enKeys.some((key) => !zhKeys.includes(key))) errors.push("EN keys missing in ZH");
if (zhKeys.some((key) => !enKeys.includes(key))) errors.push("ZH keys missing in EN");

const opts = {
  hasFirstFrame: true,
  hasLastFrame: true,
  hasPicture: true,
  hasRefmod: false,
  hasVideo: true,
  audioMode: "forced",
  frames: 124,
  seconds: 5.17,
};
for (const template of WORKFLOW_PROMPT_TEMPLATES) {
  if (!template.build) continue;
  for (const language of ["zh", "en"]) {
    const output = promptFromTemplate(template.id, "", { ...opts, language });
    if (output.length > 7000) errors.push(`${template.id} ${language} length ${output.length}`);
    if (/【[^】]*】/.test(output)) errors.push(`${template.id} ${language} literal placeholder`);
    if (/fully_copy|partially_copy/.test(output)) errors.push(`${template.id} ${language} nonstandard retention`);
    if (/<d>/i.test(output) && !/[（(]\s*S\d+\s*[)）]/.test(output)) {
      errors.push(`${template.id} ${language} <d> dialogue missing (S1)`);
    }
    if (/[（(]\s*S\d+\s*[)）]/.test(output) && !/<d>\s*\[[^\]]+\]/i.test(output)) {
      errors.push(`${template.id} ${language} speaker marker missing <d>[lang]`);
    }
    if (template.workflow === "frames" && !/(关键帧对齐|Keyframe alignment)/i.test(output)) {
      errors.push(`${template.id} ${language} missing keyframe alignment`);
    }
    if (language === "en" && /[\u3400-\u9fff\u3000-\u303f\uff00-\uffef]/.test(output)) {
      errors.push(`${template.id} en contains CJK`);
    }
  }
  if (template.workflow === "storyboard") {
    for (const language of ["zh", "en"]) {
      const built = buildStoryboardFromTemplate({ templateId: template.id, totalSeconds: 15, language });
      for (const shot of built.shots) {
        const prompt = String(shot.prompt || "");
        if (/【[^】]*】/.test(prompt)) errors.push(`${template.id} ${language} storyboard literal placeholder`);
        if (/<d>/i.test(prompt) && !/[（(]\s*S\d+\s*[)）]/.test(prompt)) {
          errors.push(`${template.id} ${language} storyboard <d> missing (S1)`);
        }
        if (/[（(]\s*S\d+\s*[)）]/.test(prompt) && !/<d>\s*\[[^\]]+\]/i.test(prompt)) {
          errors.push(`${template.id} ${language} storyboard speaker missing <d>[lang]`);
        }
      }
    }
  }
}
for (const templateId of ["text", "text-long", "extend", "dub"]) {
  for (const language of ["en", "zh"]) {
    const output = promptFromTemplate(templateId, "", { language, frames: 5000 });
    const beats = output.split(" || ").filter(Boolean);
    if (beats.length !== 30) errors.push(`long video ${templateId} ${language} beats ${beats.length}`);
    if (output.length > 7000) errors.push(`long video ${templateId} ${language} length ${output.length}`);
    if (output.replaceAll(" || ", "").includes("||")) {
      errors.push(`long video ${templateId} ${language} invalid separator spacing`);
    }
    for (const beat of beats) {
      for (const field of ["integrated_multimodal_description:", "overall_soundscape:", "non_diegetic_music:"]) {
        if (!beat.includes(field)) errors.push(`long video ${templateId} ${language} beat missing ${field}`);
      }
    }
  }
}
if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""

    def test_templates_follow_h3_rules_and_long_video_budget(self) -> None:
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", self.script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)



class MegapixelOptionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for megapixel option tests")
        cls.root = Path(__file__).resolve().parents[1]

    def test_mode_specific_options_defaults_and_normalization(self) -> None:
        script = r"""
import {
  VIDEO_MEGAPIXELS,
  IMAGE_MEGAPIXELS,
  DEFAULT_VIDEO_MEGAPIXELS,
  DEFAULT_IMAGE_MEGAPIXELS,
  megapixelOptionsForMode,
  defaultMegapixelsForMode,
  normalizeMegapixels,
} from "./webui/frontend/src/shared/api.js";

const errors = [];
const values = (items) => items.map(([value]) => value);
const equal = (actual, expected, label) => {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    errors.push(`${label}: ${JSON.stringify(actual)} !== ${JSON.stringify(expected)}`);
  }
};

equal(values(VIDEO_MEGAPIXELS), ["1", "1.5", "2", "4", "8", "16"], "video options");
equal(values(IMAGE_MEGAPIXELS), ["2", "4", "6", "8", "16"], "image options");
equal(DEFAULT_VIDEO_MEGAPIXELS, "1", "video default");
equal(DEFAULT_IMAGE_MEGAPIXELS, "4", "image default");
equal(defaultMegapixelsForMode("image"), "4", "image mode default");
equal(defaultMegapixelsForMode("t2va"), "1", "video mode default");
equal(megapixelOptionsForMode("image"), IMAGE_MEGAPIXELS, "image mode options");
equal(megapixelOptionsForMode("ref2va"), VIDEO_MEGAPIXELS, "video mode options");

equal(normalizeMegapixels("video", "1.5"), "1.5", "video 1.5");
equal(normalizeMegapixels("video", 2), "2", "numeric video value");
equal(normalizeMegapixels("video", "0.5"), "1", "removed video value");
equal(normalizeMegapixels("video", "6"), "1", "image-only video value");
equal(normalizeMegapixels("image", "4.0"), "4", "image numeric alias");
equal(normalizeMegapixels("image", "6"), "6", "image 6");
equal(normalizeMegapixels("image", "1.5"), "4", "video-only image value");
equal(normalizeMegapixels("image", ""), "4", "empty image value");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)



class ImageSchedulePayloadTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        if not shutil.which("node"):
            raise unittest.SkipTest("node is required for image schedule tests")
        cls.root = Path(__file__).resolve().parents[1]

    def test_current_steps_decide_builtin_schedule(self) -> None:
        script = r"""
import { usesImageBuiltinSchedule } from "./webui/frontend/src/shared/api.js";

const errors = [];
const equal = (actual, expected, label) => {
  if (actual !== expected) errors.push(`${label}: ${actual} !== ${expected}`);
};

equal(usesImageBuiltinSchedule("image", 6), true, "image default");
equal(usesImageBuiltinSchedule("image", "6"), true, "image string default");
equal(usesImageBuiltinSchedule("image", 25), false, "image custom steps");
equal(usesImageBuiltinSchedule("image", ""), true, "image empty defaults to 6");
equal(usesImageBuiltinSchedule("t2va", 6), false, "video is never image builtin");
equal(usesImageBuiltinSchedule("image", 6, "lcm"), false, "custom sampler");
equal(usesImageBuiltinSchedule("image", 6, "euler", "0.3,0.6"), false, "custom knots");
equal(usesImageBuiltinSchedule("image", 6, "euler", "", "12/3"), false, "custom shift");

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log("ok");
"""
        completed = subprocess.run(
            ["node", "--input-type=module", "-e", script],
            cwd=self.root,
            capture_output=True,
            text=True,
            encoding="utf-8",
            timeout=120,
        )
        self.assertEqual(
            completed.returncode,
            0,
            completed.stderr or completed.stdout,
        )
        self.assertIn("ok", completed.stdout)



class PresetTests(unittest.TestCase):
    def test_presets_are_found_next_to_tela_executable(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            executable = root / "bin" / "tela.exe"
            executable.parent.mkdir(parents=True)
            executable.write_bytes(b"fake")
            presets_dir = root / "presets"
            presets_dir.mkdir()
            (presets_dir / "default.txt").write_text(
                "--sampler euler\n--steps 6\nquality=high\n",
                encoding="utf-8",
            )
            settings = {
                "tela_path": str(executable),
                "models_dir": str(root / "models"),
            }
            presets = parse_presets(settings)
            self.assertEqual([item["name"] for item in presets], ["default"])
            self.assertEqual(presets[0]["values"]["sampler"], "euler")
            self.assertEqual(presets[0]["values"]["steps"], "6")
            self.assertEqual(presets[0]["values"]["quality"], "high")



class PromptAndWatermarkTests(unittest.TestCase):
    def test_placeholder_labels_are_removed(self) -> None:
        cleaned, count = strip_prompt_placeholder_labels(
            "A portrait in 【场景与背景】, lit by 【光线方向与色调】."
        )
        self.assertEqual(count, 2)
        self.assertNotIn("【", cleaned)
        self.assertNotIn("】", cleaned)
        self.assertEqual(cleaned, "A portrait in, lit by.")

    def test_watermark_follows_global_settings_only(self) -> None:
        defaults = _parse_watermark_options({}, "image")
        self.assertTrue(defaults["enabled"])
        self.assertTrue(defaults["image"])
        self.assertTrue(defaults["video"])
        self.assertTrue(defaults["applies"])
        self.assertEqual(defaults["text"], "xin")
        self.assertEqual(defaults["position"], "bottom_right")

        # 水印只从全局设置解析，不接受任务载荷覆盖；开启时图片与视频统一加印。
        enabled_settings = {
            "watermark_enabled": True,
            "watermark_text": "xin",
            "watermark_position": "top_left",
        }
        for kind in ("image", "video"):
            result = _parse_watermark_options(enabled_settings, kind)
            self.assertTrue(result["enabled"])
            self.assertTrue(result["image"])
            self.assertTrue(result["video"])
            self.assertTrue(result["applies"])
            self.assertEqual(result["text"], "xin")
            self.assertEqual(result["position"], "top_left")
            self.assertEqual(result["media_kind"], kind)

        self.assertEqual(
            _parse_watermark_options({"watermark_position": "invalid"}, "image")["position"],
            "bottom_right",
        )

        disabled_settings = {"watermark_enabled": False, "watermark_text": "custom"}
        for kind in ("image", "video"):
            result = _parse_watermark_options(disabled_settings, kind)
            self.assertFalse(result["enabled"])
            self.assertFalse(result["image"])
            self.assertFalse(result["video"])
            self.assertFalse(result["applies"])

    def test_watermark_text_defaults_and_truncation(self) -> None:
        self.assertEqual(
            _parse_watermark_options({"watermark_text": "  "}, "video")["text"],
            "xin",
        )
        self.assertEqual(
            _parse_watermark_options({"watermark_text": "测试 xin"}, "video")["text"],
            "测试 xin",
        )
        self.assertEqual(
            _parse_watermark_options({"watermark_text": "字" * 41}, "video")["text"],
            "字" * 40,
        )
        with self.assertRaises(ApiError):
            SettingsStore._normalize_watermark_text("字" * 41)

    def test_watermark_filter_supports_all_four_positions(self) -> None:
        font = Path("C:/Windows/Fonts/msyh.ttc")
        text = Path("C:/temp/watermark.txt")
        for position, (x_expr, y_expr) in (
            ("bottom_right", ("w-tw-24", "h-th-24")),
            ("bottom_left", ("24", "h-th-24")),
            ("top_right", ("w-tw-24", "24")),
            ("top_left", ("24", "24")),
        ):
            value = build_watermark_filter(font, text, position)
            self.assertIn("fontcolor=0x9AA0A6@0.72", value)
            self.assertIn(f"x={x_expr}:y={y_expr}", value)
            self.assertIn("textfile=", value)
        fallback = build_watermark_filter(font, text, "invalid")
        self.assertIn("x=w-tw-24:y=h-th-24", fallback)

    def test_missing_ffmpeg_returns_warning_without_failing(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary) / "image.png"
            output.write_bytes(b"not-a-real-image")
            watermark = _parse_watermark_options({}, "image")
            with patch("webui.server._find_ffmpeg", return_value=""):
                applied, error = apply_watermark_to_file(
                    output,
                    watermark,
                    {"tela_path": ""},
                )
            self.assertFalse(applied)
            self.assertIn("ffmpeg", error)
            self.assertTrue(output.is_file())

    @unittest.skipUnless(FFMPEG and WATERMARK_FONT, "ffmpeg and a watermark font are required")
    def test_ffmpeg_applies_image_watermark(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.png"
            subprocess.run(
                [
                    FFMPEG,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=320x240",
                    "-frames:v",
                    "1",
                    str(source),
                ],
                check=True,
            )
            before = self._raw_rgb(source)
            applied, error = apply_watermark_to_file(
                source,
                _parse_watermark_options({"watermark_text": "测试 xin"}, "image"),
                {"tela_path": ""},
            )
            self.assertTrue(applied, error)
            after = self._raw_rgb(source)
            self.assertEqual(len(before), len(after))
            self.assertNotEqual(before, after)
            changed_in_bottom_right = any(
                after[(y * 320 + x) * 3] > 20
                for y in range(180, 240)
                for x in range(140, 320)
            )
            self.assertTrue(changed_in_bottom_right)

    @unittest.skipUnless(FFMPEG and WATERMARK_FONT, "ffmpeg and a watermark font are required")
    def test_ffmpeg_applies_video_watermark_and_preserves_audio(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source.mp4"
            subprocess.run(
                [
                    FFMPEG,
                    "-y",
                    "-hide_banner",
                    "-loglevel",
                    "error",
                    "-f",
                    "lavfi",
                    "-i",
                    "color=c=black:s=160x120:r=12:d=1",
                    "-f",
                    "lavfi",
                    "-i",
                    "sine=frequency=440:sample_rate=44100:duration=1",
                    "-shortest",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "ultrafast",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    str(source),
                ],
                check=True,
            )
            applied, error = apply_watermark_to_file(
                source,
                _parse_watermark_options({"watermark_text": "xin"}, "video"),
                {"tela_path": ""},
            )
            self.assertTrue(applied, error)
            probe = subprocess.run(
                [FFMPEG, "-hide_banner", "-i", str(source)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
            )
            self.assertIn("Video:", probe.stderr)
            self.assertIn("Audio:", probe.stderr)

    @staticmethod
    def _raw_rgb(path: Path) -> bytes:
        completed = subprocess.run(
            [
                FFMPEG,
                "-y",
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                str(path),
                "-f",
                "rawvideo",
                "-pix_fmt",
                "rgb24",
                "-",
            ],
            capture_output=True,
            check=True,
        )
        return completed.stdout



class AiStoryboardTests(unittest.TestCase):
    def test_extract_json_array_tolerates_code_fence(self) -> None:
        from webui.server import _extract_json_array

        self.assertEqual(_extract_json_array('```json\n[{"prompt":"a"}]\n```'), [{"prompt": "a"}])
        self.assertEqual(_extract_json_array('前置说明\n[{"prompt":"a"}]\n后置'), [{"prompt": "a"}])
        with self.assertRaises(Exception):
            _extract_json_array("没有数组")

    def test_normalize_ai_storyboard_maps_names_and_fields(self) -> None:
        from webui.server import _normalize_ai_storyboard

        characters = [{"id": "character-ling", "name": "凌霜"}, {"id": "character-su", "name": "苏屿"}]
        scenes = [{"id": "scene-office", "name": "顶层办公室"}]
        raw = [
            {
                "prompt": "她蹲下与他平视",
                "dialogue": "胆子不小",
                "characters": ["凌霜", "苏屿"],
                "scene": "顶层办公室",
                "seconds": 6,
            },
            {
                "画面": "电梯门合拢",
                "台词": "别让我等",
                "角色": "凌霜",
                "场景": "办公室",
                "时长": 30,
            },
        ]
        shots = _normalize_ai_storyboard(raw, characters, scenes, max_shots=5)
        self.assertEqual(len(shots), 2)
        self.assertEqual(shots[0]["character_ids"], ["character-ling", "character-su"])
        self.assertEqual(shots[0]["scene_id"], "scene-office")
        self.assertIn("胆子不小", shots[0]["prompt"])
        self.assertEqual(shots[1]["character_ids"], ["character-ling"])
        self.assertEqual(shots[1]["scene_id"], "scene-office")
        self.assertEqual(shots[1]["seconds"], 15.0)

    def test_normalize_ai_storyboard_keeps_raw_names_for_asset_binding(self) -> None:
        from webui.server import _normalize_ai_storyboard

        characters = [{"id": "character-ling", "name": "凌霜"}]
        scenes = [{"id": "scene-office", "name": "顶层办公室"}]
        raw = [
            {
                "prompt": "她推开门",
                "characters": ["凌霜", "苏屿"],
                "scene": "顶层办公室",
                "seconds": 6,
            },
        ]
        shots = _normalize_ai_storyboard(raw, characters, scenes, max_shots=5)
        self.assertEqual(shots[0]["character_ids"], ["character-ling"])
        self.assertEqual(shots[0]["character_names"], ["凌霜", "苏屿"])
        self.assertEqual(shots[0]["scene_id"], "scene-office")
        self.assertEqual(shots[0]["scene_name"], "顶层办公室")

    def test_extract_ai_storyboard_missing_assets_finds_unmatched(self) -> None:
        from webui.server import _extract_ai_storyboard_missing_assets

        characters = [{"id": "character-ling", "name": "凌霜"}]
        scenes = [{"id": "scene-office", "name": "顶层办公室"}]
        raw = [
            {"prompt": "凌霜与苏屿对峙", "characters": ["凌霜", "苏屿"], "scene": "顶层办公室"},
            {"prompt": "苏屿独自走在雨夜街道", "characters": ["苏屿"], "scene": "雨夜街道"},
        ]
        missing = _extract_ai_storyboard_missing_assets(raw, characters, scenes)
        self.assertEqual(missing["characters"], ["苏屿"])
        self.assertEqual(missing["scenes"], ["雨夜街道"])

    def test_extract_ai_storyboard_missing_assets_skips_existing(self) -> None:
        from webui.server import _extract_ai_storyboard_missing_assets

        characters = [{"id": "character-ling", "name": "凌霜"}]
        scenes = [{"id": "scene-office", "name": "顶层办公室"}]
        raw = [
            {"prompt": "凌霜在办公室", "characters": ["凌霜"], "scene": "顶层办公室"},
        ]
        missing = _extract_ai_storyboard_missing_assets(raw, characters, scenes)
        self.assertEqual(missing["characters"], [])
        self.assertEqual(missing["scenes"], [])

    def test_extract_and_normalize_ai_drama_draft(self) -> None:
        from webui.server import _extract_json_object, _normalize_ai_drama_draft

        raw = _extract_json_object(
            '```json\n{"title":"雨夜来电","logline":"刑警接到自己的预告电话",'
            '"script":"雨夜，林夏走进咖啡馆。","style":"冷色写实",'
            '"characters":[{"name":"林夏","description":"刑警","appearance":"短发风衣"}],'
            '"scenes":[{"name":"咖啡馆","description":"深夜空店"}],'
            '"shots":[{"prompt":"林夏推门进入咖啡馆，镜头跟移","characters":["林夏"],'
            '"scene":"咖啡馆","seconds":5},'
            '{"prompt":"陈默站在雨夜街道抬头看灯","characters":["陈默"],'
            '"scene":"雨夜街道","seconds":6}]}\n```'
        )
        draft = _normalize_ai_drama_draft(raw, fallback_idea="备用创意", max_shots=6)

        self.assertEqual(draft["title"], "雨夜来电")
        self.assertEqual(draft["script"], "雨夜，林夏走进咖啡馆。")
        self.assertEqual([item["name"] for item in draft["characters"]], ["林夏", "陈默"])
        self.assertEqual([item["name"] for item in draft["scenes"]], ["咖啡馆", "雨夜街道"])
        self.assertEqual(len(draft["shots"]), 2)
        self.assertEqual(
            draft["shots"][0]["character_ids"],
            [draft["characters"][0]["id"]],
        )
        self.assertEqual(draft["shots"][1]["character_ids"], [draft["characters"][1]["id"]])
        self.assertEqual(draft["shots"][1]["scene_id"], draft["scenes"][1]["id"])
        self.assertEqual(draft["episode_count"], 1)
        self.assertEqual(len(draft["episodes"]), 1)
        self.assertEqual(draft["episodes"][0]["synopsis"], "刑警接到自己的预告电话")

    def test_normalize_ai_drama_draft_builds_requested_episode_plan(self) -> None:
        from webui.server import _normalize_ai_drama_draft

        draft = _normalize_ai_drama_draft(
            {
                "title": "长安夜行",
                "logline": "女捕快追查密室案",
                "script": "第一集，长安雨夜。",
                "style": "国漫 3D",
                "genre": "古装权谋",
                "aspect": "16:9",
                "characters": [{"name": "沈砚"}],
                "scenes": [{"name": "长安御街"}],
                "episodes": [
                    {"title": "雨夜密令", "synopsis": "收到密令", "hook": "落款是她自己"},
                    {"title": "旧案重启", "synopsis": "重查旧案", "hook": "证人已经死去"},
                ],
                "shots": [{"prompt": "沈砚撑伞过街", "characters": ["沈砚"], "scene": "长安御街", "seconds": 5}],
            },
            max_shots=8,
            episode_count=3,
            fallback_style="3D 半写实",
            fallback_genre="现代都市",
            fallback_aspect="9:16",
        )

        self.assertEqual(draft["episode_count"], 3)
        self.assertEqual(draft["shots_per_episode"], 8)
        self.assertEqual(draft["aspect"], "9:16")
        self.assertEqual(draft["genre"], "古装权谋")
        self.assertEqual(len(draft["episodes"]), 3)
        self.assertEqual(draft["episodes"][0]["title"], "雨夜密令")
        self.assertEqual(draft["episodes"][1]["hook"], "证人已经死去")
        self.assertEqual(draft["episodes"][2], {
            "number": 3,
            "title": "第3集",
            "synopsis": "",
            "hook": "",
        })

    def test_ai_drama_draft_uses_chat_model_and_returns_editable_draft(self) -> None:
        from webui.server import App
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "draft-model"})
        plan_content = (
            '{"title":"夜班","logline":"保安发现时间循环",'
            '"style":"悬疑写实","characters":[{"name":"周宁","description":"保安"}],'
            '"scenes":[{"name":"地下车库"}],'
            '"episodes":[{"title":"循环开始","synopsis":"周宁发现时间重复","hook":"时间再次归零"}]}'
        )
        episode_content = (
            '{"script":"夜班开始。","shots":[{"prompt":"周宁巡车，手电扫过车身",'
            '"characters":["周宁"],"scene":"地下车库","seconds":4}]}'
        )
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (plan_content, {"total_tokens": 30}, "stop"),
                (episode_content, {"total_tokens": 42}, "stop"),
            ],
        ) as chat:
            result = app.ai_drama_draft(
                {
                    "idea": "保安发现自己困在夜班时间循环里",
                    "shot_count": 4,
                    "style": "悬疑",
                }
            )

        self.assertEqual(chat.call_count, 2)
        plan_messages = chat.call_args_list[0].args[1]
        episode_messages = chat.call_args_list[1].args[1]
        self.assertIn("恰好 1 集", plan_messages[0]["content"])
        self.assertIn("不要输出剧本或分镜", plan_messages[0]["content"])
        self.assertIn("恰好 4 个镜头", episode_messages[0]["content"])
        self.assertIn('"title":"夜班"', episode_messages[1]["content"])
        self.assertEqual(result["draft"]["title"], "夜班")
        self.assertEqual(result["draft"]["shots"][0]["character_ids"], [result["draft"]["characters"][0]["id"]])
        self.assertEqual(result["model"], "draft-model")
        self.assertEqual(result["usage"]["total_tokens"], 72)

    def test_ai_drama_draft_requests_series_plan_and_first_episode_shots(self) -> None:
        from webui.server import App
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "draft-model"})
        plan_content = (
            '{"title":"长安夜行","logline":"女捕快追查密室案",'
            '"style":"国漫 3D","characters":[{"name":"沈砚"}],"scenes":[{"name":"长安御街"}],'
            '"episodes":[{"title":"雨夜密令","synopsis":"收到密令","hook":"落款是她自己"},'
            '{"title":"旧案重启","synopsis":"重查旧案","hook":"证人已经死去"},'
            '{"title":"宫门对峙","synopsis":"权臣现身","hook":"真相揭开"}]}'
        )
        episode_content = (
            '{"script":"第一集，长安雨夜。",'
            '"shots":[{"prompt":"沈砚撑伞过街","characters":["沈砚"],"scene":"长安御街","seconds":4}]}'
        )
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (plan_content, {"total_tokens": 40}, "stop"),
                (episode_content, {"total_tokens": 64}, "stop"),
            ],
        ) as chat:
            result = app.ai_drama_draft(
                {
                    "idea": "女捕快在长安雨夜追查密室案",
                    "episode_count": 3,
                    "shots_per_episode": 4,
                    "style": "3D 半写实",
                    "genre": "古装权谋",
                    "aspect": "9:16",
                }
            )

        self.assertEqual(chat.call_count, 2)
        plan_messages = chat.call_args_list[0].args[1]
        episode_messages = chat.call_args_list[1].args[1]
        self.assertIn("规划一部 3 集短剧", plan_messages[0]["content"])
        self.assertIn("恰好 3 集", plan_messages[0]["content"])
        self.assertIn("每集约 4 个镜头", plan_messages[0]["content"])
        self.assertIn("目标集数：3", plan_messages[1]["content"])
        self.assertIn("题材与时代：古装权谋", plan_messages[1]["content"])
        self.assertIn("画面比例：9:16", plan_messages[1]["content"])
        self.assertIn("恰好 4 个镜头", episode_messages[0]["content"])
        self.assertIn('"title":"长安夜行"', episode_messages[1]["content"])
        self.assertIn("雨夜密令", episode_messages[1]["content"])
        self.assertEqual(result["draft"]["episode_count"], 3)
        self.assertEqual(len(result["draft"]["episodes"]), 3)
        self.assertEqual(result["draft"]["genre"], "古装权谋")
        self.assertEqual(result["draft"]["aspect"], "9:16")
        self.assertEqual(len(result["draft"]["shots"]), 1)

    def test_ai_drama_episode_expands_from_series_plan_with_continuity(self) -> None:
        from webui.server import App
        from webui.workspaces.drama import DramaSeriesStore
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings

        with tempfile.TemporaryDirectory() as temporary:
            app = App.__new__(App)
            app.settings = MemorySettings({"ai_model": "episode-model"})
            app.drama_series = DramaSeriesStore(Path(temporary) / "series")
            series = app.drama_series.create({
                "title": "长安夜行",
                "logline": "女捕快追查密室案",
                "genre": "古装权谋",
                "style": "国漫 3D",
                "aspect": "9:16",
                "shots_per_episode": 4,
                "state_carry": "沈砚左肩有伤",
                "characters": [{"name": "沈砚", "description": "女捕快"}],
                "scenes": [{"name": "长安御街"}],
                "episodes": [
                    {
                        "number": 1,
                        "title": "雨夜密令",
                        "synopsis": "收到密令",
                        "hook": "密令落款竟是她自己",
                    },
                    {
                        "number": 2,
                        "title": "旧案重启",
                        "synopsis": "重查十年前旧案",
                        "hook": "证人称凶手早已死去",
                    },
                ],
            })
            content = (
                '{"script":"第二集，沈砚带伤重查旧案。",'
                '"shots":[{"prompt":"沈砚在御街翻看旧案卷宗","characters":["沈砚"],'
                '"scene":"长安御街","seconds":4}]}'
            )
            with patch(
                "webui.server.call_ai_chat",
                return_value=(content, {"total_tokens": 64}, "stop"),
            ) as chat:
                result = app.ai_drama_episode({
                    "series_id": series["id"],
                    "episode_number": 2,
                    "shot_count": 4,
                    "state_carry": "沈砚左肩有伤，不能提重物",
                    "script": "本集备注：旧案卷宗来自宫中。",
                })

            messages = chat.call_args.args[1]
            self.assertIn("生成第 2 集详细剧本与分镜", messages[0]["content"])
            self.assertIn("承接上一集结尾钩子", messages[0]["content"])
            self.assertIn("密令落款竟是她自己", messages[1]["content"])
            self.assertIn("重查十年前旧案", messages[1]["content"])
            self.assertIn("沈砚左肩有伤，不能提重物", messages[1]["content"])
            self.assertIn("旧案卷宗来自宫中", messages[1]["content"])
            self.assertEqual(result["episode_number"], 2)
            self.assertEqual(result["title"], "旧案重启")
            self.assertEqual(result["script"], "第二集，沈砚带伤重查旧案。")
            self.assertEqual(
                result["shots"][0]["character_ids"],
                [series["characters"][0]["id"]],
            )
            self.assertEqual(
                result["shots"][0]["scene_id"],
                series["scenes"][0]["id"],
            )
            self.assertEqual(result["model"], "episode-model")

    def test_episode_pacing_presets_and_legacy_fallback(self) -> None:
        from webui.workspaces.ai_prompts import resolve_episode_pacing

        p45 = resolve_episode_pacing(45)
        self.assertEqual((p45["shot_count"], p45["seconds_min"], p45["seconds_max"]), (8, 3, 6))
        p60 = resolve_episode_pacing(60)
        self.assertEqual((p60["shot_count"], p60["seconds_min"], p60["seconds_max"]), (10, 4, 8))
        p90 = resolve_episode_pacing(90, 12)
        self.assertEqual((p90["shot_count"], p90["seconds_min"], p90["seconds_max"]), (12, 6, 8))

        snapped = resolve_episode_pacing(70)
        self.assertEqual(snapped["episode_seconds"], 60)

        custom_shots = resolve_episode_pacing(90, 6)
        self.assertEqual(custom_shots["shot_count"], 6)
        self.assertGreater(custom_shots["seconds_min"], p90["seconds_min"])

        legacy = resolve_episode_pacing(None, 4)
        self.assertEqual(legacy["episode_seconds"], 0)
        self.assertEqual(legacy["shot_count"], 4)
        self.assertEqual((legacy["seconds_min"], legacy["seconds_max"]), (2, 8))

    def test_ai_drama_draft_uses_episode_duration_for_pacing_and_series(self) -> None:
        from webui.server import App
        from webui.workspaces.drama import DramaSeriesStore
        try:
            from webui.support import MemorySettings
        except ImportError:
            from support import MemorySettings

        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "draft-model"})
        plan_content = (
            '{"title":"雨夜","logline":"刑警追查预告电话",'
            '"style":"冷色写实","characters":[{"name":"林夏"}],"scenes":[{"name":"雨夜街道"}],'
            '"episodes":[{"title":"来电","synopsis":"接到预告电话","hook":"对方知道自己名字"},'
            '{"title":"追踪","synopsis":"追踪来电信号","hook":"信号来自警局内部"}]}'
        )
        episode_content = (
            '{"script":"雨夜，林夏接电话。","shots":[{"prompt":"林夏接听电话",'
            '"characters":["林夏"],"scene":"雨夜街道","seconds":5}]}'
        )
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (plan_content, {"total_tokens": 30}, "stop"),
                (episode_content, {"total_tokens": 40}, "stop"),
            ],
        ) as chat:
            result = app.ai_drama_draft(
                {"idea": "刑警接到预告电话", "episode_count": 2, "episode_seconds": 90}
            )

        plan_messages = chat.call_args_list[0].args[1]
        episode_messages = chat.call_args_list[1].args[1]
        self.assertIn("每集约 90 秒、约 12 个镜头（单镜 6-8 秒）", plan_messages[0]["content"])
        self.assertIn("每集目标时长：约 90 秒", plan_messages[1]["content"])
        self.assertIn("恰好 12 个镜头", episode_messages[0]["content"])
        self.assertIn("seconds 为 6-8", episode_messages[0]["content"])
        self.assertIn("900-1800 字", episode_messages[0]["content"])
        self.assertIn("本集目标时长：约 90 秒", episode_messages[1]["content"])
        self.assertEqual(result["draft"]["episode_seconds"], 90)
        self.assertEqual(result["draft"]["shots_per_episode"], 12)

        with tempfile.TemporaryDirectory() as temporary:
            app.drama_series = DramaSeriesStore(Path(temporary) / "series")
            series = app.drama_series.create({
                **result["draft"],
                "title": "雨夜系列",
            })
            self.assertEqual(series["episode_seconds"], 90)

            content = (
                '{"script":"第二集，继续追查。","shots":[{"prompt":"林夏翻看档案",'
                '"characters":["林夏"],"scene":"雨夜街道","seconds":6}]}'
            )
            with patch(
                "webui.server.call_ai_chat",
                return_value=(content, {"total_tokens": 50}, "stop"),
            ) as ep_chat:
                app.ai_drama_episode({"series_id": series["id"], "episode_number": 2})

            ep_messages = ep_chat.call_args.args[1]
            self.assertIn("恰好 12 个镜头", ep_messages[0]["content"])
            self.assertIn("seconds 为 6-8", ep_messages[0]["content"])
            self.assertIn("本集目标时长：约 90 秒", ep_messages[1]["content"])


class AIWorkflowComplianceTests(unittest.TestCase):
    BASIC_PROMPT = (
        "integrated_multimodal_description: [Shot 1] A cat sits by a rainy window.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )
    REFERENCE_PROMPT = (
        "subject_definitions:\n"
        "<Picture 1> is a cat with grey fur.\n\n"
        "summary:\n"
        "[reference generation] The cat from <Picture 1> sits by a window.\n\n"
        "retention_analysis:\n"
        "<Subject 1> (throughout [Shot 1]): fur pattern and eye color "
        "fully_preserved from <Picture 1>.\n\n"
        "detailed_description:\n"
        "[Shot 1] The cat watches rain slide down the glass.\n\n"
        "overall_soundscape: Steady rain and soft room tone.\n\n"
        "non_diegetic_music: N/A"
    )

    @staticmethod
    def make_ai_prompt_app() -> App:
        app = App.__new__(App)
        app.settings = MemorySettings({"ai_model": "test-model"})
        return app

    def test_reference_workflow_generate_requires_reference_six_sections(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "Put the person from <Picture 1> into a rainy street",
                "language": "en",
                "workflow": "reference",
                "context": {"aspect": "9:16", "audio": "generate"},
            }
        )
        system = messages[0]["content"]
        self.assertIn("参考六段式", system)
        self.assertIn("不要改成基础三段式", system)

        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[
                (self.BASIC_PROMPT, {}, "stop"),
                (self.REFERENCE_PROMPT, {}, "stop"),
            ],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "Put the person from <Picture 1> into a rainy street",
                    "language": "en",
                    "workflow": "reference",
                    "context": {"aspect": "9:16", "audio": "generate"},
                }
            )
        self.assertEqual(result["prompt"], self.REFERENCE_PROMPT)
        self.assertEqual(chat.call_count, 2)
        retry_message = chat.call_args_list[1].args[1][-1]["content"]
        self.assertIn("subject_definitions", retry_message)
        self.assertIn("参考六段式", retry_message)

    def test_character_workflow_generate_requires_reference_schema(self) -> None:
        issues = ai_prompt_validation_issues(
            self.BASIC_PROMPT,
            language="en",
            mode="generate",
            required_schema="reference",
        )
        self.assertTrue(any("缺少字段" in item and "subject_definitions" in item for item in issues))
        self.assertEqual(
            ai_prompt_validation_issues(
                self.REFERENCE_PROMPT,
                language="en",
                mode="generate",
                required_schema="reference",
            ),
            [],
        )

    def test_dialogue_tags_require_speaker_and_language_tag(self) -> None:
        wrong_speaker = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat sits by a rainy window. <S1> says: 别回头",
        )
        issues = ai_prompt_validation_issues(wrong_speaker, language="zh")
        self.assertTrue(any("说话人标记写错" in item for item in issues))

        missing_lang = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "(S1) says: <d>Hello</d>",
        )
        issues = ai_prompt_validation_issues(missing_lang, language="en")
        self.assertTrue(any("缺少语种" in item for item in issues))

        missing_dialogue = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "(S1) says: 你好",
        )
        issues = ai_prompt_validation_issues(missing_dialogue, language="zh")
        self.assertTrue(any("缺少 <d>" in item for item in issues))

        no_speaker = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "A cat says: <d>[Chinese]你好</d>",
        )
        issues = ai_prompt_validation_issues(no_speaker, language="zh")
        self.assertTrue(any("必须用 (S1)" in item for item in issues))

        proper = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "一只猫坐在雨窗前，(S1) 说：<d>[Chinese]你好</d>",
        ).replace("Steady rain and soft room tone.", "持续的雨声与室内底噪。")
        self.assertEqual(ai_prompt_validation_issues(proper, language="zh"), [])

        fullwidth = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "猫（S1）说：<d>[Chinese]你好</d>",
        ).replace("Steady rain and soft room tone.", "持续的雨声与室内底噪。")
        self.assertEqual(ai_prompt_validation_issues(fullwidth, language="zh"), [])

        mixed = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.",
            "16:9 widescreen，一只猫坐在雨窗前，through 00:08.000。",
        ).replace("Steady rain and soft room tone.", "持续的雨声与室内底噪。")
        self.assertTrue(
            any("输出语言错误" in item for item in ai_prompt_validation_issues(mixed, language="zh"))
        )

    def test_frames_generate_includes_and_requires_keyframe_alignment(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "The girl turns from the window and walks to the door",
                "language": "zh",
                "workflow": "frames",
                "context": {
                    "aspect": "9:16",
                    "frames": 209,
                    "seconds": 8.71,
                    "audio": "generate",
                    "first_frame": True,
                    "last_frame": True,
                },
            }
        )
        system = messages[0]["content"]
        user = messages[1]["content"]
        alignment = "关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 8.71 秒精确结束于提供的尾帧。"
        self.assertIn(alignment, system)
        self.assertIn(alignment, user)

        issues = ai_prompt_validation_issues(
            self.BASIC_PROMPT.replace("A cat sits by a rainy window.", "一只猫坐在雨窗前。").replace("Steady rain and soft room tone.", "持续的雨声。"),
            language="zh",
            mode="generate",
            require_frame_alignment=True,
        )
        self.assertTrue(any("缺少关键帧对齐指令" in item for item in issues))

        aligned = "关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 8.71 秒精确结束于提供的尾帧。\n\n" + self.BASIC_PROMPT.replace("A cat sits by a rainy window.", "一只猫坐在雨窗前。").replace("Steady rain and soft room tone.", "持续的雨声。")
        self.assertEqual(
            ai_prompt_validation_issues(
                aligned,
                language="zh",
                mode="generate",
                require_frame_alignment=True,
            ),
            [],
        )

        single = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "猫在窗边转头",
                "language": "zh",
                "workflow": "frames",
                "context": {
                    "frames": 209,
                    "seconds": 8.71,
                    "first_frame": False,
                    "last_frame": True,
                },
            }
        )
        self.assertIn("提供的尾帧就是第 8.71 秒的精确最后一帧", single[0]["content"])
        self.assertIn("不要使用 <Picture N>", single[0]["content"])

        tagged = aligned.replace("一只猫坐在雨窗前。", "<Picture 1> 中的一只猫坐在雨窗前。")
        issues = ai_prompt_validation_issues(
            tagged,
            language="zh",
            mode="generate",
            require_frame_alignment=True,
            forbid_reference_tags=True,
        )
        self.assertTrue(any("首尾帧提示词没有图片编号" in item for item in issues))

    def test_multi_segment_shot_numbering_resets_per_beat(self) -> None:
        messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "请分成两个镜头：女孩回头，然后推门进店",
                "language": "zh",
                "workflow": "text",
            }
        )
        system = messages[0]["content"]
        self.assertIn("各自从 [Shot 1] 重新开始编号", system)
        self.assertIn("不要跨 || 分段连续编号", system)
        self.assertIn("首尾相接", system)
        self.assertIn("At 00:02.500", system)

        bad_second_beat = (
            self.BASIC_PROMPT.replace("A cat sits by a rainy window.", "A cat sits by a window.")
            + " || "
            + self.BASIC_PROMPT.replace("[Shot 1]", "[Shot 2]").replace(
                "A cat sits by a rainy window.", "The cat jumps down."
            )
        )
        issues = ai_prompt_validation_issues(
            bad_second_beat,
            language="en",
            mode="generate",
            explicit_segments=2,
        )
        self.assertTrue(any("第 2 段" in item and "编号必须从 1" in item for item in issues))

        good = (
            self.BASIC_PROMPT.replace("A cat sits by a rainy window.", "A cat sits by a window.")
            + " || "
            + self.BASIC_PROMPT.replace("A cat sits by a rainy window.", "The cat jumps down.")
        )
        self.assertEqual(
            ai_prompt_validation_issues(
                good,
                language="en",
                mode="generate",
                explicit_segments=2,
            ),
            [],
        )

        app = self.make_ai_prompt_app()
        with patch(
            "webui.server.call_ai_chat",
            side_effect=[(bad_second_beat, {}, "stop"), (good, {}, "stop")],
        ) as chat:
            result = app.ai_prompt(
                {
                    "mode": "generate",
                    "instruction": "please use 2 segments for a cat",
                    "language": "en",
                    "workflow": "text",
                }
            )
        self.assertEqual(result["prompt"], good)
        self.assertEqual(chat.call_count, 2)
        retry_message = chat.call_args_list[1].args[1][-1]["content"]
        self.assertIn("[Shot 1] 重新编号", retry_message)

    def test_edit_requires_na_music_and_image_forbids_h3_sections(self) -> None:
        with_music = self.BASIC_PROMPT.replace(
            "non_diegetic_music: N/A",
            "non_diegetic_music: Soft ambient synth pad.",
        )
        issues = ai_prompt_validation_issues(
            with_music,
            language="en",
            mode="generate",
            require_nondiegetic_na=True,
        )
        self.assertTrue(any("non_diegetic_music 必须写 N/A" in item for item in issues))

        image_with_sections = self.BASIC_PROMPT.replace(
            "A cat sits by a rainy window.", "一只猫坐在雨窗前。"
        ).replace("Steady rain and soft room tone.", "雨声。")
        issues = ai_prompt_validation_issues(
            image_with_sections,
            language="zh",
            mode="generate",
            require_sections=False,
            forbid_sections=True,
        )
        self.assertTrue(any("当前提示词不使用 MiniMax H3 字段" in item for item in issues))

        colonless_fields = (
            "integrated_multimodal_description\n"
            "写实动作段落。\n"
            "subject_definitions\n"
            "主角为一名短发男子。summary\n"
            "一段连续镜头。\n"
        )
        issues = ai_prompt_validation_issues(
            colonless_fields,
            language="zh",
            mode="generate",
            require_sections=False,
            forbid_sections=True,
        )
        self.assertTrue(any("当前提示词不使用 MiniMax H3 字段" in item for item in issues))
        self.assertEqual(
            ai_prompt_validation_issues(
                "清晨窗边的手冲咖啡，逆光，50mm 镜头，写实摄影。",
                language="zh",
                mode="generate",
                require_sections=False,
                forbid_sections=True,
            ),
            [],
        )

        edit_messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "把红色雨伞换成透明雨伞",
                "language": "zh",
                "workflow": "edit",
            }
        )
        self.assertIn("non_diegetic_music 必须写 N/A", edit_messages[0]["content"])
        image_messages = build_ai_prompt_messages(
            {
                "mode": "generate",
                "instruction": "清晨手冲咖啡",
                "language": "zh",
                "workflow": "image",
            }
        )
        self.assertIn("不要写声音", image_messages[0]["content"])
        self.assertIn("未提供的素材不要虚构参考标签", image_messages[0]["content"])
