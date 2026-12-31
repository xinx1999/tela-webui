import { DEFAULT_CHAINED_UPSCALE } from "../creator/UpscalePanel.jsx";

import { DEFAULT_VIDEO_MEGAPIXELS, basename, normalizeMegapixels } from "../shared/api.js";

import { numberText, quickImageModel, quickVideoModel, text } from "./dramaModelUtils.js";

import { dramaId, dramaShotSeconds, recomputeShotChain } from "./dramaShotUtils.js";

// Project, episode, character, scene, shot and example factories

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
    sheet_quality: "standard",
    image_model: quickImageModel(models),
    model: quickVideoModel(models, precision),
    chained_upscale: { ...DEFAULT_CHAINED_UPSCALE },
    qc_gate: true,
    require_keyframe_all: false,
    preview_refine: false,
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
    sheet_quality: ["draft", "standard", "hd"].includes(source.sheet_quality)
      ? source.sheet_quality
      : base.sheet_quality,
    image_model: source.image_model ? clone(source.image_model) : { ...base.image_model },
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
    hairstyle: "",
    voice: "",
    style: "",
    lock_fields: "",
    flex_fields: "",
    wardrobe: "",
    looks: [],
    ref_views: {},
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
    anchor: !previous,
    keyframe_first: false,
    character_ids: [],
    scene_id: "",
    wardrobe: "",
    entry_state: "",
    exit_state: "",
    transition: "",
    risk_flags: [],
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
    qc_code: "",
    qc_note: "",
    rerun_count: 0,
  };
}

/**
 * A stable continuity signature for automatic chaining. Shots are chained by
 * default only when they share the same scene and the same cast; scene or cast
 * changes are treated as a natural cut boundary unless the user forces a chain.
 */

export function stripAiPreviewShotFields(shot) {
  const { character_names: _characterNames, scene_name: _sceneName, ...rest } = shot;
  return rest;
}

/** Build an editable shot from AI storyboard output, preserving blueprint fields. */
export function shotFromAiBlueprint(raw, index = 0) {
  const risks = Array.isArray(raw?.risk_flags)
    ? raw.risk_flags
    : String(raw?.risk_flags || "").split(/[、,，/]/);
  return {
    ...createShot(index > 0 ? { seconds: raw?.seconds } : null),
    prompt: String(raw?.prompt || "").slice(0, 4000),
    seconds: dramaShotSeconds({ seconds: raw?.seconds }),
    character_ids: Array.isArray(raw?.character_ids) ? raw.character_ids : [],
    scene_id: String(raw?.scene_id || ""),
    character_names: Array.isArray(raw?.character_names) ? raw.character_names : [],
    scene_name: String(raw?.scene_name || ""),
    entry_state: String(raw?.entry_state || "").slice(0, 600),
    exit_state: String(raw?.exit_state || "").slice(0, 600),
    transition: String(raw?.transition || "").slice(0, 300),
    wardrobe: String(raw?.wardrobe || "").slice(0, 300),
    risk_flags: risks.map((item) => String(item || "").trim()).filter(Boolean).slice(0, 8),
  };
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
