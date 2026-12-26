---
id: schema.preserve-image
name: 保留纯自然语言段落
version: 1.0.0
layer: schema
priority: 51
when_all: [not_is_video_prompt, not_source_has_sections]
---
保持纯自然语言段落，不要添加字段名、标签标题或分析结构。
