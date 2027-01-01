# Tela WebUI

[中文 README（完整说明）](README.md) · **English**

<p align="center">
  <img alt="Windows 10/11" src="https://img.shields.io/badge/platform-Windows%2010%2F11-0078D4?logo=windows&logoColor=white">
  <img alt="Python 3.10+" src="https://img.shields.io/badge/Python-3.10%2B-3776AB?logo=python&logoColor=white">
  <img alt="React 19" src="https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=111">
  <img alt="Tela CLI" src="https://img.shields.io/badge/engine-Tela%20CLI-3FE0B4">
  <img alt="MiniMax H3" src="https://img.shields.io/badge/model-MiniMax%20H3-7B61FF">
  <img alt="Local first" src="https://img.shields.io/badge/local--first-yes-2EA043">
  <img alt="MIT License" src="https://img.shields.io/badge/license-MIT-blue">
</p>

Tela WebUI is a local-first web workbench built around the [Tela](https://github.com/sfumato-ai/tela) CLI. It wraps `tela render` into a five-step Studio wizard (plus Drama and Infinite Canvas workspaces) covering text-to-video, first/last-frame video, reference-to-video, video character replacement, image generation, and standalone AI upscaling — with live sampling previews, an asset Library, bilingual prompt templates, an AI prompt assistant, output watermarks, character RefMods, and built-in model management.

> This is a **local desktop workbench**, not a cloud service. The server listens on `127.0.0.1` by default; uploads, job records, and outputs stay on your machine. Prompts are sent to an external endpoint **only** when you explicitly use the AI prompt assistant.
>
> **This repository provides the Web UI only — it does not bundle the Tela engine or any model weights.** You must download the engine and weights yourself and accept their respective licenses (see [Licenses](#licenses)).

## UI Language (中文 / English)

Use the **`中` / `EN`** buttons on the right side of the top bar to switch the interface language.

- **Default is Simplified Chinese (`zh-CN`)**, even if your browser language is English. English is enabled only when you explicitly click `EN`.
- Your choice is saved in browser `localStorage` under the key **`tela.ui.language`** (`"zh-CN"` or `"en"`) and restored on the next visit. The page `<html lang>` attribute updates to match.
- **Coverage in English mode:**
  - Top bar, language switch, hardware dock (memory / VRAM), environment status badge, **active-job capsule** (title / progress / ETA), "Free VRAM" button, and the grouped settings menu (Environment & Engine / Models / AI & Prompts / Storage);
  - Studio five-step **left-rail wizard** (workflow & model selection, prompt & reference assets, output specs, review & preflight) with sticky footer and step gating, **Advanced Options** cards including the "Expert debug parameters" switch, HUD sampling preview canvas, stage preview / recent tasks / live log panels, and standalone upscale options;
  - Settings dialog (Models & Paths, VRAM & Memory, Notifications & Automation, Output Watermark, Serve), Model Management dialog, Engine Upgrade dialog, AI configuration with model scanning, and prompt skills dialog;
  - Library page (filters, cards, detail actions) and the "pick from Library" asset picker;
  - Shared dropdowns (`Select`), `ComboField` popups, pagination, confirmation dialogs, and loading indicators;
  - Pre-render checks (**precheck conflicts + one-click fix button labels** and `memory_guard` red/yellow/green memory summaries). Translation happens purely on the frontend, so deduplication still matches the original Chinese messages.
- **What intentionally stays unchanged:**
  - **Prompt template language is independent of UI language.** Prompt templates have their own 中文 / English switch on the template card; switching the UI to English does not rewrite prompt templates, LLM prompt instructions, or H3 field constraints.
  - Your own prompt text, file paths and filenames, model names, `[CMD]` command lines, and engine logs / sampling HUD are never translated.
  - **Canvas**, **Drama**, and the Example Gallery are partially localized; remaining strings fall back to Chinese rather than breaking the UI.

## Supported Workflows

| Studio entry | Tela mode | What it is for | Key capabilities |
| --- | --- | --- | --- |
| **Text-to-Video** | T2VA | Shots, motion, ambience, and sound from text | Single-shot narrative, dialogue, product ads, long-video chunks |
| **First/Last Frame** | FL2VA | Control the start and end of a motion | First frame, last frame, transitions, seamless loops |
| **Reference-to-Video** | Ref2VA | Reference character, style, motion, camera, or voice | Image / video / audio references, motion transfer |
| **Character Replacement** | H3 Ref2VA + RefMod | Keep performance & camera, replace character identity | Singularity INT8, reference video, character images or RefMod, original audio |
| **Image Studio** | H3-Image / Ideogram 4.6 | Text-to-image, outfit/face swap posters, refinement, layout & zero-mask edit | Multi-reference, H3-Image 6-step PDD or Ideogram 4.6 12-step CFG-free Euler, Snapback |
| **Standalone Upscale** | RelayVSR / SeedVR2 | Upscale existing images or videos | No main DiT checkpoint loaded, preserves video FPS and audio track |

Drama creation (series/episodes/shots, `--shots` batch queueing, same-scene/cast tail-frame chaining, keyframe-first rendering, rerun-impact preflight, AI storyboard preview with per-shot editing and automatic missing-asset creation, batch shot operations for duration/cast/scene/keyframe-first/chaining, and an interactive per-episode timeline view with editable shot durations, keyframe/clip thumbnails and jump-to-storyboard, plus per-shot review status (approve/needs-fix) with a review progress overview, review-based filtering and a one-click rerun of only the shots that need fixing) and Infinite Canvas are available in the app and documented in the [Chinese README](README.md).

## UI at a glance

The Studio uses a **left-rail five-step wizard + content pane + sticky action bar**: you can jump back freely, while moving forward is gated by missing required fields; precheck status and blocking reasons stay visible in the footer. The right column holds the **STAGE** preview (including a canvas rendering of Tela's ANSI 24-bit half-block sampling HUD, ETA, and step progress) and **RECENT** tasks. The top bar provides the 中 / EN switch, hardware and environment status pills, a live job capsule, one-click VRAM release, and a grouped settings menu. Views are addressable via `#/create`, `#/drama`, `#/canvas`, `#/library`, and `#/examples` hash routes, so refreshing or using browser Back keeps your workspace.

![Tela WebUI Studio](docs/screenshots/creator.png)

The **Example Gallery** ships 30 ready-to-apply cases with 16:9 cover art, goal filters and keyword search; cards list aspect ratio, duration, VRAM needs and estimated time, and each detail view includes steps, asset checklist, recommended parameters and bilingual prompts.

![Example Gallery](docs/screenshots/examples.png)

## Requirements

- **OS:** Windows 10 / 11 x86_64 (official Tela builds and the auto-updater target Windows; Linux can reuse an existing `tela` binary and models via `./启动Tela-WebUI.sh` or `python3 webui/server.py --open`).
- **GPU:** NVIDIA RTX 20 / 30 / 40 / 50 series; current Tela builds support `sm_86 / sm_89 / sm_120`. 8 GB VRAM minimum recommended (use INT4 / W4A8 for low VRAM, INT8 + AnyFlow2 4-step for speed), 16 GB+ system RAM recommended.
- **Python:** 3.10+ (backend uses only the Python standard library — no `pip install` needed for the WebUI itself; optional `Pillow` / `imageio-ffmpeg` / `keyring` extras unlock thumbnails, video covers and keyring secret storage — see `docs/installation.md`).
- **Media tools:** `ffmpeg` and `ffprobe` available on `PATH` (or alongside `tela`).
- **Node.js:** `20.19+` or `22.12+` — **only needed if you modify frontend source**; prebuilt assets in `webui/static/` are served directly.

## Quick Start

### 1. Clone this repository

```powershell
git clone https://github.com/xinx1999/tela-webui.git
cd tela-webui
```

### 2. Install the Tela engine (`tela.exe`)

The engine is the inference program, **not** the model weights.

- **Option A — in-app Engine Upgrade (recommended):** launch the WebUI (step 4), open **Settings → Upgrade Engine** in the top bar. It downloads the right Windows package (`cu134` for CUDA 13.0+ drivers, otherwise `cu128`) from [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest), verifies `SHA256SUMS.txt`, and extracts it **without touching your models**.
- **Option B — official install script:**
  ```powershell
  irm https://raw.githubusercontent.com/sfumato-ai/tela/main/install.ps1 | iex
  ```
- **Option C — manual:** download the Windows zip from [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest), verify SHA-256, extract it, and point **Models & Paths** to `tela.exe`.

### 3. Download model weights

Weights are `.safetensors` files (typically 10–27 GB per main model). Keep plenty of disk space and read each model's license. Most MiniMax-H3 repositories use the MiniMax-H3 Community License (`other`); AnyFlow2 LoRA is Apache-2.0; Ideogram 4.6 requires accepting its Hugging Face terms.

- **Option A — in-app official recipe download (`tela pull`, recommended, requires Tela v0.5.26+):**
  Open **Settings → Model Management** in the top bar. Pick a recipe (e.g. `ref2va`, `t2va`, `image`) and a GPU tier (`auto` chooses quantization by GPU architecture), then click the recipe download button. `tela pull` reads Tela's official `presets/recipes.json`, verifies per-file SHA-256, and places files into the right subdirectories. The dialog shows three tabs (components to download, local files already present, models required by Studio).
  - Only INT8 / INT4 (w4a8) / NVFP4 tiers (~20 GB and under) are offered; 40 GB BF16 tiers are hidden and rejected.
  - You can also paste an HTTPS direct link in Model Management to download an individual `.safetensors` / `.pth` / `.pt` / `.gguf` file.

- **Option B — manual `hf download`:**
  Default model root is `~/.tela/models` (override with `TELA_MODELS` env var or **Models & Paths** in the UI). Install and log in to the Hugging Face CLI first:

  ```powershell
  pip install -U huggingface_hub
  hf auth login   # or: hf login
  $MODELS = "$HOME\.tela\models"

  # Starter INT8 video stack (DiT + 32B text encoder + VAEs + 8-step / 6-step LoRAs)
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

  Keep this directory layout under the model root so WebUI's scanner finds each file:

  ```text
  <models>/
  ├─ diffusion_models/   # DiT main checkpoints
  ├─ text_encoders/      # Qwen3-VL encoders (use 32B for H3 video, 8B only for Ideogram 4.6)
  ├─ vae/                # video / audio / image VAEs
  ├─ loras/              # Turbo 8-step, Pika 6-step, AnyFlow2 4-step LoRAs
  ├─ model_patches/      # patches such as ControlNet
  └─ refmods/            # baked character RefMods
  ```

  Low-VRAM INT4 (W4A8) checkpoints live in the `dit/` subfolder of `sfumato-ai/MiniMax-H3-INT4` — move them into `diffusion_models/`. **INT4 / NVFP4 checkpoints cannot use `:fold` LoRA modifiers** (Tela rejects them); stick to 8-step or 6-step presets or switch back to INT8.

  When `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors` is present in the model directory, **all INT8 video modes (T2VA / FL2VA / Ref2VA) in Creator, Drama and Canvas prefer it as the DiT checkpoint**; otherwise WebUI falls back to the official per-mode INT8 checkpoints above. Image creation and INT4 presets are unchanged. For optional workflows (H3-Image, Ideogram 4.6, AnyFlow2 4-step, Singularity character-swap weights), see the [Chinese README model section](README.md#3-下载模型权重) and [recipe cheat sheet](docs/recipes.md).

### 4. Launch WebUI

Double-click the root launcher, or start from a terminal:

```bat
start-webui.bat
start-webui.bat 8791
```

(`start-webui.bat` is an ASCII-only alias of `启动Tela-WebUI.bat`; either name works.)

```powershell
python webui\server.py --open
python webui\server.py --port 8791 --open
```

Open **`http://127.0.0.1:8790/`** in your browser (default port is `8790`).

First-run checklist:
1. Click **Settings → Settings** (top right), open the **Models & Paths** tab, and confirm the path to `tela.exe` and your model root directory are correct.
2. Click the **environment status badge** (Ready / No models found) in the top bar to inspect engine, GPU, checkpoint, and AI-assistant status; click re-detect after changing paths. The adjacent hardware dock shows live memory and VRAM usage.
3. Click **`EN`** in the top bar if you want the English UI.
4. Start a task from **Studio** (Text-to-Video / First-Last Frame / Reference-to-Video / Character Replacement / Image Studio / Standalone Upscale). The wizard runs preflight checks before submission and offers one-click fixes for parameter conflicts.

## Outputs, Library, and Memory Guard

- Generated files are stored by origin under `webui/data/output/` by default: `studio/`, `drama/`, and `canvas/`. The output root is configurable via **Output Directory** (`output_dir`) in Settings → Models & Paths; the subfolders above are relative to that root. Uploads go to `webui/data/uploads/`, and job history is recorded in `webui/data/jobs.json` with `.log` and `.meta.json` files per job.
- Jobs run on a **single-worker FIFO queue** so multiple Tela processes do not compete for VRAM. Studio calls `tela render` directly (not `tela serve`) so you see full CLI logs on failure.
- **Library deletion** cleans up associated task outputs, logs, parameter snapshots, adopted assets, and canvas node references. **Clean asset cache** removes only unreferenced `asset-*` uploads/copies after a confirmation breakdown.
- **Drama deletion** also removes the jobs and media files owned only by the deleted episode or series (shot clips, keyframes, final film, extension uploads, character/scene reference images). Shared assets still referenced by other episodes or the series, and works picked from Studio/Canvas, are kept; deleting the last episode also removes the now-empty series and its shared assets. Deletion is refused while related jobs are queued or running.
- **Commit-memory guard:** preflight shows red/yellow/green summaries based on Windows commit headroom vs. the VAE decode requirement. On 16 GB RAM machines, setting a Windows page file of 45–65 GB on an SSD (or explicit RAM budget around `6gb` for small renders) avoids decode-time OOM failures.
- **Low-memory realtime cleanup:** during sampling, a tiered daemon polls memory every 0.5–2 s and only trims when headroom drops toward the safety line; when launched elevated, it can use kernel-level working-set / standby-cache trimming and trim other processes' working sets (falling back gracefully without elevation). An optional `ram_clean_kill_list` whitelist targets specific background executables only when cleanup runs.
- **Final video latent + continuous decode (optional, Tela 0.6.0+):** enable *Keep final video latent (continuous decode)* in Settings → Notifications & Automation. Eligible single-pass video renders export a `tela_av_latent_v1` sidecar (`.latent.safetensors`, typically ~100–200 KB) and decode it to MP4 in a separate `tela decode` stage. The sidecar can be downloaded from the result panel or passed to **Continuous decode export** with multiple job IDs / paths; multi-segment chaining requires genuine overlap between segments (independent shots do not chain).

## Privacy & Security

- Binds to `127.0.0.1` by default; listening on other interfaces requires an explicit `--host` flag (and an API key is forced for `tela serve` bound to non-loopback addresses). The WebUI's `--host` mode uses plain HTTP and is intended only for trusted LANs. With `TELA_WEBUI_TOKEN`, the first visit exchanges `?token=...` for an HttpOnly session cookie required for writes; without a token, remote clients can still read jobs, logs, projects, and previews. Do not expose it directly to the public internet; use a VPN or SSH tunnel for remote access.
- API keys are encrypted with DPAPI on Windows or the system keyring on other platforms before being written to `webui/data/settings.json` (falling back to plaintext only when neither is available).
- Invokes local `tela.exe` with argument arrays — user input is never interpolated into a shell command string.
- Static files, uploads, and media outputs have directory-boundary checks and sanitized filenames.
- Model downloads only accept HTTPS URLs and known model file extensions.
- Prompts are sent to your configured AI endpoint only when you actively use the AI prompt assistant (optimize, generate from brief, canvas/drama shot assistant, or script splitting) or click "Test Connection" / "Load Models" / "Scan Models". `/api/ai/scan` and local LLM VRAM unloading connect directly to loopback addresses so system proxies do not interfere.
- "Import from GitHub" in the prompt skills panel is the only feature that contacts `github.com` / `raw.githubusercontent.com` (HTTPS only, 8s timeout, 200 KB limit).

## Licenses

Three layers apply independently — please review each before use:

1. **Tela engine — BUSL-1.1** (ScrapeGraphAI Inc. / Sfumato AI). Business Source License 1.1 is **not** an OSI open-source license; read its commercial-use terms and Additional Use Grant on the [Tela repository](https://github.com/sfumato-ai/tela) before commercial deployment.
2. **Model weights — their own licenses.** Tela's BUSL license does not grant rights to third-party weights. MiniMax-H3 / MiniMax-H3-Image / INT4 / NVFP4 weights carry the MiniMax-H3 community license; Ideogram 4.6 has its own gated terms; AnyFlow2 LoRA is Apache-2.0.
3. **This repository (`tela-webui`) — MIT License.** See [LICENSE](LICENSE).

## Development

The backend uses Python's standard library only. Frontend source lives in `webui/frontend/src/` and builds into `webui/static/` (which is committed so end users do not need Node.js):

```powershell
cd webui\frontend
npm install
npm run lint      # ESLint (--max-warnings 0) + CSS token check
npm test          # i18n dictionary coverage + node --test unit tests + vitest UI/i18n tests
npm run check:gzip # verify committed .gz files decompress to the current static assets
npm run check:budget # enforce gzip size budgets for first-screen app.js / index.css / vendor-react
npm run check:recipes # verify generated frontend model recipes match webui/shared/model_recipes.json
npm run build     # outputs to webui/static/ and generates .gz precompressed assets
```

Model recipes (default steps, quant mapping, LoRA modifier, checkpoint/LoRA match patterns, per-recipe shift/knots) live in one canonical file, `webui/shared/model_recipes.json`. The backend reads it through `webui/base/model_recipes.py`; the frontend copy is generated into `src/shared/modelRecipesData.js` by `node scripts/sync-model-recipes.mjs`. Edit the JSON, regenerate, then run `npm test` and the backend tests.

Backend tests (run from repository root; make sure `ffmpeg` is on `PATH`):

```powershell
python -X utf8 -m unittest discover -s tests -p "test_*.py"
```

### i18n architecture (frontend)

- Zero runtime dependencies: `src/i18n/i18nCore.js` + `src/i18n/i18n.jsx` provide `I18nProvider`, `useI18n()`, and `t(source, vars)`. Chinese source text is the lookup key; `zh-CN` returns the source (with `{var}` interpolation), and `en` resolves `EN_MESSAGES` → dynamic message rules → dynamic label rules → source fallback.
- Static translations live in `src/i18n/locales/en.js` (~2,200 keys, including backend precheck, `ApiError`, and partial Canvas/Drama/Example strings). Parameterized messages and button labels are matched in `src/i18n/locales/messageEn.js`.
- When adding new UI strings, wrap them with `t("中文原文")` and add the English entry to `src/i18n/locales/en.js` (or a dynamic rule in `messageEn.js`). Never wrap LLM prompt templates or user content.

`src/` keeps only `main.jsx` and `App.jsx` at the root and groups modules by domain: `shared/`, `ui/`, `i18n/`, `creator/`, `storyboard/`, `library/`, `drama/`, `canvas/`, `models/`, `settings/`, `layout/`, `examples/`, and `styles/`. Use relative imports to the concrete file (no re-export shim barrels).

`npm test` starts with `scripts/check-i18n.mjs`, which fails if any Chinese literal `t("...")` in `src/` lacks an English translation or if the remaining unwrapped-CJK baseline grows. ESLint also enforces `react-hooks/rules-of-hooks` on all source files.

## Links

- [Chinese README (full reference)](README.md)
- Model recipes cheat sheet: [docs/recipes.md](docs/recipes.md) (Chinese)
- Parameter reference: [docs/parameters.md](docs/parameters.md) (Chinese)
- [Tela engine](https://github.com/sfumato-ai/tela) · [Tela Releases](https://github.com/sfumato-ai/tela/releases/latest)
