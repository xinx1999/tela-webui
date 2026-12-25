---
id: task.optimize.image
name: 优化图片提示词
version: 1.0.0
layer: task
priority: 73
modes: [optimize]
workflows: [image, upscale]
---
优化目标是让单张最终画面可以直接生成：主体、服装、景别、场景、光线、镜头、材质与构图要具体一致。
只描述最终画面，不要写“帮我修改一下”这类指令，也不要把多张参考图拆成多个画面或分镜。
多参考合成时逐一说明 <Picture n> 对应的主体、服装或背景，保持人物身份与服装细节前后一致。
