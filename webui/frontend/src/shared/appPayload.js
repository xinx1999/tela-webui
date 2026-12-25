import {
  basename, countPromptBeats, H3_MAX_SINGLE_PASS_FRAMES,
  recommendedLongVideoBeats, uploadPreviewUrl, usesImageBuiltinSchedule,
} from "./api.js";
import { isCharacterSwapModel } from "./modelPresets.js";
import { DEFAULT_CHAINED_UPSCALE } from "../creator/UpscalePanel.jsx";
import { neutralizeTemplatePlaceholders } from "../storyboard/storyboard.js";
import { parseExtraLoras } from "./paramParsers.js";

// 创作台提交载荷与本地校验：纯函数，便于独立测试。
export function buildChainedUpscalePayload(config) {
  const source = config && typeof config === "object" ? config : {};
  const chained = { ...DEFAULT_CHAINED_UPSCALE, ...source };
  const upscalerText = String(chained.upscaler || "").toLowerCase();
  const family = upscalerText.includes("seedvr2")
    ? "seedvr2"
    : upscalerText.includes("relayvsr")
      ? "relayvsr"
      : "custom";
  return {
    enabled: Boolean(source.enabled),
    upscaler: chained.upscaler,
    scale: chained.scale,
    upscaler_quant: chained.upscaler_quant,
    upscaler_seed: chained.upscaler_seed === "-1" ? "" : (chained.upscaler_seed ?? ""),
    upscaler_vae: chained.upscaler_vae,
    chunk_enabled: chained.chunk_enabled,
    chunk_seconds: chained.chunk_seconds,
    chunk_threshold: chained.chunk_threshold,
    ...(family === "relayvsr" ? {
      upscaler_detail: chained.upscaler_detail,
      upscaler_interval: chained.upscaler_interval,
    } : {}),
    ...(family === "seedvr2" ? {
      upscaler_color_fix: chained.upscaler_color_fix,
      upscaler_batch: chained.upscaler_batch,
      upscaler_overlap: chained.upscaler_overlap,
      upscaler_tile: chained.upscaler_tile,
      upscaler_tile_overlap: chained.upscaler_tile_overlap,
      upscaler_noise: chained.upscaler_noise,
    } : {}),
  };
}

// 非专家（精简）模式下隐藏的字段，提交与预检一律按初始默认值处理，避免旧状态残留暗中生效。
const NON_EXPERT_FIELD_DEFAULTS = {
  loraMode: "", lora2: "", lora2Strength: "", extraLoras: "",
  platoKey: "",
  pins: "", keyframeUntil: "",
  guidance: "", slg: "", spectral: "", diffDiffusion: "", dials: "",
  latentUpscaler: "", latentUpscalerMode: "split",
  latentUpscalerS1: "", latentUpscalerS2: "", latentUpscalerSplitSigma: "",
  latentUpscalerDenoise: "", latentUpscalerScale: "", latentUpscalerSize: "", latentUpscalerSteps: "",
  dualPassEnabled: false, dualPassSplitStep: "", dualPassSampler: "",
  dualPassSparkMode: "", dualPassLora: "", dualPassLoraStrength: "", dualPassExtraLoras: [],
  refMask: "", refVlmDrop: "", refCache: "",
  pixFmt: "", videoPreset: "", previewMode: "", metadata: "", name: "",
  videoVae: "", videoVaeDecode: "", audioVae: "", stepCache: "",
  windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
  cudaGraph: "auto", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "",
  preloadCodecs: "", refinerResidency: "",
  sparkTau: "", sparkWarmup: "", sparkMinRows: "", sparkTopk: "",
  fromPath: "", requestPath: "", saveRequest: "", decode: "",
  stopAfterStep: "", stopPreview: "", resumeStep: "", saveDtype: "",
  stepCacheThresh: "", stepCacheAlpha: "", reuse: "", reuseBlocks: "",
  reuseAnchor: "", reuseSchedule: "", prefixNoiseAug: "", strictFastpath: "", guides: "",
  audioFile: "", keepRawPrompt: false, colorMatch: "", remake: "",
  controlnet: "", controlnetStrength: "", controlnetStart: "", controlnetEnd: "",
  control: "", facefix: false,
  extraArgs: "",
};

