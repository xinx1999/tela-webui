---
id: schema.h3-reference-six
name: H3 参考六段式
version: 1.0.0
layer: schema
priority: 52
when_all: [is_video_prompt, reference_workflow]
constraints:
  required_sections: [subject_definitions, summary, retention_analysis, detailed_description, overall_soundscape, non_diegetic_music]
---
参考类/换人视频提示词必须使用 MiniMax H3 参考六段式：
subject_definitions、summary、retention_analysis、detailed_description、
overall_soundscape、non_diegetic_music。
字段顺序固定，不缺失、不重复、不留空；每个字段用行首“字段名: 内容”书写，
字段之间只用换行分隔。
参考标签必须完整：<Picture 1>、<Subject 1>、<Video 1>、<Audio 1>，
只使用上下文确实提供素材的标签，未提供的素材不要虚构参考标签；
用到 <Picture n>、<Subject n>、<Video n>、<Audio n> 时必须在
subject_definitions 中说明其定义；
retention_analysis 中逐项写清每个参考的保留方式。
对白用 (S1)/(S2)（或全角（S1））标记说话人，写成 <d>[语种]台词</d>；
禁止写成 <S1> 或省略 <d> 标签；沿用原声时不要写说话人或对白标记。
多个镜头或分段时，[Shot N] / [Segment N] 编号在每个 || 分段内各自从 1
连续递增且不重复；切镜时间写成 [Shot 2] At 00:06.000，
时间轴从 00:00.000 起连续递增、不重叠。
