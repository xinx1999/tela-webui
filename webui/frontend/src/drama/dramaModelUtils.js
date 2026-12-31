import { basename } from "../shared/api.js";

import { declaredPrecision, isUniversalInt8VideoModel, resolveQuickPreset } from "../shared/modelPresets.js";

// Checkpoint quantization and drama model selection

export function text(value, limit = 6000) {
  return String(value || "").trim().slice(0, limit);
}

export function numberText(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? String(parsed) : String(fallback);
}

export function quantForCheckpoint(checkpoint) {
  // 对齐 H3-Studio 默认：text 走引擎 auto，不显式发 text=（引擎按文本编码器文件自动判断）。
  const checkpointName = basename(checkpoint || "").toLowerCase();
  if (/nvfp4/.test(checkpointName)) return "dit=nvfp4";
  if (/int4|w4a4/.test(checkpointName)) return "dit=w4a8";
  return "dit=int8";
}

export function alignQuantForModel(quant, checkpoint, model) {
  const declared = typeof model === "object" ? declaredPrecision(model) : "";
  const name = basename(checkpoint || "").toLowerCase();
  const precision = declared
    || (declared === "fp8" ? "fp8" : "")
    || (/nvfp4/.test(name) ? "nvfp4" : /int4|w4a4/.test(name) ? "int4" : "int8");
  const required = precision === "nvfp4" ? "dit=nvfp4"
    : precision === "int4" ? "dit=w4a8"
    : "dit=int8";
  const specs = String(quant || "").split(/\s+/).filter(Boolean);
  const hasDit = specs.some((spec) => spec.toLowerCase().startsWith("dit="));
  const aligned = specs.map((spec) => (
    spec.toLowerCase().startsWith("dit=") ? required : spec
  ));
  if (!hasDit) aligned.push(required);
  return aligned.join(" ");
}

export function dramaModelText(item) {
  return String(typeof item === "string" ? item : (item?.name || item?.path || ""));
}

/** 图片类主模型（H3-Image / Ideogram），用于把图片资产和视频分镜的模型区分开。 */
export function isDramaImageModel(item) {
  if (!item) return false;
  const role = String(item.role || "").toLowerCase();
  const name = dramaModelText(item);
  if (role === "image" || role === "ideogram") return true;
  if (/ideogram/i.test(name)) return true;
  return /h3[-_]image/i.test(name) || /(^|[-_])image([-_]|$)/i.test(name);
}

/** 可供分镜/续写使用的视频主模型（排除图片与 Ideogram 模型）。 */
export function isDramaVideoModel(item) {
  if (!item || isDramaImageModel(item)) return false;
  const role = String(item.role || "").toLowerCase();
  if (["ref2va", "fl2va", "t2va", "hybrid"].includes(role)) return true;
  const modes = Array.isArray(item.compatible_modes) ? item.compatible_modes : [];
  if (modes.length) {
    return modes.some((mode) => ["t2va", "fl2va", "ref2va"].includes(mode));
  }
  if (role && role !== "unknown") return false;
  return true;
}

/** 角色/场景/关键帧统一自动选用 H3-Image 图片模型（优先 INT8）。 */
export function pickDramaImageModel(models) {
  const candidates = (models?.checkpoints || []).filter((item) => (
    isDramaImageModel(item) && !/ideogram/i.test(dramaModelText(item))
    && String(item.role || "").toLowerCase() !== "ideogram"
  ));
  const h3 = candidates.filter((item) => /h3[-_]image|minimax.*image/i.test(dramaModelText(item)));
  const pool = h3.length ? h3 : candidates;
  return pool.find((item) => (
    String(item.precision || "").toLowerCase() === "int8"
    || /int8/i.test(dramaModelText(item))
  )) || pool[0] || null;
}

/**
 * 图片生成（角色/场景设定图、分镜关键帧）的项目级设置：模型、采样器、步数、CFG。
 * 未配置时沿用推荐 H3-Image 6 步配方（与旧行为一致）；非默认模型按模型自身精度对齐量化。
 */
export function resolveDramaImageSettings(project, models) {
  const raw = project?.image_model && typeof project.image_model === "object" ? project.image_model : {};
  const preset = resolveQuickPreset("image", 6, models, project?.precision || "int8");
  const presetBase = preset.base && isDramaImageModel(preset.base) && !/ideogram/i.test(dramaModelText(preset.base))
    ? preset.base
    : null;
  const wantedPath = String(raw.checkpoint || "").trim();
  const selected = wantedPath
    ? (models?.checkpoints || []).find((item) => (
      item?.path === wantedPath
      && isDramaImageModel(item)
      && !/ideogram/i.test(dramaModelText(item))
    )) || null
    : null;
  const chosen = selected || presetBase || pickDramaImageModel(models);
  if (!chosen) return null;
  const usesPresetBase = Boolean(presetBase) && chosen === presetBase;
  const precision = declaredPrecision(chosen) === "int4" ? "int4" : "int8";
  const quant = usesPresetBase
    ? preset.quant
    : alignQuantForModel(preset.quant, chosen.path || "", chosen);
  const stepsRaw = String(raw.steps ?? "").trim();
  const stepsNumber = Number(stepsRaw);
  const steps = stepsRaw !== "" && Number.isFinite(stepsNumber)
    ? Math.round(Math.min(200, Math.max(1, stepsNumber)))
    : Math.round(Number(preset.steps) || 6);
  const cfgRaw = String(raw.cfg ?? "").trim();
  const cfgNumber = Number(cfgRaw);
  const cfg = cfgRaw !== "" && Number.isFinite(cfgNumber)
    ? Math.min(30, Math.max(0, cfgNumber))
    : (Number(preset.recipe?.cfg) || 1);
  const sampler = String(raw.sampler || "").trim() || preset.recipe?.sampler || "euler";
  return {
    checkpoint: chosen.path || "",
    textEncoder: preset.textEncoder?.path || "",
    precision,
    quant,
    sampler,
    steps,
    cfg,
  };
}

