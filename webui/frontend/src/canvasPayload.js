// 画布节点的任务载荷构建：复用创作台同一套模型预设选择，输出可直接提交 /api/jobs 的载荷。
import { alignedResolution, alignFramesUp } from "./api.js";
import { CANVAS_ASPECTS } from "./canvasModel.js";
import {
  findIdeogramModel,
  isIdeogramModel,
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
export const CANVAS_DEFAULT_STEPS = "6";
export const CANVAS_MEGAPIXELS = {
  image: ["2", "4", "8", "16"],
  video: ["1", "1.5", "2", "4", "8", "16"],
};
export const CANVAS_DEFAULT_MEGAPIXELS = { image: "4", video: "1" };
export const CANVAS_VIDEO_SECONDS = [3, 5, 8, 10];
const CANVAS_STEP_MIN = 1;
const CANVAS_STEP_MAX = 50;
const IDEOGRAM_RECIPE = { label: "Ideogram 12步", sampler: "euler", cfg: 1, shift: "", knots: "" };
const IDEOGRAM_STEPS = 12;

export function normalizeCanvasMegapixels(type, value) {
  const mode = type === "video" ? "video" : "image";
  const options = CANVAS_MEGAPIXELS[mode];
  const text = String(value ?? "").trim();
  const numeric = Number(text);
  const matched = options.find((option) => (
    option === text || (text !== "" && Number.isFinite(numeric) && Number(option) === numeric)
  ));
  return matched || CANVAS_DEFAULT_MEGAPIXELS[mode];
}

function cleanRefs(refs) {
  return (Array.isArray(refs) ? refs : [])
    .filter((ref) => ref && String(ref.path || "").trim())
    .slice(0, 8);
}

export function normalizeSteps(value) {
  const text = String(value ?? "").trim();
  if (!text) return "";
  const numeric = Number(text);
  if (!Number.isInteger(numeric) || numeric < CANVAS_STEP_MIN || numeric > CANVAS_STEP_MAX) return "";
  return String(numeric);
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

// ---------- 模型按生成模式过滤 ----------
/**
 * 判断一个 checkpoint 属于图片还是视频模型：
 * - Ideogram 与 h3-image 归为 image；
 * - fl2va / t2va / ref2va / h3-video 归为 video；
 * - 无法从文件名判断的返回 ""（两边都保留，避免误隐藏用户自定义模型）。
 */
export function checkpointModeFor(item) {
  const name = String(item?.name || item?.path || "");
  if (!name) return "";
  if (isIdeogramModel(item)) return "image";
  if (/h3[-_]image|minimax_h3_image/i.test(name)) return "image";
  if (/fl2v|t2v|ref2v|h3[-_]?video|ref2va|fl2va|t2va/i.test(name)) return "video";
  if (/h3|minimax/i.test(name)) return "video";
  return "";
}

export function filterCheckpointsForMode(checkpoints, mode) {
  const wanted = mode === "image" ? "image" : "video";
  return (checkpoints || []).filter((item) => {
    const kind = checkpointModeFor(item);
    return !kind || kind === wanted;
  });
}

export function isCheckpointAllowedForMode(checkpoint, models, mode) {
  const path = String(checkpoint || "").trim();
  if (!path) return true;
  const item = (models?.checkpoints || []).find((entry) => entry.path === path);
  if (!item) return false;
  const kind = checkpointModeFor(item);
  return !kind || kind === (mode === "image" ? "image" : "video");
}

/**
 * 校验并返回「上次使用的生成参数」：模型必须仍存在且适用于该模式，
 * 步数 / 画幅 / 时长不在合法集合时回退为默认值。
 */
export function resolveRememberedOptions(type, stored, models) {
  const source = stored && typeof stored === "object" ? stored[type] : null;
  const raw = source && typeof source === "object" ? source : {};
  const mode = type === "video" ? "video" : "image";
  const checkpoint = isCheckpointAllowedForMode(raw.checkpoint, models, mode)
    ? String(raw.checkpoint || "")
    : "";
  const steps = normalizeSteps(raw.steps) || CANVAS_DEFAULT_STEPS;
  const defaultAspect = mode === "image" ? "1:1" : "16:9";
  const aspect = CANVAS_ASPECTS.includes(raw.aspect) ? raw.aspect : defaultAspect;
  const megapixels = normalizeCanvasMegapixels(type, raw.megapixels);
  const secondsValue = Number(raw.seconds);
  const seconds = CANVAS_VIDEO_SECONDS.includes(secondsValue) ? secondsValue : 5;
  return { checkpoint, steps, aspect, megapixels, seconds };
}

function buildIdeogramPreset(models, checkpointPath, explicitSteps) {
  const name = checkpointName(models, checkpointPath);
  const encoder = (models?.text_encoders || []).find((item) => /qwen3vl.*8b/i.test(item.name || ""))
    || pickTextEncoder(models, "int8");
  return {
    kind: "ideogram",
    base: { path: checkpointPath, name },
    precision: "int8",
    recipe: IDEOGRAM_RECIPE,
    textEncoder: encoder,
    quant: "",
    preset: "",
    steps: Number(explicitSteps) || IDEOGRAM_STEPS,
  };
}

/**
 * 图片预设：默认走 H3-Image 自动预设（没有 H3-Image 但有 Ideogram 时回退 Ideogram 12 步）；
 * 手选 checkpoint 时按模型角色与文件名推断精度，视频模型会被拒绝；steps 可选 4/6/8。
 */
export function resolveCanvasImagePreset(models, { checkpoint = "", steps = "" } = {}) {
  const explicitSteps = normalizeSteps(steps);
  const stepValue = explicitSteps || "6";
  const base = resolveQuickPreset("image", Number(stepValue), models || {}, "int4");
  const override = String(checkpoint || "").trim();
  if (override) {
    const item = (models?.checkpoints || []).find((entry) => entry.path === override);
    if (!item) throw new Error("所选图片模型已不在模型列表中，请重新选择或改回自动。");
    const kind = checkpointModeFor(item);
    if (kind && kind !== "image") throw new Error("所选模型仅支持视频生成，不能用于图片。");
    if (isIdeogramModel(item)) return buildIdeogramPreset(models, override, explicitSteps);
    const name = item.name || override;
    const precision = precisionForCheckpoint(name, base.precision || "int8");
    return {
      ...base,
      base: { ...(base.base || {}), path: override, name },
      precision,
      textEncoder: pickTextEncoder(models, precision) || base.textEncoder,
      quant: quantForPrecision(precision),
      steps: Number(stepValue),
    };
  }
  const h3Path = base.base?.path
    || (models?.checkpoints || []).find((item) => /image/i.test(item.name || ""))?.path
    || "";
  if (h3Path) {
    return {
      ...base,
      base: base.base || { path: h3Path },
      steps: Number(stepValue),
    };
  }
  const ideogram = findIdeogramModel(models);
  if (ideogram?.path) return buildIdeogramPreset(models, ideogram.path, explicitSteps);
  throw new Error("没有找到可用的图片主模型，请先在模型路径中配置。");
}

/**
 * 视频预设：自动模式优先 INT4 branch 4 步（有配套 LoRA 时），否则 6 步预设；
 * 指定 steps 时按 4/6/8 步预设选择；手选 checkpoint 时不再自动挂 preset/LoRA，避免配方错配，
 * 且图片模型（Ideogram / h3-image）会被拒绝。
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
  if (override) {
    const item = (models?.checkpoints || []).find((entry) => entry.path === override);
    if (!item) throw new Error("所选视频模型已不在模型列表中，请重新选择或改回自动。");
    const kind = checkpointModeFor(item);
    if (kind && kind !== "video") throw new Error("所选模型仅支持图片生成，不能用于视频。");
    const name = item.name || override;
    const precision = precisionForCheckpoint(name, preset.precision || "int4");
    return {
      ...preset,
      base: { ...(preset.base || {}), path: override, name },
      precision,
      textEncoder: pickTextEncoder(models, precision) || preset.textEncoder,
      quant: quantForPrecision(precision),
      lora: null,
      preset: "",
      steps: Number(requestedSteps || preset.steps || 6),
    };
  }
  const checkpointPath = preset.base?.path || "";
  if (!checkpointPath) {
    throw new Error("没有找到可用的视频主模型，请先在模型路径中配置。");
  }
  return { ...preset, steps: Number(requestedSteps || preset.steps || 6) };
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
    origin: "canvas",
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
    origin: "canvas",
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
    origin: "canvas",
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
