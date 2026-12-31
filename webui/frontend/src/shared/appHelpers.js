import { useCallback, useEffect, useState } from "react";
import { api, ASPECTS, alignedResolution, nearestAlignedFrames, toast, withDefaultVideoDecodeQuant } from "./api.js";
import { resolveQuickPreset, loraModifierForPrecision } from "./modelPresets.js";
import { getWorkflow } from "./workflows.js";
import { formatExtraLoras } from "./paramParsers.js";
import { useI18n } from "../i18n/i18n.jsx";

/** 短剧工作区产出的任务。 */
export function isDramaOriginJob(job) {
  return job?.origin === "drama" || job?.params?.origin === "drama";
}

/** 短剧分镜与续写任务的参数是项目内镜头快照，不适合带回创作台复用。 */
export function isDramaStoryboardJob(job) {
  if (!isDramaOriginJob(job)) return false;
  const params = job?.params || {};
  return Boolean(
    (Array.isArray(params.storyboard) && params.storyboard.length)
    || params.extend_clip
  );
}

/** 找到短剧任务对应的原分集，供「回到短剧」直接打开。 */
export function dramaProjectIdForJob(job) {
  return String(job?.params?.drama_project_id || job?.drama_project_id || "").trim();
}

export function workflowPatch(workflowId) {
  const flow = getWorkflow(workflowId);
  return {
    workflow: flow.id,
    mode: flow.mode,
    storyboardEnabled: Boolean(flow.storyboard),
    ...(flow.extend ? {} : {
      extendClip: "",
      extendClipName: "",
      extendClipUrl: "",
      extendFrames: "",
      extendAt: "",
      extendSide: "",
      extendNoAudio: false,
      extendSoft: false,
    }),
    ...(flow.edit ? {} : {
      canvas: "",
      mask: "",
      maskInvert: false,
      maskGrow: "",
      maskFeather: "",
      denoise: "",
      diffDiffusion: "",
      colorMatch: "",
      controlnet: "",
      controlnetStrength: "",
      controlnetStart: "",
      controlnetEnd: "",
      control: "",
      facefix: false,
    }),
    ...(flow.id === "character" ? {} : { refmods: "" }),
    ...(flow.dub ? {} : { dub: "", dubName: "", dubUrl: "" }),
    ...(flow.dub ? { audio: "generate" } : {}),
    ...(flow.mode !== "image" ? { imageVae: "", snapback: "" } : {}),
    ...(flow.upscale ? {} : { upscaler: "" }),
    ...(flow.id === "text" || flow.id === "frames" ? {} : { dwdAdapter: "" }),
    ...(flow.upscale ? {
      prompt: "",
      negativePrompt: "",
      checkpoint: "",
      preset: "",
      textEncoder: "",
      imageVae: "",
      storyboardEnabled: false,
      storyboard: [],
    } : {}),
  };
}

export function closestAspect(width, height) {
  const ratio = Number(width) > 0 && Number(height) > 0
    ? Number(width) / Number(height)
    : 9 / 16;
  let best = ASPECTS[0][0];
  let bestError = Infinity;
  for (const [value] of ASPECTS) {
    const [left, right] = value.split(":").map(Number);
    const candidate = left / right;
    const error = Math.abs(Math.log(candidate / ratio));
    if (error < bestError) {
      best = value;
      bestError = error;
    }
  }
  return best;
}

export function characterResolution(refs = []) {
  const video = refs.find((item) => item.kind === "video" && item.width && item.height);
  const aspect = video ? closestAspect(video.width, video.height) : "9:16";
  return { aspect, ...alignedResolution(aspect, "0.57") };
}

export function characterPipelinePatch(models, precision = "auto", refs = []) {
  const preset = resolveQuickPreset("ref2va", 6, models, precision, "character");
  const size = characterResolution(refs);
  const video = refs.find((item) => item.kind === "video" && item.duration);
  const patch = {
    mode: "ref2va",
    workflow: "character",
    customRes: true,
    customWidth: size.width,
    customHeight: size.height,
    aspect: size.aspect,
    preset: "",
    pins: "",
    keyframeUntil: "",
    sampler: "lcm",
    steps: "6",
    cfg: "1",
    spark: true,
    audio: "forced",
    quant: withDefaultVideoDecodeQuant("", "ref2va"),
    checkpoint: "",
    ...(video ? { frames: Math.min(5000, nearestAlignedFrames(video.duration * 24)) } : {}),
  };
  if (!preset.base) return patch;
  const swapLora = preset.lora;
  return {
    ...patch,
    swapLoraPath: swapLora?.path || "",
    swapLoraModifier: swapLora
      ? loraModifierForPrecision(preset.precision)
      : "",
    checkpoint: preset.base.path,
    preset: preset.preset,
    precision: preset.precision,
    sampler: preset.recipe.sampler,
    steps: String(preset.steps),
    cfg: String(preset.recipe.cfg),
    knots: preset.recipe.knots,
    shift: preset.recipe.shift,
    textEncoder: preset.textEncoder?.path || "",
    quant: withDefaultVideoDecodeQuant(preset.quant, "ref2va"),
  };
}

