---
id: schema.preserve-video
name: 保留视频字段结构
version: 1.0.0
layer: schema
priority: 50
when_all: [is_video_prompt]
issue_messages:
  h3_missing_reference_sections: 缺少 MiniMax H3 参考六段式字段（subject_definitions、summary、retention_analysis、detailed_description、overall_soundscape、non_diegetic_music）
  h3_missing_any_sections: 缺少 MiniMax H3 字段（基础三段式或参考六段式）
  h3_duplicate_fields: 字段重复：{names}
  h3_missing_fields: 缺少字段：{names}
  h3_mixed_schemas: 字段不属于同一套结构：{names}
  h3_wrong_order: 字段顺序错误，应为：{names}
  h3_empty_field: 字段内容为空：{name}
---
保留原提示词的结构、字段名和段落标签，例如 subject_definitions、summary、
retention_analysis、detailed_description、integrated_multimodal_description、
overall_soundscape、non_diegetic_music 以及 [Shot N] / [Segment N] 编号。
