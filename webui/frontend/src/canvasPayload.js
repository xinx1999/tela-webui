// 画布节点的任务载荷构建：复用创作台同一套模型预设选择，输出可直接提交 /api/jobs 的载荷。
import { alignedResolution, alignFramesUp } from "./api.js";
import {
  loraModifierForPrecision,
  quantForPrecision,
  resolveInt4BranchPreset,
  resolveQuickPreset,
} from "./ModelPanel.jsx";

export const CANVAS_UPSCALE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".bmp",
  ".mp4", ".mov", ".webm", ".mkv",
]);
export const CANVAS_STEP_OPTIONS = [
  { value: "", label: "自动" },
  { value: "4", label: "4 步 · 极速" },
  { value: "6", label: "6 步 · 均衡" },
  { value: "8", label: "8 步 · 画质" },
];

function cleanRefs(refs) {
  return (Array.isArray(refs) ? refs : [])
    .filter((ref) => ref && String(ref.path || "").trim())
    .slice(0, 8);
}

function normalizeSteps(value) {
  const numeric = Number(value);
  return [4, 6, 8].includes(numeric) ? String(numeric) : "";
}

function checkpointName(models, checkpointPath) {
  return (models?.checkpoints || []).find((item) => item.path === checkpointPath)?.name
    || checkpointPath;
}

function precisionForCheckpoint(name, fallback) {
  const value = String(name || "");
  if (/int4|w4a8|nvfp4/i.test(value)) return "int4";
  if (/int8/i.test(value)) return "int8";
  return fallback;
}

function pickTextEncoder(models, precision) {
  const pattern = precision === "int4" ? /qwen3vl.*int4/i : /qwen3vl.*int8/i;
  return (models?.text_encoders || []).find((item) => pattern.test(item.name || "")) || null;
}

/**
 * 图片预设：默认走 H3-Image 自动预设；手选 checkpoint 时按模型文件名推断精度并换对应文本编码器，
 * steps 可选 4/6/8（空字符串表示沿用默认）。
 */
export function resolveCanvasImagePreset(models, { checkpoint = "", steps = "" } = {}) {
  const stepValue = normalizeSteps(steps) || "6";
  const base = resolveQuickPreset("image", Number(stepValue), models || {}, "int4");
  const override = String(checkpoint || "").trim();
  const checkpointPath = override
    || base.base?.path
    || (models?.checkpoints || []).find((item) => /image/i.test(item.name))?.path
    || "";
  if (!checkpointPath) {
    throw new Error("没有找到可用的 H3-Image 主模型，请先在模型路径中配置。");
  }
  if (!override) {
    return {
      ...base,
      base: base.base || { path: checkpointPath },
      steps: Number(stepValue),
    };
  }
  const name = checkpointName(models, checkpointPath);
  const precision = precisionForCheckpoint(name, base.precision || "int8");
  return {
    ...base,
    base: { ...(base.base || {}), path: checkpointPath, name },
    precision,
    textEncoder: pickTextEncoder(models, precision) || base.textEncoder,
    quant: quantForPrecision(precision),
    steps: Number(stepValue),
  };
}

/**
 * 视频预设：自动模式优先 INT4 branch 4 步（有配套 LoRA 时），否则 6 步预设；
 * 指定 steps 时按 4/6/8 步预设选择；手选 checkpoint 时不再自动挂 preset/LoRA，避免配方错配。
 */
export function resolveCanvasVideoPreset(models, mode = "t2va", { checkpoint = "", steps = "" } = {}) {
  const videoMode = mode === "fl2va" || mode === "ref2va" ? mode : "t2va";
  const requestedSteps = normalizeSteps(steps);
  const override = String(checkpoint || "").trim();
  let preset;
  if (!requestedSteps) {
    const branch = resolveInt4BranchPreset(videoMode, models || {});
    if (!override && branch.base && branch.lora) preset = branch;
    else preset = resolveQuickPreset(videoMode, 6, models || {}, "int4");
  } else if (requestedSteps === "4" && !override) {
    const branch = resolveInt4BranchPreset(videoMode, models || {});
    preset = branch.base && branch.lora
      ? branch
      : resolveQuickPreset(videoMode, 4, models || {}, "int4");
  } else {
    preset = resolveQuickPreset(videoMode, Number(requestedSteps), models || {}, "int4");
  }
  const checkpointPath = override || preset.base?.path || "";
  if (!checkpointPath) {
    throw new Error("没有找到可用的视频主模型，请先在模型路径中配置。");
  }
  if (!override) {
    return { ...preset, steps: Number(requestedSteps || preset.steps || 6) };
  }
  const name = checkpointName(models, checkpointPath);
  const precision = precisionForCheckpoint(name, preset.precision || "int4");
  return {
    ...preset,
    base: { ...(preset.base || {}), path: checkpointPath, name },
    precision,
    textEncoder: pickTextEncoder(models, precision) || preset.textEncoder,
    quant: quantForPrecision(precision),
    lora: null,
    preset: "",
    steps: Number(requestedSteps || preset.steps || 6),
  };
}

