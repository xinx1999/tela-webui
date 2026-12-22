import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  SAMPLERS, ASPECTS, basename, shortName, toast, formatBytes,
  alignedResolution, nearestAlignedFrames,
  H3_MAX_SINGLE_PASS_FRAMES, countPromptBeats, recommendedLongVideoBeats,
  DEFAULT_VIDEO_MEGAPIXELS, megapixelOptionsForMode, normalizeMegapixels,
} from "./api.js";
import { Select, SelectField } from "./Select.jsx";
import { AdvancedPanel } from "./AdvancedPanel.jsx";
import {
  ModelStep, isH3Ref2vaSwapModel, isCharacterSwapModel,
} from "./ModelPanel.jsx";
const StoryboardEditor = lazy(() => import("./StoryboardEditor.jsx").then((module) => ({ default: module.StoryboardEditor })));
import { RefModPicker } from "./RefModPicker.jsx";
import { UpscaleModelStep, UpscaleOptions, DEFAULT_CHAINED_UPSCALE } from "./UpscalePanel.jsx";
import { PromptViewer } from "./PromptViewer.jsx";
import { PromptTemplatePicker } from "./PromptTemplatePicker.jsx";
const PromptAssistant = lazy(() => import("./PromptAssistant.jsx").then((module) => ({ default: module.PromptAssistant })));
import { RecipeManager } from "./RecipeManager.jsx";
const LibraryAssetPicker = lazy(() => import("./LibraryAssetPicker.jsx").then((module) => ({ default: module.LibraryAssetPicker })));
import { moveItem, useDragSort } from "./useDragSort.js";
import {
  promptFromTemplate,
  storyboardMaxShotFrames,
  storyboardSeconds,
  templatesForWorkflow,
} from "./storyboard.js";
import { WORKFLOW_GUIDES } from "./workflowGuides.js";
import { WORKFLOWS, getWorkflow } from "./workflows.js";

import {
  AUDIO_LABELS,
  DURATION_PRESETS,
  PreflightPanel,
  REF_KIND_LABELS,
  UPSCALE_WIZARD_STEPS,
  WIZARD_STEPS,
  WatermarkControls,
  WorkflowGuide,
  durationRisk,
  missingTemplateRequirements,
  normalizedRefKind,
  probeVideoFile,
  probeVideoURL,
  swapOutputForVideo,
} from "./creatorParts.jsx";

