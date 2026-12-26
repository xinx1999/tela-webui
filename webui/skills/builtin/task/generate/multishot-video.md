---
id: task.generate.multishot.video
name: 多段基础三段式
version: 1.0.0
layer: task
priority: 64
modes: [generate]
when_all: [has_explicit_segments, not_reference_workflow, is_video_prompt]
---
每个 || 分段都要写全基础三段式字段
（integrated_multimodal_description、overall_soundscape、
non_diegetic_music），不要只写一个字段。
