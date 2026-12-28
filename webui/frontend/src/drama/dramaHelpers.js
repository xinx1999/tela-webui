import {
  alignedResolution, alignFramesUp, basename, DEFAULT_VIDEO_MEGAPIXELS,
  normalizeMegapixels,
} from "../shared/api.js";
import { resolveQuickPreset } from "../shared/modelPresets.js";
import { buildChainedUpscalePayload } from "../shared/appPayload.js";
import { DEFAULT_CHAINED_UPSCALE } from "../creator/UpscalePanel.jsx";

export const DRAMA_TABS = [
  ["script", "剧本"],
  ["characters", "角色"],
  ["scenes", "场景"],
  ["shots", "分镜"],
  ["timeline", "时间线"],
  ["extensions", "续写"],
];

const ACTIVE_DRAMA_STATUSES = ["submitting", "queued", "running", "generating"];

export function dramaRenderInProgress(project) {
  return Boolean(
    (project?.render_queue || []).length
    || ["submitting", "queued", "running", "assembling"].includes(project?.render_status || "")
  );
}

export function dramaStoryboardBusy(project) {
  if (dramaRenderInProgress(project)) return true;
  return (project?.shots || []).some((shot) => (
    ACTIVE_DRAMA_STATUSES.includes(shot?.status || "")
    || ACTIVE_DRAMA_STATUSES.includes(shot?.keyframe_status || "")
  ));
}

export function invalidateDramaFilm(project) {
  return {
    ...project,
    render_output_url: "",
    render_job_id: "",
    render_status: "",
    render_queue: [],
    render_job_ids: {},
    render_fingerprints: {},
  };
}

export function prepareDramaMissingShotRetry(project, missingIds = []) {
  const missing = new Set((missingIds || []).map((item) => String(item || "")).filter(Boolean));
  const retryIds = new Set();
  let upstreamNeedsRetry = false;
  for (const [index, shot] of (project?.shots || []).entries()) {
    const chained = index > 0 && shot.chain !== false && !shot.keyframe_first;
    const retry = missing.has(shot.id) || (chained && upstreamNeedsRetry);
    if (retry) retryIds.add(shot.id);
    upstreamNeedsRetry = retry;
  }
  return {
    ...invalidateDramaFilm({
      ...project,
      shots: (project?.shots || []).map((shot) => (
        retryIds.has(shot.id)
          ? {
              ...shot,
              status: "draft",
              job_id: "",
              output_url: "",
              output_path: "",
              output_name: "",
              output_fingerprint: "",
              source_job_id: "",
            }
          : shot
      )),
    }),
    render_status: "queued",
    render_queue: (project?.shots || []).filter((shot) => retryIds.has(shot.id)).map((shot) => shot.id),
  };
}