export function CreatorPanel({ creative, set, resolution, alignedFrames,
  loras, setLoras, refs, setRefs, firstFrame, setFirstFrame, lastFrame, setLastFrame,
  fileInputRef, preview, previewMeta, precheck = null, onApplyFix,
  modelReadiness, invalidModels,
  onSubmit, submitting, jobs, onCancel,
  settings, system, models, onOpenSettings, onModeChange, onWorkflowChange,
  refmods = [], onOpenRefModManager, onUseRefmod, step = 1, setStep,
  recipes = [], onSaveRecipe, onApplyRecipe, onDeleteRecipe, onImportRecipes, loading = false,
  promptLanguage = "zh", onPromptLanguageChange }) {
  const hasLive = jobs.some((j) => ["queued", "running"].includes(j.status));
  const selectedLoraList = [...loras.entries()]
    .filter(([, value]) => value.checked)
    .map(([path, value]) => ({ name: basename(path), modifier: value.modifier || "" }));
  const frameTargetRef = useRef(null);
  const extendInputRef = useRef(null);
  const dubInputRef = useRef(null);
  const canvasInputRef = useRef(null);
  const maskInputRef = useRef(null);
  const upscaleInputRef = useRef(null);
  const [previewRef, setPreviewRef] = useState(null);
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false);
  const [upscaleLibraryOpen, setUpscaleLibraryOpen] = useState(false);
  const [frameLibraryTarget, setFrameLibraryTarget] = useState(null);
  const [promptAssistantOpen, setPromptAssistantOpen] = useState(false);
  const refSort = useDragSort((from, to) => setRefs((prev) => moveItem(prev, from, to)));
  const appliedPromptTemplateRef = useRef(null);
  const creatorPanelRef = useRef(null);
  const [submitRect, setSubmitRect] = useState(null);
  const [uploadState, setUploadState] = useState(null);
  const uploadAbortRef = useRef(null);
  const uploadActiveRef = useRef(false);
  const activeWorkflow = getWorkflow(creative.workflow || "text");
  const megapixelOptions = megapixelOptionsForMode(creative.mode);
  const effectiveStepCount = Math.max(1, Math.round(Number(creative.steps) || 6));
  const showReferences = activeWorkflow.mode === "ref2va" || activeWorkflow.mode === "image";
  const showFrames = activeWorkflow.mode === "fl2va";
  const frameLibraryPosition = frameLibraryTarget === "last" ? "last" : "first";
  const frameLibraryLabel = frameLibraryPosition === "last" ? "尾帧" : "首帧";
  const showExtend = activeWorkflow.extend;
  const showStoryboard = activeWorkflow.storyboard;
  const showCharacter = activeWorkflow.id === "character";
  const showLocalEdit = activeWorkflow.edit;
  const showDub = activeWorkflow.dub;
  const showUpscale = Boolean(activeWorkflow.upscale);
  const watermarkMediaKind = showUpscale
    ? (creative.upscaleSourceKind || "image")
    : (creative.mode === "image" ? "image" : "video");
  const finalStep = showUpscale ? 4 : 5;
  const availablePromptTemplates = creative.storyboardEnabled
    ? []
    : templatesForWorkflow(activeWorkflow.id);
  const showPromptTemplates = availablePromptTemplates.length > 0 || showCharacter;
  const clearPrompt = (field, label) => {
    if (!String(creative[field] || "").trim()) return;
    set({ [field]: "" });
    toast(`已清空${label}。`, "success", 2600);
  };
  const referenceKinds = refs.reduce((counts, ref) => {
    const kind = normalizedRefKind(ref);
    return { ...counts, [kind]: (counts[kind] || 0) + 1 };
  }, {});
  const refKindCounters = {};
  const refBadges = refs.map((ref) => {
    const kind = normalizedRefKind(ref);
    refKindCounters[kind] = (refKindCounters[kind] || 0) + 1;
    return { kind, label: `${REF_KIND_LABELS[kind]}${refKindCounters[kind]}` };
  });
  const assistantContext = {
    aspect: creative.aspect,
    frames: alignedFrames,
    seconds: alignedFrames / 24,
    audio: creative.audio,
    storyboard: Boolean(creative.storyboardEnabled),
    reference_kinds: referenceKinds,
  };
  const wizardSteps = showUpscale ? UPSCALE_WIZARD_STEPS : WIZARD_STEPS;
  const goToStep = (next) => { if (typeof setStep === "function") setStep(next); };
  useEffect(() => {
    const normalized = normalizeMegapixels(creative.mode, creative.megapixels);
    if (normalized !== String(creative.megapixels ?? "").trim()) {
      set({ megapixels: normalized });
    }
  }, [creative.mode, creative.megapixels, set]);
  useEffect(() => {
    if (step > wizardSteps.length && typeof setStep === "function") {
      setStep(wizardSteps.length);
    }
  }, [step, wizardSteps.length, setStep]);
  // 创作面板自身是滚动容器，绝对定位遮罩会随内容滚走；改用 fixed 覆盖它当前的可见区域。
  useEffect(() => {
    if (!submitting) {
      setSubmitRect(null);
      return undefined;
    }
    const update = () => {
      const node = creatorPanelRef.current;
      if (!node) return;
      const { top, left, width, height } = node.getBoundingClientRect();
      setSubmitRect({ top, left, width, height });
    };
    update();
    window.addEventListener("resize", update);
    return () => window.removeEventListener("resize", update);
  }, [submitting]);
  const promptBeats = countPromptBeats(creative.prompt);
  const recommendedBeats = recommendedLongVideoBeats(alignedFrames);
  const isLongVideo = creative.mode !== "image"
    && !creative.storyboardEnabled
    && alignedFrames > H3_MAX_SINGLE_PASS_FRAMES;
  const hasPictureReference = refs.some((ref) => ref.kind === "image");
  const hasVideoReference = refs.some((ref) => ref.kind === "video");
  const h3SwapModel = (models.checkpoints || []).find(isH3Ref2vaSwapModel) || null;
  const selectedSwapModel = (models.checkpoints || []).find(
    (item) => item.path === creative.checkpoint && isCharacterSwapModel(item)
  ) || h3SwapModel;
  const applyCharacterVideoMetadata = (metadata) => {
    if (!showCharacter || !metadata?.width || !metadata?.height) return false;
    const size = swapOutputForVideo(metadata.width, metadata.height);
    set({
      customRes: true,
      customWidth: size.width,
      customHeight: size.height,
      aspect: size.aspect,
      ...(metadata.duration > 0
        ? { frames: Math.min(5000, nearestAlignedFrames(metadata.duration * 24)) }
        : {}),
      audio: "forced",
      pins: "",
      keyframeUntil: "",
    });
    toast(
      `已按参考视频 ${metadata.width}×${metadata.height} · ${Number(metadata.duration || 0).toFixed(1)} 秒设置 ${size.width}×${size.height} 输出，并将音频设为沿用原声。`,
      "success",
      7000
    );
    return true;
  };

  const cancelUpload = () => {
    uploadAbortRef.current?.abort();
    uploadAbortRef.current = null;
  };

  // 用 XHR 才能拿到上传进度；fetch 无法感知 2GB 大文件传到哪里。
  const uploadOne = (file, { index = 0, count = 1 } = {}) => new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    uploadAbortRef.current = xhr;
    xhr.open("POST", `/api/upload?filename=${encodeURIComponent(file.name)}`);
    xhr.upload.onprogress = (event) => {
      if (!event.lengthComputable) return;
      setUploadState({
        name: file.name, size: file.size, loaded: event.loaded, total: event.total,
        index, count,
      });
    };
    xhr.onload = () => {
      uploadAbortRef.current = null;
      let payload = null;
      try { payload = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(payload?.error || `上传失败（HTTP ${xhr.status}）`));
        return;
      }
      if (!payload || typeof payload.path !== "string") {
        reject(new Error("上传失败：服务端返回的格式不对，请检查地址是否正确。"));
        return;
      }
      resolve(payload);
    };
    xhr.onerror = () => {
      uploadAbortRef.current = null;
      reject(new Error("上传失败：网络连接中断。"));
    };
    xhr.onabort = () => {
      uploadAbortRef.current = null;
      reject(new Error("上传已取消。"));
    };
    xhr.send(file);
  });

  // 所有上传入口共用：互斥、显示文件大小/进度/当前文件、允许取消。
  const runUpload = async (files, handler) => {
    if (uploadActiveRef.current) {
      toast("正在上传素材，请等待完成或取消后再试。", "warning", 3200);
      return;
    }
    if (submitting) {
      toast("任务提交中，请稍后再上传素材。", "warning", 3200);
      return;
    }
    uploadActiveRef.current = true;
    const list = Array.isArray(files) ? files : [files];
    try {
      for (let i = 0; i < list.length; i += 1) {
        const file = list[i];
        if (!file) continue;
        setUploadState({ name: file.name, size: file.size, loaded: 0, total: file.size, index: i + 1, count: list.length });
        try {
          const payload = await uploadOne(file, { index: i + 1, count: list.length });
          await handler(file, payload);
        } catch (error) {
          if (error.message === "上传已取消。") {
            toast("上传已取消。", "warning", 2800);
            break;
          }
          toast(error.message, "error");
        }
      }
    } finally {
      uploadActiveRef.current = false;
      uploadAbortRef.current = null;
      setUploadState(null);
    }
  };

  const onExtendFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ extendClip: payload.path, extendClipName: item.name, extendClipUrl: payload.url || "" });
      toast("已添加续写前续视频。", "success", 3600);
    });
  };

  const onDubFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ dub: payload.path, dubName: item.name, dubUrl: payload.url || "" });
      toast("已添加配音源视频。", "success", 3600);
    });
  };

  const onUpscaleFile = (file) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({
        upscaleSource: payload.path,
        upscaleSourceName: item.name,
        upscaleSourceKind: payload.kind === "video" ? "video" : "image",
        upscaleSourceUrl: payload.url || "",
        upscaleSourceSize: payload.size || 0,
      });
      toast("已添加超分源文件。", "success", 3200);
    });
  };

  const onLocalAsset = (file, field) => {
    if (!file) return;
    runUpload(file, async (item, payload) => {
      set({ [field]: payload.path });
      toast(field === "canvas" ? "已添加画布素材。" : "已添加遮罩素材。", "success", 3200);
    });
  };

  const onFiles = (fileList, frameSetter = null) => {
    runUpload([...fileList], async (file, payload) => {
      const ext = file.name.split(".").pop().toLowerCase();
      const kind = /^(mp4|mov|webm|mkv)$/.test(ext) ? "video"
        : /^(wav|mp3|flac|ogg|m4a)$/.test(ext) ? "audio" : "image";
      if (creative.mode === "fl2va" && kind === "image") {
        const target = frameSetter || frameTargetRef.current;
        frameTargetRef.current = null;
        const item = { path: payload.path, url: payload.url, name: file.name };
        if (target) target(item);
        else if (!firstFrame) setFirstFrame(item);
        else if (!lastFrame) setLastFrame(item);
      } else {
        let metadata = null;
        if (kind === "video" && showCharacter) {
          metadata = await probeVideoFile(file);
          applyCharacterVideoMetadata(metadata);
        }
        setRefs((prev) => [...prev, {
          path: payload.path,
          url: payload.url,
          name: file.name,
          kind,
          ...(metadata?.width && metadata?.height
            ? { width: metadata.width, height: metadata.height, duration: metadata.duration }
            : {}),
        }]);
      }
    });
  };

  const activeRefmodNames = String(creative.refmods || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((token) => token.split(":")[0])
    .filter((name) => name && name !== "none");
  const hasActiveRefmod = activeRefmodNames.length > 0;
  const activeRefmodEntries = activeRefmodNames.map((name) => (
    (refmods || []).find((item) => item?.name === name) || null
  ));
  const refmodDescription = activeRefmodEntries
    .map((item) => String(item?.description || "").trim())
    .filter(Boolean)
    .join("; ");
  const refmodMissingDescription = hasActiveRefmod && activeRefmodEntries.some(
    (item) => !String(item?.description || "").trim()
  );

  const buildPromptFromTemplate = (template, language, audioMode = creative.audio) => (
    promptFromTemplate(template.id, "", {
      frames: alignedFrames,
      seconds: alignedFrames / 24,
      hasFirstFrame: Boolean(firstFrame),
      hasLastFrame: Boolean(lastFrame),
      hasPicture: hasPictureReference,
      hasRefmod: hasActiveRefmod,
      refmodDescription,
      hasVideo: hasVideoReference,
      audioMode,
      language,
    })
  );

  const applyPromptTemplate = (template) => {
    const nextAudio = template.recommended?.audio || creative.audio;
    const nextPrompt = buildPromptFromTemplate(template, promptLanguage, nextAudio);
    const appearanceNotice = "";
    appliedPromptTemplateRef.current = {
      id: template.id,
      prompt: nextPrompt,
      language: promptLanguage,
    };
    set({
      prompt: nextPrompt,
      ...(nextAudio !== creative.audio ? { audio: nextAudio } : {}),
    });
    const audioLabel = AUDIO_LABELS[nextAudio] || nextAudio;
    const audioNotice = nextAudio !== creative.audio
      ? ` 已同步切换音频模式为「${audioLabel}」。`
      : "";
    const missing = missingTemplateRequirements(template, {
      firstFrame,
      lastFrame,
      refs,
      creative,
    });
    const refmodNotice = refmodMissingDescription && /character/.test(template.workflow || "")
      ? " 所选 RefMod 没有填写 description，脸部替换效果会变弱，建议在 RefMod 管理器补全发色、发型和服装描述。"
      : "";
    if (missing.length) {
      toast(
        `已清空原提示词并填入「${template.label}」模板；还需要准备：${missing.join("、")}。${audioNotice}${appearanceNotice}${refmodNotice}`,
        "warning",
        7200
      );
      return;
    }
    toast(`已清空原提示词并填入「${template.label}」模板：${template.hint}${audioNotice}${appearanceNotice}${refmodNotice}`, refmodNotice ? "warning" : "success", 7200);
  };

  const changePromptLanguage = (nextLanguage) => {
    const applied = appliedPromptTemplateRef.current;
    if (
      applied
      && applied.language !== nextLanguage
      && creative.prompt === applied.prompt
    ) {
      const nextPrompt = buildPromptFromTemplate(
        { id: applied.id },
        nextLanguage,
        creative.audio
      );
      appliedPromptTemplateRef.current = {
        ...applied,
        prompt: nextPrompt,
        language: nextLanguage,
      };
      set({ prompt: nextPrompt });
      toast(
        nextLanguage === "en" ? "已将模板提示词切换为 English。" : "已将模板提示词切换为中文。",
        "success",
        2800
      );
    }
    onPromptLanguageChange?.(nextLanguage);
  };

  const resetAll = () => {
    set({
      mode: "t2va", workflow: "text", aspect: "16:9", megapixels: DEFAULT_VIDEO_MEGAPIXELS, frames: 209, sampler: "lcm",
      steps: 6, cfg: 1, seed: -1, audio: "generate", spark: true,
      prompt: "", negativePrompt: "", checkpoint: creative.checkpoint, preset: "", textEncoder: "",
      imageVae: "", upscaler: "", customRes: false, customWidth: 1312, customHeight: 736,
      pins: "", keyframeUntil: "", knots: "", shift: "",
      canvas: "", mask: "", denoise: "", diffDiffusion: "", controlnet: "", control: "", facefix: false,
      guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: "",
      crf: "", pixFmt: "", videoCodec: "", stepCache: "", metadata: "", name: "",
      refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
      windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
      videoVae: "", videoVaeDecode: "", audioVae: "", videoPreset: "", previewMode: "", remake: "",
      cudaGraph: "", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
      refinerResidency: "", dub: "", dubName: "", dubUrl: "", platoKey: "", dwdAdapter: "", extraArgs: "",
      storyboardEnabled: false, storyboard: [],
      extendClip: "", extendClipName: "", extendClipUrl: "",
      extendFrames: "", extendAt: "", extendNoAudio: false, extendSoft: false,
      watermarkEnabled: true, watermarkText: "xin", watermarkImage: true, watermarkVideo: true,
      chainedUpscale: { ...DEFAULT_CHAINED_UPSCALE },
      upscaleChunkEnabled: true, upscaleChunkSeconds: "30", upscaleChunkThreshold: "45",
      upscaleSource: "", upscaleSourceName: "", upscaleSourceKind: "", upscaleSourceUrl: "",
      upscaleSourceSize: 0,
    });
    setRefs([]);
    setFirstFrame(null);
    setLastFrame(null);
    const next = new Map(loras);
    for (const v of next.values()) v.checked = false;
    setLoras(next);
    if (typeof onModeChange === "function") onModeChange("t2va");
    goToStep(1);
    toast("创作参数已重置。");
  };

  return (
    <>
    <section className="panel creator-panel wizard-panel" ref={creatorPanelRef}>
      <div className="creator-heading wizard-heading">
        <div>
          <span className="eyebrow">CREATE</span>
          <h1>创作主控台</h1>
          <span className="creator-workflow-label">{activeWorkflow.title}</span>
        </div>
        <div className="wizard-heading-actions">
          <span className="wizard-progress-label">步骤 {step} / {wizardSteps.length}</span>
          <button type="button" className="text-button" onClick={resetAll}>重置参数</button>
        </div>
      </div>

      <div className={`wizard-steps wizard-steps-${wizardSteps.length}`}>
        {wizardSteps.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`wizard-step${step === item.id ? " active" : ""}${step > item.id ? " done" : ""}`}
            onClick={() => goToStep(item.id)}
          >
            <span className="wizard-step-index">{step > item.id ? "✓" : item.id}</span>
            <span className="wizard-step-copy">
              <strong>{item.title}</strong>
              <small>{item.hint}</small>
            </span>
          </button>
        ))}
      </div>

      {uploadState && (
        <div className="upload-progress" role="status" aria-live="polite">
          <div className="upload-progress-head">
            <strong>
              {uploadState.count > 1 ? `上传中 ${uploadState.index}/${uploadState.count}：` : "上传中："}
              <span title={uploadState.name}>{uploadState.name}</span>
            </strong>
            <button type="button" className="mini-button" onClick={cancelUpload}>取消上传</button>
          </div>
          <div className="upload-progress-track">
            <div
              className="upload-progress-fill"
              style={{ width: `${uploadState.total ? Math.min(100, (uploadState.loaded / uploadState.total) * 100) : 0}%` }}
            />
          </div>
          <div className="upload-progress-meta">
            <span>{formatBytes(uploadState.loaded)} / {formatBytes(uploadState.size)}</span>
            <span>{uploadState.total ? Math.min(100, Math.round((uploadState.loaded / uploadState.total) * 100)) : 0}%</span>
          </div>
        </div>
      )}

      <div className="wizard-step-body" key={step}>
        {step === 1 && (
          <div className="wizard-pane">
            <div className="workflow-grid" role="tablist" aria-label="创作工作流">
              {WORKFLOWS.filter((flow) => !flow.hidden).map((flow) => (
                <button
                  key={flow.id}
                  type="button"
                  role="tab"
                  aria-selected={activeWorkflow.id === flow.id}
                  className={`workflow-card${activeWorkflow.id === flow.id ? " active" : ""}`}
                  onClick={() => {
                    if (activeWorkflow.id === flow.id) return;
                    if (typeof onWorkflowChange === "function") onWorkflowChange(flow.id);
                    else set({
                      workflow: flow.id,
                      mode: flow.mode,
                      storyboardEnabled: Boolean(flow.storyboard),
                    });
                  }}
                >
                  <span className="workflow-icon" aria-hidden="true">{flow.icon}</span>
                  <span className="workflow-copy">
                    <strong>{flow.title}</strong>
                    <small>{flow.description}</small>
                  </span>
                  {flow.storyboard || flow.extend || flow.edit ? <span className="workflow-badge">工作流</span> : null}
                </button>
              ))}
            </div>
            <div className="workflow-desc">
              <strong>{activeWorkflow.title}</strong>
              <span>{activeWorkflow.description}</span>
            </div>

            <WorkflowGuide workflow={activeWorkflow} />

            {showStoryboard && (
              <div className="wizard-info-card workflow-info">
                <strong>分段故事板</strong>
                <span>在「提示词与素材」的「分段故事板」编辑器里逐镜填写提示词、时长、承接关系、seed 与 RefMod；每镜会通过 <code>--shots</code> 连续渲染。</span>
              </div>
            )}

          </div>
        )}

        {step === 2 && (
          <div className="wizard-pane">
            {showUpscale ? (
              <>
                <div className="section-card upscale-source-upload">
                  <div className="section-title-row">
                    <div>
                      <h2>超分源文件</h2>
                      <span className="section-meta">上传或从作品库选择图片 / 视频；不会加载 DiT 主模型</span>
                    </div>
                    {creative.upscaleSource ? <span className="extension-badge">已添加</span> : null}
                  </div>
                  {creative.upscaleSource ? (
                    <div className="upscale-selected">
                      <div className="upscale-selected-preview">
                        {creative.upscaleSourceKind === "video"
                          ? <video src={creative.upscaleSourceUrl} muted preload="metadata" />
                          : <img src={creative.upscaleSourceUrl} alt={creative.upscaleSourceName} />}
                      </div>
                      <div>
                        <strong title={creative.upscaleSource}>
                          {creative.upscaleSourceName || basename(creative.upscaleSource)}
                        </strong>
                        <span>{creative.upscaleSourceKind === "video" ? "视频 · 输出 MP4，保留 FPS / 音轨" : "图片 · 输出保持原图片格式"}</span>
                      </div>
                      <button
                        type="button"
                        className="frame-library-swap"
                        onClick={() => setUpscaleLibraryOpen(true)}
                      >
                        从作品库选择
                      </button>
                      <button
                        type="button"
                        className="mini-button danger-button"
                        onClick={() => set({
                          upscaleSource: "",
                          upscaleSourceName: "",
                          upscaleSourceKind: "",
                          upscaleSourceUrl: "",
                          upscaleSourceSize: 0,
                        })}
                      >
                        移除
                      </button>
                    </div>
                  ) : (
                    <div
                      className="drop-zone library-drop"
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        onUpscaleFile(event.dataTransfer.files?.[0]);
                      }}
                      onClick={() => upscaleInputRef.current?.click()}
                    >
                      <span className="frame-empty-icon" aria-hidden="true">＋</span>
                      <strong>添加要放大的图片或视频</strong>
                      <span>拖拽或点击上传；支持 PNG / JPG / WEBP / BMP / MP4 / MOV / WEBM / MKV</span>
                      <input
                        ref={upscaleInputRef}
                        type="file"
                        accept="image/*,video/*"
                        hidden
                        onChange={(event) => {
                          onUpscaleFile(event.target.files?.[0]);
                          event.target.value = "";
                        }}
                      />
                      <button
                        type="button"
                        className="frame-library-link"
                        onClick={(event) => { event.stopPropagation(); setUpscaleLibraryOpen(true); }}
                      >
                        从作品库选择
                      </button>
                    </div>
                  )}
                  <small className="workflow-help">
                    独立超分不需要提示词、checkpoint、步数或 CFG；视频会保留原 FPS 与音轨。
                  </small>
                </div>
                <UpscaleModelStep
                  creative={creative}
                  set={set}
                  models={models}
                  system={system}
                  settings={settings}
                />
              </>
            ) : (
              <ModelStep
                models={models}
                settings={settings}
                creative={creative}
                set={set}
                loras={loras}
                setLoras={setLoras}
                onOpenSettings={onOpenSettings}
              />
            )}
          </div>
        )}

        {step === 3 && (
          <div className="wizard-pane">
            {showUpscale ? (
              <>
                <UpscaleOptions creative={creative} set={set} resolution={resolution} />
                <WatermarkControls
                  creative={creative}
                  set={set}
                  mediaKind={watermarkMediaKind}
                  note="超分任务会在放大完成后叠加水印。"
                />
              </>
            ) : (
              <>
            {showExtend && (
              <div className="section-card extend-card">
                <div className="section-title-row">
                  <div>
                    <h2>视频续写</h2>
                    <span className="section-meta">从上一段视频的结尾继续生成</span>
                  </div>
                  {creative.extendClip ? <span className="extension-badge">已添加</span> : null}
                </div>
                {creative.extendClip ? (
                  <div className="extend-selected">
                    {creative.extendClipUrl ? (
                      <video src={creative.extendClipUrl} muted preload="metadata" />
                    ) : (
                      <span className="extend-file-mark">▶</span>
                    )}
                    <div>
                      <strong title={creative.extendClip}>{creative.extendClipName || basename(creative.extendClip)}</strong>
                      <span>{creative.extendClip}</span>
                    </div>
                    <button type="button" className="mini-button danger-button"
                      onClick={() => set({ extendClip: "", extendClipName: "", extendClipUrl: "" })}>移除</button>
                  </div>
                ) : (
                  <div
                    className="drop-zone compact-drop"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      onExtendFile(event.dataTransfer.files?.[0]);
                    }}
                    onClick={() => extendInputRef.current?.click()}
                  >
                    <strong>添加前续视频</strong>
                    <span>拖拽或点击上传 MP4 / MOV / WEBM / MKV</span>
                    <input ref={extendInputRef} type="file" accept="video/*" hidden
                      onChange={(event) => {
                        onExtendFile(event.target.files?.[0]);
                        event.target.value = "";
                      }} />
                  </div>
                )}
                <div className="extend-options-grid workflow-extend-options">
                  <label><span>续写帧数</span><input type="number" min="0" value={creative.extendFrames}
                    placeholder="自动" onChange={(event) => set({ extendFrames: event.target.value })} /></label>
                  <label><span>衔接帧索引</span><input type="number" min="0" value={creative.extendAt}
                    placeholder="自动" onChange={(event) => set({ extendAt: event.target.value })} /></label>
                  <label className="switch-row inline"><span><strong>不沿用音频</strong></span>
                    <input type="checkbox" checked={creative.extendNoAudio}
                      onChange={(event) => set({ extendNoAudio: event.target.checked })} />
                    <span className="switch-track" /></label>
                  <label className="switch-row inline"><span><strong>软引导 :soft</strong></span>
                    <input type="checkbox" checked={creative.extendSoft}
                      onChange={(event) => set({ extendSoft: event.target.checked })} />
                    <span className="switch-track" /></label>
                </div>
                <small className="workflow-help">故事板与续写不能同时使用；局部重绘与续写同时使用时需开启软引导。</small>
              </div>
            )}

            {showDub && (
              <div className="section-card dub-card">
                <div className="section-title-row">
                  <div>
                    <h2>配音重制</h2>
                    <span className="section-meta">锁定原视频画面，只生成新的音频轨</span>
                  </div>
                  {creative.dub ? <span className="extension-badge">已添加</span> : null}
                </div>
                {creative.dub ? (
                  <div className="extend-selected">
                    {creative.dubUrl ? (
                      <video src={creative.dubUrl} muted preload="metadata" />
                    ) : (
                      <span className="extend-file-mark">♫</span>
                    )}
                    <div>
                      <strong title={creative.dub}>{creative.dubName || basename(creative.dub)}</strong>
                      <span>{creative.dub}</span>
                    </div>
                    <button type="button" className="mini-button danger-button"
                      onClick={() => set({ dub: "", dubName: "", dubUrl: "" })}>移除</button>
                  </div>
                ) : (
                  <div
                    className="drop-zone compact-drop"
                    onDragOver={(event) => event.preventDefault()}
                    onDrop={(event) => {
                      event.preventDefault();
                      onDubFile(event.dataTransfer.files?.[0]);
                    }}
                    onClick={() => dubInputRef.current?.click()}
                  >
                    <strong>添加要配音的视频</strong>
                    <span>拖拽或点击上传 MP4 / MOV / WEBM / MKV</span>
                    <input ref={dubInputRef} type="file" accept="video/*" hidden
                      onChange={(event) => {
                        onDubFile(event.target.files?.[0]);
                        event.target.value = "";
                      }} />
                  </div>
                )}
                <small className="workflow-help">
                  提示词描述对白、音效与环境声；Tela 会锁定源视频并重新生成音频。输出为带新音轨的视频，适合后期配音。
                </small>
              </div>
            )}

            {showReferences && (
              <>
                <div
                  className="drop-zone library-drop"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <span className="frame-empty-icon" aria-hidden="true">＋</span>
                  <strong>{activeWorkflow.mode === "image" ? "添加参考图片" : showCharacter ? "添加角色参考素材" : "添加参考素材"}</strong>
                  <span>
                    拖拽到此处，或点击上传
                    {activeWorkflow.mode === "image" ? "图片" : showCharacter ? "角色图片、视频或音频" : "图片、视频和音频"}
                  </span>
                  <input ref={fileInputRef} type="file" multiple hidden
                    accept={activeWorkflow.mode === "image" ? "image/*" : "image/*,video/*,audio/*"}
                    onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
                  <button
                    type="button"
                    className="frame-library-link"
                    onClick={(e) => { e.stopPropagation(); setLibraryPickerOpen(true); }}
                  >
                    从作品库选择
                  </button>
                </div>
                {activeWorkflow.mode === "image" && (
                  <small className="workflow-help">
                    人物换脸/换装建议上传两张图：第 1 张人物，第 2 张服装或造型；提示词中用 <code>&lt;Picture 1&gt;</code>、<code>&lt;Picture 2&gt;</code> 明确引用。
                  </small>
                )}
                {showCharacter && (
                  <small className="workflow-help">
                    先放人物图或选择 RefMod，再上传一段表演视频。上传视频后会自动匹配横竖画幅、约 0.57 MP 输出与 24 FPS 帧数；不要再上传第二段视频。
                  </small>
                )}

                {refs.length > 0 && (
                  <>
                    <small className="workflow-help">
                      拖动素材卡片右下角的 ⠿ 可调整顺序；排列顺序就是 {"<Picture 1>"}、{"<Picture 2>"} 的编号。
                    </small>
                    <div className="ref-grid">
                      {refs.map((ref, idx) => {
                        const badge = refBadges[idx] || { kind: normalizedRefKind(ref), label: "图片1" };
                        return (
                        <div
                          key={ref.path || ref.name}
                          className={`ref-card${refSort.dragIndex === idx ? " sorting-dragging" : ""}${refSort.overIndex === idx ? " sorting-over" : ""}`}
                          title={`点击预览 · ${ref.name}`}
                          {...refSort.dropProps(idx)}
                        >
                          <button
                            type="button"
                            className="ref-preview"
                            title="点击预览大图 / 播放视频"
                            onClick={() => setPreviewRef(ref)}
                          >
                            {ref.kind === "image" && ref.url ? (
                              <img src={ref.url} alt={ref.name} />
                            ) : ref.kind === "video" && ref.url ? (
                              <video src={ref.url} muted preload="metadata" />
                            ) : (
                              <span className="ref-audio-mark">♪</span>
                            )}
                            <span className={`ref-kind-badge ref-kind-${badge.kind}`}>
                              {badge.label}
                            </span>
                            <span className="ref-preview-hint">点击预览</span>
                          </button>
                          <div className="ref-card-foot">
                            <span className="ref-name">{ref.name}</span>
                            <span className="sort-handle ref-sort-handle" aria-label="拖动排序" {...refSort.handleProps(idx)}>⠿</span>
                          </div>
                          <button
                            type="button"
                            className="ref-remove"
                            title="移除素材"
                            onClick={() => setRefs((prev) => prev.filter((_, i) => i !== idx))}
                          >
                            ✕
                          </button>
                        </div>
                        );
                      })}
                    </div>
                  </>
                )}
              </>
            )}

            {showCharacter && (
              <details className="section-card character-card">
                <summary className="section-title-row character-card-summary">
                  <div>
                    <h2>角色一致性</h2>
                    <span className="section-meta">参考图负责外观，RefMod 负责可复用的角色身份</span>
                  </div>
                  <span className="character-card-summary-right">
                    <span className="workflow-badge">RefMod</span>
                    <span className="character-card-chevron" aria-hidden="true">⌄</span>
                  </span>
                </summary>
                <div className="character-card-body">
                <RefModPicker
                  value={creative.refmods}
                  onChange={(value) => set({ refmods: value })}
                  refmods={refmods}
                  onManage={onOpenRefModManager}
                />
                <div className="wizard-info-card workflow-info">
                  <strong>外观完全参考人物图 / RefMod</strong>
                  <span>脸、发型、体型与整套服装、鞋和配饰全部来自人物图或 RefMod，无需另写外观描述。套用提示词模板即可。</span>
                </div>
                {selectedSwapModel ? (
                  <div className="wizard-info-card workflow-info">
                    <strong>换人管线已就绪</strong>
                    <span>
                      当前将使用 H3 Ref2VA：{selectedSwapModel.name}。参考视频提供动作与镜头，
                      脸、发型、体型和完整服装来自人物图或 RefMod。
                    </span>
                  </div>
                ) : (
                  <div className="wizard-info-card workflow-info swap-model-missing">
                    <strong>缺少可用的换人主模型</strong>
                    <span>请先安装 Singularity / H3 Ref2VA INT8 换人主模型。</span>
                  </div>
                )}
                <div className="character-recipe">
                  <strong>推荐用法</strong>
                  <span>换人时参考视频请选原片：人物图或 RefMod 负责身份，视频负责动作、机位与场景；输出画幅会按视频自动匹配到约 0.57 MP。</span>
                </div>
                </div>
              </details>
            )}

            {showFrames && (
              <div className="frame-drop-grid">
                {[
                  ["first", "首帧", firstFrame, setFirstFrame],
                  ["last", "尾帧", lastFrame, setLastFrame],
                ].map(([position, label, current, setter]) => (
                  <div key={position}
                    className={`drop-zone frame-drop${current ? " has-preview" : ""}`}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={(e) => { e.preventDefault(); frameTargetRef.current = setter; onFiles(e.dataTransfer.files, setter); }}
                    onClick={() => { frameTargetRef.current = setter; fileInputRef.current?.click(); }}>
                    {current ? (
                      <>
                        <div className="frame-preview">
                          {current.url ? <img src={current.url} alt={current.name} /> : <span>已上传</span>}
                        </div>
                        <div className="frame-caption">
                          <strong>{label}</strong>
                          <span title={current.name}>{current.name}</span>
                          <button type="button" className="frame-library-swap"
                            title={`从作品库更换${label}`}
                            onClick={(e) => { e.stopPropagation(); setFrameLibraryTarget(position); }}>
                            作品库
                          </button>
                        </div>
                        <button type="button" className="frame-remove" title="移除图片"
                          onClick={(e) => { e.stopPropagation(); setter(null); }}>✕</button>
                      </>
                    ) : (
                      <>
                        <span className="frame-empty-icon" aria-hidden="true">＋</span>
                        <strong>{label}</strong>
                        <span>拖拽或点击上传图片</span>
                        <button type="button" className="frame-library-link"
                          onClick={(e) => { e.stopPropagation(); setFrameLibraryTarget(position); }}>
                          从作品库选择
                        </button>
                      </>
                    )}
                  </div>
                ))}
                <input ref={fileInputRef} type="file" accept="image/*" hidden onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
              </div>
            )}

            <div className="section-card">
              <div className="section-title-row">
                <div>
                  <h2>提示词</h2>
                  <span className="section-meta">
                    {showDub
                      ? "描述新的对白、音色、环境声与配乐；画面来自已上传视频"
                      : creative.storyboardEnabled
                      ? "当前作为故事板统一风格说明，可留空后逐镜填写"
                      : "描述主体、动作、镜头、环境、光线与声音"}
                  </span>
                </div>
              </div>
              <div className="form-field">
                <div className="prompt-field-head">
                  <label>{showDub ? "音频/对白提示词" : creative.storyboardEnabled ? "统一风格提示词（可选）" : "正向提示词"}</label>
                  <div className="prompt-head-tools">
                    <button
                      type="button"
                      className="prompt-tool-button prompt-tool-ai"
                      onClick={() => setPromptAssistantOpen(true)}
                      title="优化当前提示词，或根据一句话生成提示词"
                    >
                      AI 优化
                    </button>
                    <button
                      type="button"
                      className="prompt-tool-button"
                      onClick={() => clearPrompt("prompt", "提示词")}
                      disabled={!String(creative.prompt || "").trim()}
                      title="清空正向提示词"
                    >
                      清空
                    </button>
                    <PromptViewer
                      label={showDub ? "音频/对白提示词" : creative.storyboardEnabled ? "统一风格提示词" : "正向提示词"}
                      value={creative.prompt}
                      onChange={(value) => set({ prompt: value })}
                      placeholder="描述主体、动作、镜头、环境、光线与声音…"
                    />
                  </div>
                </div>
                <textarea rows="4" value={creative.prompt} onChange={(e) => set({ prompt: e.target.value })}
                  placeholder="描述主体、动作、镜头、环境、光线与声音…" />
              </div>
              {showPromptTemplates && (
                <PromptTemplatePicker
                  templates={availablePromptTemplates}
                  onApply={applyPromptTemplate}
                  language={promptLanguage}
                  onLanguageChange={changePromptLanguage}
                  hint="中文 / English 会切换实际写入的提示词语言；套用模板后切换语言，会直接把未手改的模板提示词重写为对应语言。点击模板会先清空当前提示词，再完整写入模板内容；【占位符】会自动换成可编辑的中性默认值，音频模式会按模板建议同步，时长、比例与采样参数不变。"
                />
              )}
              <div className="form-field">
                <div className="prompt-field-head">
                  <label>负向提示词</label>
                  <div className="prompt-head-tools">
                    <button
                      type="button"
                      className="prompt-tool-button"
                      onClick={() => clearPrompt("negativePrompt", "负向提示词")}
                      disabled={!String(creative.negativePrompt || "").trim()}
                      title="清空负向提示词"
                    >
                      清空
                    </button>
                    <PromptViewer
                      label="负向提示词"
                      value={creative.negativePrompt}
                      onChange={(value) => set({ negativePrompt: value })}
                      placeholder="描述不希望出现的画面元素、文字或瑕疵…"
                    />
                  </div>
                </div>
                <textarea rows="2" value={creative.negativePrompt} onChange={(e) => set({ negativePrompt: e.target.value })}
                  placeholder="描述不希望出现的画面元素、文字或瑕疵…" />
              </div>
            </div>

            <WatermarkControls
              creative={creative}
              set={set}
              mediaKind={watermarkMediaKind}
            />

            {showStoryboard && (
              <Suspense fallback={<div className="lazy-block-loading">正在加载故事板编辑器…</div>}>
                <StoryboardEditor
                  creative={creative}
                  set={set}
                  refmods={refmods}
                  promptLanguage={promptLanguage}
                  onPromptLanguageChange={onPromptLanguageChange}
                  targetSeconds={
                    creative.storyboardEnabled
                      ? storyboardSeconds(creative.storyboard)
                      : alignedFrames / 24
                  }
                />
              </Suspense>
            )}

            </>
            )}
          </div>
        )}

        {step === 4 && !showUpscale && (
          <div className="wizard-pane">
            <div className="section-card">
              <div className="section-title-row">
                <h2>输出规格</h2>
                <span className="section-meta">{creative.mode === "image" ? "PNG · 1 FRAME" : "24 FPS"}</span>
              </div>
              <div className="output-grid">
                <SelectField label="画面比例" value={creative.aspect} onChange={(v) => set({ aspect: v })} options={ASPECTS} />
                <SelectField label="输出像素" value={creative.megapixels} onChange={(v) => set({ megapixels: v })} options={megapixelOptions} />
                <div className="resolution-display">
                  <span>输出分辨率</span>
                  <strong>{resolution.width} × {resolution.height}</strong>
                  <small>32 px 对齐</small>
                </div>
              </div>

              <div className="custom-resolution-row">
                <label className="switch-row inline">
                  <span><strong>自定义分辨率</strong><small>直接指定宽高，自动按 32 px 对齐。</small></span>
                  <input type="checkbox" checked={creative.customRes} onChange={(e) => set({ customRes: e.target.checked })} />
                  <span className="switch-track" />
                </label>
                {creative.customRes && (
                  <div className="custom-resolution-inputs">
                    <div className="form-field compact"><label>宽 (W)</label>
                      <input type="number" min="64" step="32" value={creative.customWidth}
                        onChange={(e) => set({ customWidth: e.target.value })} /></div>
                    <div className="form-field compact"><label>高 (H)</label>
                      <input type="number" min="64" step="32" value={creative.customHeight}
                        onChange={(e) => set({ customHeight: e.target.value })} /></div>
                  </div>
                )}
              </div>

              {creative.mode !== "image" && creative.storyboardEnabled && (
                <div className="frames-row storyboard-total-row">
                  <div className="frame-length-control">
                    <label>总长度</label>
                    <strong className="storyboard-total-value">{alignedFrames} 帧</strong>
                  </div>
                  <div className="duration-box"><span>总时长</span><strong>{(alignedFrames / 24).toFixed(2)} 秒</strong></div>
                  <div className="frame-note">
                    <span>{creative.storyboard.length} 个分镜 · 每镜独立时长</span>
                    <small className="long-video-hint">
                      故事板将通过 <code>--shots</code> 连续渲染，不再使用窗口分窗；总帧数由各镜时长相加。
                    </small>
                  </div>
                </div>
              )}

              {creative.mode !== "image" && !creative.storyboardEnabled && (
                <div className="frames-row">
                  <div className="frame-length-control">
                    <label>长度</label>
                    <div className="stepper">
                      <button type="button" onClick={() => set({ frames: Math.max(5, Number(creative.frames) - 17) })}>−</button>
                      <input value={alignedFrames} onChange={(e) => set({ frames: e.target.value })} />
                      <button type="button" onClick={() => set({ frames: Number(creative.frames) + 17 })}>＋</button>
                    </div>
                  </div>
                  <div className="duration-box"><span>时长</span><strong>{(alignedFrames / 24).toFixed(2)} 秒</strong></div>
                  <div className="frame-note">
                    <span>{alignedFrames} 帧 · 17k + 5 对齐</span>
                    <div>
                      {DURATION_PRESETS.map(([frames, label]) => {
                        const risk = durationRisk(Number(frames));
                        return (
                          <button
                            type="button"
                            key={frames}
                            className={`chip-button duration-chip${alignedFrames === Number(frames) ? " active" : ""}`}
                            onClick={() => set({ frames })}
                            title={`${label} · 显存风险：${risk.label}（${risk.hint}）`}
                          >
                            <span>{label}</span>
                            <em className={`risk-${risk.level}`}>{risk.label}</em>
                          </button>
                        );
                      })}
                      <small className="duration-risk-hint">低 ≤9 秒 · 中 ≤15 秒 · 高 ≤20 秒 · 极高 &gt;20 秒；长视频建议拆镜。</small>
                    </div>
                    {isLongVideo && (
                      <small className={`long-video-hint${promptBeats < 2 ? " warn" : ""}`}>
                        {promptBeats < 2
                          ? `超过约 22 秒需在提示词中用 || 拆分连续镜头；当前时长建议约 ${recommendedBeats} 段，例如“镜头一… || 镜头二…”。`
                          : `检测到 ${promptBeats} 段提示词，提交时将自动设置长视频分窗；建议约 ${recommendedBeats} 段（每段 8–10 秒）。`}
                      </small>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="section-card sampling-card">
              <div className="section-title-row"><h2>采样参数</h2><span className="section-meta">决定速度、稳定性与画面细节</span></div>
              {creative.mode === "image" && (
                <small className="workflow-help">
                  H3-Image 默认使用 checkpoint 内置的 6 步 PDD Euler；手动改成其他步数会覆盖内置调度，并可能影响速度与画质。
                </small>
              )}
              <div className="sampling-grid">
                <SelectField label="采样器" value={creative.sampler} onChange={(v) => set({ sampler: v })} options={SAMPLERS} />
                <div className="form-field compact">
                  <label>步数{creative.mode === "image" ? "（默认 6）" : ""}</label>
                  <input type="number" min="1" max="200" value={creative.steps} onChange={(e) => set({ steps: e.target.value })} />
                  {creative.mode === "image" && <small>6 = 内置 PDD；其他值 = 自定义调度</small>}
                </div>
                <div className="form-field compact"><label>CFG</label>
                  <input type="number" min="0" max="20" step="0.1" value={creative.cfg} onChange={(e) => set({ cfg: e.target.value })} /></div>
                <div className="form-field compact seed-field">
                  <label>SEED</label>
                  <div className="input-with-button">
                    <input type="number" min="-1" value={creative.seed} onChange={(e) => set({ seed: e.target.value })} />
                    <button type="button" className="inline-icon-button" onClick={() => set({ seed: -1 })} title="重新随机">↻</button>
                  </div>
                  <small>{Number(creative.seed) === -1 ? "−1 表示每次生成随机种子" : "固定种子，便于复现"}</small>
                </div>
                {activeWorkflow.mode !== "image" && !showDub && (
                  <div className="form-field compact" style={{ gridColumn: "span 2" }}>
                    <label>音频模式</label>
                    <Select value={creative.audio} onChange={(e) => set({ audio: e.target.value })}>
                      <option value="generate">自动生成音频</option>
                      <option value="forced">沿用参考音频</option>
                      <option value="none">不生成音频</option>
                    </Select>
                  </div>
                )}
              </div>
            </div>

            {showLocalEdit && (
              <div className="section-card local-edit-card">
                <div className="section-title-row">
                  <div>
                    <h2>局部重绘素材</h2>
                    <span className="section-meta">画布 + 遮罩 + 重绘强度；ControlNet 可在下方高级组接入</span>
                  </div>
                  <span className="workflow-badge">Canvas</span>
                </div>
                <div className="local-asset-grid">
                  <div className={`local-asset${creative.canvas ? " selected" : ""}`}>
                    <div className="local-asset-head">
                      <strong>画布素材</strong>
                      {creative.canvas ? (
                        <button type="button" className="mini-button danger-button"
                          onClick={() => set({ canvas: "" })}>移除</button>
                      ) : null}
                    </div>
                    {creative.canvas ? (
                      <span className="local-asset-path" title={creative.canvas}>{basename(creative.canvas)}</span>
                    ) : (
                      <div
                        className="drop-zone compact-drop"
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault();
                          onLocalAsset(event.dataTransfer.files?.[0], "canvas");
                        }}
                        onClick={() => canvasInputRef.current?.click()}
                      >
                        <strong>添加原图或原视频</strong>
                        <span>拖拽或点击上传</span>
                        <input ref={canvasInputRef} type="file" accept="image/*,video/*" hidden
                          onChange={(event) => {
                            onLocalAsset(event.target.files?.[0], "canvas");
                            event.target.value = "";
                          }} />
                      </div>
                    )}
                  </div>
                  <div className={`local-asset${creative.mask ? " selected" : ""}`}>
                    <div className="local-asset-head">
                      <strong>遮罩</strong>
                      {creative.mask ? (
                        <button type="button" className="mini-button danger-button"
                          onClick={() => set({ mask: "" })}>移除</button>
                      ) : null}
                    </div>
                    {creative.mask ? (
                      <span className="local-asset-path" title={creative.mask}>{basename(creative.mask)}</span>
                    ) : (
                      <div
                        className="drop-zone compact-drop"
                        onDragOver={(event) => event.preventDefault()}
                        onDrop={(event) => {
                          event.preventDefault();
                          onLocalAsset(event.dataTransfer.files?.[0], "mask");
                        }}
                        onClick={() => maskInputRef.current?.click()}
                      >
                        <strong>添加黑白遮罩</strong>
                        <span>白色区域会被重绘</span>
                        <input ref={maskInputRef} type="file" accept="image/*" hidden
                          onChange={(event) => {
                            onLocalAsset(event.target.files?.[0], "mask");
                            event.target.value = "";
                          }} />
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            <AdvancedPanel creative={creative} set={set} system={system} workflow={activeWorkflow} models={models}
              loras={loras} setLoras={setLoras} />
          </div>
        )}

        {step === finalStep && (
          <div className="wizard-pane">
            <RecipeManager
              recipes={recipes}
              creative={creative}
              loras={loras}
              onSave={onSaveRecipe}
              onApply={onApplyRecipe}
              onDelete={onDeleteRecipe}
              onImport={onImportRecipes}
            />
            <div className="summary-section-head">
              <div><span className="eyebrow">FINAL CHECK</span><h2>最终参数摘要</h2></div>
              <span>提交前请再确认一次</span>
            </div>
            {showUpscale ? (
              <div className="wizard-summary">
                <div><span>工作流</span><strong>独立超分</strong></div>
                <div><span>超分模型</span><strong title={creative.upscaler}>{creative.upscaler ? shortName(creative.upscaler) : "未选择"}</strong></div>
                <div><span>源文件</span><strong title={creative.upscaleSource}>{creative.upscaleSourceName || basename(creative.upscaleSource || "") || "未选择"}</strong></div>
                <div><span>输出</span><strong>{creative.upscaleSourceKind === "video" ? "MP4 · 原 FPS / 音轨" : "图片 · 原格式"}</strong></div>
                <div><span>倍数 / 量化</span><strong>x{creative.upscaleScale || "2"} · {creative.upscaleQuant || "auto"}</strong></div>
                {creative.upscaleSourceKind === "video" && /relayvsr/i.test(creative.upscaler || "") ? (
                  <div><span>长视频分块</span><strong>{creative.upscaleChunkEnabled === false ? "已关闭" : `>${creative.upscaleChunkThreshold || 45} 秒按 ${creative.upscaleChunkSeconds || 30} 秒分块`}</strong></div>
                ) : null}
                <div className="summary-wide">
                  <span>说明</span>
                  <strong>独立超分不加载 DiT 主模型，不需要提示词、采样步数或 CFG。</strong>
                </div>
              </div>
            ) : (
            <div className="wizard-summary">
              <div><span>工作流</span><strong>{activeWorkflow.title}</strong></div>
              <div><span>主模型</span><strong title={creative.checkpoint}>{creative.checkpoint ? shortName(creative.checkpoint, 28) : "未选择"}</strong></div>
              <div><span>精度 / 量化</span><strong>{String(creative.precision || "int4").toUpperCase()} · {creative.quant || "自动"}</strong></div>
              <div><span>步数 / 采样器</span><strong>{creative.mode === "image" ? `${effectiveStepCount} 步 · ${effectiveStepCount === 6 ? "PDD 默认" : "自定义调度"}` : `${effectiveStepCount} 步 · ${creative.sampler}`}</strong></div>
              <div><span>CFG / SEED</span><strong>{creative.cfg} · {Number(creative.seed) === -1 ? "随机" : creative.seed}</strong></div>
              <div><span>音频 / Spark</span><strong>{AUDIO_LABELS[creative.audio] || creative.audio} · {creative.spark ? "开" : "关"}</strong></div>
              <div><span>文本编码器</span><strong title={creative.textEncoder}>{creative.textEncoder ? shortName(creative.textEncoder, 28) : "自动匹配"}</strong></div>
              <div><span>分辨率</span><strong>{resolution.width} × {resolution.height}</strong></div>
              <div><span>时长 / 帧数</span><strong>{creative.mode === "image" ? "单张 PNG" : `${(alignedFrames / 24).toFixed(2)} 秒 · ${alignedFrames} 帧`}</strong></div>
              {creative.chainedUpscale?.enabled ? (
                <div><span>两阶段超分</span><strong title={creative.chainedUpscale.upscaler}>生成后 {creative.chainedUpscale.upscaler ? shortName(creative.chainedUpscale.upscaler, 24) : "未选择"} · x{creative.chainedUpscale.scale || "2"}</strong></div>
              ) : null}
              {creative.storyboardEnabled ? (
                <div><span>故事板</span><strong>{creative.storyboard.length} 镜 · {storyboardSeconds(creative.storyboard).toFixed(2)} 秒</strong></div>
              ) : null}
              {creative.extendClip ? (
                <div><span>视频续写</span><strong title={creative.extendClip}>{creative.extendClipName || basename(creative.extendClip)}</strong></div>
              ) : null}
              {showDub && creative.dub ? (
                <div><span>配音源</span><strong title={creative.dub}>{creative.dubName || basename(creative.dub)}</strong></div>
              ) : null}
              {showCharacter && creative.refmods.trim() ? (
                <div><span>RefMod</span><strong title={creative.refmods}>{creative.refmods}</strong></div>
              ) : null}
              <div className="summary-wide">
                <span>LoRA{selectedLoraList.length ? ` · ${selectedLoraList.length} 个` : ""}</span>
                <strong title={selectedLoraList.map((item) => item.name).join("、")}>
                  {selectedLoraList.length
                    ? selectedLoraList.map((item) => `${shortName(item.name, 24)}${item.modifier ? `（${item.modifier}）` : ""}`).join("、")
                    : "未启用"}
                </strong>
              </div>
            </div>
            )}

            {!showUpscale && (
            <PreflightPanel
              creative={creative}
              refs={refs}
              firstFrame={firstFrame}
              lastFrame={lastFrame}
              settings={settings}
              system={system}
              models={models}
              refmods={refmods}
              modelReadiness={modelReadiness}
              invalidModels={invalidModels}
              resolution={resolution}
              alignedFrames={alignedFrames}
              onOpenSettings={onOpenSettings}
              previewMeta={previewMeta}
              precheck={precheck}
              onApplyFix={onApplyFix}
              loading={loading}
            />
            )}
            {showUpscale && (
              <div className="preflight-card" data-state={
                !creative.upscaleSource || !creative.upscaler ? "error" : "ok"
              }>
                <div className="preflight-head">
                  <div><span className="eyebrow">PRE-FLIGHT</span><h2>超分前检查</h2></div>
                  <span className="preflight-badge">
                    {!creative.upscaleSource || !creative.upscaler ? "需要补充" : "可以超分"}
                  </span>
                </div>
                <div className="preflight-list">
                  <div className={`preflight-item ${creative.upscaleSource ? "ok" : "error"}`}>
                    <span className="preflight-icon">{creative.upscaleSource ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaleSource ? `源文件：${creative.upscaleSourceName || basename(creative.upscaleSource)}` : "尚未上传源图片或视频。"}
                    </span>
                  </div>
                  <div className={`preflight-item ${creative.upscaler ? "ok" : "error"}`}>
                    <span className="preflight-icon">{creative.upscaler ? "✓" : "×"}</span>
                    <span className="preflight-text">
                      {creative.upscaler ? `超分模型：${creative.upscaler}` : "尚未选择超分模型或别名。"}
                    </span>
                  </div>
                  <div className="preflight-item warning">
                    <span className="preflight-icon">!</span>
                    <span className="preflight-text">
                      独立超分不会使用提示词、checkpoint、LoRA、步数或 CFG；视频会保留原 FPS 与音轨。
                    </span>
                  </div>
                  {(precheck?.conflicts || []).map((conflict, index) => (
                    <div key={`${index}-${conflict.code}`} className={`preflight-item ${conflict.severity === "error" ? "error" : "warning"}`}>
                      <span className="preflight-icon">{conflict.severity === "error" ? "×" : "!"}</span>
                      <span className="preflight-text">{conflict.message}</span>
                      {conflict.fix_label && conflict.fix_patch ? (
                        <button type="button" className="mini-button" onClick={() => onApplyFix?.(conflict)}>{conflict.fix_label}</button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            )}

            <details className="command-block final-command-block">
              <summary>
                <span>完整 CLI 命令 · 展开查看（与服务端同源）</span>
                <button
                  type="button"
                  className="mini-button copy-button"
                  disabled={!preview || previewMeta?.loading}
                  onClick={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    if (!navigator.clipboard) {
                      toast("当前浏览器不支持自动复制，请手动选择命令。", "warning");
                      return;
                    }
                    navigator.clipboard.writeText(preview)
                      .then(() => toast("已复制到剪贴板"))
                      .catch((error) => toast(`复制失败：${error.message}`, "error"));
                  }}
                >
                  复制
                </button>
              </summary>
              {previewMeta?.loading && <div className="command-state">正在编译服务端命令…</div>}
              {previewMeta?.error && <div className="command-state error">{previewMeta.error}</div>}
              {(previewMeta?.warnings || []).map((warning, index) => (
                <div className="command-state warning" key={`${index}-${warning}`}>{warning}</div>
              ))}
              {previewMeta?.chainedStage?.command ? (
                <div className="command-state">第二阶段超分：<code>{previewMeta.chainedStage.command}</code></div>
              ) : null}
              {previewMeta?.chainedStage?.error ? (
                <div className="command-state error">第二阶段超分：{previewMeta.chainedStage.error}</div>
              ) : null}
              <pre>{preview || "参数通过校验后将在这里显示与后端完全一致的命令。"}</pre>
            </details>
          </div>
        )}
      </div>

      <div className="wizard-footer">
        <div className="wizard-footer-left">
          {step > 1 ? (
            <button type="button" className="button secondary-button" onClick={() => goToStep(step - 1)}>← 上一步</button>
          ) : (
            <span className="wizard-footer-hint">按步骤完成配置，最后一步检查并生成。</span>
          )}
          {step === finalStep ? <span className="queue-hint">任务会按顺序执行，避免多个渲染同时争抢显存。</span> : null}
        </div>
        <div className="wizard-footer-right">
          {step < finalStep ? (
            <button type="button" className="button model-path-button" onClick={() => goToStep(step + 1)}>下一步 →</button>
          ) : (
            <button type="button" className="generate-button" onClick={onSubmit} disabled={submitting || Boolean(uploadState)} title={uploadState ? "素材上传中，请等待完成" : undefined}>
              {submitting
                ? "正在提交…"
                : hasLive
                  ? "加入生成队列"
                  : showUpscale
                    ? "开始超分"
                    : "开始生成"}
            </button>
          )}
        </div>
      </div>
    </section>
    {submitting && submitRect
      ? createPortal(
        <div className="creator-submit-overlay" style={submitRect} role="status" aria-live="polite">
          <div className="creator-submit-card">
            <span className="drama-spinner" />
            <strong>正在提交任务…</strong>
            <span>提交成功后会立即返回，任务在后台排队执行。</span>
          </div>
        </div>,
        document.body
      )
      : null}
    {previewRef ? (
      <div className="modal-backdrop ref-preview-modal-backdrop" onClick={() => setPreviewRef(null)}>
        <div className="ref-preview-modal" onClick={(event) => event.stopPropagation()}>
          <div className="modal-header">
            <div>
              <span className="eyebrow">参考素材预览</span>
              <h2 title={previewRef.name}>{previewRef.name}</h2>
            </div>
            <button type="button" className="icon-button" onClick={() => setPreviewRef(null)} aria-label="关闭预览">✕</button>
          </div>
          <div className="ref-preview-modal-body">
            {previewRef.kind === "image" && previewRef.url ? (
              <img src={previewRef.url} alt={previewRef.name} />
            ) : previewRef.kind === "video" && previewRef.url ? (
              <video src={previewRef.url} controls autoPlay />
            ) : previewRef.kind === "audio" && previewRef.url ? (
              <audio src={previewRef.url} controls />
            ) : (
              <span>该素材没有可预览的内容。</span>
            )}
          </div>
          <div className="ref-preview-modal-foot">
            {previewRef.kind === "video" ? "视频参考 · 提供动作、镜头与背景" : previewRef.kind === "audio" ? "音频参考 · 提供声音" : "图片参考 · 提供人物外观与身份"}
          </div>
        </div>
      </div>
    ) : null}
    {upscaleLibraryOpen && (
    <Suspense fallback={null}>
    <LibraryAssetPicker
      open={upscaleLibraryOpen}
      jobs={jobs}
      kinds={["image", "video"]}
      multiple={false}
      eyebrow="UPSCALE SOURCE FROM LIBRARY"
      title="从作品库选择超分源文件"
      description="选择已完成的图片或视频作品，采用后会保存为当前超分任务的源文件，原作品删除也不影响本次任务。"
      emptyTitle="作品库里还没有可用作品"
      emptyHint="先完成一次图片或视频生成，再回来选择要放大的源文件。"
      footHint="单选；图片作品放大后仍为图片，视频作品放大后仍为视频。"
      confirmLabel="用作超分源文件"
      successMessage="已设为超分源文件。"
      onClose={() => setUpscaleLibraryOpen(false)}
      onAdopted={(items) => {
        const item = items[0];
        if (!item) return;
        set({
          upscaleSource: item.path,
          upscaleSourceName: item.name,
          upscaleSourceKind: item.kind === "video" ? "video" : "image",
          upscaleSourceUrl: item.url || "",
          upscaleSourceSize: item.size || 0,
        });
      }}
    />
    </Suspense>
    )}
    {frameLibraryTarget && (
    <Suspense fallback={null}>
    <LibraryAssetPicker
      open={Boolean(frameLibraryTarget)}
      jobs={jobs}
      kinds={["image", "video"]}
      multiple={false}
      videoFramePosition={frameLibraryPosition}
      eyebrow="FRAMES FROM LIBRARY"
      title={`从作品库选择${frameLibraryLabel}`}
      description={`图片作品会直接用作${frameLibraryLabel}；视频作品会自动抽取${frameLibraryLabel}。采用后会复制到上传目录，原作品删除也不影响当前任务。`}
      emptyTitle="作品库里还没有可用素材"
      emptyHint="先完成一次图片或视频生成，再回来选帧。"
      footHint={`单选；图片直接采用，视频自动抽取${frameLibraryLabel}。`}
      confirmLabel={`用作${frameLibraryLabel}`}
      successMessage={`已设为${frameLibraryLabel}。`}
      onClose={() => setFrameLibraryTarget(null)}
      onAdopted={(items) => {
        const item = items[0];
        if (!item) return;
        const setter = frameLibraryTarget === "last" ? setLastFrame : setFirstFrame;
        setter({
          path: item.path,
          url: item.url,
          name: item.name,
          source_job_id: item.source_job_id,
        });
      }}
    />
    </Suspense>
    )}
    {libraryPickerOpen && (
    <Suspense fallback={null}>
    <LibraryAssetPicker
      open={libraryPickerOpen}
      jobs={jobs}
      kinds={activeWorkflow.mode === "image" ? ["image"] : ["image", "video", "audio"]}
      usedJobIds={refs.map((item) => item.source_job_id).filter(Boolean)}
      title={activeWorkflow.mode === "image" ? "从作品库选择参考图片" : "从作品库选择参考素材"}
      onClose={() => setLibraryPickerOpen(false)}
      onAdopted={async (items) => {
        const enriched = [];
        let hasSourceVideo = refs.some((item) => item.kind === "video");
        for (const item of items) {
          let metadata = null;
          if (item.kind === "video" && showCharacter) {
            metadata = await probeVideoURL(item.url);
            if (!hasSourceVideo && metadata?.width && metadata?.height) {
              applyCharacterVideoMetadata(metadata);
              hasSourceVideo = true;
            }
          }
          enriched.push({
            ...item,
            ...(metadata?.width && metadata?.height
              ? { width: metadata.width, height: metadata.height, duration: metadata.duration }
              : {}),
          });
        }
        setRefs((previous) => {
          const paths = new Set(previous.map((item) => item.path));
          return [
            ...previous,
            ...enriched
              .filter((item) => !paths.has(item.path))
              .map((item) => ({
                path: item.path,
                url: item.url,
                name: item.name,
                kind: item.kind,
                source_job_id: item.source_job_id,
                ...(item.width && item.height
                  ? { width: item.width, height: item.height, duration: item.duration }
                  : {}),
              })),
          ];
        });
      }}
    />
    </Suspense>
    )}
    {promptAssistantOpen && (
    <Suspense fallback={null}>
    <PromptAssistant
      open={promptAssistantOpen}
      onClose={() => setPromptAssistantOpen(false)}
      currentPrompt={creative.prompt}
      language={promptLanguage}
      onLanguageChange={changePromptLanguage}
      workflow={activeWorkflow.id}
      context={assistantContext}
      onApply={(value) => {
        set({ prompt: value });
        toast("已用 AI 结果替换当前提示词。", "success", 3600);
      }}
    />
    </Suspense>
    )}
    </>
  );
}
