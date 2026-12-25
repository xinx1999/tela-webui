---
id: schema.image-natural
name: 图片纯自然语言
version: 1.0.0
layer: schema
priority: 57
when_all: [not_is_video_prompt, not_storyboard_workflow, not_source_has_sections]
constraints:
  forbid_sections: true
issue_messages:
  forbid_sections: 图片/风格提示词不使用 MiniMax H3 字段，请直接输出自然语言描述
---
图片/风格提示词只写简洁、具体的纯自然语言描述，
不要输出任何 MiniMax H3 字段名（integrated_multimodal_description、
subject_definitions、summary、retention_analysis、detailed_description、
overall_soundscape、non_diegetic_music 等），
不输出音频字段，不要写“静音”“无声音”“配乐”“音效”等音频描述。