export function dramaId(prefix) {
  const suffix = globalThis.crypto?.randomUUID?.().replaceAll("-", "").slice(0, 12)
    || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${suffix}`;
}

export function dramaShotSeconds(shot) {
  const seconds = Number(shot?.seconds);
  if (!Number.isFinite(seconds) || seconds === 0) return 5;
  return Math.max(0.2, Math.min(120, seconds));
}

export function dramaTotalFrames(shots = []) {
  return (shots || []).reduce(
    (sum, shot) => sum + alignFramesUp(Math.round(dramaShotSeconds(shot) * 24)),
    0
  );
}

export function dramaChainedUpscale(project) {
  return { ...DEFAULT_CHAINED_UPSCALE, ...(project?.chained_upscale || {}) };
}

export function dramaUpscaleLabel(project) {
  const chained = dramaChainedUpscale(project);
  if (!chained.enabled) return "";
  const name = basename(String(chained.upscaler || "")).replace(/\.[^.]+$/, "") || "超分";
  return `${name} x${chained.scale || "2"}`;
}

export function dramaModelLabel(project) {
  const modelName = project?.model?.checkpoint
    ? basename(project.model.checkpoint).replace(/\.[^.]+$/, "")
    : "";
  const upscaleLabel = dramaUpscaleLabel(project);
  return [
    modelName,
    project?.precision?.toUpperCase(),
    `${project?.model?.steps || 6} 步`,
    String(project?.model?.sampler || "lcm").toUpperCase(),
    (project?.model?.loras || []).length ? `${project.model.loras.length} LoRA` : "",
    upscaleLabel ? `两阶段超分 ${upscaleLabel}` : "",
  ].filter(Boolean).join(" · ");
}

export function batchSetShotSeconds(shots = [], selectedIds = [], seconds = 5) {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, seconds, status: "draft" } : shot
  ));
}

/** 批量为选中镜头添加或替换出场角色，并按新的场/角色重算衔接。 */
export function batchSetShotCharacters(shots = [], selectedIds = [], characterIds = [], mode = "add") {
  const selectedSet = new Set(selectedIds);
  const incoming = (characterIds || []).filter(Boolean);
  return recomputeShotChain((shots || []).map((shot) => {
    if (!selectedSet.has(shot.id)) return shot;
    const current = shot.character_ids || [];
    const next = mode === "replace" ? incoming : [...new Set([...current, ...incoming])];
    return { ...shot, character_ids: next, status: "draft" };
  }));
}

/** 批量设置选中镜头的所在场景，并重算衔接。 */
export function batchSetShotScene(shots = [], selectedIds = [], sceneId = "") {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, scene_id: sceneId || "", status: "draft" } : shot
  )));
}

/** 批量开关选中镜头的「用本镜关键帧作首帧」。 */
export function batchSetShotKeyframeFirst(shots = [], selectedIds = [], enabled = false) {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, keyframe_first: Boolean(enabled), status: "draft" } : shot
  ));
}

/** 批量设置选中镜头是否承接上一镜尾帧（显式覆盖自动衔接）。 */
export function batchSetShotChain(shots = [], selectedIds = [], enabled = false) {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, chain: Boolean(enabled) } : shot
  )));
}

/** 统计分镜的审片进度（已通过 / 需修改 / 未审）。 */
export function dramaReviewStats(shots = []) {
  return (shots || []).reduce((acc, shot) => {
    acc.total += 1;
    if (shot.review === "approved") acc.approved += 1;
    if (shot.review === "needs_fix") acc.needsFix += 1;
    if (!shot.review) acc.unreviewed += 1;
    return acc;
  }, { total: 0, approved: 0, needsFix: 0, unreviewed: 0 });
}

/** 批量设置选中镜头的审片状态（approved / needs_fix / 空=未审）。 */
export function batchSetShotReview(shots = [], selectedIds = [], review = "") {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, review: review || "" } : shot
  ));
}

/** 收集需要重跑的镜头（审片标记为需修改且已有成片）。 */
export function collectNeedsFixShots(shots = []) {
  return (shots || []).filter((shot) => shot.review === "needs_fix" && shot.output_url);
}

export function removeShotsById(shots = [], selectedIds = []) {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).filter((shot) => !selectedSet.has(shot.id)));
}

function text(value, limit = 6000) {
  return String(value || "").trim().slice(0, limit);
}

function numberText(value, fallback) {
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

function dramaModelText(item) {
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

/** 分镜/续写统一自动选用视频主模型（优先 INT8 Singularity Ref2VA，排除图片模型）。 */
export function pickDramaVideoModel(models, precision = "int8") {
  const wanted = precision === "int4" ? "int4" : "int8";
  const candidates = (models?.checkpoints || []).filter(isDramaVideoModel);
  const matching = candidates.filter((item) => {
    const name = dramaModelText(item);
    const declared = String(item.precision || "").toLowerCase();
    if (declared === "int4" || declared === "nvfp4") return wanted === "int4";
    if (declared === "int8") return wanted === "int8";
    return wanted === "int4" ? /int4|w4a4|nvfp4/i.test(name) : /int8/i.test(name);
  });
  const pool = matching.length ? matching : candidates;
  return pool.find((item) => /singularity.*ref2va/i.test(dramaModelText(item)))
    || pool.find((item) => /ref2va/i.test(dramaModelText(item)) || String(item.role || "").toLowerCase() === "ref2va")
    || pool[0]
    || null;
}

export function alignDramaModelForCheckpoint(model, checkpoint) {
  const current = model || {};
  const prequant = /int4|w4a4|nvfp4/i.test(basename(checkpoint || ""));
  const modifier = prequant ? "branch" : "fold";
  return {
    ...current,
    checkpoint,
    quant: quantForCheckpoint(checkpoint, current.text_encoder || ""),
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
  const baseHasPrecision = /int4|w4a4|w4a8|nvfp4|int8/i.test(baseName);
  const effectivePrecision = baseHasPrecision
    ? (/int4|w4a4|w4a8|nvfp4/i.test(baseName) ? "int4" : "int8")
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

export function createDramaProject({
  title = "未命名短剧",
  script = "",
  models = { checkpoints: [], loras: [], text_encoders: [] },
  precision = "int8",
} = {}) {
  return {
    id: dramaId("drama"),
    title,
    script,
    style: "实拍电影短剧，统一人物身份与场景空间，自然表演，克制的手持镜头，真实皮肤与布料质感。",
    aspect: "16:9",
    megapixels: DEFAULT_VIDEO_MEGAPIXELS,
    precision,
    audio: "generate",
    model: quickVideoModel(models, precision),
    chained_upscale: { ...DEFAULT_CHAINED_UPSCALE },
    characters: [],
    scenes: [],
    shots: [],
    extensions: [],
    render_job_id: "",
    render_job_ids: {},
    render_fingerprints: {},
    render_queue: [],
    render_status: "",
    render_output_url: "",
    status: "draft",
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
  };
}

export function normalizeDramaDraftEpisodes(draft = {}) {
  const rawEpisodes = Array.isArray(draft?.episodes) ? draft.episodes : [];
  const declaredCount = Math.trunc(Number(draft?.episode_count));
  const count = Number.isFinite(declaredCount) && declaredCount > 0
    ? Math.min(30, Math.max(1, declaredCount))
    : Math.min(30, Math.max(1, rawEpisodes.length || 1));
  const logline = text(draft?.logline, 1200);
  return Array.from({ length: count }, (_, index) => {
    const raw = rawEpisodes[index] && typeof rawEpisodes[index] === "object"
      ? rawEpisodes[index]
      : {};
    const number = index + 1;
    return {
      number,
      title: text(raw.title || raw["标题"], 80) || `第${number}集`,
      synopsis: text(raw.synopsis || raw["梗概"], 1200) || (index === 0 ? logline : ""),
      hook: text(raw.hook || raw["钩子"], 400),
    };
  });
}

export function dramaEpisodePlanScript(episode = {}) {
  const number = Math.max(1, Math.trunc(Number(episode?.number) || 1));
  const title = text(episode?.title, 80);
  const heading = title && title !== `第${number}集`
    ? `第${number}集 · ${title}`
    : `第${number}集`;
  return [
    `【${heading}】`,
    text(episode?.synopsis, 1200) ? `剧情梗概：${text(episode.synopsis, 1200)}` : "",
    text(episode?.hook, 400) ? `结尾钩子：${text(episode.hook, 400)}` : "",
  ].filter(Boolean).join("\n\n");
}

/**
 * Create a new episode from an existing one, reusing its assets (characters, scenes,
 * style, aspect, audio and model config) while starting with empty shots/extensions.
 * Reference images and RefMods are shared by file path, not duplicated on disk.
 */
export function createEpisodeFromProject(source, title = "新分集") {
  const base = createDramaProject({
    title,
    precision: source?.precision || "int8",
  });
  if (!source) return base;
  const clone = (value) => JSON.parse(JSON.stringify(value ?? null));
  return {
    ...base,
    style: String(source.style || ""),
    aspect: String(source.aspect || base.aspect),
    megapixels: normalizeMegapixels(
      "t2va",
      source.megapixels || base.megapixels
    ),
    audio: String(source.audio || base.audio),
    model: source.model ? clone(source.model) : base.model,
    chained_upscale: source.chained_upscale
      ? clone(source.chained_upscale)
      : { ...base.chained_upscale },
    script: "",
    characters: (Array.isArray(source.characters) ? source.characters : []).map((item) => ({
      ...clone(item),
      id: dramaId("character"),
    })),
    scenes: (Array.isArray(source.scenes) ? source.scenes : []).map((item) => ({
      ...clone(item),
      id: dramaId("scene"),
    })),
    shots: [],
    extensions: [],
  };
}

export function createCharacter(name = "新角色") {
  return {
    id: dramaId("character"),
    name,
    description: "",
    appearance: "",
    voice: "",
    style: "",
    ref_path: "",
    ref_url: "",
    refmod: "",
    generation_job_id: "",
    source_job_id: "",
    status: "draft",
  };
}

export function createScene(name = "新场景") {
  return {
    id: dramaId("scene"),
    name,
    description: "",
    style: "",
    ref_path: "",
    ref_url: "",
    refmod: "",
    generation_job_id: "",
    source_job_id: "",
    status: "draft",
  };
}

export function createShot(previous = null) {
  return {
    id: dramaId("shot"),
    prompt: "",
    seconds: Number(previous?.seconds) || 5,
    chain: previous ? null : false,
    keyframe_first: false,
    character_ids: [],
    scene_id: "",
    negative_prompt: "",
    seed: null,
    steps: null,
    cfg: null,
    status: "draft",
    job_id: "",
    output_url: "",
    output_path: "",
    output_name: "",
    source_job_id: "",
    keyframe_url: "",
    keyframe_path: "",
    keyframe_job_id: "",
    keyframe_status: "",
    review: "",
  };
}

/**
 * A stable continuity signature for automatic chaining. Shots are chained by
 * default only when they share the same scene and the same cast; scene or cast
 * changes are treated as a natural cut boundary unless the user forces a chain.
 */
export function dramaShotContinuityKey(shot) {
  const scene = String(shot?.scene_id || "").trim();
  const characters = [...(shot?.character_ids || [])]
    .map((id) => String(id).trim())
    .filter(Boolean)
    .sort();
  return `${scene}|${characters.join(",")}`;
}

/** Remove AI preview-only fields before persisting a storyboard shot. */
export function stripAiPreviewShotFields(shot) {
  const { character_names: _characterNames, scene_name: _sceneName, ...rest } = shot;
  return rest;
}

export function createExtension(source = null) {
  return {
    id: dramaId("extension"),
    character_ids: [],
    scene_id: "",
    source_path: source?.path || "",
    source_name: source?.name || (source?.path ? basename(source.path) : ""),
    source_url: source?.url || "",
    prompt: "",
    seconds: 5,
    status: source?.path ? "draft" : "missing-source",
    job_id: "",
    output_url: "",
    output_path: "",
    output_name: "",
    created_at: new Date().toISOString(),
  };
}

export function splitScriptToShots(script, shotCount = 4) {
  const normalized = String(script || "")
    .replace(/\r\n?/g, "\n")
    .split(/\n\s*(?:---|===|\*{3,}|#{2,})\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  const blocks = normalized.length
    ? normalized
    : String(script || "")
      .split(/\n+/)
      .map((line) => line.trim())
      .filter(Boolean);
  const count = Math.max(1, Math.min(12, Number(shotCount) || blocks.length || 1));
  const perBlock = Math.max(1, Math.ceil(blocks.length / count));
  const shots = [];
  for (let index = 0; index < count; index += 1) {
    const block = blocks.slice(index * perBlock, (index + 1) * perBlock).join("\n").trim();
    if (block) {
      shots.push(createShot(shots[shots.length - 1]));
      shots[shots.length - 1].prompt = block.slice(0, 4000);
    }
  }
  return recomputeShotChain(shots);
}

function ratioText(width, height) {
  const w = Math.max(1, Math.round(Number(width) || 1));
  const h = Math.max(1, Math.round(Number(height) || 1));
  const gcd = (a, b) => (b ? gcd(b, a % b) : a);
  const divisor = gcd(w, h);
  return `${w / divisor}:${h / divisor}`;
}

function localizedExampleText(english, chinese, language = "en") {
  const en = String(english || "").trim();
  const zh = String(chinese || "").trim();
  return language === "zh" ? (zh || en) : (en || zh);
}

function legacyShot(shot, language = "en") {
  return {
    id: dramaId("shot"),
    prompt: text(localizedExampleText(shot?.prompt, shot?.promptZh, language), 4000),
    seconds: Math.max(
      0.2,
      Number(shot?.seconds) || (Number(shot?.frames) || 120) / 24 || 5
    ),
    chain: shot?.chain === false ? false : shot?.chain === true ? true : null,
    keyframe_first: false,
    character_ids: [],
    scene_id: "",
    negative_prompt: text(shot?.prompt_neg || shot?.negative_prompt, 4000),
    seed: shot?.seed ?? null,
    steps: shot?.steps ?? null,
    cfg: shot?.cfg ?? null,
    status: "draft",
    job_id: "",
    output_url: "",
    output_path: "",
    output_name: "",
    source_job_id: "",
  };
}

export function projectFromExample(example, models, precision = "int8", language = "en") {
  const creative = example?.creative || {};
  const project = createDramaProject({
    title: example?.title || "示例短剧",
    models,
    precision: creative.precision || precision,
  });
  const examplePrompt = localizedExampleText(example?.prompt, example?.promptZh, language);
  project.style = example?.workflow === "extend"
    ? ""
    : text(examplePrompt || project.style);
  project.aspect = creative.aspect || project.aspect;
  project.megapixels = normalizeMegapixels(
    "t2va",
    creative.megapixels || project.megapixels
  );
  project.audio = creative.audio || project.audio;
  project.model.sampler = creative.sampler || project.model.sampler;
  project.model.steps = numberText(creative.steps, project.model.steps);
  project.model.cfg = numberText(creative.cfg, project.model.cfg);

  const sourceShots = Array.isArray(example?.storyboard)
    ? example.storyboard
    : Array.isArray(creative.storyboard) ? creative.storyboard : [];
  project.shots = sourceShots.map((shot) => legacyShot(shot, language));

  if (example?.workflow === "extend" || creative.extendClip || creative.extendFrames) {
    const frames = Number(creative.frames) || 124;
    project.extensions = [{
      ...createExtension(),
      prompt: text(examplePrompt, 4000),
      seconds: Math.max(0.2, frames / 24),
      status: "draft",
    }];
  }

  return {
    project,
    tab: example?.workflow === "extend" ? "extensions" : "shots",
  };
}

export function isDramaJobParams(params = {}) {
  return Boolean(
    (Array.isArray(params.storyboard) && params.storyboard.length)
    || params.extend_clip
  );
}

export function projectFromJob(job, models, precision = "int8") {
  const params = job?.params || {};
  const width = Number(params.width) || 1280;
  const height = Number(params.height) || 736;
  const detectedPrecision = params.precision
    || (/int4|w4a4|nvfp4/i.test(params.checkpoint || "") ? "int4" : precision);
  const project = createDramaProject({
    title: job?.title || "导入的短剧任务",
    models,
    precision: detectedPrecision,
  });
  project.style = params.extend_clip
    ? ""
    : text(params.prompt || project.style, 20000);
  project.aspect = ratioText(width, height);
  project.megapixels = normalizeMegapixels(
    "t2va",
    numberText(
      ((width * height) / 1_000_000).toFixed(2),
      DEFAULT_VIDEO_MEGAPIXELS
    )
  );
  project.audio = params.audio || project.audio;
  project.chained_upscale = { ...DEFAULT_CHAINED_UPSCALE, ...(params.chained_upscale || {}) };
  project.model = {
    ...project.model,
    checkpoint: params.checkpoint || project.model.checkpoint,
    text_encoder: params.text_encoder || project.model.text_encoder,
    sampler: params.sampler || project.model.sampler,
    steps: numberText(params.steps, project.model.steps),
    cfg: numberText(params.cfg, project.model.cfg),
    preset: params.preset || "",
    knots: params.knots || "",
    shift: params.shift || "",
    quant: Array.isArray(params.quant) ? params.quant.join(" ") : (params.quant || ""),
    spark: params.spark !== false,
    loras: Array.isArray(params.loras) ? params.loras : [],
  };

  const referenceImages = (Array.isArray(params.refs) ? params.refs : [])
    .filter((item) => item?.path && (item.kind || "image") === "image");
  const refmods = Array.isArray(params.refmods)
    ? params.refmods
    : String(params.refmods || "").split(/\s+/).filter(Boolean);
  let importedCharacter = null;
  let importedScene = null;
  if (referenceImages[0]) {
    importedCharacter = createCharacter("导入角色参考");
    importedCharacter.ref_path = referenceImages[0].path;
    importedCharacter.ref_url = referenceImages[0].url || "";
    importedCharacter.refmod = refmods.join(" ");
    importedCharacter.status = "ready";
    project.characters = [importedCharacter];
  } else if (refmods.length) {
    importedCharacter = createCharacter("导入 RefMod");
    importedCharacter.refmod = refmods.join(" ");
    importedCharacter.status = "ready";
    project.characters = [importedCharacter];
  }
  if (referenceImages[1]) {
    importedScene = createScene("导入场景参考");
    importedScene.ref_path = referenceImages[1].path;
    importedScene.ref_url = referenceImages[1].url || "";
    importedScene.status = "ready";
    project.scenes = [importedScene];
  }

  project.shots = (Array.isArray(params.storyboard) ? params.storyboard : [])
    .map((shot) => {
      const next = legacyShot(shot);
      if (importedCharacter) next.character_ids = [importedCharacter.id];
      if (importedScene) next.scene_id = importedScene.id;
      return next;
    });

  if (params.extend_clip) {
    project.extensions = [{
      ...createExtension({
        path: params.extend_clip,
        name: params.extend_clip_name || basename(params.extend_clip),
      }),
      prompt: text(params.prompt, 4000),
      seconds: Math.max(0.2, (Number(params.frames) || 124) / 24),
      status: "draft",
    }];
  }

  return {
    project,
    tab: params.extend_clip ? "extensions" : "shots",
  };
}

function videoBasePayload(project) {
  const model = project.model || {};
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const chained_upscale = buildChainedUpscalePayload(project?.chained_upscale);
  if (chained_upscale.enabled && !String(chained_upscale.upscaler || "").trim()) {
    throw new Error("已开启两阶段超分，请先在「项目设定」中选择第二阶段超分模型。");
  }
  return {
    mode: "t2va",
    origin: "drama",
    drama_project_id: project?.id || "",
    precision: project.precision || "int8",
    prompt: "",
    negative_prompt: "",
    checkpoint: model.checkpoint || "",
    preset: model.preset || "",
    text_encoder: model.text_encoder || "",
    image_vae: "",
    width,
    height,
    frames: 124,
    sampler: model.sampler || "lcm",
    steps: Math.round(Number(model.steps) || 6),
    cfg: Number(model.cfg) || 1,
    seed: -1,
    spark: model.spark !== false,
    audio: project.audio || "generate",
    refs: [],
    first_frame: "",
    last_frame: "",
    loras: Array.isArray(model.loras) ? model.loras : [],
    knots: model.knots || "",
    shift: model.shift || "",
    quant: String(model.quant || "").split(/\s+/).filter(Boolean),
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
    chained_upscale,
  };
}

function compact(value, limit) {
  return text(value, limit);
}

function characterLine(character) {
  return [
    character.appearance,
    character.description,
    character.voice ? `声音：${character.voice}` : "",
  ].filter(Boolean).join("；");
}

// 场景设定只描述空间、陈设、材质与光线。人物外观/神态/表演、剧情用途（「适合摊牌」）
// 以及「群像构图」「多人同框」这类词句，既会把人物画进场景参考图，也会污染分镜提示词，
// 所以拼装前按分句剔除，不改动用户保存的原文。
const SCENE_CHARACTER_CUE = /(人物|角色|主角|配角|群像|多人|人群|众人|人影|剪影|身影|同框|肖像|人脸|面孔|背影|肩膀|手指|指尖|眼神|目光|神情|表情|神态|肤色|肤质|皮肤|肌肤|发型|发丝|头发|服装|衣着|服饰|穿搭|妆容|站姿|坐姿|姿态|姿势|表演|对白|台词|擦肩|对视|对峙|摊牌|暧昧|慵懒|妩媚)/;
const SCENE_USAGE_CUE = /^(?:适合|适于|用于|便于|可作|作为|方便|专门)/;

export function sceneSafeText(value, limit = 1400) {
  const kept = [];
  for (const raw of String(value || "").split(/[；;。\n]+/)) {
    for (const piece of raw.split(/[，,]/)) {
      const clause = piece.trim();
      if (!clause || SCENE_USAGE_CUE.test(clause) || SCENE_CHARACTER_CUE.test(clause)) continue;
      if (!kept.includes(clause)) kept.push(clause);
    }
  }
  return kept.join("，").slice(0, limit);
}

function sceneLine(scene) {
  return [sceneSafeText(scene.description), sceneSafeText(scene.style)].filter(Boolean).join("；");
}

const DIALOGUE_LINE_RE = /^\s*(?:台词|对白|旁白)\s*[:：]\s*(.+)$/;
const CJK_TEXT_RE = /[\u3400-\u9fff]/;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseDialogueSegments(content, names) {
  const text = String(content || "").trim();
  if (!text) return [];
  const known = [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (known.length) {
    const pattern = new RegExp(`(^|[。！？!?]\\s*)(${known.map(escapeRegExp).join("|")})\\s*[:：]`, "g");
    const matches = [...text.matchAll(pattern)];
    if (matches.length) {
      return matches.map((match, index) => {
        const start = match.index + match[0].length;
        const end = index + 1 < matches.length
          ? matches[index + 1].index + matches[index + 1][1].length
          : text.length;
        return { speaker: match[2], text: text.slice(start, end).trim() };
      }).filter((item) => item.text);
    }
  }
  const generic = text.match(/^\s*([^：:\n]{1,12}?)\s*[:：]\s*([\s\S]+)$/);
  if (generic) {
    return [{ speaker: generic[1].trim(), text: generic[2].trim() }];
  }
  return [];
}

/**
 * Convert plain ``台词：角色：内容`` lines into the H3 dialogue markup
 * (``角色（S1）说：<d>[Chinese]内容</d>``). Prompts that already carry <d>
 * tags are left untouched so manual markup is never doubled.
 */
export function normalizeDramaDialogue(prompt, characters = []) {
  const source = String(prompt || "");
  if (!source.trim()) return source;
  const names = (Array.isArray(characters) ? characters : []).map((item) => (
    typeof item === "string" ? item : item?.name
  ));
  const speakerIds = new Map();
  const speakerId = (speaker) => {
    const key = speaker || "__speaker__";
    if (!speakerIds.has(key)) speakerIds.set(key, `S${speakerIds.size + 1}`);
    return speakerIds.get(key);
  };
  return source.split(/\r?\n/).map((line) => {
    const match = line.match(DIALOGUE_LINE_RE);
    if (!match || /<d>/i.test(line)) return line;
    const segments = parseDialogueSegments(match[1], names);
    if (!segments.length) {
      const content = match[1].trim();
      if (!content) return line;
      const lang = CJK_TEXT_RE.test(content) ? "Chinese" : "English";
      return `(${speakerId("")}) 说：<d>[${lang}]${content}</d>`;
    }
    return segments.map(({ speaker, text }) => {
      const lang = CJK_TEXT_RE.test(text) ? "Chinese" : "English";
      return `${speaker} (${speakerId(speaker)}) 说：<d>[${lang}]${text}</d>`;
    }).join("\n");
  }).join("\n");
}

export function composeShotPrompt(project, shot) {
  const characters = (shot.character_ids || [])
    .map((id) => project.characters.find((item) => item.id === id))
    .filter(Boolean);
  const scene = project.scenes.find((item) => item.id === shot.scene_id);
  const prefix = [
    project.style ? `统一风格：${compact(project.style, 600)}` : "",
    project.state_carry ? `剧情状态承接：${compact(project.state_carry, 400)}` : "",
    ...characters.map((item) => (
      `角色「${item.name}」：${compact(characterLine(item) || "保持参考图中的同一人物身份与外观", 520)}`
    )),
    scene
      ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}`
      : "",
  ].filter(Boolean).join("\n").slice(0, 1900);
  // 预留对白标记（角色 (S1) 说：<d>[Chinese]…</d>）的长度，避免末尾 </d> 被截断。
  const shotBudget = Math.max(700, 3900 - prefix.length - 120);
  const shotBody = normalizeDramaDialogue(compact(shot.prompt, shotBudget), project.characters);
  return `${prefix ? `${prefix}\n` : ""}本镜：${shotBody}`.slice(0, 3900);
}

