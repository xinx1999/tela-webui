# Tela WebUI

<p align="center">
  <img alt="Windows 10/11" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white">
  <img alt="Python 3.10+" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111">
  <img alt="Tela CLI" src="https://img.shields.io/badge/engine-Tela%20CLI-3FE0B4">
  <img alt="MiniMax H3" src="https://img.shields.io/badge/model-MiniMax%20H3-7B61FF">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-yes-2EA043">
</p>

<p align="center">
  <strong>把 Tela 的本地视频与图片生成能力，变成可直接使用的网页工作台。</strong>
</p>

![Tela WebUI 创作主控台](docs/screenshots/creator.png)

Tela WebUI 是围绕 [Tela](https://github.com/sfumato-ai/tela) CLI 构建的本地优先 WebUI。它把 `tela render` 封装成五步创作向导和独立短剧工作区，覆盖文生视频、首尾帧、参考生视频、视频换人、图片创作、独立超分，以及短剧角色、场景、分镜和视频续写，并提供实时预览、作品库、双语提示词模板、AI 提示词助手、成片水印、角色 RefMod 和模型管理。

> 这是本地桌面工作台，不是云服务。服务默认只监听 `127.0.0.1`，素材、任务记录和成片都保存在本机。只有主动使用 AI 提示词助手时，提示词才会发送到你配置的 AI 接口。

## 功能概览

| 功能 | 说明 |
| --- | --- |
| **创作台 + 短剧创作** | 创作台负责单次视频与图片任务；短剧页集中管理角色、场景、分镜和连续视频续写 |
| **五步创作向导** | 从素材与模型，到提示词、输出参数和最终检查，减少命令行参数切换 |
| **实时采样预览** | 显示 Tela 返回的采样画面、进度、耗时与完整日志，完成后自动切换到成片 |
| **中英双语提示词模板** | 每个工作流提供对应模板，可切换中文或 English；占位符会自动转成中性描述 |
| **AI 提示词助手** | 连接 OpenAI 兼容接口，读取 `/models` 列表，可优化当前提示词或从一句描述生成完整提示词 |
| **成片水印** | 图片和视频独立开关，自定义文字，默认右下角灰色 `xin`，由 ffmpeg 后处理 |
| **角色与镜头连续性** | 系列级共享角色/场景/风格，一次修改全剧生效；RefMod、逐镜参数、视频续写 |
| **短剧跨集复用** | 新建分集继承上一集资产、剧情状态承接、AI 智能拆解剧本、关键帧试拍预检 |
| **作品素材复用** | 参考素材、首尾帧和 RefMod 烘焙可直接选择作品库中已完成的图片或视频，并保存为独立上传副本 |
| **本地模型管理** | 模型扫描、完整性检查、HTTPS 下载、缺失组件提示和引擎升级 |
| **精度与加速配方** | INT4 / INT8 切换；4 步 AnyFlow2、6 步 Pika、8 步 Turbo；换人锁 6 步、图片固定 INT8 且默认 6 步可调；显存与内存预算提示 |

## 支持的工作流

| 主入口 | Tela 模式 | 适合做什么 | 关键能力 |
| --- | --- | --- | --- |
| **文生视频** | T2VA | 从文字快速构思镜头、动作、环境与声音 | 单镜叙事、对白、产品广告、长视频分段 |
| **首尾帧** | FL2VA | 控制一段运动的起点和终点 | 首帧、尾帧、首尾转场、无缝循环 |
| **参考生视频** | Ref2VA | 参考人物、风格、动作、镜头或声音 | 图片 / 视频 / 音频多参考、动作迁移 |
| **视频换人** | H3 Ref2VA + RefMod | 保留表演和机位，完整替换角色身份 | Singularity INT8、参考视频、人物图或 RefMod、原声沿用 |
| **短剧创作 · 分镜** | `--shots` | 把剧情拆成多个连续镜头 | 项目角色/场景参考、逐镜提示词、时长、seed、RefMod 与衔接 |
| **短剧创作 · 续写** | `--extend` | 从上一段结尾继续动作或对白 | 39 帧连续性锚点、成片自动接管、以本段继续 |
| **图片创作** | H3-Image | 文生图、人物换装、换脸海报、图片精修 | 多参考图、默认 6 步 PDD Euler（可调）、自动图片 VAE |
| **独立超分** | RelayVSR / SeedVR2 | 放大已有图片或视频 | 不加载主模型、保留视频 FPS 与音轨 |

“配音重制”和“局部重绘”保留兼容与历史任务能力，但默认不出现在新任务主入口中。

> 图片换脸 / 换装使用整图参考重建，不是像素级 FaceFusion。需要严格局部编辑时，应使用遮罩工作流或外部修图工具。

## 界面预览

### 示例灵感库

按创作目标筛选案例，详情包含操作步骤、素材清单、推荐参数和中英文提示词。

![示例灵感库](docs/screenshots/examples.png)

### 中英双语提示词

同一案例可切换中文、English 和对照视图，方便理解结构并直接套用。

![中英双语提示词](docs/screenshots/bilingual.png)

### 提示词模板与成片水印

模板支持中英文切换；水印默认开启，可在图片和视频之间分别控制。

![提示词模板与成片水印](docs/screenshots/watermark.png)

## 快速开始

### 环境要求

- Windows 10 / 11 x86_64
- NVIDIA RTX 20 / 30 / 40 / 50 系列显卡，Tela 当前构建支持 `sm_86 / sm_89 / sm_120`
- 建议至少 8 GB 显存、16 GB 内存；8 GB 显存可用 INT4 低显存路线，速度优先时用 INT8 + AnyFlow2 4 步
- Python 3.10+
- `ffmpeg` 与 `ffprobe` 已加入 `PATH`
- Node.js `20.19+` 或 `22.12+`：仅修改前端源码时需要

### 1. 获取项目

```powershell
git clone https://github.com/xinx1999/tela-webui.git
cd tela-webui
```

### 2. 准备 Tela

从 [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest) 下载 Windows 包并解压：

| 文件 | 适用环境 |
| --- | --- |
| `tela-windows-x86_64-cu134.zip` | CUDA 13.0+ / R580+ |
| `tela-windows-x86_64-cu128.zip` | CUDA 12.8+ / R570+ |

确认存在 `bin\tela.exe`，然后运行：

```powershell
bin\tela.exe doctor
```

也可以使用官方安装脚本：

```powershell
irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
```

### 3. 下载模型

模型不随项目附带。安装 Hugging Face 下载工具：

```powershell
pip install -U huggingface_hub
```

以 INT8 视频基础栈为例，把 `$MODELS` 改成你的模型根目录：

```powershell
$MODELS = "D:\tela\models"

hf download Comfy-Org/MiniMax-H3 `
  --include "text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors" `
            "vae/minimax_h3_video_vae_int8_convrot.safetensors" `
            "vae/minimax_h3_audio_vae_fp32.safetensors" `
            "diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors" `
            "diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors" `
            "loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors" `
            "loras/pika_h3_flex_ref2va_v1_bf16.safetensors" `
            "loras/pika_h3_flex_fl2va_v1_bf16.safetensors" `
  --local-dir $MODELS
```

4 步官方配方（AnyFlow2）需要单独下载 LoRA：

```powershell
hf download sfumato-ai/AnyFlow2-H3-safetensors `
  --include "anyflow2_h3_ref2va_33b_4step_bf16.safetensors" `
            "anyflow2_h3_t2va_33b_4step_bf16.safetensors" `
  --local-dir "$MODELS\loras"
```

图片创作还需要 H3-Image 主模型和 2D VAE：

```powershell
hf download Comfy-Org/MiniMax-H3-Image `
  --include "diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors" `
  --local-dir $MODELS

hf download ostris/ostris_h3_image_vae `
  --include "ostris_h3_image_vae_fp16.safetensors" `
  --local-dir "$MODELS\vae"
```

常用仓库：

| 仓库 | 用途 |
| --- | --- |
| [Comfy-Org/MiniMax-H3](https://huggingface.co/Comfy-Org/MiniMax-H3) | 视频 DiT、文本编码器、视频 / 音频 VAE、Turbo LoRA |
| [Comfy-Org/MiniMax-H3-Image](https://huggingface.co/Comfy-Org/MiniMax-H3-Image) | H3 图片主模型 |
| [sfumato-ai/MiniMax-H3-INT4](https://huggingface.co/sfumato-ai/MiniMax-H3-INT4) | 低显存 W4A8 权重 |
| [sfumato-ai/MiniMax-H3-NVFP4](https://huggingface.co/sfumato-ai/MiniMax-H3-NVFP4) | Blackwell NVFP4 权重 |
也可以在页面里的“模型管理”中粘贴 HTTPS 直链，下载单个模型文件。

视频换人使用
`Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors` +
`pika_h3_flex_ref2va_v1_bf16.safetensors` 的 H3 Ref2VA 管线。

### 4. 启动

双击根目录的启动脚本：

```bat
启动Tela-WebUI.bat
启动Tela-WebUI.bat 8791
```

或手动启动：

```powershell
python webui\server.py --open
python webui\server.py --port 8791 --open
```

浏览器打开 `http://127.0.0.1:8790/`。首次进入后：

1. 点右上角 **模型路径**，确认 `tela.exe` 和模型根目录正确。
2. 点顶部 **环境就绪 / 未发现模型** 状态徽标打开状态弹层，查看引擎、显卡、主模型与 AI 助手状态；如需重新扫描，点弹层里的 **重新检测**，直到顶部显示引擎就绪和可用主模型。
3. 从“创作台”开始单次生成，或进入“短剧创作”管理角色、场景、分镜与续写；也可以先浏览“示例”套用完整案例。

建议把 WebUI、Tela 运行时和模型目录分开存放。模型根目录可以在页面中修改，也可以用 `TELA_MODELS` 指定。

## 使用要点

### 图片换装 / 换脸

1. 选择 **图片创作**。
2. 按顺序上传人物图和服装图或场景图。
3. 使用“人物换装”或“人物换脸海报”模板，并补充需要保留和改变的特征。
4. 图片默认 4 MP；想更快可先切 2 MP 检查脸、手和服装结构，再按显存情况提高到 6/8 MP。

### 输出像素

- 图片创作：`2 / 4 / 6 / 8 / 16 MP`，默认 `4 MP`。
- 视频工作流：`1 / 1.5 / 2 / 4 / 8 / 16 MP`，默认 `1.5 MP`。
- 切换工作流会套用对应类型的默认档位；旧配方、历史任务或短剧项目里的非标准值会自动回落到该类型的默认值。
- Tela 的 `--size` 本身接受任意 `<数值>mp`；这里限制为常用档位，避免误选过大的分辨率。

### 视频换人

1. 安装 `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors` 和 Pika Ref2VA 6 步 LoRA。普通 Ref2VA 主模型只能参考生成，不会真正换人，WebUI 会阻止误提交。
2. 准备清晰的人物照，或为同一角色烘焙 RefMod；两种身份来源至少准备一个。想要连体型和全套服装一起替换时，优先使用全身照或至少到膝盖的参考图；只有头像/半身时，模型更容易保留源视频的体型。烘焙 RefMod 时必须填写准确的 `description`（发色、发型、服装、鞋和配饰）：纯 RefMod 没有 `<Picture 1>` 这类可视锚点，模型要靠这段描述把脸、发型和服装绑定到角色，留空时往往只换衣服不换脸。
3. 上传一段带表演的参考视频。系统会自动按视频方向匹配画幅（竖屏源不会再输出横屏）、把首测像素控制在约 `0.57 MP`，并按 24 FPS 对齐帧数。
4. 选择“视频换人”或“换人并生成台词”，点一下模板即可。换人模板只有一个，声音在参数里选：沿用参考、静音或自动生成；模板会按身份来源自动生成 `<Picture 1>` 或纯 RefMod 提示词，并把脸、发型、体型与整套服装、鞋和配饰全部绑定到人物图 / RefMod。使用 RefMod 时，模板会把所选 RefMod 的 `description` 写进 `<Subject 1>` 的外观描述（人物图路径仍不写外观描述），页面也没有「目标人物外观」字段。要让体型和服装也换得准，请用全身照或至少到膝盖的参考图。
5. 提交时 WebUI 会自动挂载 Pika 6 步 LoRA，把参考视频压到 `:0.23mp`、人物图压到 `:0.92mp`，使用 `lcm` 6 步和 H3 Ref2VA 管线。

### 从作品库选择参考素材

1. 在“添加参考素材”区域点击 **从作品库选择**。
2. 从已完成的作品中多选图片或视频；已添加过的作品会标记为“已添加”。
3. 点 **添加到参考** 后会生成独立的 `uploads` 素材副本，原作品之后删除也不影响当前任务。
4. RefMod 管理器的“添加参考素材”也使用同一个作品库选择器。

### 首尾帧从作品库选择

1. 在“首尾帧”工作流的首帧或尾帧卡片上点击 **从作品库选择**。
2. 图片作品会直接作为对应帧；视频作品会按卡片位置自动抽取首帧或尾帧，再保存为 `uploads` 中的 PNG 副本。
3. 已经填好的帧可以点卡片底部的 **作品库** 直接更换，不需要先删除再重新上传。

### 短剧生产

1. 顶栏进入 **短剧创作**，新建短剧并设置统一影像风格、画幅、精度与渲染模型；系统会自动生成第一集。
2. 在 **角色** 页上传角色定妆照或用 H3-Image 生成；同一角色可填写固定外观和 RefMod。角色、场景、风格与模型按**系列**共享，在任意一集修改后，其余分集会自动同步，不必逐集重做。
3. 在 **场景** 页维护可复用场景图；分镜勾选角色和场景后会自动带上对应参考图。
4. 在 **剧本** 页粘贴完整剧本：可用 **AI 智能拆解** 按已有角色和场景拆成结构化分镜，也可手动"拆分为分镜"。同一页的 **剧情状态承接** 可记录跨集延续的伤势、服装、时间与关系进展，所有镜头和续写会自动带上。
5. 渲染前可点 **批量试拍关键帧**，先为每个分镜出一张静帧确认角色与风格一致，再生成成片，避免浪费显存时间。
6. 在 **分镜** 页逐镜填写动作、台词、时长与承接关系；需要从已有片段继续时进入 **续写** 页，完成后可“以本段继续”逐段延长同一场戏。
7. 新建下一集时默认勾选 **继承上一集资产**，角色、场景、风格与模型配置会带入新集，分镜从空开始；若要完全重新开始可取消勾选。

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

顶栏“AI 模型”用于连接 OpenAI 兼容的 Chat Completions 接口：

- **接口地址**：例如 `http://127.0.0.1:3425/v1`，也支持完整 `/v1/chat/completions`；WebUI 会自动推导 `/models` 地址。
- **API Key**：仅保存在本机 `webui/data/settings.json`；无鉴权接口可留空。
- **模型名称**：可点“读取可用模型”从接口列表中选择，也可切换到“自定义模型 ID”手动填写。
- **连接检查**：点“测试连接”可验证地址、密钥、模型和响应延迟。

提示词框标题旁会显示“AI 优化”：

- **优化当前提示词**：保留原意、参考语法与 `||` 分段，补全动作、镜头、光线和声音。
- **一句话生成**：从简短描述生成可提交的完整提示词；默认生成单镜基础三段式，明确要求分段时按 ` || ` 输出多个完整分段。
- **语言选择**：可指定中文或 English；模型返回错误语种时会自动纠正一次。
- **镜头分段**：默认生成一个连续镜头；明确要求“两镜 / 3 段”时，会按请求校验 ` || ` 分段数量。
- **输出校验**：会检查 H3 字段结构（缺失、重复、顺序、空字段）、7000 字符上限、标准保留词、时间轴与镜头编号、`||` 前后空格及语言；不通过时会带上具体原因自动重试一次，连续两次失败才报错。
- **清空**：正向和负向提示词可分别一键清空。
- 结果会先进入预览，可修改后再替换当前提示词。

### 成片水印

创作向导第 3 步提供水印设置：

- 默认开启，默认文字为 `xin`。
- 图片和视频可以分别选择是否添加。
- 灰色半透明字体，位于右下角。
- 由 ffmpeg 在生成完成后叠加，不写入提示词。
- 缺少 ffmpeg 或字体时，任务仍会保留原片并在实时日志中提示。

## 模型与显存策略

- **速度与画质**：INT8 DiT 比 INT4（W4A8）更快（实测约快 20%）；INT4 的价值是省显存，不是提速。追求又快又好优先 INT8。
- **步数与配方**：4 步用官方 AnyFlow2 preset（INT8 + `fold`，`euler` / `shift 12/3`）；6 步用 Pika H3 Flex（Ref2VA 默认，也是官方视频换人配方，`lcm`）；8 步用 LightX2V Turbo（FL2VA 文生视频）。**视频换人锁定 6 步 Pika**——Tela 官方没有 4/8 步的 `<Video 1>` 换人配方。
- **图片创作固定 INT8**：H3-Image 默认用 checkpoint 内置的 6 步 PDD Euler 调度；可在采样参数里手动改步数，非 6 步会覆盖内置 PDD 调度。官方配方为 `--lora none`，因此图片模式不显示 INT4、也不挂载 LoRA。
- **LoRA 与精度匹配**：INT8/BF16 主模型用 `:fold`，INT4/NVFP4 用 `:branch`；WebUI 自动处理，切换精度会重新匹配主模型、文本编码器和量化参数，不要混用。
- 8 GB 显存建议从 `736×1280`、`124` 帧、INT8 + 4 步开始；显存不足时再切 INT4。
- 所有任务串行执行，避免多个 Tela 进程同时争抢显存。
- 模型扫描会检查 safetensors 文件头，并提示缺少的文本编码器、VAE 或主模型。

## 项目结构

```text
tela-webui/
├─ README.md
├─ 启动Tela-WebUI.bat
├─ docs/screenshots/
└─ webui/
   ├─ server.py                # HTTP 服务、任务队列与媒体后处理
   ├─ model_files.py           # 模型扫描与完整性检查
   ├─ model_downloads.py       # HTTPS 模型下载
   ├─ engine_upgrade.py        # Tela 版本检查与升级
   ├─ frontend/                # React + Vite 源码
   ├─ static/                  # 构建产物，由后端托管
   └─ data/                    # uploads / outputs / jobs / settings
```

Tela 模型与 RefMod 默认放在 `tela/models/`（可在设置里改）：

```text
tela/models/
├─ diffusion_models/          # DiT 主模型
├─ text_encoders/             # Qwen3-VL 编码器
├─ vae/                       # 视频 / 音频 / 图片 VAE
├─ loras/                     # Pika / AnyFlow2 / Turbo 等加速 LoRA
└─ refmods/                   # 烘焙的角色 RefMod（含 .thumb.png 缩略图）
```

后端只使用 Python 标准库，不需要数据库。任务记录写入 `webui/data/jobs.json`，输出位于 `webui/data/outputs/`，每个任务还会保存 `.meta.json` 参数快照。

WebUI 直接调用 `tela render`，不依赖 `tela serve`，因此失败时可以看到完整 CLI 输出；代价是每个任务由 Tela 重新加载模型，不会长期保留热权重。

## 开发

修改 `webui/frontend/src/` 后重新构建：

```powershell
cd webui\frontend
npm install
npm run build
```

构建产物写入 `webui/static/`。开发时可运行 `npm run dev`，并把 API 代理到 `127.0.0.1:8790`。

## 安全与隐私

- 默认只监听 `127.0.0.1`，只有显式传入 `--host` 才会监听其他网卡。
- 只调用本地 `tela.exe`，命令参数以数组传递，不经过 shell 拼接用户输入。
- 静态资源、上传素材和媒体输出都有目录边界检查，文件名会被清洗。
- 模型下载只接受 HTTPS 直链和已知模型文件类型。
- safetensors 会校验文件头，其他模型格式至少检查非空，并原子落盘。
- 页面不加载外部字体、脚本或 CDN 资源。
- 只有点击“测试连接”“读取可用模型”或“AI 优化”时，WebUI 才会访问配置的 AI 接口。

## 常见问题

**页面显示“未发现模型”**

检查模型根目录是否包含 `diffusion_models`、`text_encoders`、`vae`、`loras` 等子目录，然后点“刷新检测”。

**引擎异常或显卡不可用**

先运行 `bin\tela.exe doctor`，确认显卡架构和 CUDA 驱动版本与 Tela 包匹配。

**8 GB 显存生成失败**

先用 INT8 + 4 步（AnyFlow2）、`736×1280`、`124` 帧测试；仍然不足时切 INT4 低显存路线，或降低分辨率、拆分镜头。INT8 通常能在 8 GB 上靠流式加载跑起来，不必一上来就用 INT4。

**任务为什么排队**

所有生成任务串行执行，避免多个 Tela 进程争抢显存。可在“最近任务”中查看、停止或重试。

**中文路径或中文提示词**

WebUI 会把中文提示词写入 UTF-8 临时文件并通过 `@file` 传给 Tela。仍建议模型目录和输出目录尽量使用简单的英文路径。

## 相关链接

- [Tela 引擎](https://github.com/sfumato-ai/tela)
- [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest)
- [Tela CLI 文档](https://github.com/sfumato-ai/tela/blob/main/docs/cli.md)
- [本项目 GitHub 仓库](https://github.com/xinx1999/tela-webui)
- [MiniMax-H3 模型](https://huggingface.co/Comfy-Org/MiniMax-H3)
- [MiniMax-H3-Image 模型](https://huggingface.co/Comfy-Org/MiniMax-H3-Image)
- [AnyFlow2 4 步 LoRA](https://huggingface.co/sfumato-ai/AnyFlow2-H3-safetensors)

> Tela 引擎和模型权重遵循各自的发布许可；本仓库当前未单独声明开源许可证。