/**
 * 精简模式下返回仅保留常规参数的有效 creative；专家模式（creative.expertMode）原样返回。
 * 只在前端提交/预检入口调用，buildRenderPayload 本身保持纯序列化不变。
 */
export function creativeForSubmission(creative) {
  if (!creative || creative.expertMode) return creative;
  const chained = { ...DEFAULT_CHAINED_UPSCALE, ...(creative.chainedUpscale || {}) };
  return {
    ...creative,
    ...NON_EXPERT_FIELD_DEFAULTS,
    refTokens: /codec/i.test(String(creative.refTokens || "")) ? creative.refTokens : "",
    chainedUpscale: {
      ...DEFAULT_CHAINED_UPSCALE,
      enabled: Boolean(chained.enabled),
      upscaler: chained.enabled ? (chained.upscaler || "relayvsr") : "",
      scale: String(chained.scale || "2"),
    },
  };
}

export function jobParamsUseExpertMode(params) {
  if (!params || typeof params !== "object") return false;
  const nonEmpty = (v) => v !== undefined && v !== null && v !== "" && v !== false && !(Array.isArray(v) && v.length === 0);
  return [
    "lora2", "lora_mode", "extra_loras", "plato_key", "pins", "keyframe_until",
    "guidance", "slg", "spectral", "diff_diffusion", "dials",
    "latent_upscaler", "dual_pass_enabled",
    "ref_mask", "ref_cache", "pix_fmt", "video_preset", "metadata", "name",
    "video_vae", "video_vae_decode", "audio_vae", "step_cache",
    "window_frames", "window_overlap", "window_blend", "swiglu_quant", "spark_reblock_reuse",
    "gpu_limit", "qkv_chunk", "preload_codecs", "refiner_residency",
    "spark_tau", "spark_warmup", "spark_min_rows", "spark_topk",
    "from_path", "request_path", "save_request", "decode",
    "stop_after_step", "stop_preview", "resume_step", "save_dtype",
    "step_cache_thresh", "step_cache_alpha", "reuse", "reuse_blocks",
    "reuse_anchor", "reuse_schedule", "prefix_noise_aug", "strict_fastpath", "guides",
    "audio_file", "color_match", "remake", "controlnet", "control", "facefix", "extra_args",
  ].some((key) => nonEmpty(params[key]))
    || (Array.isArray(params.dials) && params.dials.length > 0);
}

