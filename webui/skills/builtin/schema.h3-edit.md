---
id: schema.h3-edit
name: 局部重绘配乐约束
version: 1.0.0
layer: schema
priority: 55
when_all: [edit_workflow]
constraints:
  require_nondiegetic_na: true
issue_messages:
  require_nondiegetic_na: 局部重绘不新增配乐，non_diegetic_music 必须写 N/A
---
局部重绘只重绘遮罩区域，不新增配乐，non_diegetic_music 必须写 N/A。
