import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, postJson, alignedResolution, align32, ASPECTS,
  alignFramesUp, nearestAlignedFrames, basename, toast, uploadPreviewUrl,
  H3_MAX_SINGLE_PASS_FRAMES, countPromptBeats, recommendedLongVideoBeats,
  DEFAULT_VIDEO_MEGAPIXELS, defaultMegapixelsForMode, normalizeMegapixels,
  usesImageBuiltinSchedule,
} from "./api.js";
import { Topbar } from "./Topbar.jsx";
import { CreatorPanel } from "./CreatorPanel.jsx";
import { OutputPanel } from "./OutputPanel.jsx";
import { RecentTasksPanel } from "./RecentTasksPanel.jsx";
import { ConfirmDialog } from "./ConfirmDialog.jsx";
import { readRecipes, writeRecipes } from "./RecipeManager.jsx";

// 路由级与弹窗级代码分割：首屏只加载创作台，作品库/短剧/示例与各类弹窗按需加载。
const loadLibraryPage = () => import("./LibraryPage.jsx");
const loadExamplePage = () => import("./ExamplePage.jsx");
const loadDramaStudio = () => import("./DramaStudio.jsx");
const LibraryPage = lazy(() => loadLibraryPage().then((module) => ({ default: module.LibraryPage })));
const ExamplePage = lazy(() => loadExamplePage().then((module) => ({ default: module.ExamplePage })));
const DramaStudio = lazy(() => loadDramaStudio().then((module) => ({ default: module.DramaStudio })));
const SettingsModal = lazy(() => import("./SettingsModal.jsx").then((module) => ({ default: module.SettingsModal })));
const AIConfigModal = lazy(() => import("./AIConfigModal.jsx").then((module) => ({ default: module.AIConfigModal })));
const EngineUpgradeModal = lazy(() => import("./EngineUpgradeModal.jsx").then((module) => ({ default: module.EngineUpgradeModal })));
const RefModManager = lazy(() => import("./RefModManager.jsx").then((module) => ({ default: module.RefModManager })));
const ModelDownloadModal = lazy(() => import("./ModelDownloadModal.jsx").then((module) => ({ default: module.ModelDownloadModal })));

