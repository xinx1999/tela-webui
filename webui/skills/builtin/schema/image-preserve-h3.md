---
id: schema.image-preserve-h3
name: 保留原文 H3 字段
version: 1.0.0
layer: schema
priority: 56
modes: [optimize]
when_all: [not_is_video_prompt, source_has_sections]
---
原文已经包含 MiniMax H3 字段，请保留原有字段顺序、名称与内容结构；
若原文是纯自然语言，则保持纯自然语言。
