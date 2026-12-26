---
id: schema.natural-language
name: 纯自然语言结构
version: 1.0.0
layer: schema
priority: 55
when_all: [not_is_video_prompt, not_source_has_sections]
constraints:
  forbid_sections: true
issue_messages:
  forbid_sections: 当前提示词不使用 MiniMax H3 字段，请直接输出自然语言描述
---
图片、风格、分镜等纯自然语言提示词只写具体、可拍摄的描述，
不要输出任何 MiniMax H3 字段名（integrated_multimodal_description、
subject_definitions、summary、retention_analysis、detailed_description、
overall_soundscape、non_diegetic_music 等）。
{{#if storyboard_workflow}}分镜不要写时间码区间或镜头清单。{{/if}}
{{#if still_image}}不输出音频字段，不要写“静音”“无声音”“配乐”“音效”等音频描述。{{/if}}
{{#if not_still_image}}可以按任务要求写自然环境声、同步音效、配乐与对白。{{/if}}