export function buildRenderPayload({ creative, resolution, effectiveFrames, refs, firstFrame, lastFrame, selectedLoras }) {
    const mode = creative.mode;
    if (creative.workflow === "upscale" || mode === "upscale") {
      const upscalerText = String(creative.upscaler || "").toLowerCase();
      const family = upscalerText.includes("seedvr2")
        ? "seedvr2"
        : upscalerText.includes("relayvsr")
          ? "relayvsr"
          : "custom";
      return {
        kind: "upscale",
        source: creative.upscaleSource,
        source_name: creative.upscaleSourceName,
        source_url: creative.upscaleSourceUrl,
        upscaler: creative.upscaler,
        scale: creative.upscaleScale || "2",
        upscaler_quant: creative.upscaleQuant || "auto",
        upscaler_seed: creative.upscaleSeed === "-1" ? "" : (creative.upscaleSeed ?? ""),
        upscaler_vae: creative.upscaleVae.trim(),
        chunk_enabled: creative.upscaleChunkEnabled !== false,
        chunk_seconds: String(creative.upscaleChunkSeconds || "30").trim(),
        chunk_threshold: String(creative.upscaleChunkThreshold || "45").trim(),
        watermark_enabled: creative.watermarkEnabled !== false,
        watermark_text: String(creative.watermarkText || "xin").trim() || "xin",
        watermark_image: creative.watermarkImage !== false,
        watermark_video: creative.watermarkVideo !== false,
        ...(family === "relayvsr" ? {
          upscaler_detail: creative.upscaleDetail,
          upscaler_interval: creative.upscaleInterval,
        } : {}),
        ...(family === "seedvr2" ? {
          upscaler_color_fix: creative.upscaleColorFix,
          upscaler_batch: creative.upscaleBatch,
          upscaler_overlap: creative.upscaleOverlap,
          upscaler_tile: creative.upscaleTile,
          upscaler_tile_overlap: creative.upscaleTileOverlap,
          upscaler_noise: creative.upscaleNoise,
        } : {}),
      };
    }
    const prequantized = /int4|w4a4|nvfp4/i.test(basename(creative.checkpoint || ""));
    const normalizedLoras = selectedLoras.map((item) => ({
      ...item,
      modifier: prequantized && (!item.modifier || item.modifier === "fold") ? "branch" : item.modifier,
    }));
    const cleanPrompt = neutralizeTemplatePlaceholders(creative.prompt.trim());
    const cleanNegativePrompt = neutralizeTemplatePlaceholders(creative.negativePrompt.trim());
    const stepCount = Math.max(1, Math.round(Number(creative.steps) || 6));
    const payload = {
      mode,
      workflow: creative.workflow,
      precision: creative.precision,
      prompt: cleanPrompt,
      negative_prompt: cleanNegativePrompt,
      checkpoint: creative.checkpoint,
      preset: creative.preset,
      text_encoder: creative.textEncoder,
      image_vae: creative.imageVae,
      snapback: creative.snapback || "",
      video_vae: String(creative.videoVae || "").trim(),
      video_vae_decode: String(creative.videoVaeDecode || "").trim(),
      audio_vae: String(creative.audioVae || "").trim(),
      video_preset: creative.videoPreset || "",
      preview: creative.previewMode || "",
      remake: creative.remake || "",
      width: resolution.width,
      height: resolution.height,
      frames: mode === "image" ? 1 : effectiveFrames,
      sampler: creative.sampler,
      steps: stepCount,
      auto_schedule: usesImageBuiltinSchedule(
        mode,
        stepCount,
        creative.sampler,
        creative.knots,
        creative.shift,
      ),
      cfg: Number(creative.cfg) || 1,
      seed: creative.seed === "" || creative.seed == null ? -1 : Math.round(Number(creative.seed)),
      spark: creative.spark,
      spark_tau: String(creative.sparkTau ?? "").trim(),
      spark_warmup: String(creative.sparkWarmup ?? "").trim(),
      spark_min_rows: String(creative.sparkMinRows ?? "").trim(),
      spark_topk: String(creative.sparkTopk ?? "").trim(),
      audio: creative.audio,
      audio_file: String(creative.audioFile || "").trim(),
      keep_raw_prompt: Boolean(creative.keepRawPrompt),
      batch_count: String(creative.batchCount || "1").trim(),
      batch_seed_mode: String(creative.batchSeedMode || "random").trim(),
      refs: [], first_frame: "", last_frame: "",
      loras: normalizedLoras,
      lora2: String(creative.lora2 || "").trim(),
      lora2_strength: String(creative.lora2Strength ?? "").trim(),
      extra_loras: parseExtraLoras(creative.extraLoras),
      lora_mode: String(creative.loraMode || "").trim(),
      pins: creative.pins.trim(),
      keyframe_until: creative.keyframeUntil.trim(),
      knots: creative.knots.trim(),
      shift: creative.shift,
      upscaler: creative.upscaler,
      latent_upscaler: creative.latentUpscaler.trim(),
      latent_upscaler_mode: String(creative.latentUpscalerMode || "split").trim() || "split",
      latent_upscaler_s1: String(creative.latentUpscalerS1 ?? "").trim(),
      latent_upscaler_s2: String(creative.latentUpscalerS2 ?? "").trim(),
      latent_upscaler_split_sigma: String(creative.latentUpscalerSplitSigma ?? "").trim(),
      latent_upscaler_denoise: String(creative.latentUpscalerDenoise ?? "").trim(),
      latent_upscaler_scale: String(creative.latentUpscalerScale ?? "").trim(),
      latent_upscaler_size: String(creative.latentUpscalerSize ?? "").trim(),
      latent_upscaler_steps: String(creative.latentUpscalerSteps ?? "").trim(),
      dual_pass_enabled: Boolean(creative.dualPassEnabled),
      dual_pass_split_step: String(creative.dualPassSplitStep ?? "").trim(),
      dual_pass_sampler: String(creative.dualPassSampler || "").trim(),
      dual_pass_spark_mode: String(creative.dualPassSparkMode || "").trim(),
      dual_pass_lora: String(creative.dualPassLora || "").trim(),
      dual_pass_lora_strength: String(creative.dualPassLoraStrength ?? "").trim(),
      dual_pass_extra_loras: Array.isArray(creative.dualPassExtraLoras) ? creative.dualPassExtraLoras : [],
      canvas: creative.canvas.trim(),
      mask: creative.mask.trim(),
      mask_invert: Boolean(creative.maskInvert),
      mask_grow: String(creative.maskGrow ?? "").trim(),
      mask_feather: String(creative.maskFeather ?? "").trim(),
      denoise: creative.denoise.trim(),
      diff_diffusion: creative.diffDiffusion,
      color_match: String(creative.colorMatch || "").trim(),
      facefix: creative.facefix,
      controlnet: creative.controlnet.trim(),
      controlnet_strength: String(creative.controlnetStrength ?? "").trim(),
      controlnet_start: String(creative.controlnetStart ?? "").trim(),
      controlnet_end: String(creative.controlnetEnd ?? "").trim(),
      control: creative.control.trim(),
      guidance: creative.guidance.trim(),
      slg: creative.slg.trim(),
      spectral: creative.spectral.trim(),
      dials: creative.dials.split(/\s+/).filter(Boolean),
      refmods: creative.refmods.split(/\s+/).filter(Boolean),
      quant: creative.quant.split(/\s+/).filter(Boolean),
      crf: creative.crf.trim(),
      pix_fmt: creative.pixFmt,
      video_codec: creative.videoCodec,
      step_cache: creative.stepCache,
      metadata: creative.metadata,
      name: creative.name.trim(),
      ref_tokens: creative.refTokens.trim(),
      ref_mask: creative.refMask.trim(),
      ref_vlm_drop: creative.refVlmDrop,
      ref_cache: creative.refCache.trim(),
      window_frames: creative.windowFrames.trim(),
      window_overlap: creative.windowOverlap.trim(),
      window_rope: creative.windowRope,
      window_blend: creative.windowBlend.trim(),
      cuda_graph: creative.cudaGraph,
      swiglu_quant: creative.swiglu,
      spark_reblock_reuse: creative.sparkReblock,
      gpu_limit: creative.gpuLimit.trim(),
      qkv_chunk: creative.qkvChunk.trim(),
      preload_codecs: creative.preloadCodecs,
      refiner_residency: creative.refinerResidency,
      dub: creative.dub.trim(),
      plato_key: creative.platoKey.trim(),
      dwd_adapter: creative.dwdAdapter.trim(),
      from_path: String(creative.fromPath || "").trim(),
      request_path: String(creative.requestPath || "").trim(),
      save_request: String(creative.saveRequest || "").trim(),
      decode: creative.decode,
      stop_after_step: String(creative.stopAfterStep || "").trim(),
      stop_preview: String(creative.stopPreview || "").trim(),
      resume_step: String(creative.resumeStep || "").trim(),
      save_dtype: creative.saveDtype,
      step_cache_thresh: String(creative.stepCacheThresh || "").trim(),
      step_cache_alpha: String(creative.stepCacheAlpha || "").trim(),
      reuse: creative.reuse,
      reuse_blocks: String(creative.reuseBlocks || "").trim(),
      reuse_anchor: String(creative.reuseAnchor || "").trim(),
      reuse_schedule: creative.reuseSchedule,
      prefix_noise_aug: String(creative.prefixNoiseAug || "").trim(),
      strict_fastpath: creative.strictFastpath,
      guides: String(creative.guides || "").trim(),
      extra_args: String(creative.extraArgs || "").trim(),
      storyboard: creative.storyboardEnabled
        ? creative.storyboard.map((shot) => ({
            prompt: neutralizeTemplatePlaceholders(String(shot.prompt || "").trim()),
            seconds: Number(shot.seconds) || 5,
            chain: Boolean(shot.chain),
            ...(shot.seed !== undefined && shot.seed !== "" ? { seed: shot.seed } : {}),
            ...(shot.steps !== undefined && shot.steps !== "" ? { steps: shot.steps } : {}),
            ...(shot.cfg !== undefined && shot.cfg !== "" ? { cfg: shot.cfg } : {}),
            ...(String(shot.refmod || "").trim() ? { refmod: String(shot.refmod).trim() } : {}),
            ...(String(shot.negativePrompt || "").trim()
              ? { prompt_neg: neutralizeTemplatePlaceholders(String(shot.negativePrompt).trim()) }
              : {}),
          }))
        : [],
      extend_clip: creative.extendClip.trim(),
      extend_frames: creative.extendFrames.trim(),
      extend_at: creative.extendAt === "" ? null : creative.extendAt,
      extend_no_audio: creative.extendNoAudio,
      extend_soft: creative.extendSoft,
      chained_upscale: buildChainedUpscalePayload(creative.chainedUpscale),
      watermark_enabled: creative.watermarkEnabled !== false,
      watermark_text: String(creative.watermarkText || "xin").trim() || "xin",
      watermark_image: creative.watermarkImage !== false,
      watermark_video: creative.watermarkVideo !== false,
    };
    if (mode === "ref2va" || mode === "image") {
      payload.refs = refs.map((r) => ({
        path: r.path,
        name: r.name,
        kind: r.kind,
        url: uploadPreviewUrl(r.path, r.url),
      }));
    }
    if (mode === "fl2va") {
      payload.first_frame = firstFrame?.path || "";
      payload.last_frame = lastFrame?.path || "";
    }
    return payload;
}

