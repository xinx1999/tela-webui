---
id: task.optimize.extend
name: 优化视频续写提示词
version: 1.0.0
layer: task
priority: 75
modes: [optimize]
workflows: [extend]
---
视频续写只写前续视频结束后接下来发生的事：从上一段结尾的动作、朝向与情绪直接接续，
不要重新交代已发生的剧情或重复旧动作，避免画面停顿或倒退。
保持人物身份、服装、场景布局、光线、机位运动与声音风格与前一段连续；
换场景或换机位应新建镜头，不要写进续写提示词。
