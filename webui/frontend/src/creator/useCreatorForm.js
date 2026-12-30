import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  postJson, alignedResolution, align32,
  alignFramesUp, basename, toast, uploadPreviewUrl,
  DEFAULT_VIDEO_MEGAPIXELS, DEFAULT_VIDEO_DECODE_QUANT, defaultMegapixelsForMode, normalizeMegapixels,
  withDefaultVideoDecodeQuant, H3_FPS,
} from "../shared/api.js";
import {
  resolveQuickPreset, QUICK_MODE_LABELS, loraVisibleFor,
  loraModifierForPrecision, isCharacterSwapModel,
} from "../shared/modelPresets.js";
import { DEFAULT_WORKFLOW, getWorkflow, workflowForMode, workflowForParams } from "../shared/workflows.js";
import { DEFAULT_CHAINED_UPSCALE } from "./UpscalePanel.jsx";
import {
  workflowPatch,
  characterPipelinePatch,
  pipelineLoraMap,
  EXAMPLE_MEDIA_RESET,
  payloadFixToCreative,
  isDramaStoryboardJob,
} from "../shared/appHelpers.js";
import { buildRenderPayload, creativeForSubmission, jobParamsUseExpertMode, validateCreative } from "../shared/appPayload.js";
import { formatExtraLoras, parseControlnetSpec, parseMaskSpec } from "../shared/paramParsers.js";
import { useI18n } from "../i18n/i18n.jsx";
import { useCreatorRecipes } from "./useCreatorRecipes.js";
import {
  CREATOR_DRAFT_DELAY_MS,
  clearCreatorDraft,
  readCreatorDraft,
  serializeCreatorDraft,
  writeCreatorDraft,
} from "./creatorDraft.js";

export const DEFAULTS = {
  mode: "t2va",
  workflow: DEFAULT_WORKFLOW,
  aspect: "16:9",
  megapixels: DEFAULT_VIDEO_MEGAPIXELS,
  frames: 209,
  sampler: "euler",
  steps: 4,
  cfg: 1,
  seed: -1,
  audio: "generate",
  spark: true,
  precision: "int8",
  prompt: "", negativePrompt: "",
  watermarkEnabled: true,
  watermarkText: "xin",
  watermarkImage: true,
  watermarkVideo: true,
  checkpoint: "", preset: "", textEncoder: "", imageVae: "", snapback: "", upscaler: "", latentUpscaler: "",
  latentUpscalerMode: "split", latentUpscalerS1: "", latentUpscalerS2: "", latentUpscalerSplitSigma: "",
  latentUpscalerDenoise: "", latentUpscalerScale: "", latentUpscalerSize: "", latentUpscalerSteps: "",
  dualPassEnabled: false, dualPassSplitStep: "", dualPassSampler: "", dualPassSparkMode: "",
  dualPassLora: "", dualPassLoraStrength: "", dualPassExtraLoras: [],
  controlnetStrength: "", controlnetStart: "", controlnetEnd: "",
  maskInvert: false, maskGrow: "", maskFeather: "",
  lora2: "", lora2Strength: "", loraMode: "", extraLoras: "",
  batchCount: "1", batchSeedMode: "random",
  sparkTau: "", sparkWarmup: "", sparkMinRows: "", sparkTopk: "",
  audioFile: "", keepRawPrompt: false, colorMatch: "",
  videoVae: "", videoVaeDecode: "", audioVae: "", videoPreset: "", previewMode: "", remake: "",
  customRes: false, customWidth: 1312, customHeight: 736,
  pins: "", keyframeUntil: "", knots: "", shift: "",
  canvas: "", mask: "", denoise: "", diffDiffusion: "", controlnet: "", control: "", facefix: false,
  guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: DEFAULT_VIDEO_DECODE_QUANT,
  crf: "", pixFmt: "", videoCodec: "", stepCache: "", metadata: "", name: "",
  refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
  windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
  cudaGraph: "auto", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
  refinerResidency: "", dub: "", dubName: "", dubUrl: "", platoKey: "", dwdAdapter: "", extraArgs: "",
  fromPath: "", requestPath: "", saveRequest: "", decode: "", stopAfterStep: "", stopPreview: "",
  resumeStep: "", stepCacheThresh: "", stepCacheAlpha: "",
  reuse: "", reuseBlocks: "", reuseAnchor: "", reuseSchedule: "", prefixNoiseAug: "",
  strictFastpath: "", guides: "",
  storyboardEnabled: false, storyboard: [],
  extendClip: "", extendClipName: "", extendClipUrl: "",
  extendFrames: "", extendAt: "", extendSide: "", extendNoAudio: false, extendSoft: false,
  upscaleSource: "", upscaleSourceName: "", upscaleSourceKind: "", upscaleSourceUrl: "",
  upscaleSourceSize: 0, upscaleScale: "2", upscaleQuant: "auto", upscaleSeed: "",
  upscaleVae: "", upscaleDetail: "1", upscaleInterval: "15", upscaleColorFix: "lab",
  upscaleBatch: "0", upscaleOverlap: "2", upscaleTile: "0", upscaleTileOverlap: "64",
  upscaleNoise: "1",
  upscaleChunkEnabled: true, upscaleChunkSeconds: "30", upscaleChunkThreshold: "45",
  chainedUpscale: { ...DEFAULT_CHAINED_UPSCALE },
};

