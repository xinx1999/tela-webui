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
> **本仓库只提供 Web 界面，不附带 Tela 引擎，也不附带任何模型权重。** 引擎和模型需要你自行下载并接受各自许可，详见下方「安装」与「许可」章节。

## 目录

- [功能概览](#功能概览)
- [支持的工作流](#支持的工作流)
- [界面预览](#界面预览)
- [安装](#安装)
  - [1. 获取本项目](#1-获取本项目)
  - [2. 安装 Tela 引擎](#2-安装-tela-引擎)
  - [3. 下载模型权重](#3-下载模型权重)
  - [4. 启动 WebUI](#4-启动-webui)
- [使用要点](#使用要点)
- [输出目录与作品库管理](#输出目录与作品库管理)
- [模型与显存策略](#模型与显存策略)
- [模型配方速查](docs/recipes.md)
- [参数说明](docs/parameters.md)
- [许可](#许可)
- [项目结构](#项目结构)
- [开发](#开发)
- [安全与隐私](#安全与隐私)
- [常见问题](#常见问题)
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
| **成片水印** | 图片和视频独立开关，自定义文字，默认右下角灰色 `xin`，由 ffmpeg 后处理 |
| **分类输出目录** | 任务输出默认按来源分到 `webui/data/output/` 下的 `studio`、`drama`、`canvas`（根目录可在「设置 → 模型与路径」中修改），预检与预览临时文件也落在对应分类 |
| **作品库删除联动** | 删除作品会同步清理任务输出、日志、参数快照、采纳素材、首尾帧、短剧成片状态与画布节点引用 |
| **清理素材缓存** | 顶栏「设置 → 清理素材缓存」只删除未被任何任务或项目引用的 `asset-*` 素材，按分类逐项核对后给出明细 |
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

按系列管理短剧，系列卡片附带统计筛选（全部 / 已成片 / 制作中 / 有失败 / 悬稿）；进入后是分集列表，每集显示角色封面与「已生成 N/M 镜」进度；再进入某一集可维护角色、场景、剧本与分镜。点「生成短剧成片」会一次性把整集镜头按镜号顺序排队。

![短剧创作分集列表](docs/screenshots/drama.png)

### 无限画布

画布项目页可新建画布、导入 JSON 备份或查看帮助；进入项目后是空白自由工作区，底部工具栏可添加文本 / 图片 / 视频卡片或上传文件，右上角控制缩放，右下角是小地图。

![无限画布项目入口](docs/screenshots/canvas.png)

### 示例灵感库

30 个示例按创作目标筛选并支持关键词搜索，卡片标注画幅、时长、显存需求与预计耗时；详情包含操作步骤、素材清单、推荐参数和中英文提示词。

![示例灵感库](docs/screenshots/examples.png)

## 安装

安装分三步：**先装本项目 → 再装 Tela 引擎 → 最后下载模型权重**。引擎和模型是两样东西，不可混为一谈：Tela 引擎是推理程序（`tela.exe`），模型权重是生成内容用的 `.safetensors` 文件。

### 环境要求

- Windows 10 / 11 x86_64
- NVIDIA RTX 20 / 30 / 40 / 50 系列显卡，Tela 当前构建支持 `sm_86 / sm_89 / sm_120`
- 建议至少 8 GB 显存、16 GB 内存；8 GB 显存可用 INT4 低显存路线，速度优先时用 INT8 + AnyFlow2 4 步
- Python 3.10+
- `ffmpeg` 与 `ffprobe` 已加入 `PATH`
- Node.js `20.19+` 或 `22.12+`：仅修改前端源码时需要

### 1. 获取本项目

```powershell
git clone https://github.com/xinx1999/tela-webui.git
cd tela-webui
```

### 2. 安装 Tela 引擎

> 下载的是**推理程序**，不是模型。Tela 采用 BUSL-1.1 许可，商用前请阅读下方「许可」章节。

有三种方式，任选其一：

**方式 A：用 WebUI 内的引擎升级（推荐）**

启动 WebUI 后在设置里使用「引擎升级」。它会从 [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest) 自动选择 Windows 安装包（驱动支持 CUDA 13.0+ 时用 `tela-windows-x86_64-cu134.zip`，否则用 `tela-windows-x86_64-cu128.zip`），用 `SHA256SUMS.txt` 校验后解压替换，**不会动你的模型文件**。

**方式 B：官方安装脚本**

```powershell
irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
```

**方式 C：手动下载 Release 包**

从 [Releases](https://github.com/sfumato-ai/tela/releases/latest) 下载 Windows 包并解压，确认存在 `bin\tela.exe`：

| 包名 | 适用环境 |
| --- | --- |
| `tela-windows-x86_64-cu134.zip` | CUDA 13.0+ / R580+（推荐，启用 L2 cache hint） |
| `tela-windows-x86_64-cu128.zip` | CUDA 12.8+ / R570+ |
| `tela-windows-x86_64.zip` | 向后兼容别名，等同 cu128 |

安装后验证：

```powershell
bin\tela.exe doctor
```

> 说明：方式 A 的引擎升级器会读取 `tela doctor` 的驱动版本自动选包——CUDA 13.0+ 选 `cu134`（启用 L2 cache hint，性能更好），否则选 `cu128`。不带 CUDA 后缀的 `tela-windows-x86_64.zip` 只是 `cu128` 的向后兼容别名。三者都是官方发布。

### 3. 下载模型权重

> 下载的是**生成用的权重文件**，与上面的引擎相互独立。文件较大（单个主模型约 10–27 GB），请留足磁盘空间。
>
> 模型权重遵循各自的许可，**多数 MiniMax-H3 相关仓库是 `other` 许可（MiniMax-H3 社区许可协议）**，使用前请自行阅读并接受。`AnyFlow2` LoRA 为 Apache-2.0。

**方式 A：WebUI 内的官方配方下载（`tela pull`，推荐，需 Tela v0.5.26+）**

打开顶栏「设置 → 模型管理」，在独立弹窗里选配方（如 `ref2va`）和 GPU 档位（`auto` 按显卡架构自动选量化包，如 ampere/ada 选 w4a8），点「按配方下载」。`tela pull` 会读取 Tela 自带的 `presets/recipes.json`、逐文件校验 SHA-256 并放到正确目录，比手动 `hf download` 更省事。

弹窗分三个标签页：**要下哪些**（配方的每个组件、用途、可选档位与大小，标注本地是否已有）、**本地已有**（模型根目录里扫描到的文件及角色）、**项目要用**（创作向导实际依赖的模型及安装状态）。档位只展示 INT8 / INT4(w4a8) / NVFP4 等约 20 GB 及以下的版本，**40 GB 的 BF16 档已隐藏且在下载计划与命令行参数中都会拒绝**。

下载目录就是设置里的「模型根目录」（默认 `~/.tela/models`，可在「设置 → 模型与路径」中修改，例如改为项目内的 `TELA/models`）。设置中的「本地模型用于常驻（--models）」开关默认开启，会把这个目录显式交给常驻引擎复用；关闭则让 `tela serve` 使用引擎自己的默认位置。

**方式 B：手动 `hf download`**

**模型目录**：WebUI 默认使用 `~/.tela/models`，或由环境变量 `TELA_MODELS` 指定（也可在「设置 → 模型与路径」里改）。下面命令里的 `$MODELS` 指向这个目录：

```powershell
$MODELS = "$HOME\.tela\models"
```

先安装 Hugging Face 下载工具并登录（部分仓库需要接受许可）：

```powershell
pip install -U huggingface_hub
hf login
```

#### 3.1 INT8 视频基础栈（推荐起步）

```powershell
hf download Comfy-Org/MiniMax-H3 `
  --include "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors" `
            "vae/minimax_h3_video_vae_int8_convrot.safetensors" `
            "vae/minimax_h3_audio_vae_fp32.safetensors" `
            "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors" `
            "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors" `
            "loras/minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors" `
            "loras/pika_h3_flex_ref2va_v1_bf16.safetensors" `
            "loras/pika_h3_flex_fl2va_v1_bf16.safetensors" `
  --local-dir $MODELS
```

> 注意 Turbo LoRA 上游当前文件名为 `minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors`（**不含 `768p`**）。若你本地已有带 `768p` 的旧版命名 `minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors`，同样可以直接使用、自动配方也会识别，无需重下。
>
> 若已按 [3.5](#35-视频换人可选) 安装 Singularity INT8 主模型，创作台、短剧与画布在 INT8 视频模式下会统一优先使用它，上述两个官方 INT8 DiT 作为回退；图片模式与 INT4 模式不受影响。

#### 3.2 4 步 AnyFlow2 LoRA（可选，官方 4 步配方）

```powershell
hf download sfumato-ai/AnyFlow2-H3-safetensors `
  --include "anyflow2_h3_ref2va_33b_4step_bf16.safetensors" `
            "anyflow2_h3_t2va_33b_4step_bf16.safetensors" `
  --local-dir "$MODELS\loras"
```

#### 3.3 图片创作（H3-Image）

```powershell
hf download Comfy-Org/MiniMax-H3-Image `
  --include "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors" `
  --local-dir $MODELS

hf download ostris/ostris_h3_image_vae `
  --include "ostris_h3_image_vae_fp16.safetensors" `
  --local-dir "$MODELS\vae"
```

#### 3.3b 图片创作（Ideogram 4.6，可选，需 Tela v0.5.26+）

Ideogram 4.6 是 CFG-free 的 12 步 Euler 生图 / 零掩码编辑模型，擅长清晰排版与多参考融合；需先在 HuggingFace 接受许可并登录（`hf auth login`）。

```powershell
hf download ideogram-ai/Ideogram-4.6-dev-Comfy `
  --include "diffusion_models/ideogram_4.6_int8_convrot.safetensors" `
            "text_encoders/qwen3vl_8b_int8_convrot.safetensors" `
            "vae/flux2-vae.safetensors" `
  --local-dir $MODELS
```

扫描到 `ideogram_4.6_*.safetensors` 后，在「图片创作 → 一键步数预设」点 **12步 Ideogram** 即可套用官方配方：自动配 Qwen3-VL-8B 与 Flux.2 VAE、12 步 Euler、CFG 1.0、不挂 LoRA、自动排除 H3 预设与 H3 32B 编码器。单图局部编辑默认 `--snapback on` 并省略 `--size`（匹配参考图尺寸，像素级保背景）；多参考融合自动 `--snapback off`。

#### 3.4 低显存 INT4 / Blackwell NVFP4（可选）

```powershell
# INT4 / W4A8（通用，省显存）—— 仓库里主模型在 dit/ 子目录
hf download sfumato-ai/MiniMax-H3-INT4 `
  --include "dit/minimax-h3-fl2va-int4.safetensors" `
            "dit/minimax-h3-ref2va-int4.safetensors" `
            "dit/minimax-h3-image-int4.safetensors" `
            "text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors" `
  --local-dir "$MODELS"

# 把主模型移到 WebUI 扫描的 diffusion_models/（文本编码器已在正确位置）
Get-ChildItem "$MODELS\dit\*.safetensors" | Move-Item -Destination "$MODELS\diffusion_models\"
```

> NVFP4 权重见 [sfumato-ai/MiniMax-H3-NVFP4](https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4)，仅 Blackwell 使用。INT4 / NVFP4 主模型**不能挂 `:fold` LoRA**（Tela 会拒绝），请用 8 步 / 6 步配方（自动 `:branch`）或切回 INT8。

#### 3.5 视频换人（可选）

视频换人使用第三方 Singularity Ref2VA 权重 `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors`，配合 `pika_h3_flex_ref2va_v1_bf16.safetensors`（上面 3.1 已下载）。该权重来自第三方社区仓库（HuggingFace / ModelScope 均有分发），**请自行搜索可信来源下载并核对文件完整性**，然后在页面「模型管理」中确认已被扫描到。

此外，只要模型目录中存在该权重，**创作台、短剧、画布的 INT8 视频模式（T2VA / FL2VA / Ref2VA）都会统一优先选用它**；未安装时仍按各模式回退到官方 INT8 主模型（见 [模型配方速查](docs/recipes.md)）。图片创作固定使用 H3-Image / Ideogram，INT4 模式仍按原配方匹配。

#### 3.6 仓库速查

| 仓库 | 用途 | 许可 / 访问 |
| --- | --- | --- |
| [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3) | 视频 DiT、文本编码器、视频/音频 VAE、Turbo LoRA | MiniMax-H3 社区许可（other），无需登录 |
| [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image) | H3 图片主模型 | MiniMax-H3-Image 社区许可（other） |
| [sfumato-ai/MiniMax-H3-INT4](https://huggingface.co/sfumato-ai/MiniMax-H3-INT4) | 低显存 W4A8 权重 | MiniMax-H3 社区许可（other） |
| [sfumato-ai/MiniMax-H3-NVFP4](https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4) | Blackwell NVFP4 权重 | MiniMax-H3 社区许可（other） |
| [sfumato-ai/AnyFlow2-H3-safetensors](https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors) | AnyFlow2 4 步 LoRA | Apache-2.0 |
| [ostris/ostris_h3_image_vae](https://huggingface.co/ostris/ostris_h3_image_vae) | H3-Image 2D VAE | MiniMax-H3-Image 社区许可（other） |
| [ideogram-ai/Ideogram-4.6-dev-Comfy](https://huggingface.co/ideogram-ai/Ideogram-4.6-dev-Comfy) | Ideogram 4.6 DiT、Qwen3-VL-8B、Flux.2 VAE | 需接受 HF 许可并登录 |

也可以在页面「模型管理」中粘贴 HTTPS 直链下载单个文件（仅支持 `.safetensors` / `.pth` / `.pt` / `.gguf`）。

### 4. 启动 WebUI

双击根目录的启动脚本（也提供纯英文文件名 `start-webui.bat`，功能一致）：

```bat
启动Tela-WebUI.bat
启动Tela-WebUI.bat 8791
rem 或英文名脚本
start-webui.bat
start-webui.bat 8791
```

Windows 也可手动启动：

```powershell
python webui\server.py --open
python webui\server.py --port 8791 --open
```

Linux / macOS 使用启动脚本（需要对应平台的 Tela 构建；ffmpeg/ffprobe 需在 PATH 或 Tela 同目录）：

```bash
./启动Tela-WebUI.sh
./启动Tela-WebUI.sh --port 8791 --open
# 或
python3 webui/server.py --open
```

> 目前官方 Tela 安装包与升级逻辑以 Windows 为主；Linux 下可复用本 WebUI 与已有模型，
> 但引擎下载/升级仍需手动准备对应平台的 `tela` 可执行文件。

浏览器打开 `http://127.0.0.1:8790/`。首次进入后：

1. 点右上角 **设置 → 设置**，在「模型与路径」标签页确认 `tela.exe` 和模型根目录正确。
2. 点顶部 **环境就绪 / 未发现模型** 状态徽标打开状态弹层，查看引擎、显卡、主模型与 AI 助手状态；如需重新扫描，点弹层里的 **重新检测**，直到顶部显示引擎就绪和可用主模型。旁边的硬件胶囊实时显示内存与显存占用。
3. 从「创作台」开始单次生成，或进入「短剧创作」管理角色、场景、分镜与续写；也可以先浏览「示例」套用完整案例。

建议把 WebUI、Tela 运行时和模型目录分开存放。模型根目录可以在页面中修改，也可以用 `TELA_MODELS` 指定。

## 使用要点

### 图片换装 / 换脸

1. 选择 **图片创作**。
2. 按顺序上传人物图和服装图或场景图。
3. 使用“人物换装”或“人物换脸海报”模板，并补充需要保留和改变的特征。
4. 图片默认 4 MP；想更快可先切 2 MP 检查脸、手和服装结构，再按显存情况提高到 6/8 MP。

### 输出像素

- 图片创作：`2 / 4 / 6 / 8 / 16 MP`，默认 `4 MP`。
- 视频工作流：`1 / 1.5 / 2 / 4 / 8 / 16 MP`，默认 `1 MP`；默认时长 209 帧（约 9 秒）。
- 切换工作流会套用对应类型的默认档位；旧配方、历史任务或短剧项目里的非标准值会自动回落到该类型的默认值。
- Tela 的 `--size` 本身接受任意 `<数值>mp`；这里限制为常用档位，避免误选过大的分辨率。

### 视频换人

1. 安装 Singularity Ref2VA 主模型（见 3.5）和 Pika Ref2VA 6 步 LoRA。普通 Ref2VA 主模型只能参考生成，不会真正换人，WebUI 会阻止误提交。
2. 准备清晰的人物照，或为同一角色烘焙 RefMod；两种身份来源至少准备一个。想要连体型和全套服装一起替换时，优先使用全身照或至少到膝盖的参考图；只有头像/半身时，模型更容易保留源视频的体型。烘焙 RefMod 时必须填写准确的 `description`（发色、发型、服装、鞋和配饰）：纯 RefMod 没有 `<Picture 1>` 这类可视锚点，模型要靠这段描述把脸、发型和服装绑定到角色，留空时往往只换衣服不换脸。
3. 上传一段带表演的参考视频。系统会自动按视频方向匹配画幅（竖屏源不会再输出横屏）、把首测像素控制在约 `0.57 MP`，并按 24 FPS 对齐帧数。
4. 选择“视频换人”或“换人并生成台词”，点一下模板即可。声音在参数里选：沿用参考、静音或自动生成；模板会按身份来源自动生成 `<Picture 1>` 或纯 RefMod 提示词。
5. 提交时 WebUI 会自动挂载 Pika 6 步 LoRA，把参考视频压到 `:0.23mp`、人物图压到 `:0.92mp`，使用 `lcm` 6 步和 H3 Ref2VA 管线。

### 从作品库选择参考素材

1. 在“添加参考素材”区域点击 **从作品库选择**。
2. 从已完成的作品中多选图片或视频；已添加过的作品会标记为“已添加”。
3. 点 **添加到参考** 后会生成独立的 `asset-*` 素材副本，落在对应来源的分类输出目录里；原作品之后删除也不影响当前任务。
4. RefMod 管理器的“添加参考素材”也使用同一个作品库选择器。

### 首尾帧从作品库选择

1. 在“首尾帧”工作流的首帧或尾帧卡片上点击 **从作品库选择**。
2. 图片作品会直接作为对应帧；视频作品会按卡片位置自动抽取首帧或尾帧，再保存为分类输出目录中的 `asset-*` PNG 副本。
3. 已经填好的帧可以点卡片底部的 **作品库** 直接更换，不需要先删除再重新上传。

### 短剧生产

1. 顶栏进入 **短剧创作**，新建短剧并设置统一影像风格、画幅、精度与渲染模型；系统会自动生成第一集。
2. 在 **角色** 页上传角色定妆照或用 H3-Image 生成；同一角色可填写固定外观和 RefMod。角色、场景、风格与模型按**系列**共享，在任意一集修改后，其余分集会自动同步，不必逐集重做。
3. 在 **场景** 页维护可复用场景图；分镜勾选角色和场景后会自动带上对应参考图。
4. 在 **剧本** 页粘贴完整剧本：可用 **AI 智能拆解** 按已有角色和场景拆成结构化分镜，也可手动“拆分为分镜”。拆解结果先进入**预览**，可在预览里逐镜编辑提示词与时长，并标注与 AI 原值的差异；AI 识别到剧本里出现但尚未创建的角色或场景时，预览会列出**待创建资产**，一键创建并自动绑定到对应镜头。同一页的 **剧情状态承接** 可记录跨集延续的伤势、服装、时间与关系进展，所有镜头会自动带上。
5. 渲染前可点 **批量试拍关键帧**，先为每个分镜出一张静帧确认角色与风格一致，再生成成片，避免浪费显存时间。确认后可在分镜卡片勾选 **用本镜关键帧作首帧**，让该镜从审过的画面开始。
6. 在 **分镜** 页逐镜填写动作、台词、时长与承接关系；同场同角色镜头默认承接上一镜尾帧，换场或换角色会自动断开，也可手动逐镜调整。开启 **批量选择** 后可对多镜一次性设置时长、添加或替换出场角色、应用场景、开关关键帧首帧与衔接关系，避免逐镜重复操作。**时间线** 页把整集分镜排成一条时间轴，按镜号展示时长、角色、场景、状态、关键帧、衔接关系与预计重跑；可在时间线上直接编辑每镜时长、查看关键帧与成片缩略图，点击镜头快速跳转到分镜台对应位置，方便提交前一屏核对整集节奏。需要从已有片段继续时进入 **续写** 页，完成后可“以本段继续”逐段延长同一场戏。
7. 新建下一集时默认勾选 **继承上一集资产**，角色、场景、风格与模型配置会带入新集，分镜从空开始；若要完全重新开始可取消勾选。

**审片与重跑**：每镜成片可直接在分镜卡片标记「通过」或「需修改」，批量选择后也可批量设置审片状态；时间线会同步显示审片标记。分镜台顶部展示审片进度概览（已通过 / 需修改 / 未审），并按审片状态筛选（需修改 / 已通过 / 未审），快速定位待处理镜头。需要修改的镜头可在分镜台点「重跑需修改镜头」，只清空标记为需修改且已生成的镜头重新生成，其余镜头按指纹自动复用。

**生成短剧成片** 采用「整集一次按序入队、逐镜成片、最后拼接」：

- 点击后把整集所有镜头**一次性按顺序提交**到串行队列，不需要等一镜跑完再排下一镜；任务标题写成 `剧名·第几集 · 第 N/M 镜`，详情页的「生成队列」清单也能看到集数和镜号。
- 每个镜头生成**独立的单镜 mp4**；相邻镜头由服务端在执行前解析依赖任务的尾帧，写入该镜 `storyboard.json` 的 `first_frame`，保证衔接顺序不会错。
- 已生成的镜头用**指纹**比对：参数未变则直接复用已有成片，不会重跑；只改动过的镜头才重新生成。有 `output_url` 的镜头一律显示「已成片」，不会卡在「排队中」。
- 提交前会在预检区显示**重跑影响**：预计重新生成多少镜、范围从第几镜到第几镜。上游镜头改动会连带使其后所有默认衔接的镜头失效，可据此判断成本。
- 刷新页面后只恢复任务监听，**不会重复提交**；中途失败会取消剩余排队任务，队列跑空后才把单镜成片无损拼接成整集 final mp4。
- 单镜成片与整集成片分开保存，可单独「移除本镜成片」或「移除成片」（只清引用和指纹，不删磁盘文件）。

### 提示词模板

- 模板会随当前工作流变化，不使用一条通用提示词。
- 可在模板卡片右上角切换中文 / English。
- 套用模板会先清空当前提示词（故事板会清空现有分镜提示词），再完整替换为模板内容，不会把旧提示词追加进来。
- 模板中的 `【】` 是编辑提示，套用时会自动替换为可编辑的中性默认值。
- 前后端在提交前还会再次清理占位标签，避免说明文字被画进成片。
- 视频模板遵循 MiniMax H3 结构：基础三段式 `integrated_multimodal_description` / `overall_soundscape` / `non_diegetic_music`，或参考六段式 `subject_definitions` / `summary` / `retention_analysis` / `detailed_description` / `overall_soundscape` / `non_diegetic_music`；字段顺序固定，不缺失、不重复、不留空。
- 参考保留词统一使用 `fully_preserved`、`partially_preserved`、`attribute_transfer`、`weak_reference`；时间轴连续不重叠，`[Shot N]` / `[Segment N]` 编号不重复。
- 单条提示词上限为 7000 字符。长视频用 ` || `（前后保留空格或换行）分隔窗口分段；裸 `||` 不会被 Tela 当作分段，提交前会校验并提示。

示例库按“电影感镜头、人物一致性、剧情与续写、图片换装/换脸、画质增强”分类。官方提示词指南：

- [MiniMax-H3 基础视频提示词](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md)
- [MiniMax-H3 参考视频提示词](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)

### AI 提示词助手

顶栏「设置 → AI 模型」用于连接 OpenAI 兼容的 Chat Completions 接口：

- **接口地址**：例如 `http://127.0.0.1:3425/v1`，也支持完整 `/v1/chat/completions`；WebUI 会自动推导 `/models` 地址。
- **API Key**：Windows 下经 DPAPI 加密后保存在本机 `webui/data/settings.json`（其他平台优先系统钥匙串，均不可用时退回明文保存）；无鉴权接口可留空。
- **模型扫描**：点「扫描模型」会通过 `/api/ai/scan` 并行探测当前接口与本机 Ollama（`127.0.0.1:11434`）/ LM Studio（`127.0.0.1:1234`），列出可用模型供点选；回环地址直连，不受系统代理影响。也可点“读取可用模型”从接口列表中选择，或切换到“自定义模型 ID”手动填写。
- **连接检查**：点“测试连接”可验证地址、密钥、模型和响应延迟。

提示词框标题旁会显示“AI 优化”，画布与短剧单镜也可调用同一助手：

- **优化当前提示词**：保留原意、参考语法与 `||` 分段，只在你点名的维度内提升可执行性，其余逐字保留；不擅自新增人物、动作、情绪、关系、道具或场景。编辑口令（如「其他不动」）不会写进提示词正文。
- **一句话生成**：从简短描述生成可提交的完整提示词；默认生成单镜基础三段式，明确要求分段时按 ` || ` 输出多个完整分段。可打开「结构化 Brief 构造器」先点预设（电影写实、竖屏手持 POV、产品广告等）定死画幅、时长、镜头结构与配乐，再由 AI 扩写成 H3 提示词；11 组下拉可只改需要的项。
- **语言选择**：可指定中文或 English；模型返回错误语种时会自动纠正一次。
- **镜头分段**：默认生成一个连续镜头；明确要求“两镜 / 3 段”时，会按请求校验 ` || ` 分段数量。
- **输出校验**：会检查 H3 字段结构（缺失、重复、顺序、空字段）、7000 字符上限、标准保留词、时间轴与镜头编号、`||` 前后空格及语言，以及片长 4–15 秒与结尾时间码闭环、一镜到底标记、首句画幅与视觉档位互斥、元说明泄漏、声音栏照抄、否定约束堆砌；不通过时会带上具体原因自动重试一次，连续两次失败才报错。
- **技能选择**：默认「按工作流自动匹配」；勾选技能会在自动匹配基础上**追加**，需要只用勾选时再勾「仅用勾选（不叠加自动匹配）」。仅本次请求生效。
- **清空**：正向和负向提示词可分别一键清空。
- 结果会先进入预览，可修改后再替换当前提示词。

#### 提示词技能（Skill）

入口：**顶栏设置 → 提示词技能（Skill）**。系统提示词由技能文件按 `base → constraint → schema → task → repair` 的层级与优先级组合，修改后即时生效，无需重启。

- **内置技能**：46 个，位于 `webui/skills/builtin/`，按层级归入 `base/`、`constraint/`、`schema/`、`repair/`、`task/shared/`、`task/generate/`、`task/optimize/`、`task/storyboard/` 子目录；按模式、工作流、语言与 `when_all` / `when_any` 条件自动命中（常见工作流约 10–17 个，另有 6 个 `repair` 技能仅在自动纠偏时作为纠偏语插入）。
- **任务合并**：同一工作流同时支持生成与优化时，任务规则合入 `task/shared/`，通过 `{{#if is_generate}}` / `{{#if is_optimize}}` 分支区分；仅单一模式需要的任务仍保留在 `task/generate/` 或 `task/optimize/`。
- **用户技能**：网页新建、在线编辑或导入的技能保存在 `webui/data/skills/<id>.md`（不入库），同 `id` 会覆盖内置技能；「删除 / 恢复默认」可回到内置版本。
- **两个开关**：
  - **启用（总开关）**：关掉后任何模式都不生效，手动勾选也会提示已禁用。
  - **加入自动匹配**：决定是否随工作流自动参与；关掉即「仅手动」，在技能列表标「仅手动」徽章，需在 AI 助手中勾选才追加使用。
- **从 GitHub 导入**：贴仓库主页链接（自动定位 `SKILL.md`）、具体文件链接或直接粘贴 `SKILL.md` 全文，自动补齐本项目 frontmatter 并保存为可编辑的用户技能。默认**加入自动匹配关闭**，需手动勾选才使用；只接受 `https://` 的 `github.com` / `raw.githubusercontent.com`，8 秒超时、200 KB 上限。外部 skill 常带五段输出、负面提示词等与 H3 冲突的内容，建议导入后按规则句精简。
- **自定义格式**：技能文件用 frontmatter 声明 `id`、`name`、`layer`、`priority`、`enabled`、`auto_apply`，以及可选的 `modes`、`workflows`、`languages`、`when_all`、`when_any`、`constraints`、`issue_messages`；正文 ≤ 8000 字符，整份 system prompt 上限 24000 字符。`issue_messages` 只能覆盖已有校验 key（如 `aspect_ratio_missing`），新增确定性校验需同时改代码。

### 本地 LLM 显存释放

如果提示词助手使用本机 Ollama 或 LM Studio 之类有界面/本地服务的模型，模型写完后仍会占用数 GB 显存，挤压 Tela 渲染。顶栏 **释放显存** 按钮，以及「设置 → AI 模型」弹窗底部的 **本地 LLM 显存释放** 都可用于回收：

- 自动探测已配置 AI 接口所在的本地地址，以及 Ollama（`127.0.0.1:11434`）与 LM Studio（`127.0.0.1:1234`）默认端口；`GET /api/llm/status` 返回各服务是否运行、已加载的模型与估算显存。
- 点 **释放本地 LLM 显存**（`POST /api/llm/unload`）：
  - Ollama：对 `/api/ps` 中每个已加载模型发送 `POST /api/generate`（`keep_alive: 0`）立即卸载；
  - LM Studio：优先调用 v1/v0 REST 卸载接口（`/api/v1/models/unload`、`/api/v0/models/unload`），失败时回退到 `lms unload --all`，并重新检测确认结果。
- 开启 **AI 调用后自动卸载**（设置项 `ai_auto_unload`，也可用环境变量 `TELA_AI_AUTO_UNLOAD=1` 默认开启）后，每次提示词优化、一句话生成、画布/短剧单镜助手或剧本拆解结束（无论成功失败）都会自动释放本地 LLM 显存，再开始渲染；关闭时仅手动释放。

### 成片水印

创作向导第 3 步提供水印设置：

- 默认开启，默认文字为 `xin`。
- 图片和视频可以分别选择是否添加。
- 灰色半透明字体，位于右下角。
- 由 ffmpeg 在生成完成后叠加，不写入提示词。
- 缺少 ffmpeg 或字体时，任务仍会保留原片并在实时日志中提示。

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

本项目的许可分为三层，**互不覆盖**，使用前请分别确认：

### 1. Tela 引擎（BUSL-1.1）

Tela 由 ScrapeGraphAI Inc.（Sfumato AI）发布，采用 **Business Source License 1.1**。要点：

- **允许**：个人 / 非商业使用；学术或非营利研究；**总财务低于 100 万美元**的个人或实体可用于生产。
- **限制**：年营收 / 累计融资 / 年度预算任一达到或超过 **100 万美元**时，生产使用需商业授权；不得将 Tela 作为独立的通用托管推理 API 对外提供服务。
- **宽限期**：授权使用期间达到 100 万美元门槛后，有 60 天取得商业授权或停止生产使用。
- **转换**：当前版本于 **2030-12-07** 转为 Apache-2.0。
- 商业授权联系：enterprise@scrapegraphai.com

完整条款见 [Tela LICENSE](https://github.com/sfumato-ai/tela/blob/main/LICENSE) 与 [ENTERPRISE.md](https://github.com/sfumato-ai/tela/blob/main/ENTERPRISE.md)。

### 2. 模型权重（各自许可）

Tela 的 BUSL 许可**只覆盖软件本身，不授予任何第三方预训练权重的权利**。权重需遵守各自的许可：

- **MiniMax-H3 系列**（含 Comfy-Org 重打包、INT4、NVFP4、ostris VAE）：`MiniMax-H3 / MiniMax-H3-Image` 社区许可协议（`license: other`），见 [MiniMax-H3 LICENSE](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/LICENSE)。使用前请自行阅读并接受。
- **AnyFlow2 LoRA**：Apache-2.0。
- **Singularity 换人权重**：第三方分发，许可以来源仓库为准。

下载、使用、再分发模型权重前，请确认你符合对应许可的要求。

### 3. 本仓库（tela-webui）

本仓库以 **MIT License** 开源，详见根目录 [LICENSE](LICENSE) 文件。要点：

- 允许自由使用、复制、修改、合并、发布、分发、再授权和/或销售本仓库代码。
- 唯一条件是保留版权声明和许可声明。
- 代码按"原样"提供，不作任何担保。

**MIT 只覆盖本仓库的 WebUI 代码，不改变上方两层许可**：它不授予 Tela 引擎（BUSL-1.1）或任何模型权重的额外权利。你仍须单独遵守 Tela 引擎和所下载模型的许可条款。

## 项目结构

```text
tela-webui/
├─ README.md
├─ LICENSE                  # 本仓库代码采用 MIT 许可
├─ 启动Tela-WebUI.bat / .sh   # Windows / Linux 启动脚本
├─ start-webui.bat             # 英文名 Windows 启动脚本（行为同启动Tela-WebUI.bat）
├─ .github/workflows/ci.yml    # 后端 unittest、前端 lint/test/build、构建产物一致性校验
├─ docs/                       # 参数说明、模型配方速查与界面截图
├─ tests/                      # Python 后端单元测试
└─ webui/
   ├─ server.py                # 启动入口、串行任务队列、请求处理与删除联动
   ├─ server_parts/            # 从 server.py 拆出的 HTTP 层
   │  └─ http.py               # 路由表、WebUIHandler、TelaHTTPServer
   ├─ base/                    # 基础配置与通用工具
   │  ├─ core.py               # 常量、错误类型、JSON/路径工具、输出分类目录
   │  ├─ settings.py           # 配置读写与校验
   │  ├─ payload_schema.py     # 任务载荷字段白名单与归一化
   │  ├─ field_meta.py         # 前端字段元数据与枚举契约
   │  ├─ events.py             # SSE EventBus 与帧编码
   │  ├─ net.py                # 回环地址直连，避免系统代理干扰本地 LLM 探测
   │  └─ instance_guard.py     # 单实例端口锁与占用保护
   ├─ engine/                  # 渲染编译、参数规则与 Tela 运行时
   │  ├─ commands.py           # 渲染 / 超分命令构建、共享规则与预检兼容导出
   │  ├─ precheck.py           # 渲染 / 超分提交前冲突预检
   │  ├─ render_flags.py       # 声明式 CLI 参数表、超分/续写/步数等归一化
   │  ├─ render_features.py    # 高级渲染特性参数组装
   │  ├─ memory_guard.py / vram_guard.py / llm_vram.py  # 内存/显存护栏与本地 LLM 显存卸载
   │  ├─ deep_clean.py         # 低内存实时守护与管理员内核级工作集整理
   │  ├─ tela_caps.py          # Tela 能力探测与版本门控
   │  ├─ tela_hud.py           # 采样 HUD ANSI 解析
   │  ├─ tela_runtime.py       # 非 ASCII 路径 / 提示词 staging
   │  ├─ tela_pull.py          # Tela 模型/权重拉取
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
   │  ├─ drama.py              # 短剧项目 / 系列存储、镜头指纹与渲染队列
   │  ├─ ai_prompts.py         # AI 提示词生成、校验与重试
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
   │  ├─ scripts/              # i18n 校验、CSS token 校验、静态产物 gzip 打包
   │  └─ src/
   │     ├─ main.jsx / App.jsx # 应用入口与顶层壳（根目录仅保留这两个文件；hash 路由与弹窗编排）
   │     ├─ shared/            # API 客户端、工作流注册、能力门控、参数解析、jobStore 切片订阅与通用纯函数/hooks
   │     ├─ ui/                # 通用 UI 组件（共享 Modal、图标、下拉、分页、确认框、缩略图、对比视图、错误边界等）
   │     ├─ i18n/              # 中英文切换基建与词典（i18n.jsx、i18nCore.js、locales/）
   │     ├─ creator/           # 创作台五步分栏向导、模型/超分面板、HUD 采样预览画布与最近任务
   │     ├─ storyboard/        # 分镜数据、提示词模板与分镜编辑器
   │     ├─ library/           # 作品库页面与素材挑选弹窗
   │     ├─ drama/             # 短剧工作区、详情页与镜头数据逻辑
   │     ├─ canvas/            # 无限画布及画布数据/导入导出/引用逻辑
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

后端只使用 Python 标准库，不需要数据库。任务记录写入 `webui/data/jobs.json`，输出默认位于 `webui/data/output/<分类>/`（以设置中的「作品输出目录」为准），每个任务还会保存 `.log` 日志与 `.meta.json` 参数快照；短剧的逐镜单镜 mp4 和整集 final mp4 都落在 `<作品输出目录>/drama/`。服务端用单 worker 的 FIFO 队列串行执行任务，避免多个 Tela 进程争抢显存。

WebUI 的创作向导直接调用 `tela render`，不依赖 `tela serve`，因此失败时可以看到完整 CLI 输出；代价是每个任务由 Tela 重新加载模型，不会长期保留热权重。

### 可选：常驻引擎（tela serve）

「设置 → 常驻服务」可单独启动一个 `tela serve` 进程（默认 `127.0.0.1:8765`、`--start-free`、空闲 300 秒自动卸载显存），供 ComfyUI 等 OpenAI 兼容客户端复用热权重。WebUI 自身仍走 `tela render`，功能不受影响。API Key 在 Windows 下用 DPAPI、其他平台优先 keyring 加密保存，不会明文写入设置文件（两者均不可用时退回明文保存）；监听非本机地址时强制要求 API Key。

WebUI 暴露以下管理接口（均带 `/api/` 前缀）：
- `GET /api/serve/status`：进程、health 与 `/metrics` 摘要。
- `POST /api/serve/start` / `stop` / `free`：启动、停止、按需释放显存。
- `GET|POST /api/serve/proxy?path=/v1/models`：白名单转发到 serve 的 `/v1/*`、`/health`、`/livez`、`/readyz`、`/metrics`、`/free`；客户端只需访问 WebUI 同源地址。

> 注意：`/v1/*` 是 tela 的能力子集，不支持 `--knots`、`--shots`、`--remake`、`--snapback`、preset、两阶段超分等 CLI 专属参数。需要这些功能时请用 WebUI 创作向导（`tela render`）。

## 开发

修改 `webui/frontend/src/` 后重新构建：

```powershell
cd webui\frontend
npm install
npm run lint      # ESLint + CSS token 校验
npm test          # i18n 覆盖校验 + Node 单元测试 + Vitest 组件测试
npm run build     # 写入 webui/static/ 并生成 .gz 预压缩产物
```

开发时可运行 `npm run dev`，并把 API 代理到 `127.0.0.1:8790`。后端测试可在仓库根目录执行 `python -X utf8 -m unittest discover -s tests -p "test_*.py"`。

## 安全与隐私

- 默认只监听 `127.0.0.1`，只有显式传入 `--host` 才会监听其他网卡。
- 只调用本地 `tela.exe`，命令参数以数组传递，不经过 shell 拼接用户输入。
- 静态资源、上传素材和媒体输出都有目录边界检查，文件名会被清洗。
- 模型下载只接受 HTTPS 直链和已知模型文件类型。
- safetensors 会校验文件头，其他模型格式至少检查非空，并原子落盘。
- 页面不加载外部字体、脚本或 CDN 资源。
- 只有使用 AI 提示词助手（优化、一句话生成、画布/短剧单镜助手、剧本智能拆解）或点击“测试连接”“读取可用模型”“扫描模型”时，WebUI 才会访问你配置的 AI 接口；`/api/ai/scan` 与本地 LLM 显存卸载对回环地址直连，避免系统代理干扰。只有点击「从 GitHub 导入」时才会访问 `github.com` / `raw.githubusercontent.com`（仅 HTTPS、8 秒超时、200 KB 上限）。

## 常见问题

**页面显示“未发现模型”**

检查模型根目录是否包含 `diffusion_models`、`text_encoders`、`vae`、`loras` 等子目录，然后点顶部环境状态弹层里的「重新检测」。

**引擎异常或显卡不可用**

先运行 `bin\tela.exe doctor`，确认显卡架构和 CUDA 驱动版本与 Tela 包匹配。

**8 GB 显存生成失败**

先用 INT8 + 4 步（AnyFlow2）、`736×1280`、`124` 帧测试；仍然不足时切 INT4 低显存路线，或降低分辨率、拆分镜头。INT8 通常能在 8 GB 上靠流式加载跑起来，不必一上来就用 INT4。

**任务为什么排队**

所有生成任务串行执行，避免多个 Tela 进程争抢显存。可在“最近任务”中查看、停止或重试。短剧点「生成短剧成片」时整集镜头会一次全部入队，任务标题和详情页「生成队列」会标明第几集第几镜；这是预期行为，不是重复提交。

**短剧某一镜已经生成，点成片会不会重跑**

不会。镜头参数有指纹，未改动的镜头直接复用已有单镜成片，只重跑改过的镜头；刷新页面也只恢复监听、不重复提交。想强制重跑某镜可用「移除本镜成片」清掉引用与指纹。

**作品库删了作品，为什么角色 / 场景还显示已生成**

删除联动会清理角色、场景的坏链引用并回到 `draft`，保留设定文字。若仍看到旧状态，强刷页面（Ctrl+F5）；生成任务记录已不存在时会明确提示「短剧任务已中断」，可重新生成或从作品库选择图片。

**生成的文件在哪里**

默认在 `webui/data/output/` 下按 `studio/`（创作台）、`drama/`（短剧）、`canvas/`（画布）分类；如果改过「设置 → 模型与路径」里的**作品输出目录**，则以该目录为准。手动上传素材在 `webui/data/uploads/`。顶栏「设置 → 清理素材缓存」只删未被引用的 `asset-*` 素材，不会动任务成片。

**网页里能看到模型，但 `tela doctor` 显示 0 checkpoints**

`tela doctor` 只检查引擎默认模型目录（`~/.tela/models`），而 WebUI 使用设置中的「模型根目录」（可用 `TELA_MODELS` 或「设置 → 模型与路径」修改），两者不同时会出现这个差异。以 WebUI 顶栏的状态弹层为准即可；若要让 `doctor` 也看到模型，可把模型放到默认目录，或在该目录建立指向实际模型目录的链接。

**中文路径或中文提示词**

WebUI 会把中文提示词写入 UTF-8 临时文件并通过 `@file` 传给 Tela。仍建议模型目录和输出目录尽量使用简单的英文路径。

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
