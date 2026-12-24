import React, { useState } from "react";
import { toast, shortName, withDefaultVideoDecodeQuant } from "./api.js";
import { Select } from "./Select.jsx";
import { useI18n } from "./i18n.jsx";

const QUICK_STEPS = [4, 6, 8];
const QUICK_RECIPES = {
  4: { label: "极速", sampler: "euler", cfg: 1, shift: "12/3", knots: "" },
  6: { label: "均衡", sampler: "lcm", cfg: 1, shift: "", knots: "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0" },
};
// LightX2V 8 步官方 FL2VA 配方：euler + 8 步 + shift 6/3，不传 knots
// （残留手动 Sigmas 会吞掉 shift 6/3 并错配步数，见 H3-Studio solver_guards）。
const FL2VA_8STEP_RECIPE = {
  label: "LightX2V",
  sampler: "euler",
  cfg: 1,
  shift: "6/3",
  knots: "",
};
const IMAGE_RECIPE = { label: "PDD 默认", sampler: "euler", cfg: 1, shift: "", knots: "" };
const IDEOGRAM_RECIPE = { label: "Ideogram 12步", sampler: "euler", cfg: 1, shift: "", knots: "" };
const IDEOGRAM_STEPS = 12;
const ANYFLOW2_RECIPE = { label: "AnyFlow2 4步", sampler: "euler", cfg: 1, shift: "12/3", knots: "" };
const INT4_BRANCH_4STEP_RECIPE = { label: "INT4 4步·branch", sampler: "euler", cfg: 1, shift: "12/3", knots: "" };
// 对齐 H3-Studio：8 步 LightX2V 作用于 Ref2VA 时 shift 固定 6/3（lora_fam=lightx2v 自动填充）。
const REF2VA_8STEP_RECIPE = { label: "实验性·无官方配方", sampler: "euler", cfg: 1, shift: "6/3", knots: "" };
const ANYFLOW2_LORA_PATTERNS = {
  ref2va: /anyflow2_h3_ref2va.*4step/i,
  t2va: /anyflow2_h3_t2va.*4step/i,
};
const H3_REF2VA_SWAP_RECIPE = {
  label: "H3 参考换人",
  sampler: "lcm",
  cfg: 1,
  shift: "12/3",
  knots: "1.0,0.972973,0.923077,0.8,0.571429,0.333333,0.0",
};
export const QUICK_MODE_LABELS = { t2va: "文本生视频", fl2va: "首尾帧", ref2va: "参考视频", image: "图片创作" };
const BASE_PATTERNS = {
  int8: {
    ref2va: [/ref2va.*pruned.*int8/i, /singularity.*ref2va.*int8/i, /minimax_h3_ref2va.*int8/i],
    fl2va: [/fl2va.*pruned.*int8/i, /minimax_h3_fl2va.*int8/i],
    t2va: [/fl2va.*pruned.*int8/i, /minimax_h3_fl2va.*int8/i],
    image: [/h3[-_]image.*int8/i, /minimax_h3_image.*int8/i],
  },
  int4: {
    ref2va: [/^minimax-h3-ref2va-int4/i],
    fl2va: [/^minimax-h3-fl2va-int4/i],
    t2va: [/^minimax-h3-fl2va-int4/i],
    image: [],
  },
};
const TEXT_ENCODER_PATTERNS = {
  int8: [/qwen3vl.*int8/i],
  int4: [/qwen3vl.*int4/i],
};
export function quantForPrecision(precision) {
  // 对齐 H3-Studio 默认：text 走引擎 auto，不显式发 text=（引擎按文本编码器文件自动判断）。
  return precision === "int4" ? "dit=w4a8" : "dit=int8";
}
export function loraModifierForPrecision(precision) {
  return precision === "int4" ? "branch" : "fold";
}

export function isIdeogramModel(item) {
  const name = typeof item === "string" ? item : (item?.name || item?.path || "");
  if (/ideogram/i.test(name)) return true;
  return typeof item === "object" && item?.role === "ideogram";
}

export function findIdeogramModel(models) {
  return (models?.checkpoints || []).find(isIdeogramModel) || null;
}

export function findFlux2Vae(models) {
  return (models?.vaes || []).find(
    (item) => /flux2[-_]vae|flux_2[-_]vae/i.test(item.name)
  ) || null;
}

