// Pure model/matching presets and LoRA helpers shared by UI and payload builders.
// Extracted from ModelPanel.jsx so logic modules never import JSX components.

export const QUICK_STEPS = [4, 6, 8];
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
export const IDEOGRAM_STEPS = 12;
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
// INT8 视频模式（文生视频 / 首尾帧 / 多图参考）统一优先使用的主模型；
// 优先采用扫描得到的 role/precision 元数据，只有元数据缺失时才回退到文件名。
export const INT8_SINGULARITY_REF2VA_RE = /singularity.*ref2va.*int8/i;
export function declaredPrecision(item) {
  const value = String(item?.precision || "").toLowerCase();
  if (value.startsWith("int8")) return "int8";
  if (value.startsWith("int4")) return "int4";
  if (value === "nvfp4") return "int4";
  if (value === "fp8") return "fp8";
  return "";
}
export function declaredRole(item) {
  return String(item?.role || "").toLowerCase();
}
export function isUniversalInt8VideoModel(item) {
  if (typeof item !== "string" && item) {
    const role = declaredRole(item);
    if (role === "image" || role === "ideogram") return false;
    const precision = declaredPrecision(item);
    if (precision && precision !== "int8") return false;
    if (role === "ref2va" && precision === "int8") return true;
    if (!role || role === "unknown") {
      const name = String(item.name || item.path || "");
      return INT8_SINGULARITY_REF2VA_RE.test(name);
    }
    return false;
  }
  const name = typeof item === "string" ? item : "";
  return INT8_SINGULARITY_REF2VA_RE.test(name);
}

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

export function matchesCheckpointPrecision(item, precision) {
  if (!item) return false;
  const declared = declaredPrecision(item);
  if (declared) return declared === precision;
  const name = String(item.name || item.path || "");
  if (precision === "int4") return /int4|w4a4|nvfp4/i.test(name);
  return /int8/i.test(name);
}

export function matchesCheckpointRole(item, mode) {
  if (!item) return false;
  if (isIdeogramModel(item)) return mode === "image";
  const role = declaredRole(item);
  if (role) {
    if (role === "ideogram") return mode === "image";
    if (role === "image") return false;
    if (role === "ref2va" || role === "hybrid") return true;
    if (role === "fl2va") return mode === "fl2va" || mode === "t2va";
    return role === mode;
  }
  const name = String(item.name || item.path || "");
  if (/ref2v/i.test(name)) return true;
  if (mode === "ref2va") return false;
  return /fl2v|t2v/i.test(name);
}

export function firstMatchingCheckpoint(checkpoints, mode, precision) {
  const candidates = (checkpoints || []).filter((item) => (
    matchesCheckpointPrecision(item, precision)
    && matchesCheckpointRole(item, mode)
  ));
  return candidates.find((item) => isUniversalInt8VideoModel(item))
    || candidates.find((item) => declaredRole(item) === "ref2va" || /ref2v/i.test(String(item.name || item.path || "")))
    || candidates[0]
    || null;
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
  if (typeof item === "object" && item) {
    const role = declaredRole(item);
    if (role === "image" || role === "ideogram") return false;
    if (role) return role === "ref2va" || role === "hybrid";
  }
  if (/(?:ref2va|ref2v)/i.test(name)) return true;
  return false;
}

export function isCharacterSwapModel(item) {
  return isH3Ref2vaSwapModel(item);
}

export function h3Ref2vaSwapPrecision(item) {
  const name = typeof item === "string" ? item : (item?.name || item?.path || "");
  const declared = typeof item === "object" ? declaredPrecision(item) : "";
  if (declared) return declared;
  if (/int4|w4a8|nvfp4/i.test(name)) return "int4";
  if (/int8/i.test(name)) return "int8";
  return "";
}

function universalVideoRank(item) {
  const name = String(item?.name || item?.path || "");
  const version = name.match(/v(\d+(?:\.\d+)?)/i);
  return {
    universal: isUniversalInt8VideoModel(item) ? 1 : 0,
    ref2va: declaredRole(item) === "ref2va" || /ref2v/i.test(name) ? 1 : 0,
    singularity: /singularity/i.test(name) ? 1 : 0,
    version: version ? Number(version[1]) : 0,
  };
}

function compareUniversalVideoRank(left, right) {
  const a = universalVideoRank(left);
  const b = universalVideoRank(right);
  for (const key of ["universal", "ref2va", "singularity", "version"]) {
    if (a[key] !== b[key]) return b[key] - a[key];
  }
  return 0;
}

export function pickUniversalInt8VideoModel(checkpoints) {
  const universal = (checkpoints || []).filter(isUniversalInt8VideoModel);
  return universal.sort(compareUniversalVideoRank)[0] || null;
}

export function findH3Ref2vaSwapModel(models, precision = "auto") {
  const candidates = (models?.checkpoints || []).filter(isH3Ref2vaSwapModel);
  const wanted = precision === "int4" || precision === "int8" ? precision : "";
  const matching = wanted
    ? candidates.filter((item) => h3Ref2vaSwapPrecision(item) === wanted)
    : candidates;
  return matching.slice().sort(compareUniversalVideoRank)[0]
    || matching.find((item) => h3Ref2vaSwapPrecision(item) === "int8")
    || matching[0]
    || candidates.slice().sort(compareUniversalVideoRank)[0]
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

export function modelFieldsFor(creative) {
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
  const checkpoints = models.checkpoints || [];
  if (normalizedMode === "image") {
    const imageBase = firstMatch(checkpoints, BASE_PATTERNS.int8.image)
      || checkpoints.find((item) => (
        matchesCheckpointPrecision(item, "int8")
        && declaredRole(item) === "image"
      ))
      || null;
    return {
      steps: 6,
      precision: "int8",
      recipe: IMAGE_RECIPE,
      base: imageBase,
      lora: null,
      textEncoder: firstMatch(models.text_encoders || [], TEXT_ENCODER_PATTERNS.int8),
      quant: quantForPrecision("int8"),
      preset: "",
      experimental: false,
    };
  }
  const loras = models.loras || [];
  const anyflow2Lora = steps === 4 && normalizedMode !== "image"
    ? firstMatch(loras, [ANYFLOW2_LORA_PATTERNS[normalizedMode === "ref2va" ? "ref2va" : "t2va"]])
    : null;
  const useAnyFlow2 = Boolean(anyflow2Lora);
  const wantedPrecision = useAnyFlow2 ? "int8" : (precision === "int4" ? "int4" : "int8");
  const recipe = useAnyFlow2
    ? ANYFLOW2_RECIPE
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
  // INT8 视频模式统一优先 Singularity Ref2VA int8；没有该模型时回退到按模式匹配。
  const base = (wantedPrecision === "int8"
    ? pickUniversalInt8VideoModel(checkpoints)
    : null)
    || firstMatchingCheckpoint(checkpoints, normalizedMode, wantedPrecision)
    || firstMatch(checkpoints, BASE_PATTERNS[wantedPrecision][normalizedMode]);
  const lora = useAnyFlow2
    ? anyflow2Lora
    : firstMatch(loras, LORA_PATTERNS[normalizedMode]?.[steps]);
  const actualPrecision = base && declaredPrecision(base) ? declaredPrecision(base) : wantedPrecision;
  const textEncoder = firstMatch(models.text_encoders || [], TEXT_ENCODER_PATTERNS[actualPrecision]);
  return {
    steps: effectiveSteps,
    precision: actualPrecision,
    recipe,
    base,
    lora,
    textEncoder,
    quant: quantForPrecision(actualPrecision),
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