export function pipelineLoraMap(models, patch) {
  const next = new Map();
  for (const item of models.loras) {
    next.set(item.path, {
      checked: patch.swapLoraPath === item.path,
      strength: 1,
      modifier: patch.swapLoraPath === item.path ? patch.swapLoraModifier : "",
    });
  }
  return next;
}

export function formatCacheBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

export const EXAMPLE_MEDIA_RESET = {
  canvas: "",
  mask: "",
  denoise: "",
  diffDiffusion: "",
  controlnet: "",
  control: "",
  facefix: false,
  refmods: "",
  dub: "",
  dubName: "",
  dubUrl: "",
  extendClip: "",
  extendClipName: "",
  extendClipUrl: "",
  extendFrames: "",
  extendAt: "",
  extendSide: "",
  extendNoAudio: false,
  extendSoft: false,
  upscaleSource: "",
  upscaleSourceName: "",
  upscaleSourceKind: "",
  upscaleSourceUrl: "",
  upscaleSourceSize: 0,
  latentUpscaler: "",
  latentUpscalerMode: "split",
  latentUpscalerS1: "",
  latentUpscalerS2: "",
  latentUpscalerSplitSigma: "",
  latentUpscalerDenoise: "",
  latentUpscalerScale: "",
  latentUpscalerSize: "",
  latentUpscalerSteps: "",
  dualPassPreview: false,
  dualPassEnabled: false,
  dualPassSplitStep: "",
  dualPassSampler: "",
  dualPassSparkMode: "",
  dualPassLora: "",
  dualPassLoraStrength: "",
  dualPassExtraLoras: [],
  controlnetStrength: "",
  controlnetStart: "",
  controlnetEnd: "",
  maskInvert: false,
  maskGrow: "",
  maskFeather: "",
  lora2: "",
  lora2Strength: "",
  loraMode: "",
  extraLoras: "",
  batchCount: "1",
  batchSeedMode: "random",
  sparkTau: "",
  sparkWarmup: "",
  sparkMinRows: "",
  sparkTopk: "",
  audioFile: "",
  keepRawPrompt: false,
  colorMatch: "",
  storyboardEnabled: false,
  storyboard: [],
  name: "",
};

export function useBootstrap() {
  const { t } = useI18n();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const payload = await api(`/api/bootstrap${force ? "?refresh=1" : ""}`);
      setData(payload);
    } catch (error) {
      toast(t(error.message), "error", 6000);
    } finally {
      setLoading(false);
    }
  }, [t]);
  useEffect(() => { refresh(false); }, [refresh]);
  return { data, loading, refresh, setData };
}

export function playChime(failed = false) {
  try {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    const context = new AudioCtx();
    const now = context.currentTime;
    const notes = failed ? [330, 247] : [660, 880];
    notes.forEach((frequency, index) => {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      const start = now + index * 0.16;
      oscillator.type = "sine";
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.07, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.3);
      oscillator.connect(gain);
      gain.connect(context.destination);
      oscillator.start(start);
      oscillator.stop(start + 0.32);
    });
    window.setTimeout(() => context.close().catch(() => {}), 1200);
  } catch {
    // 浏览器限制音频自动播放时忽略提示音
  }
}

