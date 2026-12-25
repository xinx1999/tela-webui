---
id: repair.image
name: 纠偏图片自然语言
version: 1.0.0
layer: repair
priority: 92
when_all: [not_is_video_prompt, not_source_has_sections]
---
图片/风格/分镜提示词只输出纯自然语言，不要任何 H3 字段；