export function buildCanvasImagePayload({
  models,
  prompt,
  refs = [],
  aspect = "1:1",
  megapixels = "4",
  checkpoint = "",
  steps = "",
}) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("请先填写图片提示词。");
  const preset = resolveCanvasImagePreset(models, { checkpoint, steps });
  const { width, height } = alignedResolution(aspect, megapixels);
  return {
    mode: "image",
    precision: preset.precision,
    prompt: text,
    negative_prompt: "",
    checkpoint: preset.base.path,
    preset: "",
    text_encoder: preset.textEncoder?.path || "",
    image_vae: "",
    width,
    height,
    frames: 1,
    sampler: preset.recipe?.sampler || "euler",
    steps: Math.round(Number(preset.steps) || 6),
    cfg: Number(preset.recipe?.cfg) || 1,
    seed: -1,
    spark: true,
    audio: "none",
    refs: cleanRefs(refs),
    loras: [],
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
    watermark_enabled: false,
  };
}

export function buildCanvasVideoPayload({
  models,
  prompt,
  firstFrame = "",
  lastFrame = "",
  aspect = "16:9",
  megapixels = "1",
  seconds = 5,
  checkpoint = "",
  steps = "",
}) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("请先填写视频提示词。");
  const firstPath = String(firstFrame || "").trim();
  const lastPath = String(lastFrame || "").trim();
  // 引擎首尾帧规则：1 张图只作首帧；2 张图才同时发 first_frame 与 last_frame。
  const mode = firstPath || lastPath ? "fl2va" : "t2va";
  const safeFirst = firstPath || lastPath;
  const safeLast = firstPath && lastPath ? lastPath : "";
  const preset = resolveCanvasVideoPreset(models, mode, { checkpoint, steps });
  const { width, height } = alignedResolution(aspect, megapixels);
  const frames = alignFramesUp(Math.round(Math.max(1, Number(seconds) || 5) * 24));
  return {
    mode,
    precision: preset.precision,
    prompt: text,
    negative_prompt: "",
    checkpoint: preset.base.path,
    preset: preset.preset || "",
    text_encoder: preset.textEncoder?.path || "",
    image_vae: "",
    width,
    height,
    frames,
    sampler: preset.recipe?.sampler || "euler",
    steps: Math.round(Number(preset.steps) || 4),
    cfg: Number(preset.recipe?.cfg) || 1,
    seed: -1,
    spark: true,
    audio: "generate",
    refs: [],
    first_frame: safeFirst,
    last_frame: safeLast,
    loras: preset.lora
      ? [{
          path: preset.lora.path,
          strength: 1,
          modifier: loraModifierForPrecision(preset.precision),
        }]
      : [],
    knots: preset.recipe?.knots || "",
    shift: preset.recipe?.shift || "",
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
    storyboard: [],
    extend_clip: "",
    extend_frames: "",
    extend_at: null,
    extend_no_audio: false,
    extend_soft: false,
    watermark_enabled: true,
    watermark_text: "xin",
    watermark_image: true,
    watermark_video: true,
  };
}

/** 与作品库「快速超分」同一套参数：RelayVSR ×2。 */
export function buildCanvasUpscalePayload({ source, sourceName = "", sourceUrl = "" }) {
  const path = String(source || "").trim();
  if (!path) throw new Error("缺少可超分的源文件，请先采用这张作品/素材。");
  return {
    kind: "upscale",
    source: path,
    source_name: String(sourceName || "").trim(),
    source_url: String(sourceUrl || "").trim(),
    upscaler: "relayvsr",
    scale: "2",
    upscaler_quant: "auto",
    upscaler_seed: "123",
    upscaler_detail: "1",
    upscaler_interval: "15",
    watermark_enabled: true,
    watermark_text: "xin",
    watermark_image: true,
    watermark_video: true,
    chunk_enabled: true,
    chunk_seconds: "30",
    chunk_threshold: "45",
  };
}

export function canUpscaleAsset(asset) {
  if (!asset || !asset.url) return false;
  const extension = String(asset.name || "").match(/\.[a-z0-9]+$/i)?.[0]?.toLowerCase() || "";
  if (extension) return CANVAS_UPSCALE_EXTENSIONS.has(extension);
  return asset.media === "image" || asset.media === "video";
}