export function resolveIdeogramPreset(models) {
  const base = findIdeogramModel(models);
  if (!base) return null;
  const fluxVae = findFlux2Vae(models);
  const encoder = (models?.text_encoders || []).find((item) => /qwen3vl.*8b/i.test(item.name));
  return {
    kind: "ideogram",
    steps: IDEOGRAM_STEPS,
    precision: "int8",
    recipe: IDEOGRAM_RECIPE,
    base,
    textEncoder: encoder || null,
    imageVae: fluxVae || null,
    quant: "",
    preset: "",
    experimental: false,
  };
}

export function isH3Ref2vaSwapModel(item) {
  const name = typeof item === "string" ? item : (item?.name || item?.path || "");
  if (/(?:^|[-_])image(?:[-_]|$)/i.test(name)) return false;
  if (/(?:ref2va|ref2v)/i.test(name)) return true;
  return typeof item === "object" && item?.role === "ref2va";
}

export function isCharacterSwapModel(item) {
  return isH3Ref2vaSwapModel(item);
}

export function h3Ref2vaSwapPrecision(item) {
  const name = typeof item === "string" ? item : (item?.name || item?.path || "");
  if (/int4|w4a8|nvfp4/i.test(name)) return "int4";
  if (/int8/i.test(name)) return "int8";
  return "";
}

export function findH3Ref2vaSwapModel(models, precision = "auto") {
  const candidates = (models?.checkpoints || []).filter(isH3Ref2vaSwapModel);
  const wanted = precision === "int4" || precision === "int8" ? precision : "";
  const matching = wanted
    ? candidates.filter((item) => h3Ref2vaSwapPrecision(item) === wanted)
    : candidates;
  return matching.find((item) => /singularity.*ref2va/i.test(item.name))
    || matching.find((item) => h3Ref2vaSwapPrecision(item) === "int8")
    || matching[0]
    || candidates.find((item) => /singularity.*ref2va/i.test(item.name))
    || candidates.find((item) => h3Ref2vaSwapPrecision(item) === "int8")
    || candidates[0]
    || null;
}

export function resolveH3Ref2vaSwapPreset(models, precision = "auto") {
  const base = findH3Ref2vaSwapModel(models, precision);
  const modelPrecision = h3Ref2vaSwapPrecision(base) || (precision === "int4" ? "int4" : "int8");
  return {
    kind: "ref2va",
    steps: 6,
    precision: modelPrecision,
    recipe: H3_REF2VA_SWAP_RECIPE,
    base,
    lora: firstMatch(models?.loras || [], [/pika.*ref2va/i, /pika.*ref2v/i]),
    textEncoder: firstMatch(
      models?.text_encoders || [],
      TEXT_ENCODER_PATTERNS[modelPrecision] || TEXT_ENCODER_PATTERNS.int4
    ),
    quant: quantForPrecision(modelPrecision),
    preset: "",
    audio: "forced",
  };
}
const LORA_PATTERNS = {
  ref2va: {
    4: [/ref2v.*turbo.*4step/i, /turbo.*4step.*ref2v/i],
    6: [/pika.*ref2va/i, /pika.*ref2v/i],
    8: [/ref2v.*turbo.*8step/i, /turbo.*8step.*ref2v/i],
  },
  fl2va: {
    4: [/fl2v.*turbo.*4step/i, /turbo.*4step.*fl2v/i],
    6: [/pika.*fl2va/i, /pika.*fl2v/i],
    8: [/fl2v.*turbo.*8step/i, /turbo.*8step.*fl2v/i],
  },
  image: { 4: [], 6: [], 8: [] },
};
LORA_PATTERNS.t2va = LORA_PATTERNS.fl2va;

const WORKFLOW_MODEL_FIELDS = {
  text: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  frames: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  character: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  reference: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  storyboard: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  extend: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  dub: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  edit: { checkpoint: true, textEncoder: true, imageVae: false, upscaler: false },
  image: { checkpoint: true, textEncoder: true, imageVae: true, upscaler: false },
  upscale: { checkpoint: false, textEncoder: false, imageVae: false, upscaler: false },
};

function modelFieldsFor(creative) {
  if (creative?.workflow === "upscale" || creative?.mode === "upscale") return WORKFLOW_MODEL_FIELDS.upscale;
  if (creative?.workflow === "image" || creative?.mode === "image") return WORKFLOW_MODEL_FIELDS.image;
  return WORKFLOW_MODEL_FIELDS[creative?.workflow] || WORKFLOW_MODEL_FIELDS.text;
}

