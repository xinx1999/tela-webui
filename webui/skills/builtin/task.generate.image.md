---
id: task.generate.image
name: 单段图片生成
version: 1.0.0
layer: task
priority: 81
modes: [generate]
when_all: [not_has_explicit_segments, not_is_video_prompt, not_storyboard_workflow]
---
默认只写一个连续画面：主体、景别、场景、光线、镜头与材质要完整；
不要输出音频字段、时间码、镜头清单或多个 [Shot N]，不要使用 ||；
不要写声音、静音、配乐等音频描述。
中文通常控制在 80–300 字，英文通常控制在 200–700 个字符。
