# Tela WebUI

[English README](README.en.md) · 简体中文

> 界面语言：顶栏右侧 **中 / EN** 可切换简体中文与英文界面（记忆在浏览器本地，默认中文，详见 [English README](README.en.md)）。页面视图走 `#/create`、`#/drama`、`#/canvas`、`#/library`、`#/examples` hash 路由，刷新与后退不会丢失当前工作区。

<p align="center">
  <img alt="Windows 10/11" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white">
  <img alt="Python 3.10+" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111">
  <img alt="Tela CLI" src="https://img.shields.io/badge/engine-Tela%20CLI-3FE0B4">
  <img alt="MiniMax H3" src="https://img.shields.io/badge/model-MiniMax%20H3-7B61FF">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-yes-2EA043">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
</p>

<p align="center">
  <strong>把 Tela 的本地视频与图片生成能力，变成可直接使用的网页工作台。</strong>
</p>

![Tela WebUI 创作主控台](docs/screenshots/creator.png)

Tela WebUI 是围绕 [Tela](https://github.com/sfumato-ai/tela) CLI 构建的本地优先 WebUI。它把 `tela render` 封装成五步创作向导、独立短剧工作区和无限画布，覆盖文生视频、首尾帧、参考生视频、视频换人、图片创作、独立超分，以及短剧角色、场景、分镜和整集成片拼接；并提供实时预览、作品库、双语提示词模板、AI 提示词助手与声明式提示词技能、成片水印、角色 RefMod 和模型管理。生成结果按来源分类落盘，作品库删除会联动清理关联文件，短剧整集可一次按镜号顺序入队。

> 这是本地桌面工作台，不是云服务。服务默认只监听 `127.0.0.1`，素材、任务记录和成片都保存在本机。只有主动使用 AI 提示词助手时，提示词才会发送到你配置的 AI 接口。
>
> **本仓库只提供 Web 界面，不附带 Tela 引擎，也不附带任何模型权重。** 引擎和模型需要你自行下载并接受各自许可，详见 [安装](docs/installation.md) 与 [许可](docs/license.md)。

## 目录

- [功能概览](#功能概览)
- [支持的工作流](#支持的工作流)
- [界面预览](#界面预览)
- [安装](docs/installation.md)
- [使用要点](docs/usage.md)
- [输出目录与作品库管理](#输出目录与作品库管理)
- [模型与显存策略](#模型与显存策略)
- [模型配方速查](docs/recipes.md)
- [参数说明](docs/parameters.md)
- [许可](docs/license.md)
- [项目结构](#项目结构)
- [开发](#开发)
- [安全与隐私](#安全与隐私)
- [常见问题](docs/faq.md)
- [相关链接](#相关链接)

## 功能概览

| 功能 | 说明 |
| --- | --- |
| **创作台 + 短剧创作 + 无限画布** | 创作台负责单次视频与图片任务；短剧页集中管理角色、场景、分镜和整集成片；画布负责自由排布与节点内生成 |
| **五步创作向导（分栏布局）** | 左侧常驻步骤导航 + 中间内容 + 底部通栏操作栏：回跳自由、前进按缺项门禁、支持键盘导航与容器查询响应式回落；底部常驻预检状态与阻塞提示，重置参数 8 秒内可撤销 |
| **卡片化高级选项** | 输出与参数步骤内按工作流折叠成卡片，只显示当前工作流相关项；「专家调试参数」总开关默认关闭，关闭时底层与实验参数按默认值提交；输入数值时不会导致滚动条跳回顶部 |
| **实时采样预览** | 将 Tela 返回的 ANSI 24-bit 半块字符 HUD 解析为像素矩阵绘制到 canvas，显示采样预览、进度、步数、ETA、耗时与完整日志，完成后自动切换到成片；实时日志可折叠并记住开关状态 |
| **SSE 实时推送** | `/api/events` 以 Server-Sent Events 推送任务快照、阶段进度、HUD 与日志；断线自动回退 2 秒轮询，日志与进度通过外部 store 按切片订阅，生成期间画布与输入不卡顿 |
| **两阶段超分** | 生成完成后自动用 RelayVSR / SeedVR2 对成片或图片做第二阶段 AI 超分；修饰符按超分模型族自动过滤，阶段 2 失败保留第一阶段成片 |
| **长视频自动分块** | RelayVSR 处理超过阈值（默认 45 秒）的视频时按 30 秒无损拆分，逐段超分后无损拼接并保留原音轨 |
| **原图 / 结果对比** | 超分与视频换人支持并排、幕帘、洋葱皮三种对比模式，带滚轮缩放、拖动平移与视频同步 |
| **中英双语提示词模板** | 每个工作流提供对应模板，可切换中文或 English；占位符会自动转成中性描述 |
| **AI 提示词助手** | 连接 OpenAI 兼容接口，读取 `/models` 列表，支持一键并行扫描当前接口与本机 Ollama / LM Studio 并点选模型；可优化当前提示词或从一句描述生成完整提示词；内置结构化 Brief 构造器与声明式提示词技能 |
| **声明式提示词技能（Skill）** | 46 个内置技能按层级自动匹配工作流；支持在线新建/编辑、从 GitHub 导入，以及「启用 / 加入自动匹配 / 手动勾选追加」分层控制 |
| **成片水印** | 全局开关 + 自定义文字与四角位置，开启后所有入口的图片与视频输出统一叠加，默认右下角灰色 `xin`，由 ffmpeg 后处理 |
| **分类输出目录** | 任务输出默认按来源分到 `webui/data/output/` 下的 `studio`、`drama`、`canvas`（根目录可在「设置 → 模型与路径」中修改），预检与预览临时文件也落在对应分类 |
| **作品库删除联动** | 删除作品会同步清理任务输出、日志、参数快照、采纳素材、首尾帧、短剧成片状态与画布节点引用 |
| **清理素材缓存** | 顶栏「设置 → 清理素材缓存」只删除未被任何任务或项目引用的 `asset-*` 素材，按分类逐项核对后给出明细 |
| **本地数据占用总览** | 「设置 → 显存与内存」展示作品输出、上传素材、缩略图缓存、画布/短剧项目、任务记录与提示词技能六类占用与文件数，便于判断是否需要清理 |
| **短剧整集按序入队** | 点「生成短剧成片」一次性把整集所有镜头按镜号排队，任务标题标明「剧名·第几集 · 第 N/M 镜」，无需逐个等待 |
| **短剧镜头复用与首帧衔接** | 已生成镜头用指纹比对，参数未变则跳过重跑；同场同角色的相邻镜头默认用前一镜尾帧作首帧，换场或换角色自动断开，服务端执行前解析 |
| **短剧断点恢复与拼接** | 页面刷新后只恢复监听、不重复提交；单镜成片与整集 final mp4 分开保存，失败会取消剩余排队任务 |
| **角色与镜头连续性** | 系列级共享角色/场景/风格，一次修改全剧生效；RefMod、逐镜参数、视频续写 |
| **短剧跨集复用** | 新建分集继承上一集资产、剧情状态承接、AI 智能拆解剧本、关键帧试拍预检 |
| **作品素材复用** | 参考素材、首尾帧和 RefMod 烘焙可直接选择作品库中已完成的图片或视频，并保存为独立 `asset-*` 副本 |
| **本地模型管理** | 模型扫描、完整性检查、HTTPS 下载、缺失组件提示和引擎升级 |
| **精度与加速配方** | INT4 / INT8 切换；INT8 视频统一优先 Singularity Ref2VA 主模型（见 3.5），默认 8 步 LightX2V（画质稳态），另 4 步 AnyFlow2、6 步 Pika；换人锁 6 步、图片固定 INT8 且默认 6 步可调；显存与内存预算提示 |
| **本地 LLM 显存释放** | 检测 Ollama / LM Studio 已加载模型，顶栏「释放显存」可一键释放常驻引擎与本地 LLM 占用的显存；可选 AI 调用后自动卸载 |
| **中英双语界面** | 顶栏「中 / EN」切换界面语言，默认中文并记忆在浏览器本地；提示词模板语言独立于界面语言，可单独切换中 / English |
| **顶栏任务胶囊与硬件状态** | 生成中顶栏显示任务标题、进度与 ETA 胶囊，点击可回到创作台；旁边的硬件胶囊显示内存与显存占用，环境状态弹层可查看引擎、显卡、主模型与 AI 助手状态 |
| **低内存实时清理** | 采样期间按内存余量分档自动整理，提权启动时启用内核级工作集 / Standby 缓存清理并整理其它程序工作集，未提权自动降级；可选后台程序白名单 `ram_clean_kill_list` |
| **最终视频潜变量与连续解码（Tela 0.6.0+ 可选）** | 「设置 → 通知与自动化」开启「保存最终视频潜变量（连续解码）」后，单次视频渲染改为「导出 `tela_av_latent_v1` 潜变量 → `tela decode` 独立解码」，额外保留约百 KB 的 `.latent.safetensors`；可在结果面板下载或填写多个任务 ID / 路径做连续解码导出（需段间真实重叠，多段独立镜头不适用） |

## 支持的工作流

| 主入口 | Tela 模式 | 适合做什么 | 关键能力 |
| --- | --- | --- | --- |
| **文生视频** | T2VA | 从文字快速构思镜头、动作、环境与声音 | 单镜叙事、对白、产品广告、长视频分段 |
| **首尾帧** | FL2VA | 控制一段运动的起点和终点 | 首帧、尾帧、首尾转场、无缝循环 |
| **参考生视频** | Ref2VA | 参考人物、风格、动作、镜头或声音 | 图片 / 视频 / 音频多参考、动作迁移 |
| **视频换人** | H3 Ref2VA + RefMod | 保留表演和机位，完整替换角色身份 | Singularity INT8、参考视频、人物图或 RefMod、原声沿用 |
| **短剧创作 · 分镜** | `--shots` | 把剧情拆成多个连续镜头 | 项目角色/场景参考、逐镜提示词、时长、seed、RefMod 与衔接 |
| **短剧创作 · 续写** | `--extend` | 从上一段结尾继续动作或对白 | 39 帧连续性锚点、成片自动接管、以本段继续 |
| **图片创作** | H3-Image / Ideogram 4.6 | 文生图、人物换装、换脸海报、图片精修、排版与零掩码编辑 | 多参考图、H3-Image 6 步 PDD 或 Ideogram 4.6 12 步 CFG-free Euler、Snapback、自动图片 / Flux.2 VAE |
| **独立超分** | RelayVSR / SeedVR2 | 放大已有图片或视频 | 不加载主模型、保留视频 FPS 与音轨 |

“配音重制”和“局部重绘”保留兼容与历史任务能力，但默认不出现在新任务主入口中。

> 图片换脸 / 换装使用整图参考重建，不是像素级 FaceFusion。需要严格局部编辑时，应使用遮罩工作流或外部修图工具。

## 界面预览

以下截图全部来自当前版本的实际界面。

### 创作主控台

五步创作向导采用**左侧常驻步骤导航 + 中间内容 + 底部通栏操作栏**：选择工作流、模型与步数、提示词与素材、输出与参数、检查与生成；回跳自由、前进按必填缺项门禁、底部常驻预检状态。第 1 步以两列卡片展示工作流，折叠区提供「视频续写 / 配音重制 / 局部重绘」更多能力；右侧是 STAGE 生成预览与 RECENT 最近任务。顶栏含中 / EN 切换、硬件胶囊（内存 / 显存）、环境状态、「释放显存」与分组设置菜单；有运行中任务时还会显示标题 / 进度 / ETA 任务胶囊。

![创作主控台](docs/screenshots/creator.png)

### 卡片化高级选项

进入第 4 步「输出与参数」，展开「高级选项」折叠卡片即可看到按当前工作流过滤的批量出片、采样控制、两阶段超分、输出编码等分组；「专家调试参数」总开关默认关闭（关闭时底层参数按默认值提交），开启后显示全部底层与实验参数。输入数值时滚动位置不会跳回顶部。

![卡片化高级选项](docs/screenshots/advanced.png)

### 短剧创作

按系列管理短剧，系列卡片附带统计筛选（全部 / 已成片 / 制作中 / 有失败 / 草稿）；进入后是分集列表，每集封面按「成片 > 首镜成片 > 关键帧 > 占位」取图，并显示「已生成 N/M 镜」进度；再进入某一集可维护角色、场景、剧本与分镜。分镜台提供审片模式（逐镜标记通过 / 需修改，支持 `A` / `D` 快捷键）与「只重跑需修改镜头」；点「生成短剧成片」会一次性把整集镜头按镜号顺序排队。详细流程见 [docs/usage.md](docs/usage.md) 的短剧章节。

![短剧创作分集列表](docs/screenshots/drama.png)

### 无限画布

画布项目页可新建画布、导入 JSON 备份或查看帮助；进入项目后是空白自由工作区，底部工具栏可添加文本 / 图片 / 视频卡片或上传文件，右上角控制缩放，右下角是小地图。

![无限画布项目入口](docs/screenshots/canvas.png)

### 示例灵感库

30 个示例按创作目标筛选并支持关键词搜索，每张卡片配有对应场景的 16:9 封面图，并标注画幅、时长、显存需求与预计耗时；详情包含操作步骤、素材清单、推荐参数和中英文提示词。

![示例灵感库](docs/screenshots/examples.png)

## 安装

安装分三步：**先装本项目 → 再装 Tela 引擎 → 最后下载模型权重**。详细步骤（环境要求、Tela 引擎、模型权重下载、启动方式）见 **[docs/installation.md](docs/installation.md)**。启动后浏览器打开 `http://127.0.0.1:8790/`。

## 使用要点

图片换装/换脸、输出像素、视频换人、首尾帧、短剧生产、提示词模板、AI 提示词助手、本地 LLM 显存释放、成片水印等使用说明见 **[docs/usage.md](docs/usage.md)**。

## 输出目录与作品库管理

### 分类输出目录

生成结果默认落在 `webui/data/output/`，按任务来源分三类。根目录可在「设置 → 模型与路径」的 **作品输出目录**（`output_dir`）中自定义；修改后下表中的 `output/` 均指你设置的根目录，旧目录里的历史任务不会自动迁移。

| 目录（相对于作品输出目录） | 来源 | 典型内容 |
| --- | --- | --- |
| `studio/` | 创作台 | 单次视频 / 图片任务、独立超分、预检与预览临时文件 |
| `drama/` | 短剧 | 逐镜单镜 mp4、整集 final mp4、短剧采纳素材 |
| `canvas/` | 无限画布 | 画布节点内生成的图片 / 视频 |

每个任务还会在同一分类目录保存 `.log` 日志、`.meta.json` 参数快照与 `.storyboard.json`，两阶段超分的 `*_stage1` 临时文件也放在这里。媒体通过 `/api/output/<分类>/<文件名>` 预览，旧的 `/api/uploads/<文件名>` 对历史素材保持兼容。手动上传的素材仍放在 `webui/data/uploads/`，与生成输出互不混淆。作品库按「全部作品 / 创作台 / 画布 / 短剧」归类展示，与各来源的落盘目录一一对应。

### 作品库删除联动

删除作品时会联动清理：任务输出本体、日志、参数快照、`.storyboard.json`、stage1 临时文件、从作品库采纳的 `asset-<任务ID>*` 素材、首 / 尾帧副本、短剧项目的成片引用与镜头指纹、画布节点引用，以及系列库和分集项目里角色 / 场景的坏链（清掉 `ref_path`、`generation_job_id` 等引用并回到 `draft`，但保留名字、描述、风格、外貌、声音、RefMod、剧本与分镜结构）。所以删除短剧后，角色、场景、分镜不会再显示「已生成」。

### 短剧删除联动

删除分集或整部短剧时，会一并删除只属于该分集 / 该短剧的任务记录与媒体文件（分镜片段、关键帧、整集成片 final、续写片段与上传素材、角色 / 场景参考图等）。仍被其它分集或系列引用的共享资产、从作品库选用的创作台 / 画布作品，以及仍被其它项目引用的文件不会误删；删除最后一集时会同时清理已经没有任何分集的短剧分组与共享素材。有任务正在排队或运行时会拒绝删除，需先等待完成或停止任务。

### 清理素材缓存

顶栏「设置 → 清理素材缓存」只针对**未被任何任务或项目引用的素材文件**：候选范围是 `uploads/` 下的文件与分类输出目录里的 `asset-*` 文件；任务输出本体、`.log`、`.meta.json`、`.storyboard.json` 一律不动。删除前会重新计算引用、校验目录白名单并做二次类型检查，确认弹窗按分类列出将删除的明细和被保留的文件。

### 成片状态显示

分镜卡片与详情页以「是否有成片」判定状态：有 `output_url` 一律显示「已成片」，没有才按排队 / 生成中 / 失败显示；生成任务记录已不存在时会明确提示「短剧任务已中断」，不会继续显示已生成。可单独「移除本镜成片」或「移除成片」，只清引用与指纹，不删磁盘文件。

## 模型与显存策略

- **速度与画质**：INT8 DiT 比 INT4（W4A8）更快（实测约快 20%）；INT4 的价值是省显存，不是提速。追求又快又好优先 INT8。
- **主模型与步数配方**：INT8 视频模式（创作台 / 短剧 / 画布）统一优先 `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8`（见 3.5），未安装时回退到官方按模式匹配的 INT8 DiT；LoRA、步数与调度仍按所选配方不变。文生视频 / 首尾帧默认 8 步 LightX2V（FL2VA 官方稳态，`euler` / `shift 6/3` / 不传 knots，画质优先）；4 步用官方 AnyFlow2 preset（INT8 + `fold`，`euler` / `shift 12/3`，速度优先）；6 步 Pika H3 Flex 是官方 Ref2VA / 换人配方（`lcm`），用于文生视频 / 首尾帧时属于**实验性**用法（该调度借自官方 Ref2VA，Tela 无对应官方 6 步配方），界面会标注。**视频换人锁定 6 步 Pika**。
- **图片创作固定 INT8**：H3-Image 默认用 checkpoint 内置的 6 步 PDD Euler 调度；可在采样参数里手动改步数，非 6 步会覆盖内置 PDD 调度。官方配方为 `--lora none`，因此图片模式不显示 INT4、也不挂载 LoRA。
- **Ideogram 4.6 独立配方**：按主模型文件名自动识别（`ideogram_4.6_*`），默认 12 步 `euler`、CFG 1.0、无负向提示词、无 H3 预设/LoRA；用 `--vae` 指定 Flux.2 VAE、`--snapback on/off` 控制背景锁定。不支持 CFG>1、负向提示词或非 `euler` 采样器（会自动纠正并提示）。
- **LoRA 与精度匹配**：INT8/BF16 主模型用 `:fold`，INT4/NVFP4 用 `:branch`；WebUI 自动处理，切换精度会重新匹配主模型、文本编码器和量化参数，不要混用。预量化 INT4 主模型不能挂 `:fold` LoRA（Tela 会拒绝），此时请用 8 步 / 6 步配方或切回 INT8。
- 8 GB 显存建议从 `736×1280`、`124` 帧、INT8 + 4 步开始；显存不足时再切 INT4。
- 所有任务串行执行，避免多个 Tela 进程同时争抢显存。
- 模型扫描会检查 safetensors 文件头，并提示缺少的文本编码器、VAE 或主模型。

## 模型配方速查

各工作流实际传给 Tela 的主模型、文本编码器、VAE、LoRA、步数、采样器、shift / knots 与修饰符速查表，已拆分到 **[docs/recipes.md](docs/recipes.md)**（含视频、Ref2VA / 视频换人、图片、独立超分配方与 CLI 参数取值规则）。

## 参数说明

界面参数的实际效果与进阶调优说明（生成内容与时长、采样与调度、图像 / 视频编辑、引导与高级扩散、输出性能与显存），已拆分到 **[docs/parameters.md](docs/parameters.md)**。

## 许可

本项目的许可分为三层（Tela 引擎 BUSL-1.1、模型权重各自许可、本仓库 WebUI 代码 MIT），**互不覆盖**，详见 **[docs/license.md](docs/license.md)**。

## 项目结构

```text
tela-webui/
├─ README.md
├─ LICENSE                  # 本仓库代码采用 MIT 许可
├─ 启动Tela-WebUI.bat / .sh   # Windows / Linux 启动脚本
├─ start-webui.bat             # 英文名 Windows 启动脚本（行为同启动Tela-WebUI.bat）
├─ pyproject.toml              # 项目元数据、可选依赖与 ruff 静态检查配置
├─ .github/workflows/ci.yml    # 后端 ruff + unittest、前端 lint/test/build、构建产物一致性校验
├─ docs/                       # 安装、使用要点、许可、常见问题、参数说明、模型配方速查与界面截图
├─ tests/                      # Python 后端单元测试
└─ webui/
   ├─ server.py                # 启动入口、App 编排（薄门面）与关停
   ├─ server_parts/            # 从 server.py 拆出的服务层
   │  ├─ http.py               # WebUIHandler 组合类与 TelaHTTPServer
   │  ├─ http_base.py          # 路由表、请求上下文与静态服务 helper
   │  ├─ http_request.py / http_serving.py / http_get.py / http_post.py  # 鉴权、静态与上传、GET/POST 路由 mixin
   │  ├─ app_*_mixin.py        # App 的 6 个域 mixin：jobs / uploads / models / ai / refmods / commands
   │  ├─ drama_service.py      # 短剧删除/引用清理与资产读取校验
   │  ├─ ai_service.py         # AI 提示词、短剧起稿、分集扩写与拆解
   │  └─ jobs/                 # JobManager 的三个 mixin：store（持久化/查询）、planner（创建/规划）、runner（执行/内存/关停）；planner_stages / runner_memory 为附加 mixin
   ├─ base/                    # 基础配置与通用工具
   │  ├─ core.py               # 常量、错误类型、JSON/路径工具、输出分类目录
   │  ├─ settings.py           # 配置读写与校验
   │  ├─ payload_schema.py     # 任务载荷字段白名单与归一化
   │  ├─ field_meta.py         # 前端字段元数据与枚举契约
   │  ├─ model_recipes.py      # 读取 webui/shared/model_recipes.json（模型配方唯一事实来源）
   │  ├─ storage_stats.py      # 本地数据目录占用统计（/api/system/storage）
   │  ├─ events.py             # SSE EventBus 与帧编码
   │  ├─ net.py                # 回环地址直连，避免系统代理干扰本地 LLM 探测
   │  └─ instance_guard.py     # 单实例端口锁与占用保护
   ├─ engine/                  # 渲染编译、参数规则与 Tela 运行时
   │  ├─ commands.py           # 渲染 / 超分命令构建、共享规则与预检兼容导出
   │  ├─ precheck.py           # 渲染 / 超分提交前冲突预检（校验函数在 precheck_checks.py）
   │  ├─ render_flags/         # 声明式 CLI 参数表与归一化（10 个无环模块，__init__.py 统一导出）
   │  ├─ render_plan/         # 纯计划层：基础校验、素材/选项解析、管线守卫、告警策略与归一化
   │  ├─ render_features.py    # 高级渲染特性参数组装
   │  ├─ memory_guard.py / vram_guard.py / llm_vram.py  # 内存/显存护栏与本地 LLM 显存卸载（Windows 原生辅助在 memory_native.py）
   │  ├─ deep_clean.py         # 低内存实时守护与管理员内核级工作集整理
   │  ├─ tela_caps.py          # Tela 能力探测与版本门控
   │  ├─ tela_hud.py           # 采样 HUD ANSI 解析
   │  ├─ tela_runtime.py       # 非 ASCII 路径 / 提示词 staging
   │  ├─ tela_pull.py          # Tela 模型/权重拉取（静态目录数据在 tela_pull_catalog.py）
   │  ├─ engine_upgrade.py     # 引擎在线升级与校验
   │  └─ serve_manager.py      # Tela serve 常驻进程生命周期管理
   ├─ models/                  # 模型扫描、下载与媒体处理
   │  ├─ models.py             # 模型扫描、doctor 与环境探测
   │  ├─ model_files.py        # 模型文件头检查与工作流就绪度
   │  ├─ model_downloads.py    # 模型下载任务管理
   │  ├─ refmods.py            # RefMod 扫描、烘焙与元数据
   │  ├─ media.py              # ffmpeg/ffprobe、抽帧、水印、长视频分块与拼接
   │  └─ thumbnails.py         # 缩略图生成与缓存
   ├─ workspaces/              # 画布、短剧、AI 提示词与任务列表数据
   │  ├─ canvas.py             # 无限画布项目存储与校验
   │  ├─ drama.py              # 短剧项目 / 系列存储、镜头指纹与渲染队列（schema 规范化在 drama_schema.py）
   │  ├─ ai_prompts.py         # AI 提示词生成、校验与重试（解析/校验在 ai_prompt_validation.py）
   │  ├─ prompt_skills.py      # 声明式技能加载、自动匹配与选择
   │  ├─ skill_import.py       # 外部 SKILL.md / GitHub 链接转换与导入
   │  ├─ brief_composer.py     # 结构化 Brief 离线纯函数组装器
   │  ├─ brief_options.json    # Brief 轴与预设选项表
   │  └─ jobs_data.py          # 任务序列化、来源分类与进程查询
   ├─ skills/builtin/          # 46 个内置提示词技能，按层级分目录、递归加载
   │  ├─ base/                 # 角色、语言、通用质量
   │  ├─ constraint/           # 语义锁、时间轴、画幅与校验等约束
   │  ├─ schema/               # H3 三段式 / 六段式输出结构
   │  ├─ repair/               # 校验失败自动重试时的纠偏语
   │  └─ task/                 # shared/、generate/、optimize/、storyboard/ 按任务分目录
   ├─ frontend/                # React + Vite 源码、前端测试（tests/）与校验脚本（scripts/）
   │  ├─ scripts/              # i18n / CSS token / 模型配方同步 / 静态产物 gzip 与体积预算脚本
   │  └─ src/
   │     ├─ main.jsx / App.jsx # 应用入口与顶层壳（根目录仅保留这两个文件；hash 路由与弹窗编排）
   │     ├─ shared/            # API 客户端、工作流注册、参数解析、jobStore 切片订阅、storage.js 安全存储封装与通用 hooks
   │     ├─ ui/                # 通用 UI 组件（共享 Modal、图标、下拉、分页、确认框、缩略图、对比视图、错误边界等）
   │     ├─ i18n/              # 中英文切换基建与词典（i18n.jsx、i18nCore.js、locales/）
   │     ├─ creator/           # 创作台五步分栏向导、模型/超分面板、HUD 采样预览画布与最近任务
   │     ├─ storyboard/        # 分镜数据、提示词模板与分镜编辑器
   │     ├─ library/           # 作品库页面与素材挑选弹窗
   │     ├─ drama/             # 短剧工作区、详情页（分镜台/项目设定/系列资产页）、useDrama* hooks 与按领域拆分的视图组件
   │     ├─ canvas/            # 无限画布、useCanvas* hooks（持久化/生成/选择/节点/项目/AI）与画布数据逻辑
   │     ├─ models/            # 模型下载、引擎升级、RefMod 管理弹窗
   │     ├─ settings/          # 设置弹窗、AI 配置与提示词技能管理弹窗
   │     ├─ layout/            # 顶栏、任务胶囊与硬件状态组件
   │     ├─ examples/          # 示例灵感库
   │     └─ styles/            # 设计 token 与全局/各模块样式表
   ├─ static/                  # 构建产物，由后端托管
   └─ data/                    # 运行时数据（.gitignore，不入库）
      ├─ jobs.json / settings.json
      ├─ uploads/              # 手动上传素材
      ├─ output/               # 默认作品输出目录，可在设置中修改
      │  ├─ studio/            # 创作台输出
      │  ├─ drama/             # 短剧逐镜成片与整集成片
      │  └─ canvas/            # 画布节点生成结果
      ├─ drama_projects/ / drama_series/ / canvas_projects/
      ├─ skills/               # 用户新建 / 导入的提示词技能 <id>.md
      └─ thumb_cache/ / tela-staging/
```

模型默认放在 `~/.tela/models`（或 `TELA_MODELS`）：

```text
~/.tela/models/
├─ diffusion_models/          # DiT 主模型
├─ text_encoders/             # Qwen3-VL 编码器
├─ vae/                       # 视频 / 音频 / 图片 VAE
├─ loras/                     # Pika / AnyFlow2 / Turbo 等加速 LoRA
├─ model_patches/             # ControlNet 等补丁
└─ refmods/                   # 烘焙的角色 RefMod（含 .thumb.png 缩略图）
```

后端只使用 Python 标准库，不需要数据库。任务记录写入 `webui/data/jobs.json`，输出默认位于 `webui/data/output/<分类>/`（以设置中的「作品输出目录」为准），每个任务还会保存 `.log` 日志与 `.meta.json` 参数快照；短剧的逐镜单镜 mp4 和整集 final mp4 都落在 `<作品输出目录>/drama/`。服务端用单 worker 的 FIFO 队列串行执行任务，避免多个 Tela 进程争抢显存。可选安装 `Pillow`、`imageio-ffmpeg`、`keyring` 可分别启用图片缩略图与参考图处理、视频封面抽帧兜底、系统密钥环保存 API Key（见 [docs/installation.md](docs/installation.md)），不装也能运行。

WebUI 的创作向导直接调用 `tela render`，不依赖 `tela serve`，因此失败时可以看到完整 CLI 输出；代价是每个任务由 Tela 重新加载模型，不会长期保留热权重。

### 可选：常驻引擎（tela serve）

「设置 → 常驻服务」可单独启动一个 `tela serve` 进程（默认 `127.0.0.1:8765`、`--start-free`、空闲 300 秒自动卸载显存），供 ComfyUI 等 OpenAI 兼容客户端复用热权重。WebUI 自身仍走 `tela render`，功能不受影响。API Key 在 Windows 下用 DPAPI、其他平台优先 keyring 加密保存，不会明文写入设置文件（两者均不可用时退回明文保存）；监听非本机地址时强制要求 API Key。Tela 0.6.3+ 还可在同一面板配置 `--work-dir`（上传/中间产物目录）、`--job-ttl-s`（已完成任务保留秒数）、`--max-queue`（队列/保留任务上限）和 `--log-format`（text/json）；旧版引擎会自动跳过这些参数。

WebUI 暴露以下管理接口（均带 `/api/` 前缀）：
- `GET /api/serve/status`：进程、health 与 `/metrics` 摘要。
- `POST /api/serve/start` / `stop` / `free`：启动、停止、按需释放显存。
- `GET|POST|DELETE /api/serve/proxy?path=/v1/models`：白名单转发到 serve 的 `/v1/*`、`/health`、`/livez`、`/readyz`、`/metrics`、`/free`；客户端只需访问 WebUI 同源地址。`text/event-stream` 响应（v2 视频任务的 `/v1/videos/{id}/events`）会逐块流式透传，`DELETE /v1/videos/{id}` 可取消任务，`/v1/videos/{id}/preview` 等二进制响应按原 Content-Type 返回。

> 注意：`/v1/*` 是 tela 的能力子集，不支持 `--knots`、`--shots`、`--remake`、`--snapback`、preset、两阶段超分等 CLI 专属参数。需要这些功能时请用 WebUI 创作向导（`tela render`）。

## 开发

修改 `webui/frontend/src/` 后重新构建：

```powershell
cd webui\frontend
npm install
npm run lint      # ESLint + CSS token 校验
npm test          # i18n 覆盖校验 + Node 单元测试 + Vitest 组件测试
npm run check:gzip # 校验已提交的 .gz 解压后与当前静态产物一致
npm run check:budget # 校验首屏 app.js / index.css / vendor-react 的 gzip 体积预算
npm run check:recipes # 校验前端生成的模型配方数据与 webui/shared/model_recipes.json 一致
npm run build     # 写入 webui/static/ 并生成 .gz 预压缩产物
```

模型配方（默认步数、量化映射、LoRA 修饰符、模型/LoRA 匹配正则、各配方 shift/knots）的唯一事实来源是 `webui/shared/model_recipes.json`：后端 `webui/base/model_recipes.py` 直接读取；前端数据由 `node scripts/sync-model-recipes.mjs` 生成到 `src/shared/modelRecipesData.js`。修改配方时只改 JSON 并重新生成，再跑 `npm test` 与后端测试。

开发时可运行 `npm run dev`，并把 API 代理到 `127.0.0.1:8790`。后端静态检查与测试可在仓库根目录执行 `python -m ruff check webui tests` 与 `python -X utf8 -m unittest discover -s tests -p "test_*.py"`。

## 安全与隐私

- 默认只监听 `127.0.0.1`，只有显式传入 `--host` 才会监听其他网卡。
- `--host` 模式使用未加密的 HTTP，只适合可信局域网。设置 `TELA_WEBUI_TOKEN` 后，首次访问用 `?token=...` 换取 HttpOnly 会话 Cookie 才能执行写操作；未设置令牌时远程设备仍可读取任务、日志、项目和预览。不要把该端口直接暴露到公网；跨网络使用请走 VPN 或 SSH 隧道。
- 只调用本地 `tela.exe`，命令参数以数组传递，不经过 shell 拼接用户输入。
- 静态资源、上传素材和媒体输出都有目录边界检查，文件名会被清洗。
- 模型下载只接受 HTTPS 直链和已知模型文件类型。
- safetensors 会校验文件头，其他模型格式至少检查非空，并原子落盘。
- 页面不加载外部字体、脚本或 CDN 资源。
- 只有使用 AI 提示词助手（优化、一句话生成、画布/短剧单镜助手、剧本智能拆解）或点击“测试连接”“读取可用模型”“扫描模型”时，WebUI 才会访问你配置的 AI 接口；`/api/ai/scan` 与本地 LLM 显存卸载对回环地址直连，避免系统代理干扰。只有点击「从 GitHub 导入」时才会访问 `github.com` / `raw.githubusercontent.com`（仅 HTTPS、8 秒超时、200 KB 上限）。

## 常见问题

常见报错与排查（未发现模型、显存不足、路径问题等）见 **[docs/faq.md](docs/faq.md)**。

## 相关链接

- [Tela 引擎](https://github.com/sfumato-ai/tela)
- [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest)
- [Tela CLI 文档](https://github.com/sfumato-ai/tela/blob/main/docs/cli.md)
- [Tela 许可（BUSL-1.1）](https://github.com/sfumato-ai/tela/blob/main/LICENSE)
- [本项目 GitHub 仓库](https://github.com/xinx1999/tela-webui)
- [本仓库许可（MIT）](LICENSE)
- [MiniMax-H3 模型](https://huggingface.co/Comfy-Org/MiniMax-H3)
- [MiniMax-H3-Image 模型](https://huggingface.co/Comfy-Org/MiniMax-H3-Image)
- [AnyFlow2 4 步 LoRA](https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors)
