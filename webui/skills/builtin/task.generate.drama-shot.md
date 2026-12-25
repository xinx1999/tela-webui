---
id: task.generate.drama-shot
name: 一句话生成短剧单镜提示词
version: 1.0.0
layer: task
priority: 79
modes: [generate]
workflows: [drama-shot]
constraints:
  max_chars: 4000
---
把一句话创意扩写成短剧单镜画面描述：写清主体动作、景别、机位、光线、对白与同步声音，
并与已给的角色、场景、统一风格、状态承接及前后镜动作衔接。
只写本镜内容，不要重复角色外貌、场景设定与状态承接（渲染前会自动拼上），
不要输出 MiniMax H3 字段名或 || 分段。