// Map precheck `fix_patch` keys (payload/snake_case) back to creative state fields.
export const FIX_PATCH_FIELD_MAP = {
  mode: "mode", workflow: "workflow", prompt: "prompt", negative_prompt: "negativePrompt",
  checkpoint: "checkpoint", preset: "preset", steps: "steps", cfg: "cfg", seed: "seed",
  sampler: "sampler", audio: "audio", spark: "spark", frames: "frames",
  guidance: "guidance", slg: "slg", spectral: "spectral",
  latent_upscaler: "latentUpscaler", upscaler: "upscaler",
  scale: "upscaleScale", lora2: "lora2", lora2_strength: "lora2Strength",
  latent_upscaler_mode: "latentUpscalerMode",
  latent_upscaler_s1: "latentUpscalerS1", latent_upscaler_s2: "latentUpscalerS2",
  latent_upscaler_split_sigma: "latentUpscalerSplitSigma",
  latent_upscaler_denoise: "latentUpscalerDenoise",
  latent_upscaler_scale: "latentUpscalerScale",
  latent_upscaler_size: "latentUpscalerSize",
  latent_upscaler_steps: "latentUpscalerSteps",
  dual_pass_preview: "dualPassPreview",
  dual_pass_enabled: "dualPassEnabled",
  dual_pass_split_step: "dualPassSplitStep",
  dual_pass_sampler: "dualPassSampler",
  dual_pass_spark_mode: "dualPassSparkMode",
  dual_pass_lora: "dualPassLora",
  dual_pass_lora_strength: "dualPassLoraStrength",
  dual_pass_extra_loras: "dualPassExtraLoras",
  controlnet_strength: "controlnetStrength",
  controlnet_start: "controlnetStart",
  controlnet_end: "controlnetEnd",
  mask_invert: "maskInvert",
  mask_grow: "maskGrow",
  mask_feather: "maskFeather",
  lora_mode: "loraMode",
  extra_loras: "extraLoras",
  batch_count: "batchCount",
  batch_seed_mode: "batchSeedMode",
  spark_tau: "sparkTau",
  spark_warmup: "sparkWarmup",
  spark_min_rows: "sparkMinRows",
  spark_topk: "sparkTopk",
  audio_file: "audioFile",
  keep_raw_prompt: "keepRawPrompt",
  color_match: "colorMatch",
  canvas: "canvas", mask: "mask", denoise: "denoise",
  facefix: "facefix", controlnet: "controlnet", control: "control",
  pins: "pins", keyframe_until: "keyframeUntil", knots: "knots", shift: "shift",
  window_frames: "windowFrames", window_overlap: "windowOverlap",
  window_rope: "windowRope", window_blend: "windowBlend",
  video_codec: "videoCodec", metadata: "metadata", refiner_residency: "refinerResidency",
  extend_frames: "extendFrames", extend_at: "extendAt", extend_side: "extendSide",
  extend_no_audio: "extendNoAudio", extend_soft: "extendSoft",
  crf: "crf", pix_fmt: "pixFmt", ref_tokens: "refTokens", name: "name",
  video_vae: "videoVae", video_vae_decode: "videoVaeDecode", audio_vae: "audioVae",
  video_preset: "videoPreset", preview: "previewMode", remake: "remake",
  image_vae: "imageVae", snapback: "snapback",
  from_path: "fromPath", request_path: "requestPath", save_request: "saveRequest",
  decode: "decode", stop_after_step: "stopAfterStep", stop_preview: "stopPreview",
  resume_step: "resumeStep",
  step_cache_thresh: "stepCacheThresh", step_cache_alpha: "stepCacheAlpha",
  reuse: "reuse", reuse_blocks: "reuseBlocks", reuse_anchor: "reuseAnchor",
  reuse_schedule: "reuseSchedule", prefix_noise_aug: "prefixNoiseAug",
  strict_fastpath: "strictFastpath", guides: "guides",
  chained_upscale: "chainedUpscale",
  chunk_enabled: "upscaleChunkEnabled", chunk_seconds: "upscaleChunkSeconds",
  chunk_threshold: "upscaleChunkThreshold",
};

export function payloadFixToCreative(patch) {
  const next = {};
  for (const [key, value] of Object.entries(patch || {})) {
    if (key === "storyboard") {
      next.storyboard = Array.isArray(value) ? value : [];
      next.storyboardEnabled = Array.isArray(value) && value.length > 0;
      continue;
    }
    if (key === "extend_clip") {
      next.extendClip = value || "";
      next.extendClipName = "";
      next.extendClipUrl = "";
      continue;
    }
    if (key === "extend_at") {
      next.extendAt = value === null || value === undefined ? "" : value;
      continue;
    }
    if (key === "extra_loras") {
      next.extraLoras = formatExtraLoras(value);
      continue;
    }
    if (["dials", "refmods", "quant"].includes(key) && Array.isArray(value)) {
      next[FIX_PATCH_FIELD_MAP[key] || key] = value.join(" ");
      continue;
    }
    const mapped = FIX_PATCH_FIELD_MAP[key];
    if (mapped) next[mapped] = value;
  }
  return next;
}