export function composeExtensionPrompt(project, extension) {
  const characters = (project.characters || []).filter((item) => (
    (extension.character_ids || []).includes(item.id)
  ));
  const scene = (project.scenes || []).find((item) => item.id === extension.scene_id);
  return [
    project.style ? `统一风格：${compact(project.style, 1200)}` : "",
    project.state_carry ? `剧情状态承接：${compact(project.state_carry, 600)}` : "",
    "从上一段视频的结尾继续，保持人物、服装、场景、光线和动作方向连续，不重新交代已经发生的剧情。",
    ...characters.map((item) => (
      `角色「${item.name}」：${compact(characterLine(item) || "保持参考图中的同一人物身份与外观", 520)}`
    )),
    scene ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}` : "",
    normalizeDramaDialogue(compact(extension.prompt, 2600), project.characters),
  ].filter(Boolean).join("\n");
}

export function recomputeShotChain(shots) {
  const list = Array.isArray(shots) ? shots : [];
  let previousKey = "";
  return list.map((shot, index) => {
    const key = dramaShotContinuityKey(shot);
    const explicitChain = shot?.chain === true || shot?.chain === false;
    const chain = index === 0
      ? false
      : explicitChain
        ? Boolean(shot.chain)
        : previousKey !== "" && previousKey === key;
    previousKey = key;
    return { ...shot, chain };
  });
}

export function dramaAssetReadiness(project) {
  const characters = project.characters || [];
  const scenes = project.scenes || [];
  const shots = project.shots || [];
  return {
    characters: characters.length,
    charactersReady: characters.filter((item) => item.ref_path).length,
    scenes: scenes.length,
    scenesReady: scenes.filter((item) => item.ref_path).length,
    referencedCharacters: shots
      .flatMap((shot) => shot.character_ids || [])
      .filter((id, index, list) => list.indexOf(id) === index),
    referencedScenes: shots
      .map((shot) => shot.scene_id)
      .filter(Boolean)
      .filter((id, index, list) => list.indexOf(id) === index),
  };
}

export function buildAssetImagePayload(project, asset, kind, models) {
  const preset = resolveQuickPreset("image", 6, models, project.precision || "int8");
  const presetBase = preset.base && isDramaImageModel(preset.base) && !/ideogram/i.test(dramaModelText(preset.base))
    ? preset.base
    : null;
  const fallback = pickDramaImageModel(models);
  const checkpoint = presetBase?.path || fallback?.path || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，请先在模型路径中配置。");
  }
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const characterPrompt = [
    project.style ? `统一风格：${compact(project.style, 1000)}` : "",
    `电影短剧角色定妆参考图，角色名「${asset.name}」。`,
    asset.appearance ? `外观：${compact(asset.appearance, 1200)}` : "",
    asset.description ? `人物设定：${compact(asset.description, 1200)}` : "",
    asset.style ? `造型风格：${compact(asset.style, 600)}` : "",
    "单人清晰可见，正面或四分之三视角，自然站姿，面部、发型、年龄和服装细节明确。",
    "全身构图：从头顶到脚底完整入镜，包含头部、双手、双腿和双脚鞋子，人物占画面高度的主要部分，身体任何部位都不被裁切或出画。",
    "纯色无背景：背景为均匀的纯白或浅灰色，不出现任何场景、家具、建筑、风景、道具、地面投影或其他人物。",
    "不出现文字与水印。",
  ];
  // 场景图必须是空镜：项目统一风格里常带「肤质/神态/暧昧」等人物向词句，场景描述里
  // 也可能写着人物用途或群像构图，直接拼进场景提示词就会把角色画进空场景。
  const sceneStyle = sceneSafeText(
    [project.style, asset.style].filter(Boolean).join("；"),
    1000
  );
  const scenePrompt = [
    sceneStyle ? `统一美术风格：${sceneStyle}` : "",
    `电影场景设定图，空镜，场景「${asset.name}」。`,
    asset.description ? `空间与陈设：${sceneSafeText(asset.description, 1400)}` : "",
    "纯环境空镜：空无一人，画面只表现建筑空间、家具陈设、材质与道具。",
    "广角全景，空间布局、光线方向、时间与天气氛围明确，不出现文字与水印。",
  ];
  const characterNegative = "杂乱背景，场景，环境，家具，建筑，风景，道具，其他人物，地面投影，半身，胸像，头像，近景，特写，裁切，截断，出画，腿部缺失，脚部缺失，不完整身体，低清晰度，畸形，多余肢体，错误手指，文字，字幕，标志，水印，模糊";
  const sceneNegative = "人物，人像，人影，人群，群像，肖像，面孔，身体，肢体，手，角色，低清晰度，文字，字幕，标志，水印，模糊";
  // 作品库直接显示「剧名 · 角色名/场景名」，与分镜任务的命名方式保持一致。
  const dramaLabel = `${dramaJobLabel(project).series} · ${String(asset.name || "").trim() || (kind === "scene" ? "场景" : "角色")}`;
  return {
    mode: "image",
    origin: "drama",
    drama_project_id: project?.id || "",
    drama_label: dramaLabel,
    precision: preset.precision,
    prompt: (kind === "character" ? characterPrompt : scenePrompt).filter(Boolean).join("\n"),
    negative_prompt: kind === "character" ? characterNegative : sceneNegative,
    checkpoint,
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
    refs: asset.ref_path ? [{
      path: asset.ref_path,
      name: basename(asset.ref_path),
      kind: "image",
    }] : [],
    loras: [],
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
    watermark_enabled: false,
  };
}

export function buildStoryboardPayload(project) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  if (!shots.length) throw new Error("至少添加一个分镜后才能生成。");
  if (shots.some((shot) => !String(shot.prompt || "").trim())) {
    throw new Error("还有分镜没有填写提示词。");
  }
  const base = videoBasePayload(project);
  if (!base.checkpoint) throw new Error("请先选择视频主模型。");
  const compiled = shots.map((shot, index) => {
    const characters = (shot.character_ids || [])
      .map((id) => project.characters.find((item) => item.id === id))
      .filter(Boolean);
    const scene = project.scenes.find((item) => item.id === shot.scene_id);
    const refs = [...characters, scene]
      .filter((item) => item?.ref_path)
      .map((item) => item.ref_path)
      .filter((path, pathIndex, list) => list.indexOf(path) === pathIndex);
    const refmods = characters
      .map((item) => String(item.refmod || "").trim())
      .filter(Boolean);
    return {
      prompt: composeShotPrompt(project, shot),
      seconds: dramaShotSeconds(shot),
      chain: index > 0 && shot.chain !== false && !shot.keyframe_first,
      ...(refs.length ? { ref: refs } : {}),
      ...(refmods.length ? { refmod: refmods } : {}),
      ...(String(shot.negative_prompt || "").trim()
        ? { prompt_neg: String(shot.negative_prompt).trim() }
        : {}),
      ...(shot.seed !== null && shot.seed !== "" ? { seed: Number(shot.seed) } : {}),
      ...(shot.steps !== null && shot.steps !== "" ? { steps: Number(shot.steps) } : {}),
      ...(shot.cfg !== null && shot.cfg !== "" ? { cfg: Number(shot.cfg) } : {}),
    };
  });
  return {
    ...base,
    prompt: compiled.map((shot) => shot.prompt).join(" || ").slice(0, 19000),
    frames: compiled.reduce(
      (total, shot) => total + alignFramesUp(Math.round(shot.seconds * 24)),
      0
    ),
    storyboard: compiled,
  };
}

export function buildSingleShotPayload(project, shot, {
  firstFramePath = "",
  dramaLabel = "",
  shotIndex = 0,
  shotTotal = 0,
  firstFrameFromJob = "",
} = {}) {
  const payload = buildStoryboardPayload({ ...project, shots: [shot] });
  if (firstFramePath && Array.isArray(payload.storyboard) && payload.storyboard.length) {
    payload.storyboard = payload.storyboard.map((item, index) => (
      index === 0 ? { ...item, first_frame: firstFramePath } : item
    ));
  }
  // 整集一次性入队的排序标识：服务端据此生成「剧名·集 · 第 N/M 镜」标题，
  // 并在任务真正执行前从依赖任务抽上一镜尾帧。
  if (dramaLabel) {
    payload.drama_label = dramaLabel;
    payload.drama_shot_index = shotIndex;
    payload.drama_shot_total = shotTotal;
  }
  if (firstFrameFromJob) payload.first_frame_from_job = firstFrameFromJob;
  return payload;
}

/** Human-readable episode label used as the prefix of every queued shot job. */
export function dramaJobLabel(project) {
  const raw = String(project?.title || "").trim() || "未命名短剧";
  const match = raw.match(/^(.*?)\s*[·•・]\s*(第.+集|EP.?\d+|第\d+集.*)$/i);
  const series = match ? match[1].trim() : raw;
  const episode = match ? match[2].trim() : "正片";
  return { series, episode, label: `${series}·${episode}` };
}

/**
 * Describe the whole batch in shot order, before any job id exists.
 * ``chainFrom`` points at either a shot in this batch (resolved after its job
 * is submitted) or an already-rendered upstream job; the server-side FIFO
 * worker guarantees the upstream clip exists when the dependent shot runs.
 */
export function planDramaJobBatch(project, plan = planDramaRender(project)) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const { label } = dramaJobLabel(project);
  const pendingSet = new Set(plan.pending);
  return plan.pending.map((shotId) => {
    const index = shots.findIndex((item) => item.id === shotId);
    const shot = index >= 0 ? shots[index] : null;
    const previous = index > 0 ? shots[index - 1] : null;
    let chainFrom = null;
    if (shot?.chain !== false && previous && !shot?.keyframe_first) {
      chainFrom = pendingSet.has(previous.id)
        ? { pendingShotId: previous.id }
        : { jobId: String(previous.source_job_id || "") };
    }
    return {
      shotId,
      shot,
      index,
      shotIndex: index + 1,
      shotTotal: shots.length,
      label,
      keyframeFirst: Boolean(shot?.keyframe_first && shot?.keyframe_path),
      chainFrom,
    };
  });
}

/**
 * Build and validate every pending payload before the first job is submitted.
 * A later invalid shot must not leave earlier jobs orphaned on the server.
 */
export function prepareDramaJobBatch(project, plan = planDramaRender(project)) {
  const entries = planDramaJobBatch(project, plan);
  const fingerprints = new Map(plan.entries.map((entry) => [entry.shot.id, entry.fingerprint]));
  return entries.map((entry) => ({
    ...entry,
    expectedFingerprint: fingerprints.get(entry.shotId) || "",
    payload: buildSingleShotPayload(project, entry.shot, {
      dramaLabel: entry.label,
      shotIndex: entry.shotIndex,
      shotTotal: entry.shotTotal,
      firstFrameFromJob: entry.keyframeFirst ? "" : entry.chainFrom?.jobId || "",
      firstFramePath: entry.keyframeFirst ? entry.shot?.keyframe_path || "" : "",
    }),
  }));
}

/** Small stable hash so shot fingerprints can be stored without bloating project JSON. */
function dramaHash(value) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * A shot's fingerprint covers everything that changes its pixels.  When the
 * shot chains from the previous one, the upstream fingerprint is folded in, so
 * re-rendering an earlier shot automatically invalidates every chained shot
 * after it without any extra bookkeeping.
 */
export function dramaShotFingerprint(project, shot, upstreamFingerprint = "", isChained = shot?.chain !== false) {
  const model = project?.model || {};
  const keyframeFirst = Boolean(shot?.keyframe_first && shot?.keyframe_path);
  const { width, height } = alignedResolution(project?.aspect, project?.megapixels);
  const characters = (shot.character_ids || [])
    .map((id) => (project?.characters || []).find((item) => item.id === id))
    .filter(Boolean);
  const scene = (project?.scenes || []).find((item) => item.id === shot.scene_id);
  const refs = [...characters, scene]
    .map((item) => item?.ref_path || "")
    .filter(Boolean)
    .filter((path, index, list) => list.indexOf(path) === index);
  const refmods = characters
    .map((item) => String(item.refmod || "").trim())
    .filter(Boolean);
  const upscale = dramaChainedUpscale(project);
  const parts = [
    "drama-shot-v1",
    composeShotPrompt(project, shot),
    String(shot.negative_prompt || "").trim(),
    String(alignFramesUp(Math.round(dramaShotSeconds(shot) * 24))),
    shot.seed ?? "", shot.steps ?? "", shot.cfg ?? "",
    String(width), String(height),
    project?.precision || "", project?.audio || "",
    model.checkpoint || "", model.preset || "", model.text_encoder || "",
    JSON.stringify(model.loras || []), model.knots || "", model.shift || "",
    model.sampler || "", model.steps ?? "", model.cfg ?? "", model.spark !== false,
    JSON.stringify(String(model.quant || "").split(/\s+/).filter(Boolean)),
    JSON.stringify(refs), JSON.stringify(refmods),
    upscale.enabled ? JSON.stringify(upscale) : "",
    isChained && !keyframeFirst ? "chain-on" : "chain-off",
    keyframeFirst ? String(shot?.keyframe_path || "") : "",
    upstreamFingerprint,
  ];
  return dramaHash(parts.join("\u0001"));
}

/**
 * Plan a whole-episode render: shots with a valid, matching output are reused,
 * the rest are queued as individual shot jobs.  This is the B-plan entry point.
 */
export function planDramaRender(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const entries = [];
  let upstream = "";
  let upstreamPending = false;
  for (const shot of shots) {
    const chain = entries.length > 0 && shot.chain !== false && !shot.keyframe_first;
    const fingerprint = dramaShotFingerprint(project, shot, chain ? upstream : "", chain);
    const reusable = Boolean(
      !(chain && upstreamPending)
      && shot.output_path
      && shot.output_fingerprint
      && shot.output_fingerprint === fingerprint
      && !["failed", "canceled", "interrupted", "stale"].includes(shot.status)
    );
    entries.push({ shot, index: entries.length, fingerprint, reusable, chain });
    upstream = fingerprint;
    upstreamPending = !reusable;
  }
  return {
    entries,
    pending: entries.filter((entry) => !entry.reusable).map((entry) => entry.shot.id),
    reusableCount: entries.filter((entry) => entry.reusable).length,
    total: entries.length,
  };
}

/**
 * Summarize how many shots would be generated (or regenerated) for the current
 * project state. This makes the hidden cascade cost of chained shots visible
 * before the user submits a whole-episode render.
 */
export function dramaRerunImpact(project) {
  const plan = planDramaRender(project);
  const pending = plan.pending;
  const first = pending.length
    ? plan.entries.find((entry) => entry.shot.id === pending[0])?.index + 1
    : 0;
  const last = pending.length
    ? plan.entries.find((entry) => entry.shot.id === pending[pending.length - 1])?.index + 1
    : 0;
  return {
    total: plan.total,
    reusableCount: plan.reusableCount,
    pendingCount: pending.length,
    first,
    last,
  };
}

export function markStaleDramaShots(project) {
  const staleIds = new Set(
    planDramaRender(project).entries
      .filter((entry) => (
        !entry.reusable
        && entry.shot.output_url
        && !ACTIVE_DRAMA_STATUSES.includes(entry.shot.status || "")
      ))
      .map((entry) => entry.shot.id)
  );
  if (!staleIds.size) return project;
  return {
    ...project,
    shots: (project.shots || []).map((shot) => (
      staleIds.has(shot.id) ? { ...shot, status: "draft" } : shot
    )),
  };
}

export function dramaShotFingerprintMap(project) {
  const map = new Map();
  for (const entry of planDramaRender(project).entries) {
    map.set(entry.shot.id, entry.fingerprint);
  }
  return map;
}

export function dramaStoryboardInputChanged(previous, next) {
  const before = planDramaRender(previous).entries;
  const after = planDramaRender(next).entries;
  if (before.length !== after.length) return true;
  return after.some((entry, index) => (
    entry.shot.id !== before[index].shot.id
    || entry.fingerprint !== before[index].fingerprint
  ));
}

/** Build a low-cost still-frame job for a shot, used as a pre-render consistency check. */
export function buildKeyframePayload(project, shot, models) {
  const preset = resolveQuickPreset("image", 6, models, project.precision || "int8");
  const presetBase = preset.base && isDramaImageModel(preset.base) && !/ideogram/i.test(dramaModelText(preset.base))
    ? preset.base
    : null;
  const fallback = pickDramaImageModel(models);
  const checkpoint = presetBase?.path || fallback?.path || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，无法试拍关键帧。");
  }
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const characters = (shot.character_ids || [])
    .map((id) => project.characters.find((item) => item.id === id))
    .filter(Boolean);
  const scene = project.scenes.find((item) => item.id === shot.scene_id);
  const refs = [...characters, scene]
    .filter((item) => item?.ref_path)
    .map((item) => item.ref_path)
    .filter((path, index, list) => list.indexOf(path) === index)
    .slice(0, 8)
    .map((path) => ({ path, name: basename(path), kind: "image" }));
  return {
    mode: "image",
    origin: "drama",
    drama_project_id: project?.id || "",
    precision: preset.precision,
    prompt: composeShotPrompt(project, shot),
    negative_prompt: "低清晰度，畸形，多余肢体，错误手指，文字，字幕，标志，水印，模糊",
    checkpoint,
    preset: "",
    text_encoder: preset.textEncoder?.path || "",
    image_vae: "",
    width,
    height,
    frames: 1,
    sampler: preset.recipe?.sampler || "euler",
    steps: Math.round(Number(preset.steps) || 6),
    cfg: Number(preset.recipe?.cfg) || 1,
    seed: shot.seed ?? -1,
    spark: true,
    audio: "none",
    refs,
    loras: [],
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
    watermark_enabled: false,
  };
}

export function buildExtensionPayload(project, extension) {
  if (!extension?.source_path) throw new Error("请先上传前续视频。");
  if (Number(extension.seconds) < 2) throw new Error("续写时长建议至少 2 秒，以容纳 39 帧连续性锚点。");
  const base = videoBasePayload(project);
  if (!base.checkpoint) throw new Error("请先选择视频主模型。");
  return {
    ...base,
    prompt: composeExtensionPrompt(project, extension),
    frames: alignFramesUp(Math.round(Math.max(2, Number(extension.seconds) || 5) * 24)),
    extend_clip: extension.source_path,
    extend_frames: "39",
    extend_at: null,
    extend_no_audio: false,
    extend_soft: false,
    refs: [
      ...(project.characters || []).filter((item) => (extension.character_ids || []).includes(item.id)),
      (project.scenes || []).find((item) => item.id === extension.scene_id),
    ]
      .filter((item) => item?.ref_path)
      .map((item) => ({ path: item.ref_path, name: basename(item.ref_path), kind: "image" })),
    refmods: (project.characters || [])
      .filter((item) => (extension.character_ids || []).includes(item.id))
      .map((item) => String(item.refmod || "").trim())
      .filter(Boolean),
  };
}

function jobTargetStatus(job) {
  if (job?.status === "completed") return "ready";
  if (job?.status === "failed") return "failed";
  if (["canceled", "interrupted"].includes(job?.status)) return job.status;
  return "generating";
}

export function patchDramaProjectForJob(project, watch, job, adopted = null) {
  const status = jobTargetStatus(job);
  if (watch.type === "shot") {
    // 每个镜头只保存自己的单镜片段与生成指纹，整集 URL 永远不写进镜头。
    const currentFingerprint = dramaShotFingerprintMap(project).get(watch.targetId) || "";
    const expectedFingerprint = String(watch.expectedFingerprint || currentFingerprint);
    const fingerprint = status === "ready" && adopted
      ? expectedFingerprint
      : "";
    const staleOutput = Boolean(
      status === "ready"
      && adopted
      && watch.expectedFingerprint
      && currentFingerprint !== expectedFingerprint
    );
    const renderFingerprints = { ...(project.render_fingerprints || {}) };
    delete renderFingerprints[watch.targetId];
    return {
      ...project,
      render_fingerprints: renderFingerprints,
      shots: project.shots.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              status: status === "ready" ? (staleOutput ? "draft" : "rendered") : status,
              job_id: job.id,
              ...(adopted ? {
                output_url: adopted.url,
                output_path: adopted.path,
                output_name: adopted.name,
                source_job_id: job.id,
                ...(fingerprint ? { output_fingerprint: fingerprint } : {}),
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "keyframe") {
    return {
      ...project,
      shots: project.shots.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              keyframe_status: status,
              keyframe_job_id: job.id,
              ...(adopted ? {
                keyframe_url: adopted.url,
                keyframe_path: adopted.path,
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "asset") {
    const key = watch.assetKind === "scene" ? "scenes" : "characters";
    return {
      ...project,
      [key]: project[key].map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              status: status === "ready" ? "ready" : status,
              generation_job_id: job.id,
              ...(adopted ? {
                ref_path: adopted.path,
                ref_url: adopted.url,
                source_job_id: job.id,
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "extension") {
    return {
      ...project,
      extensions: project.extensions.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              status: status === "ready" ? "completed" : status,
              job_id: job.id,
              ...(adopted ? {
                output_url: adopted.url,
                output_path: adopted.path,
                output_name: adopted.name,
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  // 历史整集 --shots 任务的 watcher 恢复路径：只更新项目级字段，不覆盖单镜片段。
  return {
    ...project,
    render_job_id: job.id,
    render_status: status === "ready" ? "completed" : status,
    ...(adopted ? { render_output_url: adopted.url } : {}),
    updated_at: new Date().toISOString(),
  };
}
