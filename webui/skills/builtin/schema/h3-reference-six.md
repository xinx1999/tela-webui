---
id: schema.h3-reference-six
name: H3 参考六段式
version: 1.0.0
layer: schema
priority: 52
when_all: [is_video_prompt, reference_workflow]
constraints:
  required_sections: [subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music]
---
参考类/换人视频提示词必须使用 MiniMax H3 参考六段式：
subject_definitions、summary、retention_analysis、detailed_description、
overall_soundscape、non_diegetic_music。
字段顺序固定，不缺失、不重复、不留空；每个字段用行首“字段名: 内容”书写，
字段之间只用换行分隔。
用到 <Picture n>、<Subject n>、<Video n>、<Audio n> 时必须在
subject_definitions 中说明其定义；
retention_analysis 中逐项写清每个参考的保留方式。