export function loraVisibleFor(target, name) {
  const workflowId = typeof target === "string" ? target : (target?.workflow || "");
  const mode = typeof target === "string" ? "" : (target?.mode || "");
  const value = String(name || "");
  const videoMode = mode === "t2va" || mode === "fl2va" || mode === "ref2va";
  // 图片创作 / 超分不使用 LoRA（官方图片配方为 --lora none）。
  if (mode === "image" || mode === "upscale" || workflowId === "upscale") return false;
  if (/codecopsd/i.test(value)) return mode === "ref2va";
  if (/pi_h3.*dwd_adapter/i.test(value)) return workflowId === "text" || workflowId === "frames";
  if (/anyflow2_h3_ref2va/i.test(value)) return mode === "ref2va";
  if (/anyflow2_h3_t2va/i.test(value)) return mode === "t2va" || mode === "fl2va";
  if (/ref2v/i.test(value)) return mode === "ref2va";
  if (/fl2v/i.test(value)) return mode === "t2va" || mode === "fl2va";
  // 带明确工作流标记的 LoRA 不再向无关模式泄漏；无标记的统一视为通用 LoRA。
  if (/ref2v/i.test(value) || /fl2v/i.test(value) || /anyflow/i.test(value)) return videoMode;
  return true;
}

export function loraSteps(name) {
  const value = String(name || "");
  return [...new Set(
    [...value.matchAll(/(?:^|[^0-9])(4|6|8)[-_]?step/gi)].map((match) => match[1])
  )].sort();
}

export function loraUsageHint(name) {
  const value = String(name || "");
  if (/codecopsd/i.test(value)) return "仅 Ref2VA：LoRA 修饰符选 ref，高级参数参考编码填 codec。";
  if (/pi_h3.*dwd_adapter/i.test(value)) return "pi-H3 DWD：仅文生视频/首尾帧，推荐填到高级参数的 DWD 适配器，不要当普通 LoRA。";
  const steps = loraSteps(value);
  const stepText = steps.length ? ` ${steps.join("、")} 步` : "";
  if (/anyflow2_h3_ref2va/i.test(value)) return `Ref2VA${stepText}官方配方（AnyFlow2）。`;
  if (/anyflow2_h3_t2va/i.test(value)) return `文生视频 / 首尾帧${stepText}官方配方（AnyFlow2）。`;
  if (/ref2v/i.test(value)) return `Ref2VA${stepText}自动配方。`;
  if (/fl2v/i.test(value)) return `文生视频 / 首尾帧${stepText}自动配方。`;
  return "通用 LoRA，可手动挂载。";
}

export function loraTags(name) {
  const value = String(name || "");
  const tags = [];
  if (/codecopsd|dwd_adapter/i.test(value)) tags.push("特殊");
  for (const step of loraSteps(value)) tags.push(`${step}步`);
  if (/anyflow2_h3_ref2va/i.test(value) || /ref2v/i.test(value)) tags.push("Ref2VA");
  else if (/anyflow2_h3_t2va/i.test(value) || /fl2v/i.test(value)) tags.push("FL2VA");
  if (/int4|w4a8/i.test(value)) tags.push("INT4");
  else if (/int8/i.test(value)) tags.push("INT8");
  return [...new Set(tags)].slice(0, 4);
}

function firstMatch(items, patterns) {
  for (const pattern of patterns || []) {
    const found = items.find((item) => pattern.test(item.name));
    if (found) return found;
  }
  return null;
}

