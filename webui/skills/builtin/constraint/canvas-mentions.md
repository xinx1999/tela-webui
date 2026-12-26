---
id: constraint.canvas-mentions
name: 画布 @ 引用保护
version: 1.0.0
layer: constraint
priority: 38
workflows: [canvas]
when_all: [has_canvas_mentions]
constraints:
  max_chars: 4000
---
画布提示词里的 @ 引用 token（如 @图1、@文1）与上游卡片绑定，决定参考图顺序与文本来源。
必须原样保留每个 token 的字面写法与相对先后顺序，不得改写、重命名、删除、重复或重排；
可以在 token 前后补充自然语言描述，但不要解释 token 的含义。
