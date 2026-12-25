---
id: task.generate.character-audio
name: 换人音频策略
version: 1.0.0
layer: task
priority: 77
modes: [generate]
workflows: [character]
when_all: [not_has_explicit_segments]
---
{{#if audio_forced}}本次沿用参考音频：不要新增台词，不要写 (S1) 或 <d> 标签，
overall_soundscape 写完整匹配 <Audio 1> 的原声，
summary 可标注 audio reuse，retention_analysis 保留 <Audio 1>。{{/if}}
{{#if audio_none}}本次静音：overall_soundscape 与 non_diegetic_music 写 N/A，
不要写对白或声音。{{/if}}
{{#if audio_generate}}本次生成新声音：台词用 (S1) 标记说话人并写成
<d>[{{dialogue_language}}]台词</d>，口型与新台词同步。{{/if}}
