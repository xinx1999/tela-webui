---
id: task.generate.multishot.reference
name: 多段参考六段式
version: 1.0.0
layer: task
priority: 74
modes: [generate]
when_all: [has_explicit_segments, reference_workflow]
---
每个 || 分段都要写全参考六段式字段（subject_definitions、summary、
retention_analysis、detailed_description、overall_soundscape、
non_diegetic_music），不要只写基础三段式或只写一个字段。
