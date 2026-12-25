---
id: task.generate.character-swap
name: 视频换人身份映射
version: 1.0.0
layer: task
priority: 78
modes: [generate]
workflows: [character]
when_all: [not_has_explicit_segments, reference_workflow]
---
视频换人时 <Video 1> 是源表演视频，<Subject 1> 的身份只来自
<Picture 1> 或 RefMod，summary 标明用 <Subject 1> 完整替换
<Video 1> 的表演者，<Video 1> 的动作/机位/场景/光线在
retention_analysis 中写 attribute_transfer。
