---
id: task.generate.multishot
name: 指定分段数生成
version: 1.0.0
layer: task
priority: 73
modes: [generate]
when_all: [has_explicit_segments]
---
用户明确要求输出 {{explicit_segments}} 个镜头/分段。必须输出恰好 {{explicit_segments}} 个非空分段，相邻分段之间只能使用 || 分隔
（前后各保留空格或换行）；
不要用空行、Markdown 标题或镜头清单代替 ||。
每个 || 分段内部保持一个连贯镜头。
每个分段内的 [Shot N] 各自从 [Shot 1] 重新开始编号，
不要跨 || 分段连续编号。
