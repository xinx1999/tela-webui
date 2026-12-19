# Tela WebUI

<p align="center">
  <img alt="Windows" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white">
  <img alt="Python 3.10+" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111">
  <img alt="Vite 8" src="https://img.shields.io/badge/Vite-8-646CFF?logo=vite&logoColor=white">
  <img alt="Tela CLI" src="https://img.shields.io/badge/engine-Tela%20CLI-3FE0B4">
  <img alt="MiniMax H3" src="https://img.shields.io/badge/model-MiniMax--H3-8B5CF6">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-offline--friendly-2EA043">
</p>

<p align="center">
  <strong>把 Tela 的本地视频与图片生成能力，变成可直接使用的网页工作台。</strong>
</p>

![Tela WebUI 创作主控台](docs/screenshots/creator.png)

Tela WebUI 是围绕 [Tela](https://github.com/sfumato-ai/tela) 命令行引擎构建的本地优先 WebUI。它把 `tela render` 封装成五步创作向导，覆盖文生视频、首尾帧、参考生视频、视频换人、短剧分镜、视频续写、图片创作和独立超分；同时提供实时采样预览、作品库、提示词模板、中英双语示例、角色 RefMod、模型管理与引擎升级。

> 这是一个本地桌面工作台，不是云服务。服务默认只监听 `127.0.0.1`，素材和成片保存在本机；运行前仍需自行准备 Tela 运行时与模型权重。

## 亮点

- **8 个主工作流**：从单镜头视频到短剧分镜，从图片换装到视频换人，都在同一套五步向导里完成。
- **本地优先**：提示词、上传素材、生成结果和任务记录不经过第三方云服务。
- **实时采样预览**：生成过程中显示 Tela 返回的采样画面、进度、耗时和完整日志，完成后自动切换成片。
- **提示词模板与示例库**：按工作流提供可直接套用的中文模板；9 个完整示例提供中文、英文和中英对照版本。
- **角色与镜头连续性**：支持 RefMod 烘焙、短剧逐镜参数、视频续写和作品库参数复用，适合连续镜头生产。
- **模型管理完整**：模型扫描、角色校验、缺失组件检查、HTTPS 直链下载、进度显示和引擎升级都在页面内完成。
- **8 GB 显存友好**：内置 INT4 / INT8 精度切换、4 / 6 / 8 步加速预设，以及显存和内存预算提示。

## 界面预览

### 示例灵感库

按创作目标筛选案例，详情里提供操作步骤、素材清单、推荐参数和可直接复制的提示词。

![示例灵感库](docs/screenshots/examples.png)

### 中英双语提示词

同一个案例可以在中文、English 和对照视图之间切换；中文用于理解，正式提交时建议优先使用英文版。

![中英双语示例提示词](docs/screenshots/bilingual.png)

## 支持的工作流

| 主入口 | Tela 模式 | 适合做什么 | 关键能力 |
| --- | --- | --- | --- |
| **文生视频** | T2VA | 从一句描述快速构思镜头、人物动作和环境声 | 单镜叙事、对白口播、产品广告、长视频分段模板 |
| **首尾帧** | FL2VA | 控制一段运动的起点与终点，做转场、循环或动作过渡 | 首帧 / 尾帧、单镜到底、起止构图锁定 |
| **参考生视频** | Ref2VA | 用图片、视频或音频参考主体、风格、动作或声音 | 多素材参考、动作迁移、声音参考、主体一致性 |
| **视频换人** | Ref2VA + RefMod | 保留原视频的表演、机位和原声，替换角色身份 | 人物参考、RefMod 烘焙、强度与 copies、原声沿用 |
| **短剧分镜** | `--shots` | 把剧情拆成多个连续镜头，逐镜设置提示词、时长和 RefMod | 逐镜参数、自动 / 手动音频、镜头衔接、中英模板 |
| **视频续写** | `--extend` | 从上一段视频的结尾继续生成下一段 | 衔接帧、续写时长、`:no-audio`、`:soft` 等模式 |
| **图片创作** | H3-Image | 生成单张图片，或用人像图 + 服装图做换脸、换装与合成 | 多参考图、H3 图片模板、6 步 PDD Euler、自动匹配图片 VAE |
| **独立超分** | RelayVSR / SeedVR2 | 放大已有图片或视频，不重新生成内容 | 不加载主模型、不写提示词、保留原 FPS 与音轨 |

“配音重制”和“局部重绘”仍保留后端兼容与历史任务能力，但不再出现在新任务主入口中，避免普通创作流程过于复杂。

> 图片换脸 / 换装使用整图参考重建，不是像素级脸部融合。需要严格的逐像素局部编辑时，应使用遮罩工作流或外部修图工具。

## 推荐使用路径

### 图片换装 / 换脸

1. 选择 **图片创作**。
2. 上传人物图和服装图，按顺序使用 `<Picture 1>`、`<Picture 2>` 引用。
3. 选择“人物换装”或“人物换脸海报”模板，补充要保留与要改变的特征。
4. 使用 H3-Image INT4 / INT8 模型生成；满意后可在作品库复用参数。

### 视频换人

1. 准备一张清晰的人物正脸或半身照，以及一段带表演的参考视频。
2. 若同一角色会出现在多个镜头，先在“角色一致性”里烘焙 RefMod。
3. 在“视频换人”中组合人物图、参考视频和 RefMod，强度从 `0.85` 起步。
4. 选择“原声换人”或“换人并生成台词”模板，写清保留哪些身份特征、允许哪些动作与背景变化。

### 短剧生产

1. 用 **图片创作** 确定角色定妆图和关键场景图。
2. 用 **短剧分镜** 拆分镜头，逐镜填写动作、台词、时长和 RefMod。
3. 需要延续上一镜时使用 **视频续写**；需要替换演员时使用 **视频换人**。
4. 成片完成后用 **独立超分** 放大，保留原 FPS 与音轨。

## 快速开始

### 1. 环境要求

- Windows 10 / 11 x86_64
- NVIDIA RTX 20 / 30 / 40 / 50 系列显卡；Tela 当前构建支持 `sm_86 / sm_89 / sm_120`
- 建议至少 8 GB 显存、16 GB 内存；8 GB 显存机器优先使用 INT4 与 4 步加速预设
- Python 3.10+
- `ffmpeg` 与 `ffprobe` 已加入 `PATH`
- Node.js `20.19+` 或 `22.12+`：仅修改前端源码时需要，直接运行 WebUI 不需要

### 2. 获取项目与 Tela 引擎

```powershell
git clone https://github.com/xinx1999/tela-webui.git
cd tela-webui
```

从 [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest) 下载 Windows 包并解压。建议把 WebUI、Tela 运行时和模型目录分开存放。

| 文件 | 适用环境 |
| --- | --- |
| `tela-windows-x86_64-cu134.zip` | CUDA 13.0+ / R580+ |
| `tela-windows-x86_64-cu128.zip` | CUDA 12.8+ / R570+ |
| `tela-windows-x86_64.zip` | 同 `cu128` |

解压后确认存在 `bin\tela.exe`，并运行：

```powershell
bin\tela.exe doctor
```

也可以使用官方 PowerShell 安装脚本：

```powershell
irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
```

### 3. 下载模型

模型不随项目附带。安装 Hugging Face 下载工具：

```powershell
pip install -U huggingface_hub
```

以 INT8 基础视频栈为例，把 `$MODELS` 改成你的模型根目录：

```powershell
$MODELS = "D:\tela\models"

hf download Comfy-Org/MiniMax-H3 `
  --include "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors" `
            "vae/minimax_h3_video_vae_int8_convrot.safetensors" `
            "vae/minimax_h3_audio_vae_fp32.safetensors" `
            "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors" `
            "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors" `
            "loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors" `
  --local-dir $MODELS
```

使用 H3-Image 做图片创作时，再下载图片主模型和 2D VAE：

```powershell
hf download Comfy-Org/MiniMax-H3-Image `
  --include "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors" `
  --local-dir $MODELS

hf download ostris/ostris_h3_image_vae `
  --include "ostris_h3_image_vae_fp16.safetensors" `
  --local-dir "$MODELS\vae"
```

常用模型仓库：

| 仓库 | 用途 |
| --- | --- |
| [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3) | 视频 DiT、文本编码器、视频 / 音频 VAE、Turbo LoRA |
| [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image) | H3 图片主模型 |
| [ostris/ostris_h3_image_vae](https://huggingface.co/ostris/ostris_h3_image_vae) | 生图专用 2D VAE |
| [MiniMaxAI/MiniMax-H3](https://huggingface.co/MiniMaxAI/MiniMax-H3) | 官方原始模型与提示词指南 |
| [sfumato-ai/MiniMax-H3-INT4](https://huggingface.co/sfumato-ai/MiniMax-H3-INT4) | 低显存 W4A8 权重 |
| [sfumato-ai/MiniMax-H3-NVFP4](https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4) | Blackwell NVFP4 权重 |

低显存机器可改用 `sfumato-ai/MiniMax-H3-INT4`。WebUI 也支持在“模型管理”中粘贴 HTTPS 直链下载单个 `.safetensors` / `.pth` / `.pt` / `.gguf` 文件。

### 4. 目录建议

```text
D:\123\
├─ tela-webui\                 # 本工程
│  ├─ 启动Tela-WebUI.bat
│  ├─ README.md
│  └─ webui\
│     ├─ server.py
│     ├─ frontend\             # React 源码
│     ├─ static\               # 构建产物，后端托管
│     └─ data\                 # 上传、输出、任务记录（运行时生成）
│
└─ tela\                       # Tela 运行时和模型
   ├─ bin\tela.exe
   ├─ models\
   │  ├─ diffusion_models\     # DiT 主模型
   │  ├─ text_encoders\        # Qwen3-VL 文本编码器
   │  ├─ vae\                  # 视频 / 音频 / 生图 VAE
   │  ├─ loras\                # Turbo / 加速 LoRA
   │  ├─ refmods\              # 角色 RefMod
   │  ├─ upscale_models\       # RelayVSR / SeedVR2
   │  └─ model_patches\        # ControlNet / patch
   └─ presets\                 # Tela 原生文本预设
```

模型根目录可以在页面右上角“模型路径”中修改，也可以用 `TELA_MODELS` 指定。不要把几十 GB 的权重放进 `webui\static\` 或 `webui\data\`。

### 5. 启动

最简单的方式是双击根目录的启动脚本：

```bat
启动Tela-WebUI.bat
启动Tela-WebUI.bat 8791
```

手动启动：

```powershell
python webui\server.py --open
python webui\server.py --port 8791 --open
```

浏览器打开 `http://127.0.0.1:8790/`（端口按实际为准）。第一次进入后：

1. 点右上角 **模型路径**，确认 `tela.exe` 和模型根目录正确。
2. 点 **刷新检测**，直到顶部显示“引擎就绪”并有可用主模型。
3. 从“创作台”选择工作流，或先浏览“示例”套用一个完整案例。

## 模型与显存策略

- WebUI 默认优先使用 INT4 / 4 步配置；可在“模型与步数”中切换 INT8 或 6 / 8 步预设。
- H3-Image 使用 checkpoint 内置的 6 步 PDD Euler 调度，不需要视频 Turbo LoRA。
- 8 GB 显存建议从 `736×1280`、`124` 帧、INT4、4 步开始；确认稳定后再提高分辨率或步数。
- 任务按顺序执行，避免多个 Tela 进程同时争抢显存。
- 模型扫描会检查 safetensors 文件头并排除截断模型；运行时还会提示缺少的文本编码器、VAE 或主模型。
- 切换精度时，WebUI 会重新匹配主模型、文本编码器和量化参数，不要手动混用 INT4 与 INT8 组件。

## 提示词模板与示例灵感库

提示词框下方会根据当前工作流给出不同模板，而不是一条通用模板：

- **图片创作**：H3 文生图、人物换装、人物换脸海报、图片编辑 / 精修、产品多参考。
- **文生视频**：单镜叙事、对白口播、产品广告、长视频分段。
- **首尾帧**：动画、转场、循环。
- **参考生视频**：多素材融合、动作迁移、声音参考。
- **视频换人**：原声换人、换人并生成台词。
- **短剧分镜**：剧情四镜、双人对白、产品广告、动作段落。
- **视频续写**：动作、对白、空镜续写。

模板里的 `【】` 是待替换占位符。先换成具体主体、动作、镜头、光线和声音，再提交。示例库按“电影感镜头、人物一致性、剧情与续写、图片换装/换脸、画质增强”分类，并提供中文、English 和对照三种视图。

官方提示词指南：

- [MiniMax-H3 基础视频提示词](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md)
- [MiniMax-H3 参考视频提示词](https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md)

## 项目结构

```text
tela-webui/
├─ README.md
├─ 启动Tela-WebUI.bat
├─ docs/screenshots/           # README 截图
├─ tests/
│  └─ test_webui.py
└─ webui/
   ├─ server.py                # Python 标准库 HTTP 服务与任务队列
   ├─ model_files.py           # 模型扫描、文件头检查与角色识别
   ├─ model_downloads.py       # HTTPS 模型下载
   ├─ engine_upgrade.py        # Tela release 检查与升级
   ├─ frontend/                # React + Vite 源码
   ├─ static/                  # 构建产物，由后端直接托管
   └─ data/                    # uploads / outputs / jobs.json / settings.json
```

后端只使用 Python 标准库，没有数据库依赖。任务记录写入 `webui\data\jobs.json`，运行时输出写入 `webui\data\outputs\`，每个任务还会保存 `.meta.json` 参数快照。

## 开发与测试

修改 `webui/frontend/src/` 后重新构建：

```powershell
cd webui\frontend
npm install
npm run build
```

构建产物会写入 `webui/static/`，后端无需重启即可托管新文件。开发时可运行 `npm run dev`，并把 API 代理到后端 `127.0.0.1:8790`。

运行后端测试：

```powershell
python -m unittest discover -s tests -v
```

## 安全边界

- 默认只监听 `127.0.0.1`，只有显式传入 `--host` 才会监听其他网卡。
- 只调用本地 `tela.exe`，参数以数组传递，不经过 shell 拼接用户输入。
- 静态资源、上传素材和媒体输出都有目录边界检查，文件名会被清洗。
- 模型下载只接受 HTTPS 直链与已知模型文件类型，目标限制在模型根目录下的已知子目录。
- safetensors 会校验文件头；其他模型格式至少检查非空，下载完成后原子落盘。
- 页面不加载外部字体、脚本或 CDN 资源。

## 与 `tela serve` 的区别

官方 `tela serve` 提供 OpenAI 兼容 HTTP API，但没有完整网页工作台。本 WebUI 直接调用 `tela render`，不需要先启动或管理 `tela serve`，因此失败时能看到完整 CLI 输出；代价是每个任务由 Tela 重新加载模型，不会长期保留热权重。

## 常见问题

**页面显示“未发现模型”**

检查模型根目录是否包含 `diffusion_models`、`text_encoders`、`vae`、`loras` 等子目录，然后点“刷新检测”。文件不完整或被截断时，WebUI 会在模型面板标红。

**引擎异常或显卡不可用**

先运行 `bin\tela.exe doctor`。确认显卡架构在 `sm_86 / sm_89 / sm_120` 范围内，并检查 CUDA 驱动版本是否匹配下载的 Tela 包。

**8 GB 显存生成失败**

先用 INT4、4 步、`736×1280`、`124` 帧测试；关闭其他占用显存的程序，必要时降低分辨率或拆成更短镜头。

**中文路径或中文提示词**

WebUI 会把中文提示词写入 UTF-8 临时文件并通过 `@file` 传给 Tela；中文路径会优先使用 ASCII 短路径或硬链接。仍建议模型目录和输出目录尽量使用简单的英文路径。

**任务为什么排队**

所有生成任务串行执行，以避免多个 Tela 进程争抢显存。可以在“最近任务”中查看队列、停止当前任务或重试失败任务。

## 相关链接

- [Tela 引擎](https://github.com/sfumato-ai/tela)
- [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest)
- [Tela CLI 文档](https://github.com/sfumato-ai/tela/blob/main/docs/cli.md)
- [本项目 GitHub 仓库](https://github.com/xinx1999/tela-webui)
- [MiniMax-H3 模型](https://huggingface.co/Comfy-Org/MiniMax-H3)
- [MiniMax-H3-Image 模型](https://huggingface.co/Comfy-Org/MiniMax-H3-Image)

> Tela 引擎和模型权重遵循各自的发布许可；本仓库当前未单独声明开源许可证。
