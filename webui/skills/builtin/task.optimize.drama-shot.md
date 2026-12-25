---
id: task.optimize.drama-shot
name: 优化短剧单镜提示词
version: 1.0.0
layer: task
priority: 78
modes: [optimize]
workflows: [drama-shot]
constraints:
  max_chars: 4000
---
结合角色设定、场景、统一风格与前后镜，优化本镜的动作、景别、机位、光线、对白与同步声音；
保持人物姿态、服装、场景光线与上镜结尾/下镜开头连贯，节奏紧凑，不要泛泛而谈。
只改写本镜内容，不要重复角色外貌、场景设定与状态承接（渲染前会自动拼上），
不要输出 MiniMax H3 字段名或 || 分段。
