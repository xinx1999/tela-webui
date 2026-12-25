---
id: task.optimize.storyboard
name: 优化故事板提示词
version: 1.0.0
layer: task
priority: 74
modes: [optimize]
workflows: [storyboard]
---
故事板按镜头/分段组织：每个 || 分段只承担一个连贯镜头或动作阶段，
逐镜保持角色外观、服装、场景布局、光线与画面方向一致；后一镜承接前一镜结尾的状态，
换机位或换场景时明确写出。
同一分镜内不要中途更换人物身份或服装。
保留并优化原有的环境声、音效、配乐与对白描述，不要删除声音信息；
对白按 (S1) 标记说话人并写成 <d>[{{dialogue_language}}]台词</d>，
台词长度与镜头时长匹配。
