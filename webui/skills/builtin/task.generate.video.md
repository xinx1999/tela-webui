---
id: task.generate.video
name: 单段视频基础三段式
version: 1.0.0
layer: task
priority: 79
modes: [generate]
when_all: [not_has_explicit_segments, not_reference_workflow, is_video_prompt]
---
默认只写一个连续镜头：主体、动作、镜头、光线、环境和声音要完整，
并使用基础三段式（integrated_multimodal_description、overall_soundscape、
non_diegetic_music）；不要输出 subject_definitions、retention_analysis
等参考分析字段，不要输出时间码、镜头清单或多个 [Shot N]，
字段之间和单个镜头内都不要使用 ||。
中文通常控制在 280–700 字，英文通常控制在 700–1600 个字符。
