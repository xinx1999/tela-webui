// 画布节点的任务载荷构建：复用创作台同一套模型预设选择，输出可直接提交 /api/jobs 的载荷。
import { alignedResolution, alignFramesUp } from "../shared/api.js";
import { CANVAS_ASPECTS } from "./canvasModel.js";
import {
  IDEOGRAM_RECIPE,
  IDEOGRAM_STEPS,
  declaredPrecision,
  declaredRole,
  findIdeogramModel,
  isIdeogramModel,
  isUniversalInt8VideoModel,
  loraModifierForPrecision,
  quantForPrecision,
  resolveInt4BranchPreset,
  resolveQuickPreset,
} from "../shared/modelPresets.js";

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
export const CANVAS_VIDEO_MODES = [
  { value: "", label: "自动 · 按连线" },
  { value: "t2va", label: "文生视频" },
  { value: "fl2va", label: "首尾帧" },
  { value: "ref2va", label: "多图参考" },
];
export const CANVAS_VIDEO_REF_LIMIT = 8;
const CANVAS_STEP_MIN = 1;
const CANVAS_STEP_MAX = 50;

export function canvasJobDisplayTitle(projectTitle, nodeTitle, { groupTitle = "", nodeType = "" } = {}) {
  const project = String(projectTitle || "").replace(/\s+/g, " ").trim();
  const node = String(nodeTitle || "").replace(/\s+/g, " ").trim();
  const group = String(groupTitle || "").replace(/\s+/g, " ").trim();
  const shot = /^0*(\d+)\s*[｜|]\s*(.+?)\s*$/.exec(group);
  if (shot) {
    const role = nodeType === "video"
      ? "视频"
      : (/尾帧/.test(node) ? "尾帧" : (/首帧|关键帧/.test(node) ? "关键帧" : "图片"));
    return [`第 ${Number(shot[1])} 镜「${shot[2]}」`, role, project]
      .filter(Boolean)
      .join(" · ");
  }
  return [node || group, project]
    .map((value) => String(value || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" · ");
}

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

function precisionForCheckpoint(item, fallback) {
  const declared = declaredPrecision(item);
  if (declared) return declared;
  const value = String(typeof item === "string" ? item : (item?.name || item?.path || ""));
  if (/int4|w4a8|nvfp4/i.test(value)) return "int4";
  if (/int8/i.test(value)) return "int8";
  return fallback;
}

function pickTextEncoder(models, precision) {
  const pattern = precision === "int4" ? /qwen3vl.*int4/i : /qwen3vl.*int8/i;
  return (models?.text_encoders || []).find((item) => pattern.test(item.name || "")) || null;
}

/** Ref2VA 主模型：用于多图参考（含换人权重），与 fl2va/t2va 通用视频模型区分。 */
export function isRef2vaSwapModel(item) {
  const name = String(item?.name || item?.path || "");
  const role = declaredRole(item);
  if (role === "image" || role === "ideogram") return false;
  if (isUniversalInt8VideoModel(item)) return true;
  if (role) return role === "ref2va" || role === "hybrid";
  return /ref2va/i.test(name) && !/fl2va|t2va/i.test(name);
}

/**
 * 根据「生成模式」和上游图片数推导实际引擎模式：
 * - 显式选择优先（ref2va / t2va / fl2va）；
 * - 自动模式沿用旧规则：有上游图片则 fl2va（首帧/首尾帧），否则 t2va。
 */
export function resolveCanvasVideoMode(genMode, imageCount = 0) {
  if (genMode === "ref2va" || genMode === "t2va" || genMode === "fl2va") return genMode;
  return Number(imageCount) >= 1 ? "fl2va" : "t2va";
}

const SINGULARITY_LABEL_NOISE = new Set([
  "minimax",
  "h3",
  "singularity",
  "ref2va",
  "pruned",
  "int8",
  "int4",
  "fp8",
  "bf16",
  "convrot",
  "x",
]);

/** Singularity 系列可能有多个 Ref2VA 变体，用版本号/代号区分，避免下拉出现同名选项。 */
function singularityCheckpointLabel(raw) {
  const qualifiers = [];
  for (const token of raw.split(/[_\-\s]+/).filter(Boolean)) {
    const low = token.toLowerCase();
    if (!low || SINGULARITY_LABEL_NOISE.has(low)) continue;
    if (low.startsWith("singularity")) {
      const tail = token.slice("singularity".length);
      if (tail) qualifiers.push(tail);
      continue;
    }
    qualifiers.push(token);
  }
  return ["Singularity", ...qualifiers, "Ref2VA"].join(" ");
}

/** 把 checkpoint 文件名转成可读的语义短名，去掉常见噪声后缀。 */
export function checkpointLabel(item, t = (value) => value) {
  const raw = String(item?.name || item?.path || "").replace(/\.(safetensors|pth|pt|gguf)$/i, "");
  if (!raw) return t("未命名模型");
  if (/ideogram/i.test(raw)) return "Ideogram 4.6";
  if (/anyflow2.*4step/i.test(raw)) return t("AnyFlow2 4 步");
  if (/turbo_8step/i.test(raw)) return t("LightX2V 8 步");
  if (/pika_h3_flex_ref2va/i.test(raw)) return "Pika Flex Ref2VA";
  if (/singularity.*ref2va/i.test(raw)) return singularityCheckpointLabel(raw);
  if (/h3[-_]?image|minimax_h3_image/i.test(raw)) return "H3-Image";
  if (/ref2va/i.test(raw)) return t("H3 Ref2VA");
  if (/fl2va|fl2v/i.test(raw)) return "H3 FL2VA";
  if (/t2va|t2v/i.test(raw)) return "H3 T2VA";
  return raw.length > 28 ? `${raw.slice(0, 27)}…` : raw;
}

/** 把 models.py 返回的字节大小格式化成 GB 标签；无大小信息时返回空串。 */
export function checkpointSizeLabel(item) {
  const size = Number(item?.size || 0);
  if (!Number.isFinite(size) || size <= 0) return "";
  const gb = size / (1024 ** 3);
  return gb >= 10 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

/**
 * 画布模型下拉的语义化分组：按精度分 INT4 / INT8 / 其他，
 * 每项带语义简称、精度与大小，完整路径放在 title 里。
 */
export function canvasCheckpointGroups(checkpoints, mode, videoMode = "", t = (value) => value) {
  const groups = [
    { label: t("INT4 低显存"), precision: "int4", items: [] },
    { label: t("INT8 高画质"), precision: "int8", items: [] },
    { label: t("其他模型"), precision: "", items: [] },
  ];
  const fallback = groups[2];
  const modeLabel = mode === "image" ? t("图片模型") : t("视频模型");
  for (const item of filterCheckpointsForMode(checkpoints, mode, videoMode)) {
    const precision = precisionForCheckpoint(item, "");
    const sizeLabel = checkpointSizeLabel(item);
    const group = groups.find((entry) => entry.precision === precision) || fallback;
    const text = [
      checkpointLabel(item, t),
      precision ? precision.toUpperCase() : "",
      sizeLabel,
    ].filter(Boolean).join(" · ");
    group.items.push({
      value: item.path || "",
      text,
      title: [item.path || item.name, modeLabel, sizeLabel].filter(Boolean).join("\n"),
    });
  }
  return groups.filter((group) => group.items.length > 0);
}

/** 生成面板的生效配置摘要：直接反映实际提交载荷的关键参数。 */
export function canvasPresetSummary(models, preset, t = (value) => value) {
  const basePath = preset.base?.path || "";
  const checkpoint = (models?.checkpoints || []).find((item) => item.path === basePath);
  const sizeLabel = checkpointSizeLabel(checkpoint);
  const main = [
    checkpointLabel(checkpoint || { name: preset.base?.name, path: basePath }, t),
    preset.precision ? preset.precision.toUpperCase() : "",
    sizeLabel,
  ].filter(Boolean).join(" · ");
  const lora = preset.lora
    ? `${checkpointLabel(preset.lora, t)} (${loraModifierForPrecision(preset.precision)})`
    : t("无加速 LoRA");
  const quant = String(preset.quant || "").trim();
  const sampler = preset.recipe?.sampler || "euler";
  const shift = preset.recipe?.shift ? ` · shift ${preset.recipe.shift}` : "";
  const detail = [
    `LoRA ${lora}`,
    ...(quant ? [quant] : []),
    t("{sampler} · {steps} 步{shift}", { sampler, steps: preset.steps, shift }),
  ].join(" · ");
  const encoder = preset.textEncoder?.path
    ? t("文本编码器 {name}", { name: checkpointLabel(preset.textEncoder, t) })
    : "";
  return { main, detail, encoder, manualNote: preset.manualNote ? t(preset.manualNote) : "" };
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
  const role = declaredRole(item);
  if (role === "image" || role === "ideogram" || isIdeogramModel(item)) return "image";
  if (role === "ref2va" || role === "fl2va" || role === "t2va" || role === "hybrid") return "video";
  if (/h3[-_]image|minimax_h3_image/i.test(name)) return "image";
  if (/fl2v|t2v|ref2v|h3[-_]?video|ref2va|fl2va|t2va/i.test(name)) return "video";
  if (/h3|minimax/i.test(name)) return "video";
  return "";
}

/**
 * videoMode="ref2va" 时只保留 Ref2VA 主模型（以及无法从文件名判断角色的自定义模型），
 * 其它视频模式（t2va/fl2va/auto）按画布产品规则排除 Ref2VA 换人模型（比旧版粗分更严）。
 */
export function filterCheckpointsForMode(checkpoints, mode, videoMode = "") {
  const wanted = mode === "image" ? "image" : "video";
  const isRef2vaMode = mode !== "image" && videoMode === "ref2va";
  return (checkpoints || []).filter((item) => {
    const kind = checkpointModeFor(item);
    if (kind && kind !== wanted) return false;
    if (wanted === "video") {
      if (isUniversalInt8VideoModel(item)) return true;
      if (isRef2vaMode) return isRef2vaSwapModel(item) || !kind;
      return !isRef2vaSwapModel(item);
    }
    return true;
  });
}

export function isCheckpointAllowedForMode(checkpoint, models, mode, videoMode = "") {
  const path = String(checkpoint || "").trim();
  if (!path) return true;
  const item = (models?.checkpoints || []).find((entry) => entry.path === path);
  if (!item) return false;
  const kind = checkpointModeFor(item);
  if (kind && kind !== (mode === "image" ? "image" : "video")) return false;
  if (mode !== "image") {
    if (isUniversalInt8VideoModel(item)) return true;
    const isRef2vaMode = videoMode === "ref2va";
    return isRef2vaMode ? (isRef2vaSwapModel(item) || !kind) : !isRef2vaSwapModel(item);
  }
  return true;
}

/**
 * 校验并返回「上次使用的生成参数」：模型必须仍存在且适用于该模式，
 * 步数 / 画幅 / 时长不在合法集合时回退为默认值。
 */
export function resolveRememberedOptions(type, stored, models) {
  const source = stored && typeof stored === "object" ? stored[type] : null;
  const raw = source && typeof source === "object" ? source : {};
  const mode = type === "video" ? "video" : "image";
  const genMode = CANVAS_VIDEO_MODES.some((item) => item.value === raw.gen_mode)
    ? raw.gen_mode
    : "";
  const checkpoint = isCheckpointAllowedForMode(
    raw.checkpoint,
    models,
    mode,
    mode === "video" ? genMode : ""
  )
    ? String(raw.checkpoint || "")
    : "";
  const steps = normalizeSteps(raw.steps) || CANVAS_DEFAULT_STEPS;
  const defaultAspect = mode === "image" ? "1:1" : "16:9";
  const aspect = CANVAS_ASPECTS.includes(raw.aspect) ? raw.aspect : defaultAspect;
  const megapixels = normalizeCanvasMegapixels(type, raw.megapixels);
  const secondsValue = Number(raw.seconds);
  const seconds = CANVAS_VIDEO_SECONDS.includes(secondsValue) ? secondsValue : 5;
  return { checkpoint, steps, aspect, megapixels, seconds, gen_mode: genMode };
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
    const precision = precisionForCheckpoint(item, base.precision || "int8");
    return {
      ...base,
      base: { ...(base.base || {}), path: override, name },
      precision,
      textEncoder: pickTextEncoder(models, precision) || base.textEncoder,
      quant: quantForPrecision(precision),
      steps: Number(stepValue),
      manualNote: "手选图片模型时按文件名推断精度与调度，不套用自动预设的完整配方。",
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
 * 视频预设：LoRA 与调度配方始终跟步数走（4 / 6 / 8，自动默认 INT4 branch 4 步或 6 步）；
 * 手选 checkpoint 时只替换主模型、精度、文本编码器与量化，仍保留步数对应的 LoRA。
 * 图片模型（Ideogram / h3-image）会被拒绝。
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
    if (videoMode !== "ref2va" && isRef2vaSwapModel(item) && !isUniversalInt8VideoModel(item)) {
      throw new Error("该模型用于「多图参考」模式，请在生成模式中切换到多图参考。");
    }
    if (videoMode === "ref2va" && kind && !isRef2vaSwapModel(item)) {
      throw new Error("「多图参考」模式需要 Ref2VA 主模型，请换选模型或改回自动。");
    }
    const name = item.name || override;
    const precision = precisionForCheckpoint(item, preset.precision || "int4");
    return {
      ...preset,
      base: { ...(preset.base || {}), path: override, name },
      precision,
      textEncoder: pickTextEncoder(models, precision) || preset.textEncoder,
      quant: quantForPrecision(precision),
      // 预量化 INT4 主模型不能挂含 fold LoRA 的内置 preset，改为显式 :branch LoRA；
      // 调度参数已由 recipe 承担，因此预设名留空即可。
      preset: precision === "int4" ? "" : (preset.preset || ""),
      steps: Number(requestedSteps || preset.steps || 6),
    };
  }
  const checkpointPath = preset.base?.path || "";
  if (!checkpointPath) {
    // INT4 主模型不可用时回退到 INT8 预设（统一优先 Singularity Ref2VA int8）。
    const int8Preset = resolveQuickPreset(
      videoMode,
      Number(requestedSteps || preset.steps || 6),
      models || {},
      "int8"
    );
    if (int8Preset.base?.path) {
      return { ...int8Preset, steps: Number(requestedSteps || int8Preset.steps || 6) };
    }
    throw new Error("没有找到可用的视频主模型，请先在模型路径中配置。");
  }
  return { ...preset, steps: Number(requestedSteps || preset.steps || 6) };
}

export function buildCanvasImagePayload({
  models,
  prompt,
  displayTitle = "",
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
    display_title: String(displayTitle || "").replace(/\s+/g, " ").trim(),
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
  };
}

export function buildCanvasVideoPayload({
  models,
  prompt,
  displayTitle = "",
  firstFrame = "",
  lastFrame = "",
  refs = [],
  genMode = "",
  aspect = "16:9",
  megapixels = "1",
  seconds = 5,
  checkpoint = "",
  steps = "",
  previewRefine = false,
}) {
  const text = String(prompt || "").trim();
  if (!text) throw new Error("请先填写视频提示词。");
  const firstPath = String(firstFrame || "").trim();
  const lastPath = String(lastFrame || "").trim();
  const cleanRefList = cleanRefs(refs);
  const mode = resolveCanvasVideoMode(genMode, firstPath || lastPath ? 1 : 0);
  // ref2va 走多图 --ref；t2va/fl2va 沿用引擎首尾帧规则（1 张只作首帧，2 张才发首尾帧）。
  const safeFirst = mode === "ref2va" || mode === "t2va" ? "" : (firstPath || lastPath);
  const safeLast = mode === "ref2va" || mode === "t2va" ? "" : (firstPath && lastPath ? lastPath : "");
  const safeRefs = mode === "ref2va" ? cleanRefList : [];
  if (mode === "ref2va" && !safeRefs.length) {
    throw new Error("多图参考模式至少需要连接一张上游图片。");
  }
  const preset = resolveCanvasVideoPreset(models, mode, { checkpoint, steps });
  const { width, height } = alignedResolution(aspect, megapixels);
  const frames = alignFramesUp(Math.round(Math.max(1, Number(seconds) || 5) * 24));
  return {
    mode,
    origin: "canvas",
    display_title: String(displayTitle || "").replace(/\s+/g, " ").trim(),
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
    dual_pass_preview: Boolean(previewRefine),
    refs: safeRefs,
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
    extend_side: "",
    extend_no_audio: false,
    extend_soft: false,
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
