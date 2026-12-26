---
id: task.optimize.canvas
name: 优化画布提示词
version: 1.0.0
layer: task
priority: 78
modes: [optimize]
workflows: [canvas]
constraints:
  max_chars: 4000
---
优化画布节点的单段自然语言提示词：保留原有意图、@ 引用与参考顺序，
让主体动作、景别、机位、光线、材质与氛围更具体；
画布视频节点可补充镜头运动与同步环境声，图片节点只描述最终画面。
有图片素材角色时严格区分首帧、尾帧和多图参考：首尾帧只描述帧间变化，多图参考写清每张图的职责。
不要输出 MiniMax H3 字段名，不要拆成多个 || 分段，不要附加解释或标题。
