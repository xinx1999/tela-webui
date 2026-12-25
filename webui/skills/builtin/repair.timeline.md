---
id: repair.timeline
name: 纠偏时间码
version: 1.0.0
layer: repair
priority: 95
when_all: [is_video_prompt]
---
时间码区间必须从 00:00.000 起首尾相接、不重叠，零散动作节点改用 At 00:02.500 写法；
