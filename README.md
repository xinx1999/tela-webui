# Tela WebUI

基于 [Tela](https://github.com/sfumato-ai/tela) 渲染引擎的本地网页工作台：四步向导完成文生视频、首尾帧、人物替换、参考驱动、分段故事板、视频续写、局部编辑、H3 生图与独立超分；右侧显示 Tela 返回的实时采样画面与日志，顶部可切换到作品库浏览历史结果。

- 后端：纯 Python 标准库（`webui/server.py`），无第三方依赖、无数据库。
- 前端：React + Vite，源码在 `webui/frontend/`，构建产物在 `webui/static/`，由后端直接托管。
- 安全：默认仅监听 `127.0.0.1`，只调用本地 `tela.exe`，命令以参数数组构建，不经过 shell 拼接。

---

## 1. 快速开始（先看这里）

### 1.1 环境要求

- Windows x86_64、NVIDIA RTX 20/30/40/50 系列显卡（sm_86 / sm_89 / sm_120；A100 / sm_80 不支持）
- Python 3.10+（勾选“Add Python to PATH”）
- `ffmpeg` 与 `ffprobe` 需要在 PATH 中（Tela 编码/解码依赖）
- Node.js 18+：仅修改前端源码时需要；只运行 WebUI 不需要

### 1.2 下载 Tela 引擎

**官方发布页：** https://github.com/sfumato-ai/tela/releases/latest

Windows 可任选以下方式之一：

- **一键安装（官方脚本，PowerShell）**
  ```powershell
  irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
  ```
  脚本会下载 release 中的 fatbin 并运行 `tela doctor`。可用 `TELA_VERSION` / `TELA_INSTALL_DIR` 指定版本与安装目录。

- **手动下载 zip（推荐可控安装）**

  在发布页下载以下任一 Windows 包并解压（链接自动指向最新版本）：

  | 文件名 | 适用驱动 | 直链 |
  | --- | --- | --- |
  | `tela-windows-x86_64-cu134.zip` | CUDA 13.0+ / R580+ | https://github.com/sfumato-ai/tela/releases/latest/download/tela-windows-x86_64-cu134.zip |
  | `tela-windows-x86_64-cu128.zip` | CUDA 12.8+ / R570+ | https://github.com/sfumato-ai/tela/releases/latest/download/tela-windows-x86_64-cu128.zip |
  | `tela-windows-x86_64.zip` | 同 `cu128` | https://github.com/sfumato-ai/tela/releases/latest/download/tela-windows-x86_64.zip |

  解压后应得到 `bin/tela.exe`、`ffmpeg` 等文件；运行 `bin\tela.exe doctor` 确认显卡被识别。

也可以直接在页面顶栏点“升级引擎”，WebUI 会检查最新 release、校验 SHA-256 后替换运行时文件（跳过 `models/`）。

### 1.3 下载模型权重

模型不是随 WebUI 附带，需要从 Hugging Face 下载 `.safetensors` 权重。官方默认推荐 **INT8 基础栈**：

| 模型仓库 | 链接 | 用途 |
| --- | --- | --- |
| Comfy-Org/MiniMax-H3 | https://huggingface.co/Comfy-Org/MiniMax-H3 | DiT 主模型、文本编码器、视频/音频 VAE、Turbo LoRA |
| Comfy-Org/MiniMax-H3-Image | https://huggingface.co/Comfy-Org/MiniMax-H3-Image | H3 生图 DiT |
| ostris/ostris_h3_image_vae | https://huggingface.co/ostris/ostris_h3_image_vae | 生图专用 2D VAE（可选但推荐） |
| MiniMaxAI/MiniMax-H3 | https://huggingface.co/MiniMaxAI/MiniMax-H3 | 官方原始模型与提示词指南 |
| sfumato-ai/MiniMax-H3-INT4 | https://huggingface.co/sfumato-ai/MiniMax-H3-INT4 | 低显存 W4A8 权重 |
| sfumato-ai/MiniMax-H3-NVFP4 | https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4 | Blackwell NVFP4 权重 |
| sfumato-ai/AnyFlow2-H3-safetensors | https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors | 4 步蒸馏 LoRA |
| sfumato-ai/Viggle-Remake-INT4 | https://huggingface.co/sfumato-ai/Viggle-Remake-INT4 | Viggle 换脸/编辑 4bit 权重 |

安装下载工具：

```powershell
pip install -U huggingface_hub
```

以官方 INT8 栈为例（`MODELS` 改成你的模型根目录）：

```powershell
$MODELS = "D:\tela\models"
huggingface-cli download Comfy-Org/MiniMax-H3 `
  text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors `
  vae/minimax_h3_video_vae_int8_convrot.safetensors `
  vae/minimax_h3_audio_vae_fp32.safetensors `
  diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors `
  diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors `
  loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors `
  --local-dir $MODELS

huggingface-cli download Comfy-Org/MiniMax-H3-Image `
  diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors `
  --local-dir $MODELS

huggingface-cli download ostris/ostris_h3_image_vae `
  ostris_h3_image_vae_fp16.safetensors `
  --local-dir "$MODELS\vae"
```

低显存显卡可改用 `sfumato-ai/MiniMax-H3-INT4` 中的 `dit/minimax-h3-*-int4.safetensors`（约 11.8 GB DiT）和 `text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors`（约 14.7 GB）；Blackwell 显卡优先 NVFP4。也可以在 WebUI 顶栏“模型管理”里粘贴 HTTPS 直链下载单个 `.safetensors`，工具会校验文件头并原子落盘。

官方提示词写作指南：
- Ref2VA：https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_ref_en.md
- 基础视频：https://huggingface.co/MiniMaxAI/MiniMax-H3/blob/main/docs/VIDEO_PROMPT_WRITING_GUIDE_base_en.md

### 1.4 文件建议怎么存放

建议把 **WebUI 工程、Tela 运行时、模型权重** 三者分开，避免升级引擎或重装 WebUI 时误删大模型：

```text
D:\123\
├─ tela-webui\                 ← 本工程：后端、前端、构建产物
│  ├─ 启动Tela-WebUI.bat
│  ├─ README.md
│  └─ webui\
│     ├─ server.py
│     ├─ static\               ← 前端构建产物，后端托管
│     └─ data\                 ← 上传素材、输出与任务记录（运行时生成）
│        ├─ uploads\
│        ├─ outputs\
│        ├─ jobs.json
│        └─ settings.json
│
└─ tela\                       ← Tela 运行时与模型，独立于工程
   ├─ bin\tela.exe             ← 上面下载的引擎
   ├─ models\                  ← 模型根目录，在 WebUI“模型路径”中填写
   │  ├─ diffusion_models\     DiT 主模型
   │  ├─ text_encoders\        Qwen3-VL 文本编码器
   │  ├─ vae\                  视频 / 音频 / 生图 VAE
   │  ├─ loras\                Turbo / 加速 LoRA
   │  ├─ refmods\              角色/声音 latent
   │  └─ upscale_models\       RelayVSR / SeedVR2 超分模型
   └─ ...
```

- 模型根目录也可设为 `%USERPROFILE%\.tela\models`（WebUI 默认值）或用环境变量 `TELA_MODELS` 指定；页面右上角“模型路径”可随时改。
- 输出默认在本工程 `webui\data\outputs\`，同样可在“模型路径”中修改。
- 不要把几十 GB 的模型放进 `webui\data\` 或 `webui\static\`；这些目录用于运行时数据与前端产物。
- Tela 也支持只读回退到 ComfyUI 的模型目录（`COMFYUI_MODELS` / `~/ComfyUI/models`），但 WebUI 的模型扫描以它自己配置的根目录为准。

### 1.5 启动项目

**最简单：** 双击工程根目录的 `启动Tela-WebUI.bat`。

```bat
启动Tela-WebUI.bat
启动Tela-WebUI.bat 8791
```

脚本会自动定位工程目录，优先使用 `python`，找不到时回退 `py -3`；参数可指定端口，非 0 退出时会暂停保留错误信息。

**手动启动：**

```powershell
python webui\server.py --open
python webui\server.py --port 8791 --open
```

浏览器打开 `http://127.0.0.1:8790/`（端口按实际为准），按 `Ctrl+C` 停止服务。首次进入请先点右上角“模型路径”，确认 `tela.exe` 路径与模型根目录正确，再点“刷新检测”直到显示“引擎就绪”和可用模型。

---

## 2. 主要功能

### 2.1 创作工作流

- **T2VA**：纯文本生成视频与音频。
- **FL2VA**：首帧 / 尾帧 + 文本驱动。
- **人物替换 / Ref2VA**：图片、视频、音频或已烘焙 RefMod 驱动；支持 `name:strength:copies`。
- **H3 生图**：输出单张 PNG，可附图片参考。
- **独立超分**：RelayVSR / SeedVR2 放大已有图片或视频，保留原 FPS 与音轨。
- **分段故事板**：逐镜提示词、负向提示词、时长、采样参数与 RefMod，写入 `--shots` JSON。
- **视频续写**：`--extend` 从上一视频结尾续写，支持衔接帧、`:no-audio`、`:soft`。
- **配音重制**：`--dub` 锁定原画面，只重生成对白/音效/环境声。
- **局部重绘**：画布、遮罩、重绘强度、ControlNet 与 facefix。

### 2.2 引擎与模型

- Tela 能力探测：读取 `tela render --help`，只启用当前引擎真正支持的参数。
- 4 / 6 / 8 步一键预设，按工作流自动匹配主模型与 Turbo LoRA；精度默认 **INT4（低显存 W4A8）**，可在“模型”面板切到 INT8（高画质），切换会重新匹配主模型、文本编码器与量化参数。
- 模型文件预检：只读 safetensors 头，排除截断/损坏模型；按模式校验模型角色。
- 显存/内存预算、多显卡选择、输出分辨率 32px 对齐、帧数 `17k+5` 对齐。
- 模型下载管理：HTTPS 直链、串行下载、进度/速度/ETA、文件头校验与原子落盘。
- 引擎升级：官方 release + SHA-256 校验 + 自动备份，模型目录不受影响。

### 2.3 创作与预览

- 采样预览：生成时向 Tela 传 `--preview on`，将 ANSI HUD 彩色还原为实时采样画面；状态信息去重写入实时日志。
- 生成预览只显示 Tela 返回的采样画面，起步阶段显示等待占位，完成后自动切换成片预览。
- 运行前检查与耗时估算、失败诊断与一键重试、任务完成提醒。
- 作品库：卡片网格浏览、预览、下载、复用参数、删除；卡片标签显示步数与实时进度。
- 上传素材清理：只清理未被任何历史任务引用的文件，需二次确认。
- Windows 中文兼容：中文提示词自动写 UTF-8 文件并通过 `@file` 传入；中文路径优先 8.3 短路径或 ASCII 硬链接。

---

## 3. 使用要点

- 长视频提示词用 `||` 分隔连续段落，例如 `镜头一… || 镜头二… || 镜头三…`；30/45/60 秒建议约 5/7/9 段。
- `SEED = -1` 表示每次随机；LoRA 支持搜索、多选、强度与 `fold / branch / ref` 修饰符。
- 所有任务串行排队，避免多进程争抢显存；每个任务有独立日志、输出与 `<job-id>.meta.json` 参数快照。
- 历史任务可一键复用参数；已完成/失败/取消任务可删除并清理关联文件，运行中的任务需先停止。
- 任务记录保存在 `webui\data\jobs.json`；异常关闭后未完成任务标记为“中断”，成品与失败记录保留。

## 4. 人物替换（Ref2VA）怎么用

“人物替换”是创作台四步向导里的第三个工作流，对应 Tela 的 Ref2VA 模式：用参考素材或已烘焙的 RefMod 固定人物身份，让同一角色在不同镜头、动作、服装中保持一致。推荐按下面五步操作。

**第 1 步 · 准备参考素材**
在第二步“参考素材”里上传人物照片（必选，效果最直接），也可追加视频或音频；也可以完全不用原图，直接用现成的 RefMod（见下一步）。照片最好是正面、光线均匀、脸部清晰的人物图，最多可挂 16 个参考素材。

**第 2 步 · 烘焙角色 RefMod（可选但推荐）**
切到第三步“人物替换 → 角色一致性”卡片，点“管理 / 新建 RefMod”，在弹出的管理窗口右侧用同一批素材烘焙一个小 latent 文件：

- 名称只能用字母、数字、点、下划线、短横线（如 `hero`）；显示标签、概念类型可随意填。
- **烘焙保留度 retention**：烘焙时冻结多少细节，越高越像参考、但越难改动作；它会和渲染时的 strength 相乘才是最终强度。
- dtype 默认 `f32` 最稳；想省体积可用 `f16` / `bf16`。
- 可加一张遮罩图，白=保留前景人物、黑=弱化背景（注意和局部重绘遮罩语义相反）。
- 高级里可设音频最长秒数、视频帧数上限、烘焙尺寸。
- 点“开始烘焙 RefMod”，任务进入后台队列，完成后会提示。

烘焙是一次性成本；之后跨镜头复用同一个 RefMod，比每次重新传图更稳定。

**第 3 步 · 选好角色 RefMod 与强度**
回到“角色一致性”卡片，点“＋ 添加 RefMod”，从下拉里选刚烘焙的角色，设置：

- **strength（渲染强度）**：0–1，建议从 `0.85` 起步。偏低身份弱、偏高容易把参考图的姿势和背景一起复刻。
- **copies**：条件权重复制次数（不是角色数量），默认 1；想要更强调该角色可提到 2–3。

格式是 `name[:strength[:copies]]`，空格分隔可挂多个角色，例如 `hero:0.85:1 other:0.6:2`。也可展开“手动编辑参数”直接改这一行；填 `none` 表示清空。强度数字框下方有一条滑块，拖动即可连续调节（约 0.95 严格保持身份、0.85 均衡、0.6 柔和）。

每个 RefMod 在管理器列表里会显示一张缩略图，方便认出是哪个角色——烘焙时自动取第一张图片参考生成，存为 `refmods/<名称>.thumb.png`。早期没有缩略图的 RefMod 显示占位圆点，重新烘焙一次即可自动生成。

**修改已有 RefMod**：在“管理 / 新建 RefMod”窗口的“已安装 RefMod”列表里点某项的“编辑”，会把它的信息载入右侧表单。两种改法：

- **只改信息**（显示名称、描述、概念类型、保留度 retention）：直接改完点“保存修改”。这是原地重写 safetensors 文件头里的 metadata，秒级完成、不碰角色 latent，角色本体与引用名（`name:strength` 里的 name）都不变。
- **换素材或烘焙参数**：在表单里重新添加参考素材（可调整 retention、dtype、遮罩、尺寸），点“重新烘焙覆盖”，会用**原文件名**重新烘焙并覆盖旧文件。注意：烘焙参数已经固化在 latent 里，想改 retention/dtype 必须走这条，光改元数据不会改变角色效果。
- 文件名是引用 ID，编辑时不可改；想换名字请新建一个 RefMod。取消编辑可回到“新建”模式。

**第 4 步 · 写提示词（强烈建议套模板）**
在提示词框下方点“人物替换六段式”，一键填入经过验证的结构模板：`subject_definitions` → `summary` → `retention_analysis` → `detailed_description` → `overall_soundscape` → `non_diegetic_music`，然后把其中的占位描述换成你的角色与镜头。要点：

- 用 `<Subject 1>` 指代角色、`<Picture 1>` / `<Video 1>` 指代参考素材，让身份绑定明确。
- 在 `retention_analysis` 里写清保留哪些特征（脸型、发型、眼睛、肤色、体型、标志服装），又允许哪些变化（表情、动作、背景、光线）。
- 动作、镜头、环境、声音都要写。CFG=1.0 时提示词太短，Ref2VA 容易直接复刻参考画面——界面会在提示词过短、没引用 `<Subject 1>` 或没写身份保持范围时给出提醒，出现提醒就按提示补全。

**第 5 步 · 设置音频并生成**
若参考素材里有视频且画面带原声，在音频模式里选“沿用参考音频”，否则默认会“自动生成”声音。确认提示词、RefMod、分辨率与采样参数无误后点生成，右侧会实时显示采样画面。生成结果自动进作品库，可在那里复用参数或继续续写、超分。

**只换局部（换装 / 换人）**：人物替换适合整体角色延续；若只想改画面中的某一块（例如给人换一件外套、把某个人替换掉），改用“局部重绘”工作流，配合画布 + 遮罩 + 重绘强度，并在高级组里按需接 ControlNet。

> 小提示：从作品库“复用参数”载入一条带 RefMod 的历史任务时，会自动切回“人物替换”工作流；想沿用同一角色，直接复用即可，不必重新烘焙。

---

## 5. 前端开发与构建

修改 `webui/frontend/src/` 后必须重新构建，产物写入 `webui/static/`：

```powershell
cd webui\frontend
npm install       # 首次
npm run build
```

`npm run dev` 可启动 Vite 开发服务器（需把 API 代理到后端 `127.0.0.1:8790`）。不重新构建时，现有 `webui/static/` 产物仍可直接由后端托管运行。

## 6. 安全边界

- 服务只调用本地 `tela.exe`，参数以数组启动，不经过 shell 拼接用户输入。
- 静态资源与媒体文件做目录边界检查，上传文件名会清洗。
- 模型在线下载仅接受 HTTPS 直链和 `.safetensors`，目标限制在模型根目录下的已知子目录，完成后校验文件头并原子改名。
- 默认仅监听 `127.0.0.1`，只有显式传入 `--host` 才监听其他网卡。
- 页面不加载外部字体、脚本或 CDN 资源。

## 7. 与 `tela serve` 的区别

官方 `tela serve` 提供 OpenAI 兼容 HTTP API，但没有完整网页工作台。本 WebUI 直接调用 `tela render`，无需先启动或管理 `tela serve`，失败时能看到完整 CLI 输出；代价是每个任务由 Tela 自行加载模型，不会保留热权重。

## 8. 相关链接

- Tela 仓库：https://github.com/sfumato-ai/tela
- Tela Releases：https://github.com/sfumato-ai/tela/releases/latest
- Tela CLI 文档：https://github.com/sfumato-ai/tela/blob/main/docs/cli.md
- MiniMax-H3 模型：https://huggingface.co/Comfy-Org/MiniMax-H3
- MiniMax-H3-Image 模型：https://huggingface.co/Comfy-Org/MiniMax-H3-Image
- Tela INT4 权重：https://huggingface.co/sfumato-ai/MiniMax-H3-INT4
- Tela NVFP4 权重：https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4
