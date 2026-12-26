---
id: repair.craft
name: 纠偏定调、时间码与可执行性
version: 1.0.0
layer: repair
priority: 95
when_all: [is_video_prompt]
---
首句补齐画幅、媒介风格档与 4–15 秒片长（N seconds long）；一镜到底写 one continuous unbroken take with no cuts，结尾 through 00:NN.000 与开头片长一致；
时间码区间必须从 00:00.000 起首尾相接、不重叠，零散动作节点改用 At 00:02.500 写法；
删掉互相冲突的视觉档位词汇、FACS / AU 编号、negative_prompt / additional_* 字段名和一切解释性前言；
overall_soundscape 改写为独立的环境声与动作声，不照抄画面描述整句。
