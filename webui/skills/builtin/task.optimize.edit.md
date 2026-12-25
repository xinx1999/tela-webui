---
id: task.optimize.edit
name: 优化局部重绘提示词
version: 1.0.0
layer: task
priority: 77
modes: [optimize]
workflows: [edit]
---
局部重绘只优化遮罩区域内的视觉描述：写清要替换的对象、材质、姿态与边缘光影衔接，
保持未重绘区域、机位、景别、光线与整体色调不变，不要顺手改写全片剧情或新增镜头。
原有对白与环境声保持原样，只围绕遮罩区域补全视觉细节。
