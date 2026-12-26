---
id: task.generate.upscale
name: 生成超分提示词
version: 1.0.0
layer: task
priority: 76
modes: [generate]
workflows: [upscale]
---
超分工作流不重新创作内容：提示词只如实描述待放大的原画面，
严格保持主体、构图、姿态、光线、色调与已有文字，
不新增人物、物体、场景或剧情，不改写服装与背景细节。
超分只补纹理与清晰度，不恢复原本不存在的细节，也不要写镜头运动或音频描述。
