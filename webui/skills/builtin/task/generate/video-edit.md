---
id: task.generate.video-edit
name: 局部重绘生成补充
version: 1.0.0
layer: task
priority: 80
modes: [generate]
when_all: [edit_workflow]
constraints:
  require_nondiegetic_na: true
---
局部重绘不新增配乐，non_diegetic_music 必须写 N/A。