export function validateCreative({ settings, creative, refs, firstFrame, lastFrame, effectiveFrames, models }) {
    if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先在模型路径设置中检查。");
    if (creative.workflow === "upscale" || creative.mode === "upscale") {
      if (!creative.upscaleSource) throw new Error("请先上传或从作品库选择要放大的图片或视频。");
      if (!String(creative.upscaler || "").trim()) throw new Error("请选择超分模型或别名。");
      const scale = Number(creative.upscaleScale || 2);
      if (!Number.isInteger(scale) || scale < 1 || scale > 8) {
        throw new Error("超分倍数应为 1 到 8 的整数。");
      }
      if (creative.upscaleChunkEnabled !== false) {
        const seconds = Number(creative.upscaleChunkSeconds || 30);
        const threshold = Number(creative.upscaleChunkThreshold || 45);
        if (!Number.isFinite(seconds) || seconds < 5 || seconds > 600) {
          throw new Error("分块时长应在 5 到 600 秒之间。");
        }
        if (!Number.isFinite(threshold) || threshold < 10 || threshold > 3600) {
          throw new Error("分块阈值应在 10 到 3600 秒之间。");
        }
      }
      return;
    }
    if (creative.chainedUpscale?.enabled && !String(creative.chainedUpscale.upscaler || "").trim()) {
      throw new Error("已开启两阶段超分，请选择第二阶段超分模型。");
    }
    const storyboardShots = creative.storyboardEnabled ? creative.storyboard : [];
    if (creative.storyboardEnabled) {
      if (creative.mode === "image") throw new Error("H3-Image 模式不支持故事板分镜。");
      if (!storyboardShots.length) throw new Error("故事板至少需要添加一个分镜。");
      if (storyboardShots.some((shot) => !String(shot.prompt || "").trim())) {
        throw new Error("故事板中还有分镜没有填写提示词。");
      }
      if (storyboardShots.length > 64) throw new Error("故事板最多支持 64 个分镜。");
    } else if (!creative.prompt.trim()) {
      throw new Error("请先填写正向提示词。");
    }
    if (creative.mode === "ref2va" && !refs.length && !String(creative.refmods || "").trim()) {
      throw new Error("Ref2VA 至少需要添加一个参考素材，或选择已烘焙的 RefMod。");
    }
    if (
      creative.workflow === "character"
      && !refs.some((ref) => ref.kind === "image")
      && !String(creative.refmods || "").trim()
    ) {
      throw new Error("视频换人需要人物参考图或角色 RefMod，不能只上传参考视频。");
    }
    if (creative.workflow === "character") {
      const sourceVideos = refs.filter((ref) => ref.kind === "video");
      if (!sourceVideos.length) {
        throw new Error("视频换人必须先上传一段带表演的参考视频。");
      }
      if (sourceVideos.length > 1) {
        throw new Error("视频换人一次只能使用一段表演参考视频。");
      }
      const selectedModel = models.checkpoints.find(
        (item) => item.path === creative.checkpoint
      );
      const selectedSwapModel = selectedModel || basename(creative.checkpoint || "");
      if (!isCharacterSwapModel(selectedSwapModel)) {
        throw new Error(
          "视频换人需要使用 H3 Ref2VA（推荐 Singularity）主模型；请回到「模型与步数」重新应用换人管线。"
        );
      }
    }
    if (creative.mode === "fl2va" && !firstFrame && !lastFrame) throw new Error("FL2VA 模式至少需要首帧或尾帧图片。");
    if (!creative.checkpoint) throw new Error("还没有可用的主模型，请先配置模型路径并选择主模型。");
    const steps = Math.round(Number(creative.steps) || 6);
    const cfg = Number(creative.cfg) || 1;
    if (steps < 1 || steps > 200) throw new Error("采样步数应在 1 到 200 之间。");
    if (cfg < 0 || cfg > 20) throw new Error("CFG 应在 0 到 20 之间。");
    if (effectiveFrames > 5000) {
      throw new Error(
        creative.storyboardEnabled
          ? "故事板总帧数过大，请控制在 5000 帧以内。"
          : "帧数过大，请控制在 5000 帧以内。"
      );
    }
    const hasExtendClip = Boolean(creative.extendClip.trim());
    const hasDub = Boolean(creative.dub.trim());
    if (hasExtendClip && creative.storyboardEnabled) {
      throw new Error("故事板分镜与视频续写暂不支持同时使用，请二选一。");
    }
    if (hasExtendClip && hasDub) {
      throw new Error("视频续写与配音视频不能同时使用。");
    }
    if (hasExtendClip && creative.canvas.trim() && !creative.extendSoft) {
      throw new Error("视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。");
    }
    if (
      !hasExtendClip
      && (creative.extendFrames.trim() || creative.extendAt !== "" || creative.extendNoAudio || creative.extendSoft)
    ) {
      throw new Error("已填写续写选项，但还没有选择前续视频。");
    }
    if (creative.workflow === "dub" && !hasDub) {
      throw new Error("配音重制需要先上传源视频。");
    }
    if (!creative.storyboardEnabled && creative.mode !== "image" && effectiveFrames > H3_MAX_SINGLE_PASS_FRAMES) {
      const promptBeats = countPromptBeats(creative.prompt);
      const recommendedBeats = recommendedLongVideoBeats(effectiveFrames);
      if (promptBeats < 2) {
        throw new Error(
          `视频约 ${(effectiveFrames / 24).toFixed(1)} 秒，超过约 22 秒单次稳定上限。请在提示词中用 || 拆成连续镜头段，建议约 ${recommendedBeats} 段，或启用分段故事板。`
        );
      }
      if (cfg > 1) {
        throw new Error("长视频分窗模式不支持 CFG > 1.0，请将 CFG 调整为 1.0。");
      }
    }
    const denoise = Number(creative.denoise);
    if (Number.isFinite(denoise) && denoise !== 0 && denoise < 1 && !creative.canvas.trim()) {
      throw new Error("局部重绘需要在画布上进行，请先提供画布素材。");
    }
    if (creative.facefix && !(creative.canvas.trim() && creative.mask.trim())) {
      throw new Error("人脸修复需要同时提供画布与遮罩。");
    }
    if (creative.pins.trim()) {
      for (const token of creative.pins.split(",")) {
        const t = token.trim().toLowerCase();
        if (t && t !== "none" && !/^f\d+$/.test(t)) throw new Error("关键帧固定仅支持 f0、f1 等帧号或 none。");
      }
    }
}