const MODE_DEFAULT_KEYS = [
  "mode", "workflow", "checkpoint", "precision", "sampler", "steps", "cfg", "spark",
  "knots", "shift", "textEncoder", "quant", "dwdAdapter", "megapixels", "storyboard",
];

function restoredModeSettings(initialDraft) {
  const restored = initialDraft?.creative;
  if (!restored) return false;
  return MODE_DEFAULT_KEYS.some((key) => (
    Object.prototype.hasOwnProperty.call(restored, key)
    && JSON.stringify(restored[key]) !== JSON.stringify(DEFAULTS[key])
  ));
}

const PREVIEW_EMPTY = {
  command: "", warnings: [], estimate: null, history: null, chainedStage: null,
  effective: null, readiness: null, conflicts: [], ignoredFields: [], error: "", loading: false,
};
const PRECHECK_EMPTY = { ok: true, errors: [], warnings: [], conflicts: [], loading: false, stale: false };

/** 首屏轻量实现，避免静态引入 storyboard/storyboard.js 带入 120KB 模板数据（A6）。 */
function storyboardFrameCount(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((total, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return total + Math.round(frames);
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return total + alignFramesUp(Math.round(seconds * H3_FPS));
  }, 0);
}

/**
 * 创作台表单状态 + payload/校验/预检（D1）：
 * App.jsx 只保留视图导航、弹窗开关和任务提交，表单逻辑集中在此 hook。
 */