/** 新项目默认图片参数：按已扫描模型直接给出一套推荐值（H3-Image · euler · 6 步 · CFG 1）。 */
export function quickImageModel(models) {
  const resolved = resolveDramaImageSettings({ precision: "int8", image_model: {} }, models);
  return {
    checkpoint: resolved?.checkpoint || "",
    sampler: resolved?.sampler || "euler",
    steps: String(resolved?.steps || 6),
    cfg: String(resolved?.cfg ?? 1),
  };
}

/** 分镜/续写统一自动选用视频主模型（优先 INT8 Singularity Ref2VA，排除图片模型）。 */
export function pickDramaVideoModel(models, precision = "int8") {
  const wanted = precision === "int4" ? "int4" : "int8";
  const candidates = (models?.checkpoints || []).filter(isDramaVideoModel);
  const matching = candidates.filter((item) => {
    const name = dramaModelText(item);
    const declared = declaredPrecision(item);
    if (declared === "int4") return wanted === "int4";
    if (declared === "int8") return wanted === "int8";
    return wanted === "int4" ? /int4|w4a4|nvfp4/i.test(name) : /int8/i.test(name);
  });
  const pool = matching.length ? matching : candidates;
  return pool.find((item) => isUniversalInt8VideoModel(item))
    || pool.find((item) => /ref2va/i.test(dramaModelText(item)) || String(item.role || "").toLowerCase() === "ref2va")
    || pool[0]
    || null;
}

export function alignDramaModelForCheckpoint(model, checkpoint) {
  const current = model || {};
  const item = (Array.isArray(current.checkpoints) ? current.checkpoints : [])
    .find((entry) => entry?.path === checkpoint);
  const declared = declaredPrecision(item);
  const name = basename(checkpoint || "").toLowerCase();
  const prequant = declared === "int4" || (!declared && /int4|w4a4|nvfp4/i.test(name));
  const modifier = prequant ? "branch" : "fold";
  return {
    ...current,
    checkpoint,
    quant: alignQuantForModel(current.quant, checkpoint, item),
    loras: (Array.isArray(current.loras) ? current.loras : []).map((item) => (
      item && typeof item === "object"
        ? { ...item, modifier: item.modifier === "ref" ? "ref" : modifier }
        : item
    )),
  };
}

export function quickVideoModel(models, precision = "int8", steps = 6) {
  const preset = resolveQuickPreset("t2va", steps, models, precision);
  const presetBase = preset.base && isDramaVideoModel(preset.base) ? preset.base : null;
  const base = presetBase || pickDramaVideoModel(models, precision);
  const baseName = dramaModelText(base);
  const declared = declaredPrecision(base);
  const baseHasPrecision = declared || /int4|w4a4|w4a8|nvfp4|int8/i.test(baseName);
  const effectivePrecision = baseHasPrecision
    ? (declared === "int4" || (!declared && /int4|w4a4|w4a8|nvfp4/i.test(baseName)) ? "int4" : "int8")
    : preset.precision;
  return {
    checkpoint: base?.path || "",
    text_encoder: preset.textEncoder?.path || "",
    sampler: preset.recipe?.sampler || "lcm",
    steps: String(preset.steps || steps),
    cfg: String(preset.recipe?.cfg ?? 1),
    preset: "",
    knots: preset.recipe?.knots || "",
    shift: preset.recipe?.shift || "",
    quant: effectivePrecision === preset.precision
      ? preset.quant
      : (effectivePrecision === "int4" ? "dit=w4a8" : "dit=int8"),
    spark: true,
    loras: preset.lora ? [{
      path: preset.lora.path,
      strength: 1,
      // modifier 必须跟随实际选用的精度：4 步 AnyFlow2 会强制切到 INT8
      // checkpoint，此时应用 fold 而非 branch，避免出现 INT8 + branch 的非标准搭配。
      modifier: effectivePrecision === "int4" ? "branch" : "fold",
    }] : [],
  };
}

/**
 * 一键推荐档：把最容易配错的核心渲染参数配成已验证的 6 步均衡档。
 * 只改主模型、文本编码器、采样配方、精度与逐镜预览开关；
 * 画幅、像素、声音、统一风格、超分与 QC 关卡均保留用户当前设定。
 * 模型尚未扫描到时原样返回，避免清空用户手动指定的主模型。
 */
export function recommendedDramaProfile(project, models) {
  const model = quickVideoModel(models, "int8", 6);
  if (!model.checkpoint) return project;
  const prequant = /int4|w4a4|nvfp4/i.test(basename(model.checkpoint));
  return {
    ...project,
    precision: prequant ? "int4" : "int8",
    preview_refine: false,
    model: { ...(project?.model || {}), ...model },
  };
}
