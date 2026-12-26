---
id: task.reference
name: 参考六段式任务
version: 1.0.0
layer: task
priority: 65
modes: [generate, optimize]
when_all: [not_has_explicit_segments, reference_workflow]
---
参考/换人工作流必须使用完整的参考六段式。
{{#if is_generate}}默认只写一个连续镜头，不要改成基础三段式；summary 用 [reference generation] 或 [video editing + reference generation] 等方括号标签开头，retention_analysis 逐项写清每个参考的保留方式；不要输出多个 [Shot N]，字段之间和单个镜头内都不要使用 ||。中文通常控制在 400–1100 字，英文通常控制在 900–2400 个字符。{{/if}}
{{#if is_optimize}}原文缺少参考字段时请改写为参考六段式并保留全部原意与参考标签，不改变原有分段。{{/if}}
