# Tela WebUI

基于 [Tela](https://github.com/sfumato-ai/tela) 渲染引擎的本地网页工作台，用于文本/参考生视频、H3 生图与局部编辑。界面为暗色三栏创作台：左侧管理模型与 LoRA，中间配置提示词与全部生成参数，右侧展示成片、实时日志与历史记录。

- **后端**：纯 Python 标准库（`webui/server.py`），无第三方依赖、无数据库。
- **前端**：React 19 + Vite，源码在 `webui/frontend/`，构建产物输出到 `webui/static/`，由后端直接托管。
- **安全**：仅监听 `127.0.0.1`，只调用本地 `tela.exe`，命令以参数数组构建，不经 shell 拼接。

## 功能概览

覆盖 Tela `render` 命令的完整参数，按能力分三档：

**P0 · 引擎能力与显存安全**
- 多显卡选择（`--device`，自动探测 `doctor --device N` 汇总可用卡）
- 显存 / 内存策略（`--vram-budget`、`--ram-budget`、`--spill-dir`）
- 自定义分辨率（W×H，32 像素对齐）
- LoRA 修饰符（`fold / branch / ref`）
- 关键帧与高级采样（`--pins`、`--keyframe-until`、`--knots`、`--shift`）
- 管线级超分（`--upscaler`，自动扫描超分模型目录）
- 局部编辑（`--canvas`、`--mask`、`--denoise`、`--diff-diffusion`、`--facefix`、`--controlnet`、`--control`）
- H3-Image 细节（自动 `--image-vae auto`、`--audio none`）

**P1 · 创作与模型控制**
- 引导与扩散（`--guidance`、`--slg`、`--spectral`）
- 权重调节（`--dial`、`--refmod`、`--quant`）
- 参考编码（`--ref-tokens`、`--ref-mask`、`--ref-vlm-drop`、`--ref-cache`）
- 输出编码（`--crf`、`--pix-fmt`、`--metadata`、`--name`）
- 模型接入（`--plato-key`、`--dwd-adapter`、`--remake`）

**P2 · 性能与高级调优**
- 窗口化注意力（`--window-frames`、`--window-overlap`、`--window-rope`、`--window-blend`）
- 性能开关（`--cuda-graph`、`--swiglu-quant`、`--spark-reblock-reuse`、`--gpu-limit`、`--qkv-chunk`、`--preload-codecs`、`--refiner-residency`）
- 其他（`--dub`）

所有参数在前端“CLI 命令预览”中实时展示，后端提交时再次校验，前后端命令构建严格一致。

## 快速开始

### 1. 环境要求

- Python 3.10+
- 本目录附带或自行配置的 Tela（`bin/tela.exe`）
- Node.js 18+（仅修改前端时需要）

### 2. 启动

双击根目录的 `启动Tela-WebUI.bat`，或手动运行：

```powershell
python webui\server.py --open
```

浏览器会打开 `http://127.0.0.1:8790/`。端口被占用时：

```powershell
python webui\server.py --port 8791 --open
```

服务默认只监听本机回环地址，按 `Ctrl+C` 停止。

### 3. 配置模型

打开页面后点击右上角“模型路径”，填写模型根目录并保存。默认根目录为 `C:\Users\Admin\.tela\models`，也可用环境变量 `TELA_MODELS` 指定。WebUI 会调用 `tela doctor --json` 读取显卡与模型状态，并扫描：

```text
<模型根目录>/
├─ diffusion_models/   DiT 主模型（兼容 checkpoints/、unet/）
├─ loras/              LoRA
├─ text_encoders/      文本编码器
├─ vae/                VAE
└─ upscale_models/     超分模型
```

交付目录不含模型权重，首次打开显示“待配置模型”。将 `.safetensors` 放入对应目录后，点击“刷新检测”即可。

## 四种工作模式

- **T2VA**：纯文本生成视频与音频。
- **FL2VA**：首帧、尾帧与文本驱动，至少提供首帧或尾帧之一。
- **Ref2VA**：参考图、视频或音频驱动，至少添加一个参考素材。
- **H3-Image**：输出单张 PNG，可附带图片参考。

参考区支持拖拽或点击上传，单素材最大 2 GB，最多 16 个。上传内容保存在 `webui/data/uploads/`，不上传外部服务。

## 前端开发与构建

修改前端源码后需重新构建才会生效：

```powershell
cd webui\frontend
npm install        # 首次
npm run build      # 产物输出到 webui/static/
```

开发模式可用 `npm run dev` 启动 Vite 开发服务器（API 请求需代理到后端 `http://127.0.0.1:8790`，或直接构建后通过后端访问）。未重新构建时，`webui/static/` 中的既有产物依然可用，`python webui/server.py` 无需 Node.js 也能直接运行。

## 参数与队列

- 输出分辨率按 32 像素对齐；视频帧数自动向上对齐到 `17k + 5`。
- `SEED = -1` 表示每次随机，也可点按钮生成固定种子。
- LoRA 支持搜索、多选、逐项强度与修饰符。
- 引擎预设可带入采样器、步数、CFG、Spark、主模型与可用 LoRA。
- 所有任务进入串行队列，避免多进程并发争抢显存；每个任务有独立日志与输出文件。

任务记录保存在 `webui/data/jobs.json`；服务异常关闭后，未完成任务标记为“中断”，成品与失败记录仍保留。

## 测试

```powershell
python -m unittest discover -s tests -v
```

覆盖 CLI 参数构建（含 P0/P1/P2 各档 flag）、帧数与 32 像素对齐、模型目录扫描、参数校验，以及用假 Tela 进程完成一次串行任务并写入日志与输出文件。

## 目录结构

```text
webui/
├─ server.py             本地 HTTP 服务、模型扫描与任务队列
├─ frontend/             React + Vite 前端工程
│  ├─ src/               组件、API、命令预览
│  └─ vite.config.js
├─ static/               构建产物（由后端托管）
│  ├─ index.html
│  ├─ app.js
│  └─ index.css
├─ data/                 运行时上传与输出（不入库）
└─ README.md
tests/
└─ test_webui.py
```

## 安全边界

- 服务只调用本地 `tela.exe`，命令以参数数组启动，不通过 shell 拼接用户输入。
- 静态资源与媒体文件均做目录边界检查，上传文件名会被清洗。
- 默认仅监听 `127.0.0.1`，只有显式传入 `--host` 才监听其他网卡。
- 页面不加载外部字体、脚本或 CDN 资源。

## 与 `tela serve` 的区别

官方 `tela serve` 提供 OpenAI 兼容 HTTP API，但没有内置完整网页工作台。本 WebUI 直接调用 `tela render`，因此无需先启动或手动管理 `tela serve`，任务失败时能看到完整 CLI 输出；代价是每个任务由 Tela 自行加载模型，连续任务不会像 `tela serve` 那样保留热权重。

## License

见 [LICENSE](LICENSE)。
