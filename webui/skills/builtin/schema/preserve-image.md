---
id: schema.preserve-image
name: 保留纯自然语言段落
version: 1.0.0
layer: schema
priority: 51
when_all: [not_is_video_prompt]
---
{{#if source_has_sections}}原文已经包含 MiniMax H3 字段，请保留原有字段顺序、名称与内容结构；若原文是纯自然语言，则保持纯自然语言。{{/if}}
{{#if not_source_has_sections}}保持纯自然语言段落，不要添加字段名、标签标题或分析结构。{{/if}}
