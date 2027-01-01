# 安装

安装分三步：**先装本项目 → 再装 Tela 引擎 → 最后下载模型权重**。引擎和模型是两样东西，不可混为一谈：Tela 引擎是推理程序（`tela.exe`），模型权重是生成内容用的 `.safetensors` 文件。

### 环境要求

- Windows 10 / 11 x86_64
- NVIDIA RTX 20 / 30 / 40 / 50 系列显卡，Tela 当前构建支持 `sm_86 / sm_89 / sm_120`
- 建议至少 8 GB 显存、16 GB 内存；8 GB 显存可用 INT4 低显存路线，速度优先时用 INT8 + AnyFlow2 4 步
- Python 3.10+
- `ffmpeg` 与 `ffprobe` 已加入 `PATH`
- Node.js `20.19+` 或 `22.12+`：仅修改前端源码时需要

WebUI 后端只依赖 Python 标准库，直接启动即可。以下可选依赖按需安装，不装也能运行，只是对应增强会降级：

```powershell
pip install Pillow          # 图片缩略图、角色参考图压缩与校验
pip install imageio-ffmpeg  # 视频封面抽帧（系统 ffmpeg 不可用时的兜底）
pip install keyring         # 非 Windows 平台用系统密钥环保存 AI API Key（Windows 默认走 DPAPI）
```

> 不装 `Pillow` / `imageio-ffmpeg` 时，作品库缩略图与视频封面会退回占位图；不装 `keyring` 时非 Windows 平台的 AI API Key 退回本地明文保存（设置页会提示）。可选依赖声明在根目录 `pyproject.toml` 的 `[project.optional-dependencies]`。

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

此外，只要模型目录中存在该权重，**创作台、短剧、画布的 INT8 视频模式（T2VA / FL2VA / Ref2VA）都会统一优先选用它**；未安装时仍按各模式回退到官方 INT8 主模型（见 [模型配方速查](recipes.md)）。图片创作固定使用 H3-Image / Ideogram，INT4 模式仍按原配方匹配。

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
