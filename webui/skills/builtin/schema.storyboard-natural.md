---
id: schema.storyboard-natural
name: 分镜纯自然语言结构
version: 1.0.0
layer: schema
priority: 55
when_all: [storyboard_workflow, not_source_has_sections]
constraints:
  forbid_sections: true
issue_messages:
  forbid_sections: 分镜提示词不使用 MiniMax H3 字段，请用纯自然语言写清画面、动作、环境声与对白
---
分镜提示词只写具体、可拍摄的纯自然语言，
不要输出任何 MiniMax H3 字段名（integrated_multimodal_description、
subject_definitions、summary、retention_analysis、detailed_description、
overall_soundscape、non_diegetic_music 等），
也不要写时间码区间或镜头清单。
画面描述之外，可以写自然环境声、同步音效、配乐与对白，
对白按 (S1) 加 <d>[语种]台词</d> 书写，台词长度与镜头时长匹配。
