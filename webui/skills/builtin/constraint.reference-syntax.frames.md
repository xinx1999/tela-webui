---
id: constraint.reference-syntax.frames
name: 首尾帧参考语法
version: 1.0.0
layer: constraint
priority: 34
when_all: [frames_workflow]
constraints:
  forbid_reference_tags: true
issue_messages:
  forbid_reference_tags: 首尾帧提示词没有图片编号，不能使用 {tags}，请改用「提供的首帧」「提供的尾帧」和普通主体描述
---
首尾帧工作流没有图片编号：禁止使用 <Picture N>、<Subject N> 标签，
用“提供的首帧”“提供的尾帧”和普通主体描述（主要人物/主体）。
