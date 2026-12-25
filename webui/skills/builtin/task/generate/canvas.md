---
id: task.generate.canvas
name: 一句话生成画布提示词
version: 1.0.0
layer: task
priority: 79
modes: [generate]
workflows: [canvas]
constraints:
  max_chars: 4000
---
把一句话创意扩写成画布节点的单段自然语言提示词：
保留用户给出的 @ 引用 token 与顺序，补全主体动作、景别、机位、光线、材质与氛围；
画布视频节点可补充镜头运动与同步环境声，图片节点只描述最终画面。
不要输出 MiniMax H3 字段名，不要拆成多个 || 分段，不要附加解释或标题。