function ViewLoading({ label = "正在加载工作区…" }) {
  return (
    <div className="view-loading" role="status" aria-live="polite">
      <span className="view-loading-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}

function ModalLoading({ label = "正在加载…" }) {
  return (
    <div className="modal-loading" role="status" aria-live="polite">
      <span className="view-loading-spinner" aria-hidden="true" />
      <span>{label}</span>
    </div>
  );
}
import {
  resolveQuickPreset, resolveInt4BranchPreset, QUICK_MODE_LABELS, loraVisibleFor,
  loraModifierForPrecision, isCharacterSwapModel,
} from "./ModelPanel.jsx";
import { neutralizeTemplatePlaceholders, storyboardFrameCount } from "./storyboard.js";
import { DEFAULT_WORKFLOW, getWorkflow, workflowForMode, workflowForParams } from "./workflows.js";
import { isDramaJobParams } from "./dramaHelpers.js";
import { DEFAULT_CHAINED_UPSCALE } from "./UpscalePanel.jsx";

const DEFAULTS = {
  mode: "t2va",
  workflow: DEFAULT_WORKFLOW,
  aspect: "16:9",
  megapixels: DEFAULT_VIDEO_MEGAPIXELS,
  frames: 209,
  sampler: "lcm",
  steps: 6,
  cfg: 1,
  seed: -1,
  audio: "generate",
  spark: true,
  precision: "int4",
  watermarkEnabled: true,
  watermarkText: "xin",
  watermarkImage: true,
  watermarkVideo: true,
};

function workflowPatch(workflowId) {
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
      extendNoAudio: false,
      extendSoft: false,
    }),
    ...(flow.edit ? {} : {
      canvas: "",
      mask: "",
      denoise: "",
      diffDiffusion: "",
      controlnet: "",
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

function closestAspect(width, height) {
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

function characterResolution(refs = []) {
  const video = refs.find((item) => item.kind === "video" && item.width && item.height);
  const aspect = video ? closestAspect(video.width, video.height) : "9:16";
  return { aspect, ...alignedResolution(aspect, "0.57") };
}

function characterPipelinePatch(models, precision = "auto", refs = []) {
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
    quant: "",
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
    quant: preset.quant,
  };
}

function pipelineLoraMap(models, patch) {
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

function formatCacheBytes(value) {
  const bytes = Number(value) || 0;
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${bytes} B`;
}

const EXAMPLE_MEDIA_RESET = {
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
  extendNoAudio: false,
  extendSoft: false,
  upscaleSource: "",
  upscaleSourceName: "",
  upscaleSourceKind: "",
  upscaleSourceUrl: "",
  upscaleSourceSize: 0,
  latentUpscaler: "",
  storyboardEnabled: false,
  storyboard: [],
  name: "",
};

function useBootstrap() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async (force = false) => {
    setLoading(true);
    try {
      const payload = await api(`/api/bootstrap${force ? "?refresh=1" : ""}`);
      setData(payload);
    } catch (error) {
      toast(error.message, "error", 6000);
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { refresh(false); }, [refresh]);
  return { data, loading, refresh, setData };
}

function playChime(failed = false) {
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
const FIX_PATCH_FIELD_MAP = {
  mode: "mode", workflow: "workflow", prompt: "prompt", negative_prompt: "negativePrompt",
  checkpoint: "checkpoint", preset: "preset", steps: "steps", cfg: "cfg", seed: "seed",
  sampler: "sampler", audio: "audio", spark: "spark", frames: "frames",
  guidance: "guidance", slg: "slg", spectral: "spectral",
  latent_upscaler: "latentUpscaler", upscaler: "upscaler",
  canvas: "canvas", mask: "mask", denoise: "denoise",
  facefix: "facefix", controlnet: "controlnet", control: "control",
  pins: "pins", keyframe_until: "keyframeUntil", knots: "knots", shift: "shift",
  window_frames: "windowFrames", window_overlap: "windowOverlap",
  window_rope: "windowRope", window_blend: "windowBlend",
  video_codec: "videoCodec", metadata: "metadata", refiner_residency: "refinerResidency",
  extend_frames: "extendFrames", extend_at: "extendAt",
  extend_no_audio: "extendNoAudio", extend_soft: "extendSoft",
  crf: "crf", pix_fmt: "pixFmt", ref_tokens: "refTokens", name: "name",
  video_vae: "videoVae", video_vae_decode: "videoVaeDecode", audio_vae: "audioVae",
  video_preset: "videoPreset", preview: "previewMode", remake: "remake",
  image_vae: "imageVae", snapback: "snapback",
  from_path: "fromPath", request_path: "requestPath", save_request: "saveRequest",
  decode: "decode", stop_after_step: "stopAfterStep", stop_preview: "stopPreview",
  resume_step: "resumeStep", save_dtype: "saveDtype",
  step_cache_thresh: "stepCacheThresh", step_cache_alpha: "stepCacheAlpha",
  reuse: "reuse", reuse_blocks: "reuseBlocks", reuse_anchor: "reuseAnchor",
  reuse_schedule: "reuseSchedule", prefix_noise_aug: "prefixNoiseAug",
  strict_fastpath: "strictFastpath", guides: "guides",
  chained_upscale: "chainedUpscale",
  chunk_enabled: "upscaleChunkEnabled", chunk_seconds: "upscaleChunkSeconds",
  chunk_threshold: "upscaleChunkThreshold",
};

function payloadFixToCreative(patch) {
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
    if (["dials", "refmods", "quant"].includes(key) && Array.isArray(value)) {
      next[FIX_PATCH_FIELD_MAP[key] || key] = value.join(" ");
      continue;
    }
    const mapped = FIX_PATCH_FIELD_MAP[key];
    if (mapped) next[mapped] = value;
  }
  return next;
}

export default function App() {
  const { data, loading, refresh, setData } = useBootstrap();
  const settings = data?.settings || null;
  const system = data?.system || {};
  const models = useMemo(() => data?.models || { checkpoints: [], loras: [], text_encoders: [], vaes: [], upscalers: [], latent_upscalers: [], controlnet: [] }, [data]);
  const invalidModels = data?.invalid_models || [];
  const modelReadiness = data?.model_readiness || {};
  const refmods = data?.refmods || [];

  const [creative, setCreative] = useState({
    mode: DEFAULTS.mode, workflow: DEFAULTS.workflow,
    aspect: DEFAULTS.aspect, megapixels: DEFAULTS.megapixels,
    frames: DEFAULTS.frames, sampler: DEFAULTS.sampler, steps: DEFAULTS.steps,
    cfg: DEFAULTS.cfg, seed: DEFAULTS.seed, audio: DEFAULTS.audio, spark: DEFAULTS.spark,
    precision: DEFAULTS.precision,
    prompt: "", negativePrompt: "",
    watermarkEnabled: DEFAULTS.watermarkEnabled,
    watermarkText: DEFAULTS.watermarkText,
    watermarkImage: DEFAULTS.watermarkImage,
    watermarkVideo: DEFAULTS.watermarkVideo,
    checkpoint: "", preset: "", textEncoder: "", imageVae: "", snapback: "", upscaler: "", latentUpscaler: "",
    videoVae: "", videoVaeDecode: "", audioVae: "", videoPreset: "", previewMode: "", remake: "",
    customRes: false, customWidth: 1312, customHeight: 736,
    pins: "", keyframeUntil: "", knots: "", shift: "",
    canvas: "", mask: "", denoise: "", diffDiffusion: "", controlnet: "", control: "", facefix: false,
    guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: "",
    crf: "", pixFmt: "", videoCodec: "", stepCache: "", metadata: "", name: "",
    refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
    windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
    cudaGraph: "", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
    refinerResidency: "", dub: "", dubName: "", dubUrl: "", platoKey: "", dwdAdapter: "", extraArgs: "",
    fromPath: "", requestPath: "", saveRequest: "", decode: "", stopAfterStep: "", stopPreview: "",
    resumeStep: "", saveDtype: "", stepCacheThresh: "", stepCacheAlpha: "",
    reuse: "", reuseBlocks: "", reuseAnchor: "", reuseSchedule: "", prefixNoiseAug: "",
    strictFastpath: "", guides: "",
    storyboardEnabled: false, storyboard: [],
    extendClip: "", extendClipName: "", extendClipUrl: "",
    extendFrames: "", extendAt: "", extendNoAudio: false, extendSoft: false,
    upscaleSource: "", upscaleSourceName: "", upscaleSourceKind: "", upscaleSourceUrl: "",
    upscaleSourceSize: 0, upscaleScale: "2", upscaleQuant: "auto", upscaleSeed: "123",
    upscaleVae: "", upscaleDetail: "1", upscaleInterval: "15", upscaleColorFix: "lab",
    upscaleBatch: "0", upscaleOverlap: "2", upscaleTile: "0", upscaleTileOverlap: "64",
    upscaleNoise: "1",
    upscaleChunkEnabled: true, upscaleChunkSeconds: "30", upscaleChunkThreshold: "45",
    chainedUpscale: { ...DEFAULT_CHAINED_UPSCALE },
  });
  const [loras, setLoras] = useState(new Map());
  const [refs, setRefs] = useState([]);
  const [firstFrame, setFirstFrame] = useState(null);
  const [lastFrame, setLastFrame] = useState(null);
  const [jobs, setJobs] = useState([]);
  const [jobTotal, setJobTotal] = useState(0);
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [logs, setLogs] = useState({ text: "", hudLines: [], hudStatus: "", jobId: "" });
  const [recentCollapsed, setRecentCollapsed] = useState(false);
  const [sseConnected, setSseConnected] = useState(false);
  const [shutdownInfo, setShutdownInfo] = useState(null);
  const [shutdownNow, setShutdownNow] = useState(() => Date.now() / 1000);
  const [submitting, setSubmitting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [modelsModalOpen, setModelsModalOpen] = useState(false);
  const [aiConfigOpen, setAiConfigOpen] = useState(false);
  const [refModManagerOpen, setRefModManagerOpen] = useState(false);
  const [upgradeOpen, setUpgradeOpen] = useState(false);
  const [upgradeInfo, setUpgradeInfo] = useState(null);
  const [step, setStep] = useState(1);
  const [view, setView] = useState("create");
  // 主视图首次访问才挂载，之后常驻保活，切回时保留筛选、页码与滚动位置。
  const [visitedViews, setVisitedViews] = useState(() => new Set(["create"]));
  useEffect(() => {
    setVisitedViews((previous) => {
      if (previous.has(view)) return previous;
      const next = new Set(previous);
      next.add(view);
      return next;
    });
  }, [view]);

  // 首屏渲染完成后空闲时预取懒加载工作区，切换视图时无需等待下载。
  useEffect(() => {
    let idleId = null;
    let timer = null;
    const preload = () => {
      loadLibraryPage().catch(() => {});
      loadDramaStudio().catch(() => {});
      loadExamplePage().catch(() => {});
    };
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(preload, { timeout: 2600 });
    } else {
      timer = window.setTimeout(preload, 1600);
    }
    return () => {
      if (idleId !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleId);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  // 全局快捷键：Ctrl/Cmd+S 保存短剧、/ 聚焦作品库搜索、1-4 切换主视图。
  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const typing = target instanceof HTMLElement && (
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable
      );
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        if (view === "drama") {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent("tela:drama-save"));
        }
        return;
      }
      if (typing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector(".library-modal-backdrop, .asset-picker-backdrop, .modal-backdrop, .examples-modal-backdrop, .compare-backdrop")) return;
      if (event.key === "/" && view === "library") {
        const input = document.querySelector(".library-search input");
        if (input instanceof HTMLInputElement) {
          event.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }
      if (["1", "2", "3", "4"].includes(event.key)) {
        const targetView = { "1": "create", "2": "drama", "3": "library", "4": "examples" }[event.key];
        if (targetView) {
          event.preventDefault();
          setView(targetView);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view]);
  const [dramaImport, setDramaImport] = useState(null);
  const [promptLanguage, setPromptLanguage] = useState(() => {
    try {
      return localStorage.getItem("tela.promptLanguage") === "en" ? "en" : "zh";
    } catch {
      return "zh";
    }
  });
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [recipes, setRecipes] = useState(() => readRecipes());
  const [previewState, setPreviewState] = useState({
    command: "",
    warnings: [],
    estimate: null,
    history: null,
    chainedStage: null,
    error: "",
    loading: false,
  });
  const [precheckState, setPrecheckState] = useState({
    ok: true,
    errors: [],
    warnings: [],
    conflicts: [],
    loading: false,
  });
  const fileInputRef = useRef(null);
  const logRef = useRef(null);
  const previewRequest = useRef(0);

  const set = (patch) => setCreative((prev) => ({ ...prev, ...patch }));
  const changePromptLanguage = (value) => {
    const next = value === "en" ? "en" : "zh";
    setPromptLanguage(next);
    try {
      localStorage.setItem("tela.promptLanguage", next);
    } catch {
      // 本地存储不可用时只保留当前会话设置
    }
  };
  const refreshRefmods = useCallback(async () => {
    try {
      const payload = await api("/api/refmods");
      setData((previous) => (previous ? { ...previous, ...payload } : previous));
    } catch (error) {
      toast(error.message, "error", 5000);
    }
  }, []);

  const freeVram = async () => {
    try {
      const result = await postJson("/api/free-vram", {});
      const parts = [];
      if (result?.serve_free) {
        parts.push(result.serve_free.ok === false
          ? `常驻引擎释放失败：${result.serve_free.error || "未知错误"}`
          : "常驻引擎显存已释放（服务仍在运行）");
      }
      const llm = result?.llm_free;
      if (llm) {
        if (llm.unloaded_count) parts.push(`已卸载 ${llm.unloaded_count} 个本地 LLM 模型`);
        else if (llm.ok === false) parts.push(llm.message || "本地 LLM 卸载失败");
      }
      toast(parts.length ? parts.join("；") : "当前没有可释放的常驻显存。", "success", 4500);
    } catch (error) {
      toast(error.message, "error", 6000);
    }
  };

  const cleanupUploads = async () => {
    try {
      const stats = await api("/api/uploads/stats");
      const unused = Number(stats?.unused_count) || 0;
      if (!unused) {
        toast("没有可清理的未引用素材。", "success", 3200);
        return;
      }
      setConfirmDialog({
        title: "清理素材缓存",
        message: `确定清理 ${unused} 个未引用素材吗？`,
        detail: `可释放约 ${formatCacheBytes(stats?.unused_bytes)}。历史任务仍在使用的素材会保留，此操作不可恢复。`,
        confirmLabel: "确认清理",
        cancelLabel: "取消",
        tone: "danger",
        onConfirm: async () => {
          try {
            const result = await postJson("/api/uploads/cleanup", {});
            setConfirmDialog(null);
            toast(`已清理 ${result.removed.length} 个未引用文件，释放 ${formatCacheBytes(result.bytes)}。`, "success", 5000);
          } catch (error) {
            toast(error.message, "error", 6000);
          }
        },
      });
    } catch (error) {
      toast(error.message, "error", 5000);
    }
  };

  useEffect(() => {
    const next = new Map();
    for (const item of models.loras) {
      const prev = loras.get(item.path);
      next.set(item.path, { checked: prev?.checked || false, strength: prev?.strength ?? 1.0, modifier: prev?.modifier || "" });
    }
    setLoras(next);
  }, [models]);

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
  }, [creative, models]);

  const applyModeDefault = useCallback((mode, { notify = false, workflowId = "" } = {}) => {
    const flow = getWorkflow(workflowId || workflowForMode(mode));
    const isLowVramVideo = ["t2va", "fl2va", "ref2va"].includes(mode)
      && flow.id !== "character";
    const precision = isLowVramVideo ? "int4" : (creative.precision || "int4");
    if (flow.id === "character") {
      const patch = characterPipelinePatch(models, "auto", refs);
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        ...patch,
        megapixels: defaultMegapixelsForMode(flow.mode),
      }));
      setLoras(pipelineLoraMap(models, patch));
      // 模型列表尚未加载完成时，checkpoints 为空属于正常加载中状态，
      // 此时不弹"找不到主模型"的误报；模型就绪后 videoSwapPipeline effect 会自动补应用管线。
      const modelsReady = Array.isArray(models?.checkpoints) && models.checkpoints.length > 0;
      if (!patch.checkpoint && notify && modelsReady) {
        toast(
          "未找到可用于视频换人的 H3 Ref2VA / Singularity 主模型。",
          "warning",
          8000
        );
      }
      return Boolean(patch.checkpoint);
    }
    // 低显存默认：优先 INT4 4 步（branch LoRA，不套预设）；缺少对应模型时
    // 回退到 INT4 6 步 Pika，避免被官方 4 步配方强制切回 INT8。
    let preset;
    if (isLowVramVideo) {
      const branch = resolveInt4BranchPreset(mode, models);
      preset = branch.base && branch.lora
        ? branch
        : resolveQuickPreset(mode, 6, models, "int4");
    } else {
      preset = resolveQuickPreset(mode, mode === "image" ? 6 : 4, models, precision);
    }
    if (!preset.base) {
      setCreative((prev) => ({
        ...prev,
        ...workflowPatch(flow.id),
        ...(mode === "image" ? { storyboard: [], steps: "6" } : {}),
        megapixels: defaultMegapixelsForMode(flow.mode),
      }));
      if (notify) {
        const label = mode === "image"
          ? "INT8 图片主模型（minimax_h3_image_pruned_int8）"
          : `${precision.toUpperCase()} 预设主模型`;
        toast(`当前模型目录没有适合「${QUICK_MODE_LABELS[mode] || mode}」的 ${label}，请手动选择。`, "warning", 5000);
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
      quant: preset.quant,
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
  }, [models, creative.precision, refs]);

  const applyWorkflow = useCallback((workflowId) => {
    const flow = getWorkflow(workflowId);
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

  const applyExample = useCallback((example) => {
    if (!example) return;
    if (example.workflow === "storyboard" || example.workflow === "extend") {
      setDramaImport({
        kind: "example",
        example,
        token: `example-${example.id || example.workflow}-${Date.now()}`,
      });
      setView("drama");
      toast(
        `已在新短剧项目中导入「${example.title}」，可继续补充角色、场景与分镜。`,
        "success",
        6200
      );
      return;
    }
    applyWorkflow(example.workflow || "text");
    const exampleMode = getWorkflow(example.workflow || "text").mode;
    setCreative((previous) => ({
      ...previous,
      ...EXAMPLE_MEDIA_RESET,
      ...(example.creative || {}),
      megapixels: normalizeMegapixels(exampleMode, example.creative?.megapixels),
      prompt: example.prompt || "",
      negativePrompt: "",
    }));
    setRefs([]);
    setFirstFrame(null);
    setLastFrame(null);
    setStep(1);
    setView("create");
    toast(
      `已套用「${example.title}」。请按示例清单上传本机素材，主模型与采样预设保持你当前的选择。`,
      "success",
      6200
    );
    window.setTimeout(() => {
      document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
    }, 0);
  }, [applyWorkflow]);

  const modeInitialized = useRef(false);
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
    [creative.mode, creative.frames]
  );
  const storyboardFrames = useMemo(
    () => storyboardFrameCount(creative.storyboard),
    [creative.storyboard]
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
    [creative.mode, creative.storyboardEnabled, storyboardFrames, alignedFrames]
  );

  const selectedLoras = useMemo(() => {
    const result = [];
    for (const [path, value] of loras.entries()) {
      if (value.checked) result.push({ path, strength: value.strength, modifier: value.modifier || "" });
    }
    return result;
  }, [loras]);

  const persistRecipes = useCallback((next) => {
    setRecipes(next);
    if (!writeRecipes(next)) {
      toast("浏览器存储不可用，配方仅保留到本次会话结束。", "warning", 5000);
    }
  }, []);

  const saveRecipe = useCallback((label) => {
    const flow = getWorkflow(creative.workflow || "text");
    const fallbackName = `${flow.shortTitle} · ${String(creative.precision || "int4").toUpperCase()} ${creative.steps}步`;
    const recipe = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      name: String(label || "").trim() || fallbackName,
      created_at: new Date().toISOString(),
      creative: { ...creative },
      loras: selectedLoras.map((item) => ({ ...item })),
      refs: refs.map((item) => ({
        path: item.path,
        name: item.name,
        kind: item.kind,
        url: uploadPreviewUrl(item.path, item.url),
      })),
      firstFrame: firstFrame ? {
        path: firstFrame.path,
        name: firstFrame.name,
        url: uploadPreviewUrl(firstFrame.path, firstFrame.url),
      } : null,
      lastFrame: lastFrame ? {
        path: lastFrame.path,
        name: lastFrame.name,
        url: uploadPreviewUrl(lastFrame.path, lastFrame.url),
      } : null,
    };
    persistRecipes([recipe, ...recipes].slice(0, 30));
    toast(`已保存配方「${recipe.name}」。`, "success", 4200);
  }, [creative, firstFrame, lastFrame, persistRecipes, recipes, refs, selectedLoras]);

  const applyRecipe = useCallback((recipe) => {
    if (!recipe?.creative) return;
    const savedLoras = Array.isArray(recipe.loras) ? recipe.loras : [];
    const nextLoras = new Map();
    let missing = 0;
    for (const item of models.loras) {
      const entry = savedLoras.find((candidate) => candidate.path === item.path);
      nextLoras.set(item.path, {
        checked: Boolean(entry),
        strength: entry?.strength ?? 1,
        modifier: entry?.modifier || "",
      });
    }
    missing = savedLoras.filter((entry) => !models.loras.some((item) => item.path === entry.path)).length;
    const recipeMode = recipe.creative.mode || DEFAULTS.mode;
    setCreative({
      ...DEFAULTS,
      ...recipe.creative,
      megapixels: normalizeMegapixels(recipeMode, recipe.creative.megapixels),
    });
    setLoras(nextLoras);
    setRefs((Array.isArray(recipe.refs) ? recipe.refs : []).map((item) => ({
      path: item.path || "",
      name: item.name || basename(item.path || ""),
      kind: item.kind || "image",
      url: uploadPreviewUrl(item.path, item.url),
    })));
    setFirstFrame(recipe.firstFrame ? {
      ...recipe.firstFrame,
      url: uploadPreviewUrl(recipe.firstFrame.path, recipe.firstFrame.url),
    } : null);
    setLastFrame(recipe.lastFrame ? {
      ...recipe.lastFrame,
      url: uploadPreviewUrl(recipe.lastFrame.path, recipe.lastFrame.url),
    } : null);
    setStep(5);
    setView("create");
    toast(
      missing
        ? `已套用配方「${recipe.name}」，但有 ${missing} 个 LoRA 不在当前目录，已跳过。`
        : `已套用配方「${recipe.name}」。`,
      missing ? "warning" : "success",
      5200
    );
    document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
  }, [models.loras]);

  const importRecipes = useCallback((incoming) => {
    const valid = (Array.isArray(incoming) ? incoming : []).filter(
      (item) => item && typeof item === "object" && item.creative && typeof item.creative === "object"
    );
    if (!valid.length) return { imported: 0, replaced: 0 };
    const byId = new Map(recipes.map((recipe) => [recipe.id, recipe]));
    let imported = 0;
    let replaced = 0;
    for (const recipe of valid) {
      const existingId = recipe.id && byId.has(recipe.id) ? recipe.id : "";
      const nextId = existingId || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const next = {
        ...recipe,
        id: nextId,
        name: String(recipe.name || "").trim() || `导入配方 ${imported + replaced + 1}`,
        created_at: recipe.created_at || new Date().toISOString(),
      };
      if (existingId) replaced += 1;
      else imported += 1;
      byId.set(nextId, next);
    }
    persistRecipes([...byId.values()].slice(0, 100));
    return { imported, replaced };
  }, [recipes, persistRecipes]);

  const deleteRecipe = useCallback((id) => {
    persistRecipes(recipes.filter((recipe) => recipe.id !== id));
    toast("配方已删除。", "success", 3200);
  }, [persistRecipes, recipes]);

  const collectPayload = useCallback(() => {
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
        upscaler_seed: creative.upscaleSeed || "123",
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
      audio: creative.audio,
      refs: [], first_frame: "", last_frame: "",
      loras: normalizedLoras,
      pins: creative.pins.trim(),
      keyframe_until: creative.keyframeUntil.trim(),
      knots: creative.knots.trim(),
      shift: creative.shift,
      upscaler: creative.upscaler,
      latent_upscaler: creative.latentUpscaler.trim(),
      canvas: creative.canvas.trim(),
      mask: creative.mask.trim(),
      denoise: creative.denoise.trim(),
      diff_diffusion: creative.diffDiffusion,
      facefix: creative.facefix,
      controlnet: creative.controlnet.trim(),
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
      chained_upscale: {
        ...DEFAULT_CHAINED_UPSCALE,
        ...(creative.chainedUpscale || {}),
        enabled: Boolean(creative.chainedUpscale?.enabled),
      },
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
  }, [creative, resolution, effectiveFrames, refs, firstFrame, lastFrame, selectedLoras]);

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

  useEffect(() => {
    if (!settings || step !== 5) return undefined;
    if (!previewReady) {
      setPreviewState({
        command: "", warnings: [], estimate: null, history: null, chainedStage: null, error: "", loading: false,
      });
      setPrecheckState({ ok: true, errors: [], warnings: [], conflicts: [], loading: false });
      return undefined;
    }
    const requestId = previewRequest.current + 1;
    previewRequest.current = requestId;
    setPreviewState((prev) => ({ ...prev, loading: true }));
    setPrecheckState((prev) => ({ ...prev, loading: true }));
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
          error: "",
          loading: false,
        });
      } catch (error) {
        if (previewRequest.current !== requestId) return;
        setPreviewState({
          command: "",
          warnings: [],
          estimate: null,
          history: null,
          chainedStage: null,
          error: error.message,
          loading: false,
        });
      }
    }, 320);
    return () => window.clearTimeout(timer);
  }, [collectPayload, settings, step, previewReady]);

  const validate = useCallback(() => {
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
    if (effectiveFrames > 5000) throw new Error("故事板总帧数过大，请控制在 5000 帧以内。");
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
  }, [settings, creative, refs, firstFrame, lastFrame, effectiveFrames, refmods]);

  const refreshJobs = useCallback(async () => {
    const payload = await api("/api/jobs");
    const list = payload.jobs || [];
    setJobs(list);
    setJobTotal(Number.isFinite(Number(payload.total)) ? Number(payload.total) : list.length);
  }, []);

  useEffect(() => { refreshJobs().catch(() => {}); }, [refreshJobs]);

  useEffect(() => {
    api("/api/system/power")
      .then((payload) => setShutdownInfo(payload?.shutdown || null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!shutdownInfo) return undefined;
    setShutdownNow(Date.now() / 1000);
    const timer = window.setInterval(() => setShutdownNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [shutdownInfo]);

  const cancelShutdown = useCallback(async () => {
    try {
      await postJson("/api/system/shutdown/cancel", {});
      setShutdownInfo(null);
      toast("已取消自动关机。", "success", 3600);
    } catch (error) {
      toast(error.message, "error", 6000);
    }
  }, []);

  const selectedJobRef = useRef(selectedJobId);
  useEffect(() => { selectedJobRef.current = selectedJobId; }, [selectedJobId]);

  // SSE 实时推送任务快照、进度/HUD 与日志；断线时自动切回轮询兜底。
  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    const source = new EventSource("/api/events");
    const applySnapshot = (event) => {
      try {
        const payload = JSON.parse(event.data);
        const list = payload.jobs || [];
        setJobs(list);
        setJobTotal(Number.isFinite(Number(payload.total)) ? Number(payload.total) : list.length);
        setSseConnected(true);
      } catch (_) { /* ignore malformed frame */ }
    };
    source.addEventListener("snapshot", applySnapshot);
    source.addEventListener("jobs", applySnapshot);
    source.addEventListener("progress", (event) => {
      try {
        const patch = JSON.parse(event.data);
        setJobs((prev) => prev.map((job) => (job.id === patch.id ? { ...job, ...patch } : job)));
        setLogs((prev) => (
          prev.jobId === patch.id
            ? { ...prev, hudLines: patch.hud_lines || [], hudStatus: patch.hud_status || "" }
            : prev
        ));
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("log", (event) => {
      try {
        const entry = JSON.parse(event.data);
        if (entry.id !== selectedJobRef.current) return;
        setLogs((prev) => {
          if (prev.jobId !== entry.id) return prev;
          const lines = prev.text ? prev.text.split("\n") : [];
          lines.push(entry.line || "");
          return { ...prev, text: lines.slice(-360).join("\n") };
        });
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("shutdown", (event) => {
      try { setShutdownInfo(JSON.parse(event.data)); } catch { /* ignore */ }
    });
    source.addEventListener("shutdown_canceled", () => setShutdownInfo(null));
    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);
    return () => {
      source.close();
      setSseConnected(false);
    };
  }, []);

  const previousStatuses = useRef(new Map());
  useEffect(() => {
    for (const job of jobs) {
      const previous = previousStatuses.current.get(job.id);
      previousStatuses.current.set(job.id, job.status);
      if (!previous || previous === job.status) continue;
      const notifyEnabled = settings?.desktop_notify !== false;
      const soundEnabled = settings?.notify_sound !== false;
      if (job.status === "completed") {
        const message = `任务完成：${job.title || job.id}`;
        toast(message, "success", 6000);
        if (soundEnabled) playChime(false);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      } else if (job.status === "failed") {
        const message = `任务失败：${job.error || job.id}`;
        toast(message, "error", 7000);
        if (soundEnabled) playChime(true);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      }
    }
  }, [jobs, settings?.desktop_notify, settings?.notify_sound]);

  const loadUpgrade = useCallback(async (force = false) => {
    const payload = await api(`/api/engine/upgrade${force ? "?refresh=1" : ""}`);
    setUpgradeInfo(payload);
    return payload;
  }, []);

  useEffect(() => {
    if (!upgradeOpen) return undefined;
    loadUpgrade().catch(() => {});
    const timer = window.setInterval(() => loadUpgrade().catch(() => {}), 2000);
    return () => window.clearInterval(timer);
  }, [upgradeOpen, loadUpgrade]);

  const startUpgrade = async () => {
    if (!upgradeInfo?.url || !upgradeInfo?.sha256) return;
    try {
      await postJson("/api/engine/upgrade", {
        url: upgradeInfo.url,
        sha256: upgradeInfo.sha256,
        size: upgradeInfo.size,
      });
      toast("引擎升级已开始，请等待下载与校验完成。", "success");
      await loadUpgrade();
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  };

  const logsSeqRef = useRef(0);
  const loadLogs = useCallback(async (jobId) => {
    const seq = ++logsSeqRef.current;
    const payload = await api(`/api/jobs/${encodeURIComponent(jobId)}/logs?tail=360`);
    // 旧请求可能晚于新请求返回；只接受最新一次、且仍是当前选中任务的响应。
    if (seq !== logsSeqRef.current || selectedJobRef.current !== jobId) return;
    setLogs({
      text: payload.text || "",
      hudLines: Array.isArray(payload.hud_lines) ? payload.hud_lines : [],
      hudStatus: payload.hud_status || "",
      jobId,
    });
  }, []);

  const selectJob = useCallback((id) => {
    logsSeqRef.current += 1;
    setSelectedJobId(id);
    if (id) loadLogs(id).catch(() => {});
  }, [loadLogs]);

  const onRetry = async (job) => {
    if (!job) return;
    try {
      const retried = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/retry`, {});
      setSelectedJobId(retried.id);
      selectedJobRef.current = retried.id;
      await refreshJobs();
      await loadLogs(retried.id);
      toast(`已创建重试任务 ${retried.id}。`, "success", 5000);
      setView("create");
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  };

  const jobsRef = useRef(jobs);
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);

  const pollTimer = useRef(null);
  useEffect(() => {
    if (sseConnected) return undefined;
    pollTimer.current = window.setInterval(async () => {
      const current = jobsRef.current;
      const nowSeconds = Date.now() / 1000;
      const running = current.some((j) => ["queued", "running"].includes(j.status));
      const recentInterrupted = current.some((j) => (
        j.status === "interrupted"
        && j.started_epoch
        && nowSeconds - Number(j.started_epoch) < 1800
      ));
      if (!running && !recentInterrupted) return;
      await refreshJobs().catch(() => {});
      if (selectedJobId) await loadLogs(selectedJobId).catch(() => {});
    }, 2000);
    return () => window.clearInterval(pollTimer.current);
  }, [sseConnected, selectedJobId, refreshJobs, loadLogs]);

  useEffect(() => { if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight; }, [logs]);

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
    toast(`已应用修复：${conflict.fix_label || "参数已更新"}`, "success", 2600);
  }, []);

  const onSubmit = async () => {
    if (submitting) return;
    const payload = collectPayload();
    setSubmitting(true);
    try {
      const precheck = await postJson("/api/precheck", payload);
      setPrecheckState({
        ok: Boolean(precheck.ok),
        errors: precheck.errors || [],
        warnings: precheck.warnings || [],
        conflicts: precheck.conflicts || [],
        loading: false,
      });
      if (!precheck.ok) {
        const count = (precheck.errors || []).length;
        toast(`提交前发现 ${count} 项参数冲突，请在「运行前检查」中点击一键修复或调整参数。`, "warning", 6500);
        return;
      }
      try { validate(); } catch (error) { toast(error.message, "warning"); return; }
      const job = await postJson("/api/jobs", payload);
      setSelectedJobId(job.id);
      selectedJobRef.current = job.id;
      toast(`任务 ${job.id} 已加入队列。`, "success");
      // 提交成功后立即释放页面；刷新列表与日志放到后台，避免阻塞按钮和遮罩。
      refreshJobs().catch(() => {});
      loadLogs(job.id).catch(() => {});
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setSubmitting(false);
    }
  };

  const onCancel = async (jobId) => {
    try { await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}); toast("已发送停止请求。", "warning"); await refreshJobs(); }
    catch (error) { toast(error.message, "error"); }
  };

  const onDeleteJob = (job) => {
    if (!job) return;
    if (["queued", "running"].includes(job.status)) {
      toast("任务正在排队或运行中，请先停止后再删除。", "warning");
      return;
    }
    const label = job.title || job.id;
    setConfirmDialog({
      title: "删除作品",
      message: `确定要删除「${label}」吗？`,
      detail: "对应的输出文件、日志和参数快照也会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await postJson(`/api/jobs/${encodeURIComponent(job.id)}/delete`, {});
          if (selectedJobId === job.id) {
            logsSeqRef.current += 1;
            setSelectedJobId(null);
            setLogs({ text: "", jobId: "" });
          }
          await refreshJobs();
          setConfirmDialog(null);
          toast("作品已删除。", "success");
        } catch (error) {
          toast(error.message, "error", 6000);
        }
      },
    });
  };

  const reuseJob = (job) => {
    const params = job?.params;
    if (!params) {
      toast("该任务没有可复用的参数快照。", "warning");
      return;
    }
    if (isDramaJobParams(params)) {
      setDramaImport({
        kind: "job",
        job,
        token: `job-${job.id}-${Date.now()}`,
      });
      setView("drama");
      toast(
        params.extend_clip
          ? "已把续写任务导入短剧工作区。"
          : "已把分镜任务导入短剧工作区。",
        "success",
        4600
      );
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
        upscaleSeed: modifierValue("seed", "-1"),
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
      setStep(3);
      setView("create");
      toast("已复用超分任务的源文件与参数。", "success");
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
    setCreative((prev) => ({
      ...prev,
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
      sampler: params.sampler || "lcm",
      steps: params.steps ?? 6,
      cfg: params.cfg ?? 1,
      seed: params.seed ?? -1,
      spark: Boolean(params.spark),
      audio: params.audio || "generate",
      pins: params.pins || "",
      keyframeUntil: params.keyframe_until ?? "",
      knots: params.knots || "",
      shift: params.shift || "",
      canvas: params.canvas || "",
      mask: params.mask || "",
      denoise: params.denoise ?? "",
      diffDiffusion: params.diff_diffusion || "",
      facefix: Boolean(params.facefix),
      controlnet: params.controlnet || "",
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
      cudaGraph: params.cuda_graph || "",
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
      saveDtype: params.save_dtype || "",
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
      });
    }
    if (characterPatch) setLoras(pipelineLoraMap(models, characterPatch));
    else setLoras(nextLoras);
    setStep(3);
    setView("create");
    const missingLoras = savedLoras.filter((lora) => !models.loras.some((item) => item.path === lora.path));
    if (missingLoras.length) {
      toast(`已复用参数，但有 ${missingLoras.length} 个 LoRA 不在当前模型目录，已跳过。`, "warning", 6000);
    } else if (characterPatch) {
      toast("已复用参数，并自动套用可用的 H3 Ref2VA 换人管线。", "success", 5200);
    } else {
      toast("已复用该任务的参数。", "success");
    }
    document.querySelector(".creator-panel")?.scrollTo({ top: 0, behavior: "smooth" });
  };

  const useRefmod = (name) => {
    const token = `${name}:1:1`;
    const pipeline = characterPipelinePatch(
      models,
      "auto",
      refs
    );
    setCreative((previous) => {
      const existing = String(previous.refmods || "").split(/\s+/).filter(Boolean);
      const alreadySelected = existing.some((item) => item.split(":")[0] === name);
      return {
        ...previous,
        ...workflowPatch("character"),
        ...pipeline,
        ...(previous.workflow === "upscale" || previous.mode === "upscale"
          ? { upscaler: "" }
          : {}),
        megapixels: DEFAULT_VIDEO_MEGAPIXELS,
        refmods: (alreadySelected ? existing : [...existing, token]).join(" "),
      };
    });
    setLoras(pipelineLoraMap(models, pipeline));
    setRefModManagerOpen(false);
    setStep(3);
    setView("create");
    if (pipeline.checkpoint) {
      toast(`已切换到视频换人，并加入 RefMod「${name}」。`, "success", 4200);
    } else {
      toast(
        `已加入 RefMod「${name}」，但没有找到可用的 H3 Ref2VA 换人模型；请先安装主模型。`,
        "warning",
        8000
      );
    }
  };

  const selectedJob = jobs.find((j) => j.id === selectedJobId) || null;
  const createViewActive = view !== "library" && view !== "examples" && view !== "drama";

  return (
    <div className="app-shell">
      {shutdownInfo ? (
        <div className="shutdown-banner" role="status">
          <span className="shutdown-banner-icon" aria-hidden="true">⏻</span>
          <span>
            任务队列已结束，将在
            <strong>{Math.max(0, Math.round(Number(shutdownInfo.scheduled_at || 0) - shutdownNow))}</strong>
            秒后自动关机
          </span>
          <button type="button" className="mini-button accent-outline" onClick={cancelShutdown}>取消关机</button>
        </div>
      ) : null}
      <Topbar system={system} models={models} settings={settings} view={view} onNavigate={setView} jobCount={jobTotal}
        onRefresh={() => refresh(true)} onOpenSettings={() => setSettingsOpen(true)}
        onOpenAIConfig={() => setAiConfigOpen(true)} onCleanupUploads={cleanupUploads}
        onFreeVram={freeVram}
        onUpgrade={() => { setUpgradeInfo(null); setUpgradeOpen(true); }}
        updateAvailable={Boolean(upgradeInfo?.update_available)} loading={loading} />
      {/* 主视图首次访问才挂载，之后常驻：切回页面时保留筛选、页码与滚动位置。 */}
      <div className="view-stack">
        {(visitedViews.has("library") || view === "library") ? (
        <div
          className={`view-layer${view === "library" ? " is-active" : ""}`}
          aria-hidden={view !== "library"}
          inert={view !== "library"}
        >
          <Suspense fallback={<ViewLoading label="正在加载作品库…" />}>
          <LibraryPage
            jobs={jobs}
            selectedJobId={selectedJobId}
            onOpen={(job) => {
              if (!job) { setView("create"); return; }
              if (isDramaJobParams(job.params || {})) {
                setDramaImport({
                  kind: "job",
                  job,
                  token: `job-open-${job.id}-${Date.now()}`,
                });
                setView("drama");
                return;
              }
              setSelectedJobId(job.id);
              selectedJobRef.current = job.id;
              // 作品库分页后可能打开不在最近任务列表里的旧作品，先并入当前列表以便预览与操作。
              setJobs((previous) => (
                previous.some((item) => item.id === job.id) ? previous : [job, ...previous]
              ));
              loadLogs(job.id).catch(() => {});
              setView("create");
            }}
            onReuse={reuseJob}
            onDelete={onDeleteJob}
            onCancel={onCancel}
            onRetry={onRetry}
            onRefresh={() => refreshJobs().catch(() => {})}
          />
          </Suspense>
        </div>
        ) : null}
        {(visitedViews.has("examples") || view === "examples") ? (
        <div
          className={`view-layer${view === "examples" ? " is-active" : ""}`}
          aria-hidden={view !== "examples"}
          inert={view !== "examples"}
        >
          <Suspense fallback={<ViewLoading label="正在加载示例库…" />}>
            <ExamplePage onApply={applyExample} />
          </Suspense>
        </div>
        ) : null}
        {(visitedViews.has("drama") || view === "drama") ? (
        <div
          className={`view-layer${view === "drama" ? " is-active" : ""}`}
          aria-hidden={view !== "drama"}
          inert={view !== "drama"}
        >
          <Suspense fallback={<ViewLoading label="正在加载短剧工作区…" />}>
          <DramaStudio
            models={models}
            refmods={refmods}
            jobs={jobs}
            settings={settings}
            initialImport={dramaImport}
            onImportHandled={() => setDramaImport(null)}
            onOpenJob={(jobId) => {
              setSelectedJobId(jobId);
              selectedJobRef.current = jobId;
              loadLogs(jobId).catch(() => {});
              setView("library");
            }}
          />
          </Suspense>
        </div>
        ) : null}
        {(visitedViews.has("create") || createViewActive) ? (
        <div
          className={`view-layer${createViewActive ? " is-active" : ""}`}
          aria-hidden={!createViewActive}
          inert={!createViewActive}
        >
          <div className={`main-grid wizard-grid${recentCollapsed ? " recent-collapsed" : ""}${selectedJob ? "" : " preview-compact"}`}>
            <CreatorPanel creative={creative} set={set} resolution={resolution} alignedFrames={effectiveFrames}
              models={models} loras={loras} setLoras={setLoras} refs={refs} setRefs={setRefs}
              firstFrame={firstFrame} setFirstFrame={setFirstFrame} lastFrame={lastFrame} setLastFrame={setLastFrame}
              fileInputRef={fileInputRef} preview={previewState.command} previewMeta={previewState}
              precheck={precheckState} onApplyFix={applyPrecheckFix}
              modelReadiness={modelReadiness} invalidModels={invalidModels}
              onSubmit={onSubmit} submitting={submitting} jobs={jobs}
              onCancel={onCancel} settings={settings} system={system} onOpenSettings={() => setSettingsOpen(true)}
              refmods={refmods}
              onOpenRefModManager={() => setRefModManagerOpen(true)}
              onUseRefmod={useRefmod}
              onModeChange={(mode) => applyModeDefault(mode, { notify: true })}
              onWorkflowChange={applyWorkflow}
              recipes={recipes}
              onSaveRecipe={saveRecipe}
              onApplyRecipe={applyRecipe}
              onDeleteRecipe={deleteRecipe}
              onImportRecipes={importRecipes}
              loading={loading}
              promptLanguage={promptLanguage}
              onPromptLanguageChange={changePromptLanguage}
              step={step} setStep={setStep} />
            <OutputPanel selectedJobId={selectedJobId} setSelectedJobId={selectJob}
              logs={logs} logRef={logRef} selectedJob={selectedJob}
              onCancel={onCancel} onReuse={reuseJob} onDelete={onDeleteJob} onRetry={onRetry} />
            <RecentTasksPanel jobs={jobs} selectedJobId={selectedJobId} onSelect={selectJob} onNavigate={setView}
              collapsed={recentCollapsed} onToggleCollapsed={() => setRecentCollapsed((value) => !value)} />
          </div>
        </div>
        ) : null}
      </div>
      {settingsOpen && (
        <Suspense fallback={<ModalLoading label="正在加载设置…" />}>
        <SettingsModal settings={settings} system={system} models={models}
          onClose={() => setSettingsOpen(false)}
          onOpenModels={() => setModelsModalOpen(true)}
          onSaved={(payload) => { refresh(true); setSettingsOpen(false); toast("配置已保存，模型扫描完成。"); }} />
        </Suspense>
      )}
      {modelsModalOpen && (
        <Suspense fallback={<ModalLoading label="正在加载模型下载…" />}>
        <ModelDownloadModal open modelsDir={settings?.models_dir || ""}
          onClose={() => setModelsModalOpen(false)}
          onRefresh={() => refresh(true)} />
        </Suspense>
      )}
      {aiConfigOpen && (
        <Suspense fallback={<ModalLoading label="正在加载 AI 配置…" />}>
        <AIConfigModal
          settings={settings}
          onClose={() => setAiConfigOpen(false)}
          onSaved={(nextSettings) => {
            setData((previous) => (previous ? { ...previous, settings: nextSettings } : previous));
            setAiConfigOpen(false);
          }}
        />
        </Suspense>
      )}
      {refModManagerOpen && (
        <Suspense fallback={<ModalLoading label="正在加载 RefMod 管理器…" />}>
        <RefModManager
          modelsDir={settings?.models_dir || ""}
          jobs={jobs}
          onClose={() => setRefModManagerOpen(false)}
          onChanged={refreshRefmods}
          onUse={useRefmod}
        />
        </Suspense>
      )}
      {upgradeOpen && (
        <Suspense fallback={<ModalLoading label="正在加载引擎升级…" />}>
        <EngineUpgradeModal
          open
          info={upgradeInfo}
          onClose={() => setUpgradeOpen(false)}
          onRefresh={loadUpgrade}
          onStart={startUpgrade}
        />
        </Suspense>
      )}
      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        message={confirmDialog?.message}
        detail={confirmDialog?.detail}
        confirmLabel={confirmDialog?.confirmLabel}
        cancelLabel={confirmDialog?.cancelLabel}
        tone={confirmDialog?.tone}
        onConfirm={confirmDialog?.onConfirm}
        onCancel={() => setConfirmDialog(null)}
      />
      <div className="toast-stack" id="toastStack" aria-live="polite" />
    </div>
  );
}