export function useCreatorForm({
  settings,
  models,
  navigate,
  setDramaImport,
  onToast = toast,
}) {
  const { t } = useI18n();
  const [initialDraft] = useState(() => readCreatorDraft(DEFAULTS));
  const [creative, setCreative] = useState(() => ({ ...DEFAULTS, ...(initialDraft?.creative || {}) }));
  const [loras, setLoras] = useState(() => new Map(initialDraft?.loras || []));
  const [refs, setRefs] = useState(() => (initialDraft?.refs || []).map((item) => ({
    ...item,
    url: uploadPreviewUrl(item.path, item.url),
  })));
  const [firstFrame, setFirstFrame] = useState(() => (
    initialDraft?.firstFrame
      ? { ...initialDraft.firstFrame, url: uploadPreviewUrl(initialDraft.firstFrame.path, initialDraft.firstFrame.url) }
      : null
  ));
  const [lastFrame, setLastFrame] = useState(() => (
    initialDraft?.lastFrame
      ? { ...initialDraft.lastFrame, url: uploadPreviewUrl(initialDraft.lastFrame.path, initialDraft.lastFrame.url) }
      : null
  ));
  const [step, setStep] = useState(initialDraft?.step || 1);
  const [previewState, setPreviewState] = useState(PREVIEW_EMPTY);
  const [precheckState, setPrecheckState] = useState(PRECHECK_EMPTY);
  const fileInputRef = useRef(null);
  const previewRequest = useRef(0);
  // 当前提示词/参数所属的工作流；切换工作流后点「下一步」时据此清空上一工作流的数据。
  const workflowDraftRef = useRef(creative.workflow || DEFAULTS.workflow);
  const draftTimerRef = useRef(null);
  const draftLatestRef = useRef("");
  const draftSuppressedRef = useRef("");

  const set = useCallback((patch) => setCreative((prev) => ({ ...prev, ...patch })), []);

  // 模型目录变化时同步 LoRA 选择清单；工作流切换时取消不兼容的 LoRA。
  useEffect(() => {
    if (!Array.isArray(models?.loras) || !models.loras.length) return;
    setLoras((previous) => {
      const next = new Map();
      for (const item of models.loras) {
        const prev = previous.get(item.path);
        next.set(item.path, {
          checked: prev?.checked || false,
          strength: prev?.strength ?? 1.0,
          modifier: prev?.modifier || "",
          sigma: prev?.sigma || "",
          blocks: prev?.blocks || "",
        });
      }
      return next;
    });
  }, [models]);

  useEffect(() => {
    const snapshot = serializeCreatorDraft({
      creative, loras, refs, firstFrame, lastFrame, step,
    });
    draftLatestRef.current = snapshot;
    if (snapshot === draftSuppressedRef.current) return undefined;
    draftSuppressedRef.current = "";
    window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = window.setTimeout(() => {
      writeCreatorDraft(snapshot);
      draftTimerRef.current = null;
    }, CREATOR_DRAFT_DELAY_MS);
    return () => window.clearTimeout(draftTimerRef.current);
  }, [creative, loras, refs, firstFrame, lastFrame, step]);

  useEffect(() => {
    const flush = () => {
      const snapshot = draftLatestRef.current;
      if (snapshot && snapshot !== draftSuppressedRef.current) writeCreatorDraft(snapshot);
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, []);

  const clearDraft = useCallback(() => {
    const snapshot = serializeCreatorDraft({
      creative, loras, refs, firstFrame, lastFrame, step,
    });
    draftSuppressedRef.current = snapshot;
    window.clearTimeout(draftTimerRef.current);
    draftTimerRef.current = null;
    clearCreatorDraft();
  }, [creative, loras, refs, firstFrame, lastFrame, step]);

  useEffect(() => {
    setLoras((previous) => {
      let changed = false;
      const next = new Map(previous);
      for (const [path, value] of next) {
        const item = models.loras.find((candidate) => candidate.path === path);
        if (item && value.checked && !loraVisibleFor(creative, item.name)) {
          next.set(path, { ...value, checked: false });
          changed = true;
        }
      }
      return changed ? next : previous;
    });
  }, [creative, models, loras]);

  const applyModeDefault = useCallback((mode, {
    notify = false,
    workflowId = "",
    refsOverride = null,
    precisionOverride = "",
  } = {}) => {
    const flow = getWorkflow(workflowId || workflowForMode(mode));
    // 视频工作流（文生视频 / 首尾帧 / 参考生视频 / 兼容视频流程）统一默认 INT8 高画质 + 4 步极速配方；
    // 图片创作保持 6 步，视频换人保持 Pika 6 步换人管线。
    const isVideoFlow = ["t2va", "fl2va", "ref2va"].includes(mode) && flow.id !== "character";
    const precision = precisionOverride || (isVideoFlow ? "int8" : (creative.precision || "int8"));
    if (flow.id === "character") {
      const patch = characterPipelinePatch(models, "auto", refsOverride || refs);
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        ...patch,
        quant: withDefaultVideoDecodeQuant(patch.quant, mode),
        megapixels: defaultMegapixelsForMode(flow.mode),
      }));
      setLoras(pipelineLoraMap(models, patch));
      const modelsReady = Array.isArray(models?.checkpoints) && models.checkpoints.length > 0;
      if (!patch.checkpoint && notify && modelsReady) {
        onToast(t("未找到可用于视频换人的 H3 Ref2VA / Singularity 主模型。"), "warning", 8000);
      }
      return Boolean(patch.checkpoint);
    }
    const preset = resolveQuickPreset(
      mode,
      mode === "image" ? 6 : 4,
      models,
      precision,
      flow.id
    );
    if (!preset.base) {
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        ...(mode === "image" ? { storyboard: [], steps: "6" } : { steps: "4" }),
        quant: withDefaultVideoDecodeQuant(prev.quant, mode),
        megapixels: defaultMegapixelsForMode(flow.mode),
      }));
      if (notify) {
        const label = mode === "image"
          ? t("INT8 图片主模型（minimax_h3_image_pruned_int8）")
          : t("{precision} 预设主模型", { precision: precision.toUpperCase() });
        onToast(t("当前模型目录没有适合「{mode}」的 {label}，请手动选择。", {
          mode: t(QUICK_MODE_LABELS[mode] || mode),
          label,
        }), "warning", 5000);
      }
      return false;
    }
    setCreative((prev) => ({
      ...prev,
      ...workflowPatch(flow.id),
      checkpoint: preset.base.path,
      preset: "",
      precision: preset.precision,
      sampler: preset.recipe.sampler,
      steps: String(preset.steps || 4),
      cfg: String(preset.recipe.cfg),
      spark: true,
      knots: preset.recipe.knots,
      shift: preset.recipe.shift,
      textEncoder: preset.textEncoder?.path || "",
      quant: withDefaultVideoDecodeQuant(preset.quant, mode),
      dwdAdapter: "",
      ...(mode === "image" ? { storyboard: [] } : {}),
      megapixels: defaultMegapixelsForMode(flow.mode),
    }));
    const next = new Map();
    for (const item of models.loras) {
      next.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    if (preset.lora) {
      next.set(preset.lora.path, {
        checked: true,
        strength: 1,
        modifier: loraModifierForPrecision(preset.precision),
      });
    }
    setLoras(next);
    return true;
  }, [creative.precision, models, refs, onToast, t]);

  const applyWorkflow = useCallback((workflowId) => {
    const flow = getWorkflow(workflowId);
    // 仅切换所选工作流，保留当前表单数据；点「下一步」时由 confirmWorkflowSwitch
    // 统一清空上一个工作流的提示词与参数，避免在卡片间浏览时误清空。
    if (flow.upscale) {
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        mode: "upscale",
        workflow: "upscale",
        checkpoint: "",
        prompt: "",
        negativePrompt: "",
        upscaler: prev.upscaler || "relayvsr",
        storyboardEnabled: false,
        storyboard: [],
      }));
      setRefs([]);
      setFirstFrame(null);
      setLastFrame(null);
      const next = new Map();
      for (const item of models.loras) {
        next.set(item.path, { checked: false, strength: 1, modifier: "" });
      }
      setLoras(next);
      return;
    }
    const leavingUpscale = creative.workflow === "upscale" || creative.mode === "upscale";
    const changesSwapPipeline = flow.id === "character" || creative.workflow === "character";
    if (creative.mode === flow.mode && !changesSwapPipeline) {
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        ...(leavingUpscale ? { upscaler: "" } : {}),
      }));
      return;
    }
    applyModeDefault(flow.mode, { workflowId: flow.id, notify: true });
    if (leavingUpscale) {
      setCreative((prev) => ({ ...prev, upscaler: "" }));
    }
  }, [applyModeDefault, creative.mode, creative.workflow, models]);

  const applyExample = useCallback((example, promptLanguage) => {
    if (!example) return;
    if (example.workflow === "storyboard" || example.workflow === "extend") {
      setDramaImport({
        kind: "example",
        example,
        token: `example-${example.id || example.workflow}-${Date.now()}`,
      });
      navigate("drama");
      onToast(t("已在新短剧项目中导入「{title}」，可继续补充角色、场景与分镜。", { title: example.title }), "success", 6200);
      return;
    }
    const exampleWorkflowId = getWorkflow(example.workflow || "text").id;
    applyWorkflow(exampleWorkflowId);
    workflowDraftRef.current = exampleWorkflowId;
    const exampleMode = getWorkflow(example.workflow || "text").mode;
    const examplePrompt = promptLanguage === "en"
      ? (example.prompt || example.promptZh || "")
      : (example.promptZh || example.prompt || "");
    setCreative((previous) => ({
      ...previous,
      ...EXAMPLE_MEDIA_RESET,
      ...(example.creative || {}),
      megapixels: normalizeMegapixels(exampleMode, example.creative?.megapixels),
      prompt: examplePrompt,
      negativePrompt: "",
    }));
    setRefs([]);
    setFirstFrame(null);
    setLastFrame(null);
    setStep(1);
    navigate("create");
    onToast(t("已套用「{title}」。请按示例清单上传本机素材，主模型与采样预设保持你当前的选择。", { title: example.title }), "success", 6200);
    window.setTimeout(() => {
      document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
    }, 0);
  }, [applyWorkflow, navigate, setDramaImport, onToast, t]);

  // 选择新工作流后点「下一步」：把上一个工作流的提示词、参考素材、LoRA 与高级参数全部清空，
  // 只保留输出偏好（水印/专家模式）并按新工作流套用默认模型与采样参数。
  const confirmWorkflowSwitch = useCallback(() => {
    const targetFlow = getWorkflow(creative.workflow || DEFAULTS.workflow);
    if (targetFlow.id === workflowDraftRef.current) return false;
    const preserved = {
      expertMode: creative.expertMode,
      watermarkEnabled: creative.watermarkEnabled,
      watermarkText: creative.watermarkText,
      watermarkImage: creative.watermarkImage,
      watermarkVideo: creative.watermarkVideo,
    };
    setCreative({
      ...DEFAULTS,
      ...workflowPatch(targetFlow.id),
      ...preserved,
      ...(targetFlow.upscale ? { upscaler: "relayvsr" } : {}),
    });
    setRefs([]);
    setFirstFrame(null);
    setLastFrame(null);
    const clearedLoras = new Map();
    for (const item of models.loras) {
      clearedLoras.set(item.path, { checked: false, strength: 1, modifier: "" });
    }
    setLoras(clearedLoras);
    workflowDraftRef.current = targetFlow.id;
    if (!targetFlow.upscale) {
      applyModeDefault(targetFlow.mode, {
        workflowId: targetFlow.id,
        notify: true,
        refsOverride: [],
        precisionOverride: DEFAULTS.precision,
      });
    }
    onToast(t("已切换到「{title}」，已清空上一个工作流的提示词与参数。", { title: t(targetFlow.title) }), "success", 3600);
    return true;
  }, [
    applyModeDefault,
    creative.workflow,
    creative.expertMode,
    creative.watermarkEnabled,
    creative.watermarkText,
    creative.watermarkImage,
    creative.watermarkVideo,
    models,
    onToast,
    t,
  ]);

  const modeInitialized = useRef(restoredModeSettings(initialDraft));
  useEffect(() => {
    if (modeInitialized.current || !models.checkpoints.length) return;
    modeInitialized.current = true;
    applyModeDefault(creative.mode, { workflowId: creative.workflow });
  }, [models, creative.mode, creative.workflow, applyModeDefault]);

  const videoSwapPipelineInitialized = useRef(false);
  useEffect(() => {
    if (creative.workflow !== "character") {
      videoSwapPipelineInitialized.current = false;
      return;
    }
    if (videoSwapPipelineInitialized.current) return;
    const selectedModel = models.checkpoints.find((item) => item.path === creative.checkpoint);
    const hasSwapModel = models.checkpoints.some((item) => isCharacterSwapModel(item));
    const selectedSwapModel = isCharacterSwapModel(
      selectedModel || basename(creative.checkpoint || "")
    );
    if (hasSwapModel && !selectedSwapModel) {
      applyModeDefault("ref2va", { workflowId: "character" });
    }
    if (hasSwapModel || selectedSwapModel) videoSwapPipelineInitialized.current = true;
  }, [models, creative.workflow, creative.checkpoint, applyModeDefault]);

  const resolution = useMemo(() => {
    if (creative.customRes) {
      return {
        width: Math.min(16384, Math.max(64, align32(Math.round(Number(creative.customWidth) || 1056)))),
        height: Math.min(16384, Math.max(64, align32(Math.round(Number(creative.customHeight) || 1888)))),
      };
    }
    return alignedResolution(creative.aspect, creative.megapixels);
  }, [creative.customRes, creative.customWidth, creative.customHeight, creative.aspect, creative.megapixels]);

  const alignedFrames = useMemo(
    () => (["image", "upscale"].includes(creative.mode) ? 1 : alignFramesUp(creative.frames)),
    [creative.mode, creative.frames],
  );
  const storyboardFrames = useMemo(
    () => storyboardFrameCount(creative.storyboard),
    [creative.storyboard],
  );
  const effectiveFrames = useMemo(
    () => (
      creative.mode === "image"
        ? 1
        : creative.mode === "upscale"
          ? 0
        : creative.storyboardEnabled
          ? storyboardFrames || alignedFrames
          : alignedFrames
    ),
    [creative.mode, creative.storyboardEnabled, storyboardFrames, alignedFrames],
  );

  const selectedLoras = useMemo(() => {
    const result = [];
    for (const [path, value] of loras.entries()) {
      if (value.checked) {
        result.push({
          path,
          strength: value.strength,
          modifier: value.modifier || "",
          sigma: value.sigma || "",
          blocks: value.blocks || "",
        });
      }
    }
    return result;
  }, [loras]);

  const {
    recipes, saveRecipe, applyRecipe, importRecipes, deleteRecipe,
  } = useCreatorRecipes({
    defaults: DEFAULTS,
    creative,
    setCreative,
    setLoras,
    refs,
    setRefs,
    firstFrame,
    setFirstFrame,
    lastFrame,
    setLastFrame,
    modelLoras: models.loras,
    selectedLoras,
    setStep,
    setView: navigate,
  });

  const collectPayload = useCallback(
    () => buildRenderPayload({ creative: creativeForSubmission(creative), resolution, effectiveFrames, refs, firstFrame, lastFrame, selectedLoras }),
    [creative, resolution, effectiveFrames, refs, firstFrame, lastFrame, selectedLoras],
  );

  const hardwarePayload = useMemo(() => ({
    mode: creative.mode,
    frames: effectiveFrames,
    width: resolution.width,
    height: resolution.height,
    preload_codecs: creative.preloadCodecs,
    qkv_chunk: creative.qkvChunk,
    quant: String(creative.quant || "").split(/\s+/).filter(Boolean),
  }), [
    creative.mode,
    effectiveFrames,
    resolution.width,
    resolution.height,
    creative.preloadCodecs,
    creative.qkvChunk,
    creative.quant,
  ]);

  const previewReady = useMemo(() => {
    if (creative.workflow === "upscale" || creative.mode === "upscale") {
      return Boolean(creative.upscaleSource && String(creative.upscaler || "").trim());
    }
    if (!creative.checkpoint) return false;
    if (creative.storyboardEnabled) {
      return creative.storyboard.length > 0
        && creative.storyboard.every((shot) => String(shot.prompt || "").trim());
    }
    if (!creative.prompt.trim()) return false;
    if (creative.mode === "ref2va" && !refs.length && !String(creative.refmods || "").trim()) return false;
    if (creative.workflow === "character" && !refs.some((ref) => ref.kind === "video")) return false;
    if (creative.mode === "fl2va" && !firstFrame && !lastFrame) return false;
    return true;
  }, [creative, refs, firstFrame, lastFrame]);

  // 预检与命令预览不再是 step===5 专属：参数可用即跑（stale 覆盖请求在途窗口，P0-4）。
  useEffect(() => {
    if (!settings) return undefined;
    if (!previewReady) {
      setPreviewState(PREVIEW_EMPTY);
      setPrecheckState(PRECHECK_EMPTY);
      return undefined;
    }
    const requestId = previewRequest.current + 1;
    previewRequest.current = requestId;
    setPreviewState((prev) => ({ ...prev, loading: true }));
    setPrecheckState((prev) => ({ ...prev, loading: true, stale: true }));
    const timer = window.setTimeout(async () => {
      const payload = collectPayload();
      let precheck;
      try {
        precheck = await postJson("/api/precheck", payload);
      } catch (error) {
        const conflict = { code: "precheck_failed", severity: "error", message: error.message };
        precheck = { ok: false, errors: [conflict], warnings: [], conflicts: [conflict] };
      }
      if (previewRequest.current !== requestId) return;
      setPrecheckState({
        ok: Boolean(precheck.ok),
        errors: precheck.errors || [],
        warnings: precheck.warnings || [],
        conflicts: precheck.conflicts || [],
        loading: false,
        stale: false,
      });
      try {
        const result = await postJson("/api/preview", payload);
        if (previewRequest.current !== requestId) return;
        setPreviewState({
          command: result.command || "",
          warnings: result.warnings || [],
          estimate: result.estimate || null,
          history: result.history || null,
          chainedStage: result.chained_stage || null,
          effective: result.effective || null,
          readiness: result.readiness || null,
          conflicts: result.conflicts || [],
          ignoredFields: result.ignored_fields || [],
          error: "",
          loading: false,
        });
      } catch (error) {
        if (previewRequest.current !== requestId) return;
        setPreviewState({
          ...PREVIEW_EMPTY,
          error: error.message,
        });
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [collectPayload, settings, previewReady]);

  const validate = useCallback(
    () => validateCreative({ settings, creative: creativeForSubmission(creative), refs, firstFrame, lastFrame, effectiveFrames, models }),
    [settings, creative, refs, firstFrame, lastFrame, effectiveFrames, models],
  );

  const applyPrecheckFix = useCallback((conflict) => {
    const raw = conflict?.fix_patch || {};
    const patch = payloadFixToCreative(raw);
    if (!Object.keys(patch).length) return;
    setCreative((prev) => {
      const next = { ...prev, ...patch };
      if (raw.chained_upscale && typeof raw.chained_upscale === "object") {
        next.chainedUpscale = { ...(prev.chainedUpscale || DEFAULT_CHAINED_UPSCALE), ...raw.chained_upscale };
      }
      return next;
    });
    onToast(t("已应用修复：{label}", { label: t(conflict.fix_label || "参数已更新") }), "success", 2600);
  }, [onToast, t]);

  const reuseJob = useCallback((job) => {
    const params = job?.params;
    if (!params) {
      onToast(t("该任务没有可复用的参数快照。"), "warning");
      return;
    }
    if (isDramaStoryboardJob(job)) {
      onToast(t("短剧分镜或续写任务请到「短剧创作」里继续编辑，创作台不支持复用这类参数。"), "warning", 4800);
      return;
    }
    if (params.kind === "upscale" || params.mode === "upscale") {
      const modifiers = String(params.upscaler_modifiers || "");
      const modifierValue = (key, fallback) => {
        const match = modifiers.match(new RegExp(`(?:^|:)${key}=([^:]+)`));
        return match ? match[1] : fallback;
      };
      const scaleMatch = modifiers.match(/(?:^|:)x(\d+)(?=:|$)/);
      setCreative((prev) => ({
        ...prev,
        workflow: "upscale",
        mode: "upscale",
        upscaler: params.upscaler_base || params.upscaler || "",
        upscaleSource: params.source || "",
        upscaleSourceName: params.source_name || basename(params.source || ""),
        upscaleSourceKind: params.source_kind || "",
        upscaleSourceUrl: uploadPreviewUrl(params.source, params.source_url),
        upscaleSourceSize: 0,
        upscaleScale: scaleMatch ? scaleMatch[1] : "2",
        upscaleQuant: modifierValue("quant", "auto"),
        upscaleSeed: modifierValue("seed", ""),
        upscaleVae: modifierValue("vae", ""),
        upscaleDetail: modifierValue("detail", "1"),
        upscaleInterval: modifierValue("interval", "15"),
        upscaleColorFix: modifierValue("color-fix", "lab"),
        upscaleBatch: modifierValue("batch", "0"),
        upscaleOverlap: modifierValue("overlap", "2"),
        upscaleTile: modifierValue("tile", "0"),
        upscaleTileOverlap: modifierValue("tile-overlap", "64"),
        upscaleNoise: modifierValue("noise", "1"),
        upscaleChunkEnabled: params.chunking?.enabled !== false,
        upscaleChunkSeconds: String(params.chunking?.seconds ?? "30"),
        upscaleChunkThreshold: String(params.chunking?.threshold ?? "45"),
        watermarkEnabled: params.watermark_enabled ?? params.watermark?.enabled ?? true,
        watermarkText: params.watermark_text ?? params.watermark?.text ?? "xin",
        watermarkImage: params.watermark_image ?? params.watermark?.image ?? true,
        watermarkVideo: params.watermark_video ?? params.watermark?.video ?? true,
        checkpoint: "",
        prompt: "",
        negativePrompt: "",
        storyboardEnabled: false,
        storyboard: [],
      }));
      setRefs([]);
      setFirstFrame(null);
      setLastFrame(null);
      workflowDraftRef.current = "upscale";
      setStep(3);
      navigate("create");
      onToast(t("已复用超分任务的源文件与参数。"), "success");
      document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
      return;
    }
    const mode = params.mode || "t2va";
    const workflow = workflowForParams(params);
    const precision = params.precision || (/int4|w4a4|nvfp4/i.test(params.checkpoint || "") ? "int4" : "int8");
    const width = Number(params.width) || 1056;
    const height = Number(params.height) || 1888;
    const reusedRefs = (mode === "ref2va" || mode === "image")
      ? (params.refs || []).map((ref) => ({
        path: ref.path,
        url: uploadPreviewUrl(ref.path, ref.url),
        name: ref.name || basename(ref.path),
        kind: ref.kind || "image",
      }))
      : [];
    const characterPatch = workflow === "character" && mode === "ref2va"
      ? characterPipelinePatch(models, "auto", reusedRefs)
      : null;
    const parsedControlnet = parseControlnetSpec(params.controlnet || "");
    const parsedMask = parseMaskSpec(params.mask || "");
    const rawAudio = String(params.audio || "");
    const savedAudioMode = ["generate", "forced", "none"].includes(rawAudio)
      ? rawAudio
      : (params.audio_mode || "generate");
    const savedAudioFile = params.audio_file || (
      ["generate", "forced", "none"].includes(rawAudio) ? "" : rawAudio
    );
    setCreative((prev) => ({
      ...prev,
      expertMode: jobParamsUseExpertMode(params),
      mode,
      workflow,
      precision,
      megapixels: normalizeMegapixels(mode, prev.megapixels),
      prompt: params.prompt || "",
      negativePrompt: params.negative_prompt || "",
      checkpoint: params.checkpoint || prev.checkpoint,
      preset: params.preset || "",
      textEncoder: params.text_encoder || "",
      imageVae: params.image_vae || "",
      snapback: params.snapback || "",
      videoVae: params.video_vae || "",
      videoVaeDecode: params.video_vae_decode || "",
      audioVae: params.audio_vae || "",
      videoPreset: params.video_preset || "",
      previewMode: params.preview || "",
      remake: params.remake || "",
      upscaler: params.upscaler || "",
      customRes: true,
      customWidth: width,
      customHeight: height,
      frames: mode === "image" ? 124 : (Number(params.frames) || 209),
      sampler: params.sampler || "euler",
      steps: params.steps ?? 8,
      cfg: params.cfg ?? 1,
      seed: params.seed ?? -1,
      spark: Boolean(params.spark),
      audio: savedAudioMode,
      audioFile: savedAudioFile,
      keepRawPrompt: params.keep_raw_prompt ?? true,
      colorMatch: params.color_match || "",
      pins: params.pins || "",
      keyframeUntil: params.keyframe_until ?? "",
      knots: params.knots || "",
      shift: params.shift || "",
      canvas: params.canvas || "",
      mask: parsedMask.model,
      maskInvert: parsedMask.invert,
      maskGrow: parsedMask.grow,
      maskFeather: parsedMask.feather,
      denoise: params.denoise ?? "",
      diffDiffusion: params.diff_diffusion || "",
      facefix: Boolean(params.facefix),
      controlnet: parsedControlnet.model,
      controlnetStrength: parsedControlnet.strength,
      controlnetStart: parsedControlnet.start,
      controlnetEnd: parsedControlnet.end,
      control: params.control || "",
      guidance: params.guidance || "",
      slg: params.slg || "",
      spectral: params.spectral || "",
      dials: Array.isArray(params.dials) ? params.dials.join(" ") : (params.dials || ""),
      refmods: Array.isArray(params.refmods) ? params.refmods.join(" ") : (params.refmods || ""),
      quant: Array.isArray(params.quant) ? params.quant.join(" ") : (params.quant || ""),
      crf: params.crf || "",
      pixFmt: params.pix_fmt || "",
      videoCodec: params.video_codec || "",
      stepCache: params.step_cache || "",
      metadata: params.metadata || "",
      name: params.name || "",
      refTokens: params.ref_tokens || "",
      refMask: params.ref_mask || "",
      refVlmDrop: params.ref_vlm_drop || "",
      refCache: params.ref_cache || "",
      windowFrames: params.window_frames || "",
      windowOverlap: params.window_overlap || "",
      windowRope: params.window_rope || "",
      windowBlend: params.window_blend || "",
      cudaGraph: params.cuda_graph || "auto",
      swiglu: params.swiglu_quant || "",
      sparkReblock: params.spark_reblock_reuse || "",
      gpuLimit: params.gpu_limit || "",
      qkvChunk: params.qkv_chunk || "",
      preloadCodecs: params.preload_codecs || "",
      refinerResidency: params.refiner_residency || "",
      dub: params.dub || "",
      dubName: params.dub ? basename(params.dub) : "",
      dubUrl: uploadPreviewUrl(params.dub, params.dub_url),
      platoKey: params.plato_key || "",
      dwdAdapter: params.dwd_adapter || "",
      fromPath: params.from_path || "",
      requestPath: params.request_path || "",
      saveRequest: params.save_request || "",
      decode: params.decode || "",
      stopAfterStep: params.stop_after_step ?? "",
      stopPreview: params.stop_preview || "",
      resumeStep: params.resume_step ?? "",
      latentUpscaler: params.latent_upscaler || "",
      latentUpscalerMode: params.latent_upscaler_mode || "split",
      latentUpscalerS1: params.latent_upscaler_s1 ?? "",
      latentUpscalerS2: params.latent_upscaler_s2 ?? "",
      latentUpscalerSplitSigma: params.latent_upscaler_split_sigma ?? "",
      latentUpscalerDenoise: params.latent_upscaler_denoise ?? "",
      latentUpscalerScale: params.latent_upscaler_scale ?? "",
      latentUpscalerSize: params.latent_upscaler_size || "",
      latentUpscalerSteps: params.latent_upscaler_steps ?? "",
      dualPassEnabled: Boolean(params.dual_pass_enabled),
      dualPassSplitStep: params.dual_pass_split_step ?? "",
      dualPassSampler: params.dual_pass_sampler || "",
      dualPassSparkMode: params.dual_pass_spark_mode || "",
      dualPassLora: params.dual_pass_lora || "",
      dualPassLoraStrength: params.dual_pass_lora_strength ?? "",
      dualPassExtraLoras: Array.isArray(params.dual_pass_extra_loras) ? params.dual_pass_extra_loras : [],
      batchCount: String(params.batch_count ?? "1"),
      batchSeedMode: params.batch_seed_mode || "random",
      lora2: params.lora2 || "",
      lora2Strength: params.lora2_strength ?? "",
      loraMode: params.lora_mode || "",
      extraLoras: formatExtraLoras(params.extra_loras),
      sparkTau: params.spark_tau ?? "",
      sparkWarmup: params.spark_warmup ?? "",
      sparkMinRows: params.spark_min_rows ?? "",
      sparkTopk: params.spark_topk ?? "",
      stepCacheThresh: params.step_cache_thresh ?? "",
      stepCacheAlpha: params.step_cache_alpha ?? "",
      reuse: params.reuse || "",
      reuseBlocks: params.reuse_blocks ?? "",
      reuseAnchor: params.reuse_anchor ?? "",
      reuseSchedule: params.reuse_schedule || "",
      prefixNoiseAug: params.prefix_noise_aug ?? "",
      strictFastpath: params.strict_fastpath || "",
      guides: params.guides || "",
      extraArgs: params.extra_args || "",
      storyboardEnabled: Array.isArray(params.storyboard) && params.storyboard.length > 0,
      storyboard: (Array.isArray(params.storyboard) ? params.storyboard : []).map((shot) => ({
        prompt: shot.prompt || "",
        seconds: shot.seconds ?? (shot.frames ? Number(shot.frames) / 24 : 5),
        chain: shot.chain !== false,
        seed: shot.seed,
        steps: shot.steps,
        cfg: shot.cfg,
        refmod: Array.isArray(shot.refmod) ? shot.refmod.join(" ") : (shot.refmod || ""),
        negativePrompt: shot.prompt_neg || shot.negative_prompt || "",
      })),
      extendClip: params.extend_clip || "",
      extendClipName: params.extend_clip ? basename(params.extend_clip) : "",
      extendClipUrl: uploadPreviewUrl(params.extend_clip, params.extend_clip_url),
      extendFrames: params.extend_frames || "",
      extendAt: params.extend_at ?? "",
      extendSide: params.extend_side || "",
      extendNoAudio: Boolean(params.extend_no_audio),
      extendSoft: Boolean(params.extend_soft),
      chainedUpscale: { ...DEFAULT_CHAINED_UPSCALE, ...(params.chained_upscale || {}) },
      watermarkEnabled: params.watermark_enabled ?? params.watermark?.enabled ?? true,
      watermarkText: params.watermark_text ?? params.watermark?.text ?? "xin",
      watermarkImage: params.watermark_image ?? params.watermark?.image ?? true,
      watermarkVideo: params.watermark_video ?? params.watermark?.video ?? true,
      ...(characterPatch || {}),
    }));
    setRefs(reusedRefs);
    if (mode === "fl2va") {
      setFirstFrame(params.first_frame ? {
        path: params.first_frame,
        name: basename(params.first_frame),
        url: uploadPreviewUrl(params.first_frame, params.first_frame_url),
      } : null);
      setLastFrame(params.last_frame ? {
        path: params.last_frame,
        name: basename(params.last_frame),
        url: uploadPreviewUrl(params.last_frame, params.last_frame_url),
      } : null);
    } else {
      setFirstFrame(null);
      setLastFrame(null);
    }
    const savedLoras = characterPatch ? [] : (Array.isArray(params.loras) ? params.loras : []);
    const nextLoras = new Map();
    for (const item of models.loras) {
      const saved = savedLoras.find((lora) => lora.path === item.path);
      nextLoras.set(item.path, {
        checked: Boolean(saved),
        strength: saved?.strength ?? 1,
        modifier: saved?.modifier || "",
        sigma: saved?.sigma || "",
        blocks: saved?.blocks || "",
      });
    }
    if (characterPatch) setLoras(pipelineLoraMap(models, characterPatch));
    else setLoras(nextLoras);
    workflowDraftRef.current = workflow;
    setStep(3);
    navigate("create");
    const missingLoras = savedLoras.filter((lora) => !models.loras.some((item) => item.path === lora.path));
    if (missingLoras.length) {
      onToast(t("已复用参数，但有 {n} 个 LoRA 不在当前模型目录，已跳过。", { n: missingLoras.length }), "warning", 6000);
    } else if (characterPatch) {
      onToast(t("已复用参数，并自动套用可用的 H3 Ref2VA 换人管线。"), "success", 5200);
    } else {
      onToast(t("已复用该任务的参数。"), "success");
    }
    document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
  }, [models, navigate, onToast, t]);

  const applyRefmod = useCallback((name, setRefModManagerOpen) => {
    const token = `${name}:1:1`;
    const pipeline = characterPipelinePatch(models, "auto", refs);
    setCreative((previous) => {
      const existing = String(previous.refmods || "").split(/\s+/).filter(Boolean);
      const alreadySelected = existing.some((item) => item.split(":")[0] === name);
      return {
        ...previous,
        ...workflowPatch("character"),
        ...pipeline,
        ...(previous.workflow === "upscale" || previous.mode === "upscale" ? { upscaler: "" } : {}),
        megapixels: DEFAULT_VIDEO_MEGAPIXELS,
        refmods: (alreadySelected ? existing : [...existing, token]).join(" "),
      };
    });
    setLoras(pipelineLoraMap(models, pipeline));
    workflowDraftRef.current = "character";
    setRefModManagerOpen(false);
    setStep(3);
    navigate("create");
    if (pipeline.checkpoint) {
      onToast(t("已切换到视频换人，并加入 RefMod「{name}」。", { name }), "success", 4200);
    } else {
      onToast(t("已加入 RefMod「{name}」，但没有找到可用的 H3 Ref2VA 换人模型；请先安装主模型。", { name }), "warning", 8000);
    }
  }, [models, refs, navigate, onToast, t]);

  const applyRecipeTracked = useCallback((recipe) => {
    applyRecipe(recipe);
    if (recipe?.creative) {
      workflowDraftRef.current = getWorkflow(recipe.creative.workflow || DEFAULTS.workflow).id;
    }
  }, [applyRecipe]);

  return {
    DEFAULTS,
    creative, setCreative, set,
    loras, setLoras,
    refs, setRefs,
    firstFrame, setFirstFrame,
    lastFrame, setLastFrame,
    step, setStep,
    fileInputRef,
    resolution, alignedFrames, effectiveFrames, selectedLoras,
    collectPayload, validate, hardwarePayload, previewReady,
    previewState, setPreviewState,
    precheckState, setPrecheckState,
    applyPrecheckFix,
    applyModeDefault, applyWorkflow, confirmWorkflowSwitch, applyExample,
    reuseJob, applyRefmod,
    clearDraft,
    recipes, saveRecipe, applyRecipe: applyRecipeTracked, importRecipes, deleteRecipe,
  };
}
