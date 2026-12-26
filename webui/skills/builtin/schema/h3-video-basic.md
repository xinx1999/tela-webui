---
id: schema.h3-video-basic
name: H3 基础三段式
version: 1.0.0
layer: schema
priority: 53
when_all: [is_video_prompt, not_reference_workflow]
constraints:
  required_sections: [integrated_multimodal_description, overall_soundscape, non_diegetic_music]
---
视频提示词使用 MiniMax H3 规范：基础三段式
integrated_multimodal_description、overall_soundscape、non_diegetic_music；
如果用户原文已经包含参考六段式字段（subject_definitions、summary、
retention_analysis、detailed_description），则保持原文的参考六段式结构。
字段顺序固定，不缺失、不重复、不留空；每个字段用行首“字段名: 内容”书写，
字段之间只用换行分隔。
{{#if not_frames_workflow}}用到 <Picture n>、<Subject n>、<Video n>、<Audio n> 时在对应字段中说明其定义。{{/if}}