export function resolveQuickPreset(mode, steps, models, precision = "int4", workflowId = "") {
  if (workflowId === "character") {
    return resolveH3Ref2vaSwapPreset(models, precision);
  }
  const normalizedMode = BASE_PATTERNS.int8[mode] ? mode : "t2va";
  const loras = models.loras || [];
  const anyflow2Lora = steps === 4 && normalizedMode !== "image"
    ? firstMatch(loras, [ANYFLOW2_LORA_PATTERNS[normalizedMode === "ref2va" ? "ref2va" : "t2va"]])
    : null;
  const useAnyFlow2 = Boolean(anyflow2Lora);
  // 图片创作固定使用 INT8 主模型，不受全局精度切换影响。
  const normalizedPrecision = normalizedMode === "image" || useAnyFlow2
    ? "int8"
    : (precision === "int4" ? "int4" : "int8");
  const recipe = useAnyFlow2
    ? ANYFLOW2_RECIPE
    : normalizedMode === "image"
      ? IMAGE_RECIPE
      : steps === 8 && normalizedMode === "ref2va"
        ? REF2VA_8STEP_RECIPE
        : steps === 8
          ? FL2VA_8STEP_RECIPE
          : QUICK_RECIPES[steps] || QUICK_RECIPES[6];
  const effectiveSteps = Math.max(1, Math.round(Number(steps) || 6));
  // 6 步 Pika 的 knots 来自 tela 官方 default.txt 的 Ref2VA 换人配方；
  // 官方仅给 Ref2VA 背书，T2VA/FL2VA 借用它属于实验性用法（参数合法但无官方配方保证）。
  const experimental = effectiveSteps === 6
    && (normalizedMode === "t2va" || normalizedMode === "fl2va");
  const base = firstMatch(models.checkpoints || [], BASE_PATTERNS[normalizedPrecision][normalizedMode]);
  const lora = useAnyFlow2
    ? anyflow2Lora
    : firstMatch(loras, LORA_PATTERNS[normalizedMode]?.[steps]);
  const textEncoder = firstMatch(models.text_encoders || [], TEXT_ENCODER_PATTERNS[normalizedPrecision]);
  return {
    steps: effectiveSteps,
    precision: normalizedPrecision,
    recipe,
    base,
    lora,
    textEncoder,
    quant: quantForPrecision(normalizedPrecision),
    preset: useAnyFlow2
      ? (normalizedMode === "ref2va" ? "anyflow2-ref2va" : "anyflow2-t2va")
      : "",
    experimental,
  };
}

// INT4 自量化主模型不能挂 :fold LoRA，因此 4 步 AnyFlow2 在 INT4 下改用
// :branch 且不套 anyflow2 preset（preset 会把 fold 写回来）。属于非官方配对。
export function resolveInt4BranchPreset(mode, models) {
  const normalizedMode = BASE_PATTERNS.int8[mode] ? mode : "t2va";
  const lora = firstMatch(models.loras || [], [
    ANYFLOW2_LORA_PATTERNS[normalizedMode === "ref2va" ? "ref2va" : "t2va"],
  ]);
  const base = firstMatch(models.checkpoints || [], BASE_PATTERNS.int4[normalizedMode]);
  const textEncoder = firstMatch(models.text_encoders || [], TEXT_ENCODER_PATTERNS.int4);
  return {
    steps: 4,
    precision: "int4",
    recipe: INT4_BRANCH_4STEP_RECIPE,
    base,
    lora,
    textEncoder,
    quant: quantForPrecision("int4"),
    preset: "",
    experimental: true,
    int4Branch: true,
  };
}

