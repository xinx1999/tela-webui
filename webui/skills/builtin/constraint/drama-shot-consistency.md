---
id: constraint.drama-shot-consistency
name: 短剧单镜一致性
version: 1.1.0
layer: constraint
priority: 37
workflows: [drama-shot]
constraints:
  max_chars: 4000
  forbid_sections: true
---
本镜提示词只写这一镜的画面动作、景别、机位、光线、对白与同步声音。
统一风格、剧情状态承接、角色外貌与场景设定由渲染前自动拼装，不要在本镜重复描述；
不要自造新的角色名或场景名，不要写「统一风格：」「角色「…」：」这类前缀。
若有上一镜/下一镜动作，保持动作方向与衔接，不重复已经发生的剧情。
本镜按「进入状态 → 本镜主动作 → 结束状态」推进，结束状态即为下一镜的进入状态；
需要排除的内容用正向动作和阶段边界表达，不要堆砌否定词。
输出单段纯自然语言，不要输出 MiniMax H3 字段名，不要拆成多个 || 分段。
