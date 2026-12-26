---
id: task.frames
name: 首尾帧对齐任务
version: 1.0.0
layer: task
priority: 60
modes: [generate, optimize]
when_all: [frames_workflow, has_frame_alignment]
constraints:
  require_frame_alignment: true
issue_messages:
  frame_alignment_missing_zh: 缺少关键帧对齐指令（需单独一行写明「关键帧对齐：第 0.00 秒…第 X 秒…」，包含首帧与尾帧的精确时间）
  frame_alignment_missing_en: 缺少关键帧对齐指令（需单独一行写明 Keyframe alignment: ...，包含首帧 0.00 秒与尾帧精确时间）
---
提示词最上方必须保持或补上单独一行的关键帧对齐指令：
「{{frame_alignment}}」，然后空一行再写字段。
不要使用 <Picture N>/<Subject N> 标签，用“提供的首帧”“提供的尾帧”和普通主体描述。