export function ModelStep({
  models, settings, creative, set, loras, setLoras,
  onOpenSettings,
}) {
  const { t } = useI18n();
  const [loraQuery, setLoraQuery] = useState("");
  const fields = modelFieldsFor(creative);

  const applyQuickPreset = (steps, precisionOverride) => {
    const precision = precisionOverride || creative.precision || "int4";
    if (
      steps === 4 &&
      precision === "int4" &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      applyInt4BranchPreset();
      return;
    }
    const preset = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      precision,
      creative.workflow
    );
    if (!preset.base) {
      if (creative.workflow === "character") {
        toast("未找到可用于视频换人的 H3 Ref2VA 主模型。", "warning", 7000);
      } else {
        toast(`当前模型目录没有适合「${QUICK_MODE_LABELS[creative.mode] || creative.mode}」的 ${precision.toUpperCase()} 主模型。`, "warning", 5000);
      }
      return;
    }
    const resolvedPrecision = preset.precision || precision;
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    if (preset.lora) {
      next.set(preset.lora.path, {
        checked: true,
        strength: 1,
        modifier: loraModifierForPrecision(resolvedPrecision),
      });
    }
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: preset.preset || "",
      precision: resolvedPrecision,
      sampler: preset.recipe.sampler,
      steps: String(preset.steps),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      quant: withDefaultVideoDecodeQuant(preset.quant, creative.mode),
      dwdAdapter: "",
      ...(preset.audio ? { audio: preset.audio } : {}),
      ...(creative.workflow === "character"
        ? { preset: preset.preset || "", pins: "", keyframeUntil: "" }
        : {}),
    });
    const label = resolvedPrecision === "int4" ? "INT4 低显存" : "INT8 高画质";
    const forcedInt8Note = preset.preset && precision === "int4"
      ? "（AnyFlow2 官方配方，已自动切到 INT8）"
      : "";
    if (creative.workflow === "character") {
      toast(`已应用 H3 Ref2VA 换人管线：${preset.base.name}`, "success", 6000);
    } else if (preset.preset) {
      toast(`已应用官方 ${preset.preset} 配方 · ${label} · ${preset.steps} 步${forcedInt8Note}：${preset.base.name} + ${preset.lora?.name || "preset 内置 LoRA"}`, "success", 6000);
    } else if (steps === 8 && creative.mode === "ref2va") {
      toast(`已应用 8 步实验性配方${label}（Tela 无官方 Ref2VA 8 步配方）：${preset.base.name} + ${preset.lora?.name || "无匹配 LoRA"}`, "warning", 6000);
    } else if (preset.experimental) {
      toast(`已应用 ${label} · 6 步实验性配方（该 Pika 调度是 Tela 官方 Ref2VA 换人配方，文生视频/首尾帧无官方 6 步背书）：${preset.base.name}${preset.lora ? ` + ${preset.lora.name}` : ""}`, "warning", 7000);
    } else if (preset.lora) {
      toast(`已应用 ${label} · ${preset.steps} 步${preset.recipe.label}：${preset.base.name} + ${preset.lora.name}`, "success", 5500);
    } else if (creative.mode === "image") {
      toast(`已应用 ${label} · ${preset.recipe.label}：${preset.base.name}`, "success", 5000);
    } else {
      toast(`已切换 ${label} 主模型与 ${preset.steps} 步参数，但未找到匹配的加速 LoRA。`, "warning", 5500);
    }
  };

  const applyIdeogramPreset = () => {
    const preset = resolveIdeogramPreset(models);
    if (!preset) {
      toast("未找到 Ideogram 4.6 主模型（ideogram_4.6_*.safetensors）。", "warning", 7000);
      return;
    }
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: "",
      precision: "int8",
      sampler: preset.recipe.sampler,
      steps: String(preset.steps),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: "",
      shift: "",
      quant: "",
      textEncoder: preset.textEncoder?.path || "",
      imageVae: preset.imageVae?.path || "",
      snapback: "on",
      negativePrompt: "",
      dwdAdapter: "",
      pins: "",
      keyframeUntil: "",
    });
    toast(
      `已应用 Ideogram 4.6 官方配方：12 步 CFG-free Euler · Qwen3-VL-8B + Flux.2 VAE · ${preset.base.name}`,
      "success",
      7000
    );
  };

  const applyInt4BranchPreset = () => {
    const preset = resolveInt4BranchPreset(creative.mode, models);
    if (!preset.base || !preset.lora) {
      toast("INT4 4 步需要 INT4 主模型和 anyflow2 4 步 LoRA。", "warning", 7000);
      return;
    }
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    next.set(preset.lora.path, { checked: true, strength: 1, modifier: "branch" });
    setLoras(next);
    set({
      checkpoint: preset.base.path,
      preset: "",
      precision: "int4",
      sampler: preset.recipe.sampler,
      steps: "4",
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      quant: withDefaultVideoDecodeQuant(preset.quant, creative.mode),
      dwdAdapter: "",
      audio: creative.audio || "generate",
    });
    toast(
      `已应用实验性 INT4 4 步配方：${preset.base.name} + ${preset.lora.name}（:branch，不套预设）。请实测画质。`,
      "warning",
      7000
    );
  };

  const choosePrecision = (precision) => {
    const steps = Number(creative.steps) || 6;
    if (
      precision === "int4" &&
      steps === 4 &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      applyInt4BranchPreset();
      return;
    }
    const probe = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      precision,
      creative.workflow
    );
    if (!probe.base) {
      if (creative.workflow === "character") {
        toast("未找到可用于视频换人的 H3 Ref2VA 主模型。", "warning", 7000);
      } else {
        toast(`当前模型目录没有适合「${QUICK_MODE_LABELS[creative.mode] || creative.mode}」的 ${precision.toUpperCase()} 主模型。`, "warning", 5000);
      }
      return;
    }
    applyQuickPreset(steps, precision);
  };

  const quickSteps = creative.mode === "image" || creative.workflow === "character"
    ? [6]
    : QUICK_STEPS;
  const quickPresets = quickSteps.map((steps) => {
    if (
      steps === 4 &&
      creative.precision === "int4" &&
      creative.mode !== "image" &&
      creative.workflow !== "character"
    ) {
      const preset = resolveInt4BranchPreset(creative.mode, models);
      const active = Boolean(preset.base && preset.lora)
        && creative.checkpoint === preset.base.path
        && creative.precision === "int4"
        && Number(creative.steps) === 4
        && !creative.preset
        && Boolean(loras.get(preset.lora.path)?.checked)
        && loras.get(preset.lora.path)?.modifier === "branch";
      return { ...preset, active };
    }
    const preset = resolveQuickPreset(
      creative.mode,
      steps,
      models,
      creative.precision,
      creative.workflow
    );
    const active = Boolean(preset.base)
      && creative.checkpoint === preset.base.path
      && creative.precision === preset.precision
      && Number(creative.steps) === preset.steps
      && (!preset.preset || creative.preset === preset.preset)
      && (preset.lora ? Boolean(loras.get(preset.lora.path)?.checked) : true);
    return { ...preset, active };
  });
  const activeQuick = quickPresets.find((preset) => preset.active);
  const ideogramModel = creative.mode === "image" ? findIdeogramModel(models) : null;
  const ideogramActive = Boolean(ideogramModel)
    && creative.checkpoint === ideogramModel.path
    && Number(creative.steps) === IDEOGRAM_STEPS
    && creative.sampler === "euler";

  const visibleLoras = models.loras.filter((item) => loraVisibleFor(creative, item.name));
  const filteredLoras = visibleLoras.filter((item) =>
    item.name.toLowerCase().includes(loraQuery.trim().toLowerCase())
  );
  const imageVaes = models.vaes.filter(
    (item) => /image/i.test(item.name) || /flux2[-_]vae|flux_2[-_]vae/i.test(item.name)
  );
  const selectedLoras = [...loras.values()].filter((value) => value.checked).length;
  const total =
    (fields.checkpoint ? models.checkpoints.length : 0) +
    visibleLoras.length +
    (fields.textEncoder ? models.text_encoders.length : 0) +
    (fields.imageVae ? imageVaes.length : 0);

  const updateLora = (path, patch) => {
    const next = new Map(loras);
    const entry = next.get(path) || { checked: false, strength: 1, modifier: "" };
    next.set(path, { ...entry, ...patch });
    setLoras(next);
  };

  return (
    <div className="model-step">
      <div className="quick-preset-card">
        <div className="quick-preset-head">
          <div>
            <span className="eyebrow">QUICK START</span>
            <h2>{t("一键步数预设")}</h2>
          </div>
          <span className="quick-preset-mode">
            {creative.workflow === "character"
              ? t("视频换人")
              : t(QUICK_MODE_LABELS[creative.mode] || creative.mode)}
          </span>
        </div>
        <div className="precision-row">
          <span className="precision-label">{t("精度")}</span>
          <div className="precision-segment" role="group" aria-label={t("模型精度")}>
            {[
              ["int4", "INT4", "低显存"],
              ["int8", "INT8", "高画质"],
            ]
              .filter(([value]) => !(creative.mode === "image" && value === "int4"))
              .map(([value, short, hint]) => (
                <button
                  key={value}
                  type="button"
                  className={`precision-segment-button${creative.precision === value ? " active" : ""}`}
                  onClick={() => choosePrecision(value)}
                  title={t("切换到 {short}（{hint}），并重新应用当前步数预设", { short, hint: t(hint) })}
                >
                  <strong>{short}</strong>
                  <small>{t(hint)}</small>
                </button>
              ))}
          </div>
        </div>
        <div className="precision-hint">
          {ideogramActive
            ? t("Ideogram 4.6 官方配方：12 步 CFG-free Euler · Qwen3-VL-8B + Flux.2 VAE，不支持负向提示词与 CFG>1；单图编辑用 Snapback on 保留背景，多参考融合用 off。")
            : creative.mode === "image"
              ? t("图片创作固定使用 INT8 主模型，不支持 INT4；H3-Image 默认 6 步 PDD，检测到 Ideogram 4.6 主模型时可一键切到 12 步官方配方。")
            : creative.workflow === "character"
              ? t("视频换人固定使用 H3 Ref2VA + Pika 6 步（官方唯一换人配方，4/8 步无官方换人方案）；可切 INT4，LoRA 会自动用 branch。切换会重新匹配主模型、文本编码器与量化参数。")
              : t("切换精度会重新匹配主模型、文本编码器与量化参数。文生视频/首尾帧默认 8 步 LightX2V（euler + shift 6/3，官方 FL2VA 稳态画质）；6 步 Pika 调度借用自官方 Ref2VA 配方，属实验性；4 步 AnyFlow2 为官方极速配方。INT4 下的 4 步改用 :branch LoRA 且不套预设，属非官方配对，需实测画质。")}
          <span>{t("当前 quant")}：{creative.quant || t("自动")}</span>
        </div>
        <div className="quick-preset-grid">
          {quickPresets.map((preset) => (
            <button
              key={preset.steps}
              type="button"
              className={`quick-preset-button${preset.active ? " active" : ""}`}
              onClick={() => preset.int4Branch ? applyInt4BranchPreset() : applyQuickPreset(preset.steps)}
              disabled={!preset.base || (preset.int4Branch && !preset.lora)}
              title={preset.base
                ? `${t("使用")} ${preset.base.name}${preset.lora ? ` + ${preset.lora.name}${preset.int4Branch ? "（:branch）" : ""}` : ""}`
                : t("当前模式没有可用主模型")}
            >
              <strong>{t("{n}步", { n: preset.steps })}</strong>
              <span>{t(preset.recipe.label)}{preset.experimental ? ` · ${t("实验性")}` : ""}</span>
            </button>
          ))}
          {ideogramModel && (
            <button
              type="button"
              className={`quick-preset-button${ideogramActive ? " active" : ""}`}
              onClick={applyIdeogramPreset}
              title={`Ideogram 4.6 官方配方：12 步 CFG-free Euler · 清晰排版 / 零掩码编辑 · ${ideogramModel.name}`}
            >
              <strong>{t("{n}步", { n: 12 })}</strong>
              <span>Ideogram</span>
            </button>
          )}
        </div>
        <div className="quick-preset-hint" title={ideogramActive ? ideogramModel.name : (activeQuick ? `${activeQuick.base.name}${activeQuick.lora ? ` + ${activeQuick.lora.name}` : ""}` : "")}>
          {ideogramActive
            ? `${t("当前")}：Ideogram 4.6 · ${shortName(ideogramModel.name, 36)}`
            : activeQuick
              ? `${t("当前")}：${shortName(activeQuick.base.name, 36)}${activeQuick.lora ? ` + ${shortName(activeQuick.lora.name, 24)}` : ""}`
              : creative.workflow === "character"
                ? t("未找到可用换人模型。请安装 Singularity / H3 Ref2VA 主模型。")
                : t("点击自动选择当前模式的主模型、加速 LoRA 与采样参数。")}
        </div>
      </div>

      <div className="model-step-grid">
        <div className="model-step-main">
          <div className="step-subtitle-row">
            <h3 className="step-subtitle">{t("主模型与编码器")}</h3>
            <span className="count-badge">{t("{n} 项可用", { n: total })}</span>
          </div>

          {fields.checkpoint && (
            <div className="form-field">
              <label>{t("DiT 主模型")}</label>
              <Select value={creative.checkpoint} onChange={(e) => set({ checkpoint: e.target.value })}>
                <option value="">{models.checkpoints.length ? t("请选择主模型…") : t("未发现模型，请配置模型路径")}</option>
                {models.checkpoints.map((item) => (
                  <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>
                ))}
              </Select>
            </div>
          )}

          {fields.textEncoder && (
            <div className="form-field">
              <label>{t("文本编码器")}</label>
              <Select value={creative.textEncoder} onChange={(e) => set({ textEncoder: e.target.value })}>
                <option value="">{t("自动匹配（推荐）")}</option>
                {models.text_encoders.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </Select>
            </div>
          )}

          {fields.imageVae && (
            <div className="form-field">
              <label>{t("图像 VAE")}</label>
              <Select value={creative.imageVae} onChange={(e) => set({ imageVae: e.target.value })}>
                <option value="">{t("自动匹配（推荐）")}</option>
                {imageVaes.map((item) => <option key={item.path} value={item.path} title={item.path}>{shortName(item.name)}</option>)}
              </Select>
            </div>
          )}

          {isIdeogramModel(creative.checkpoint) && (
            <div className="form-field">
              <label>{t("背景保持（Snapback）")}</label>
              <Select
                value={creative.snapback || ""}
                onChange={(e) => set({ snapback: e.target.value })}
              >
                <option value="">{t("自动（按参考图数量）")}</option>
                <option value="on">{t("on · 单图局部编辑，保留未改区域")}</option>
                <option value="off">{t("off · 全局改图 / 多参考融合")}</option>
              </Select>
              <small>
                {t("on 时自动省略")} <code>--size</code> {t("并匹配参考图尺寸，实现像素级背景保持；多参考默认 off，传")} <code>--vae</code> {t("覆盖 Flux.2 VAE。")}
              </small>
            </div>
          )}

          <div className="model-root-card">
            <div className="model-root-copy">
              <span>{t("当前模型根目录")}</span>
              <code>{settings?.models_dir || t("未设置")}</code>
            </div>
            <div className="model-root-actions">
              <button type="button" className="mini-button accent-outline" onClick={onOpenSettings}>{t("更改")}</button>
            </div>
          </div>
        </div>

        <div className="model-step-lora">
          <div className="lora-heading">
            <div>
              <h2>{t("LoRA 挂载列表")}</h2>
              <span style={{ color: "var(--faint)", fontSize: 10 }}>
                {t("已选 {n} 项", { n: selectedLoras })}
              </span>
            </div>
          </div>
          <div className="search-box">
            <span className="search-icon" />
            <input value={loraQuery} onChange={(e) => setLoraQuery(e.target.value)} placeholder={t("搜索 LoRA 文件名…")} />
          </div>
          <div className="lora-list">
            {visibleLoras.length === 0 && (
              <div className="lora-empty">{t("当前工作流没有可用 LoRA。切换工作流后会显示对应配方。")}</div>
            )}
            {visibleLoras.length > 0 && filteredLoras.length === 0 && (
              <div className="lora-empty">{t("没有匹配的 LoRA。")}</div>
            )}
            {filteredLoras.map((item) => {
              const entry = loras.get(item.path) || { checked: false, strength: 1, modifier: "" };
              return (
                <label key={item.path} className="lora-row">
                  <input
                    type="checkbox"
                    checked={entry.checked}
                    onChange={(e) => updateLora(item.path, { checked: e.target.checked })}
                  />
                  <span className="lora-copy">
                    <span className="lora-name" title={`${item.name}\n${t(loraUsageHint(item.name))}`}>
                      {shortName(item.name, 26)}
                    </span>
                    <span className="lora-tags">
                      {loraTags(item.name).map((tag) => <em key={tag}>{t(tag)}</em>)}
                    </span>
                  </span>
                  <input
                    className="lora-strength"
                    type="number"
                    min="0"
                    max="5"
                    step="0.05"
                    value={entry.strength}
                    disabled={!entry.checked}
                    onChange={(e) => {
                      const n = Number(e.target.value);
                      if (Number.isFinite(n)) updateLora(item.path, { strength: n });
                    }}
                  />
                  <Select
                    className="lora-modifier"
                    value={entry.modifier || ""}
                    disabled={!entry.checked}
                    onChange={(e) => updateLora(item.path, { modifier: e.target.value })}
                  >
                    <option value="">{t("标准")}</option>
                    <option value="fold">{t("fold 折叠")}</option>
                    <option value="branch">{t("branch 旁路")}</option>
                    <option value="ref">{t("ref 参考")}</option>
                  </Select>
                </label>
              );
            })}
          </div>
          <div className="lora-modifier-hint">
            {t("fold 折叠 = 加载时并入主模型，仅 INT8/BF16 可用，零额外开销；branch 旁路 = 运行时挂载，INT4 可用，有少量额外开销；ref 参考 = 仅作用于参考 token，需 CodecOPSD LoRA 并配合 --ref-tokens codec。")}
          </div>
        </div>
      </div>
    </div>
  );
}
