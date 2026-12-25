---
id: constraint.prompt-craft
name: 首句定调与可执行性
version: 1.0.0
layer: constraint
priority: 36
when_all: [is_video_prompt]
issue_messages:
  duration_out_of_range: 开头声明的片长必须是 4–15 秒的整数（当前 {seconds} 秒）
  duration_closure_mismatch: 结尾时间码 {actual} 与开头声明的 {expected} 秒不一致
  one_take_marker_missing: 一镜到底必须在开头写明 one continuous unbroken take with no cuts
  aspect_ratio_missing: 首句定调必须写明画幅（如 9:16 vertical / 16:9 widescreen）
  visual_tier_mixed: 视觉档位冲突：真人实拍、3DCG、三渲二不能混用
  meta_prompt_leak: 提示词正文不能出现元说明或编号词：{matches}
  soundscape_duplication: overall_soundscape 不应整句照抄 integrated_multimodal_description
---
视频提示词首句定调：写明画幅（如 9:16 vertical / 16:9 widescreen）、媒介风格档与片长（4–15 秒，写成 N seconds long）。

只有一个 [Shot 1] 时按一镜到底处理，写明 one continuous unbroken take with no cuts，结尾用 through 00:NN.000 收束，并与开头片长一致；多镜按 [Shot N] At 00:XX.XXX 连续切镜。

真人实拍、3DCG、三渲二三档词汇不混用；overall_soundscape 只写环境声、动作声与人声，不整句照抄画面描述。

不得把编辑口令、FACS / AU 编号、negative_prompt、additional_* 或「优化后的提示词」等元说明写进正文。
