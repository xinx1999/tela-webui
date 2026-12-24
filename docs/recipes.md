# 模型配方速查

[← 返回 README](../README.md) · [参数说明](parameters.md)

> 本章列出 WebUI 各工作流实际传给 Tela 的**模型搭配、LoRA、步数与采样参数**，与前端 `webui/frontend/src/shared/modelPresets.js` 的配方常量和 Tela 官方配方表一一对应。文件名可对照 [README「下载模型权重」章节](../README.md#3-下载模型权重)。
>
> 一张表 = 一个配方。选某个步数预设时，WebUI 会自动配齐主模型、文本编码器、LoRA 与量化参数，无需手动填写。

> **INT8 视频主模型统一规则**：创作台、短剧、画布在 INT8 视频模式（文生视频 T2VA / 首尾帧 FL2VA / 参考视频 Ref2VA）下，统一优先使用 `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors`（第三方权重，来源见 [README 3.5](../README.md#35-视频换人可选)）。只有模型目录中没有该权重时，才回退到下表各模式的官方 INT8 主模型。图片创作（H3-Image / Ideogram）与 INT4 模式不受此规则影响。

## 视频配方（文生视频 T2VA / 首尾帧 FL2VA）

下表的 INT8 主模型为**未安装 Singularity 权重时的回退搭配**；装上 Singularity 后，INT8 视频模式统一使用该权重，LoRA / 步数 / 调度仍按所选配方不变。

| 配方 | 主模型（INT8 回退） | 主模型（INT4） | 文本编码器 | LoRA | 步数 | sampler | shift | knots | quant | LoRA 修饰符 |
| --- | --- | --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| **4 步 AnyFlow2**<br>官方推荐 | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | ❌ 不支持（自动切 INT8） | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | `anyflow2_h3_t2va_33b_4step_bf16.safetensors` | 4 | `euler` | `12/3` | — | `dit=int8` | `:fold` |
| **6 步 Pika**<br>⚠️ 实验性 | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | `minimax-h3-fl2va-int4.safetensors` | `qwen3vl_32b_minimax_h3_{int8_convrot,int4}.safetensors` | `pika_h3_flex_fl2va_v1_bf16.safetensors` | 6 | `lcm` | 默认 `12/3` | `1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0` | `dit=int8` 或 `dit=w4a8` | `:fold`（INT8）/ `:branch`（INT4） |
| **8 步 LightX2V**<br>默认 / 官方推荐 | `minimax_h3_fl2va_pruned_int8_convrot.safetensors` | `minimax-h3-fl2va-int4.safetensors` | `qwen3vl_32b_minimax_h3_{int8_convrot,int4}.safetensors` | `minimax_h3_fl2v_turbo_8step_v1.0_{768p_}comfyui_bf16.safetensors` | 8 | `euler` | `6/3` | — | 同上 | 同上 |

> **8 步 LightX2V 的默认说明**：文生视频 / 首尾帧默认走这条官方 FL2VA 稳态配方——`euler` + 8 步 + `shift 6/3` + LightX2V 8 步 LoRA，**不传 knots**（残留手动 Sigmas 会吞掉 `shift 6/3` 并错配步数）。INT4 下 LoRA 自动用 `:branch`，INT8 下用 `:fold`。
>
> **6 步 Pika 的实验性说明**：这组 `lcm` + knots 调度来自 Tela 官方 `default.txt`，是 **Ref2VA 换人**配方。Tela 官方只给 Ref2VA 背书 6 步 Pika，没有文生视频 / 首尾帧的 6 步官方配方。WebUI 借用它跑 T2VA / FL2VA，参数合法、引擎不会拒绝，但效果无官方保证，界面会标注「实验性」。追求稳定请用默认的 8 步 LightX2V 或 4 步 AnyFlow2。

## 参考视频 Ref2VA / 视频换人配方

| 配方 | 主模型 | 文本编码器 | LoRA | 步数 | sampler | shift | knots | 音频 | 说明 |
| --- | --- | --- | --- | ---: | --- | --- | --- | --- | --- |
| **4 步 AnyFlow2 Ref2VA** | `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors`（preset 默认） | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | preset 内置 `anyflow2_h3_ref2va_33b_4step_bf16.safetensors:1.0:fold` | 4 | `euler` | `12/3` | — | 按需要 | `--preset anyflow2-ref2va` |
| **6 步 Pika / 视频换人** | `Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors` | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | `pika_h3_flex_ref2va_v1_bf16.safetensors:1.0:fold` | 6 | `lcm` | `12/3` | `1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0` | 默认 `forced`（沿用原声） | **官方唯一换人配方**，锁定 6 步；参考视频压 `:0.23mp`、人物图压 `:0.92mp` |

> 普通 Ref2VA 主模型只能做参考生成，不会真正换人。视频换人必须用 Singularity 主模型 + Pika Ref2VA LoRA，WebUI 会阻止误提交。

## 图片创作配方

| 配方 | 主模型 | 文本编码器 | VAE | LoRA | 步数 | sampler | shift / knots | 说明 |
| --- | --- | --- | --- | --- | ---: | --- | --- | --- |
| **H3-Image PDD 默认** | `minimax_h3_image_pruned_int8_convrot.safetensors` | `qwen3vl_32b_minimax_h3_int8_convrot.safetensors` | `ostris_h3_image_vae_fp16.safetensors` | `--lora none` | 6 | `euler` | 由 checkpoint 内置 PDD 调度，不传 `--steps`/`--sampler`/`--shift` | 固定 INT8，无 INT4；手动改步数会覆盖内置 PDD |
| **Ideogram 4.6** | `ideogram_4.6_int8_convrot.safetensors` | `qwen3vl_8b_int8_convrot.safetensors` | `flux2-vae.safetensors`（`--vae`） | `--lora none` | 12 | `euler` | CFG 1.0，无负向提示词；`--snapback on/off` | 单图编辑省略 `--size` 保背景；多参考自动 `--snapback off` |

## 独立超分配方

| 配方 | 模型 | 传参 | 说明 |
| --- | --- | --- | --- |
| **RelayVSR** | `relayvsr` / `relayvsr-x2` / `relayvsr-x4` | `-i <源> --upscaler relayvsr` | 单步 Wan2.2-5B DiT，×2 / ×4 |
| **SeedVR2** | `seedvr2` / `seedvr2-7b` | `-i <源> --upscaler seedvr2` | 3B / 7B，默认 ×2 |

> 独立超分**不加载主模型、不传 `--checkpoint` / `--prompt`**，保留源文件 FPS 与音轨。

长视频与两阶段超分补充：

- RelayVSR 默认对超过 **45 秒** 的视频自动按 **30 秒** 无损分块（`ffmpeg -c copy`），逐段超分后用 concat demuxer 无损拼接，并沿用原视频音轨；可在超分面板调整或关闭。
- 创作台「高级选项 → 两阶段超分」可让生成任务完成后自动执行第二阶段超分；阶段 1 先写入 `*_stage1`，成功后清理，阶段 2 失败则保留为 `*_stage1_saved`，可在输出面板直接查看。
- 超分修饰符**按模型族自动过滤**：RelayVSR 只允许 `x` / `quant` / `seed` / `vae` / `detail` / `interval`，SeedVR2 才支持 `color-fix` / `batch` / `overlap` / `tile` / `tile-overlap` / `noise`。不支持的字段不会写进命令，避免出现「RelayVSR 不支持超分修饰符：color-fix」这类报错。超分种子留空表示自动（不再传 `-1`），独立超分填非负整数即可。
- 输出面板与作品库提供「对比视图」：并排 / 幕帘 / 洋葱皮三种模式，支持滚轮 1–8x 缩放、拖动平移、双击重置，视频在幕帘与洋葱皮模式下同步播放。

## CLI 参数与取值规则

| 参数 | 含义 | 本项目的取值规则 |
| --- | --- | --- |
| `--checkpoint` | DiT 主模型 | 按工作流和精度自动匹配，见上表 |
| `--text-encoder` | Qwen3-VL 文本编码器 | INT8 用 `qwen3vl_32b_..._int8_convrot`，INT4 用 `..._int4` |
| `--lora <文件>:<强度>:<修饰符>` | 加速 LoRA | 路径 + `1.0` + 修饰符；INT8 用 `:fold`，INT4/NVFP4 用 `:branch` |
| `--quant dit=` | 精度切换 | INT8：`dit=int8`；INT4：`dit=w4a8`；`text=` 走引擎 `auto`（对齐 H3-Studio，引擎按文本编码器文件自动判断），默认不显式发 |
| `--steps` | 去噪步数 | 4 / 6 / 8；与 `--knots` 互斥，填了 knots 就不传 steps |
| `--sampler` | 采样器 | `euler`（4/8 步）、`lcm`（6 步） |
| `--shift <视频/音频>` | 时间步偏移 | `12/3`、`6/3` 两段格式，不接受单值 |
| `--knots <csv>` | 显式 sigma 阶梯 | 与 Tela 官方配方一致的逗号分隔数值 |
| `--audio` | 音频模式 | `forced`（沿用参考）/ `generate`（生成）/ `none`（静音）；换人默认 `forced` |

> `--steps` 和 `--knots` 不能同时传（Tela 规定后者覆盖前者）；WebUI 在填了 knots 时会自动省略 `--steps`，实际步数由 knots 长度决定。
