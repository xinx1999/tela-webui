---
id: task.generate.reference
name: 单段参考六段式
version: 1.0.0
layer: task
priority: 76
modes: [generate]
when_all: [not_has_explicit_segments, reference_workflow]
---
默认只写一个连续镜头，必须使用参考六段式：subject_definitions、
summary、retention_analysis、detailed_description、overall_soundscape、
non_diegetic_music，字段顺序固定、不缺失、不重复、不留空，
不要改成基础三段式。
summary 用 [reference generation] 或 [video editing + reference generation] 等方括号标签开头；
retention_analysis 中逐项写清每个参考的保留方式；
不要输出多个 [Shot N]，字段之间和单个镜头内都不要使用 ||。
中文通常控制在 400–1100 字，英文通常控制在 900–2400 个字符。
