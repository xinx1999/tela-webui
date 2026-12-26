---
id: constraint.timeline
name: 时间轴写法
version: 1.0.0
layer: constraint
priority: 32
when_all: [is_video_prompt]
issue_messages:
  timeline_duplicate_number: "[{label} N] 编号重复"
  timeline_non_sequential: "[{label} N] 编号必须从 1 开始连续递增"
  timeline_invalid_timestamp: "[{label} {number}] 时间码格式无效"
  timeline_must_start_zero: "[{label} 1] 时间轴必须从 00:00.000 开始"
  timeline_not_increasing: "[{label} {number}] 时间轴重叠或未递增"
  timeline_invalid_range: 时间码区间格式无效
  timeline_range_order: 时间码区间必须起点早于终点
  timeline_range_overlap: 时间码区间重叠
  timeline_range_gap: 时间码区间不连续
  frame_alignment_both_zh: 关键帧对齐：第 0.00 秒必须精确使用提供的首帧，并在 {seconds} 秒精确结束于提供的尾帧。
  frame_alignment_first_zh: 关键帧对齐：提供的首帧就是第 0.00 秒的精确第一帧。
  frame_alignment_last_zh: 关键帧对齐：提供的尾帧就是第 {seconds} 秒的精确最后一帧。
  frame_alignment_generic_zh: 关键帧对齐：使用提供的首帧作为起点、尾帧作为终点。
  frame_alignment_both_en: "Keyframe alignment: start exactly on the provided opening frame at 0.00 seconds and finish exactly on the provided closing frame at {seconds} seconds."
  frame_alignment_first_en: "Keyframe alignment: the provided opening frame is the exact first frame at 0.00 seconds."
  frame_alignment_last_en: "Keyframe alignment: the provided closing frame is the exact final frame at {seconds} seconds."
  frame_alignment_generic_en: "Keyframe alignment: use the provided opening keyframe at the start and the provided closing keyframe at the end."
---
多个镜头或分段时，[Shot N] / [Segment N] 编号在每个 || 分段内各自从 1
连续递增且不重复；切镜时间写成 [Shot 2] At 00:06.000，
时间轴从 00:00.000 起连续递增、不重叠。
时间码区间（如 00:00.000–00:04.000）只能用于从 00:00.000 开始
首尾相接的整段时间轴，区间之间不能重叠或留空；独立动作节点请写成
[Shot N] At 00:02.500 或句中 At 00:02.500。
