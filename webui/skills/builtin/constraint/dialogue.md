---
id: constraint.dialogue
name: 对白标记
version: 1.0.0
layer: constraint
priority: 31
when_all: [not_still_image]
issue_messages:
  dialogue_malformed_speaker: 说话人标记写错：{matches}，应写成 (S1) 或 （S1）
  dialogue_unclosed_tag: 对白标签 <d> 必须成对闭合，写成 <d>[Chinese]台词</d> 或 <d>[English]台词</d>
  dialogue_missing_language: 对白标签缺少语种，必须写成 <d>[Chinese]台词</d> 或 <d>[English]台词</d>
  dialogue_empty: 对白标签 <d> 内容为空
  dialogue_missing_speaker: 使用 <d> 台词时必须用 (S1) 或 （S1）标记说话人
  dialogue_missing_tag: 有说话人标记 (S1) 但缺少 <d>[Chinese]台词</d> 标签，直接写台词会导致配音乱码
---
新写对白时使用 <d>[{{dialogue_language}}]...</d>，并在台词前用 (S1) 标记说话人；
禁止把说话人写成 <S1> 或省略 <d> 标签。
沿用原声时不要写说话人或对白标记。
如果用户原文已经明确指定台词语种，则保留其指定。
