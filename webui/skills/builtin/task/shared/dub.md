---
id: task.dub
name: 配音重制提示词任务
version: 1.0.0
layer: task
priority: 74
modes: [generate, optimize]
workflows: [dub]
---
{{#if is_generate}}
配音重制锁定原视频画面：只写对白、配音语气、音效与环境声，
不要改写人物动作、镜头顺序、景别、光线或画面内容，也不要新增画面事件。
integrated_multimodal_description 只按原画面如实描述以锁定视觉，
不添加新主体、新道具或新场景；overall_soundscape 与 non_diegetic_music
写清说话人、台词内容与声场，保留原有说话人对应关系和台词节奏。
{{/if}}
{{#if is_optimize}}
配音重制锁定原视频画面：只优化对白、音效与环境声的描述，
不要改写人物动作、镜头顺序、景别、光线或画面内容，也不要新增画面事件。
保留原有说话人对应关系和台词节奏，只调整声音内容、语气与声场。
{{/if}}
