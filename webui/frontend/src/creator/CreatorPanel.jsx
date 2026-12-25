import React, { Suspense, lazy, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  SAMPLERS, ASPECTS, basename, toast, formatBytes,
  H3_MAX_SINGLE_PASS_FRAMES, countPromptBeats, recommendedLongVideoBeats,
  DEFAULT_VIDEO_MEGAPIXELS, megapixelOptionsForMode, normalizeMegapixels,
  DEFAULT_VIDEO_DECODE_QUANT,
} from "../shared/api.js";
import { Select, SelectField } from "../ui/Select.jsx";
import { AdvancedPanel } from "./AdvancedPanel.jsx";
import { ModelStep } from "./ModelPanel.jsx";
import { isH3Ref2vaSwapModel, isCharacterSwapModel } from "../shared/modelPresets.js";
import { UpscaleModelStep, DEFAULT_CHAINED_UPSCALE } from "./UpscalePanel.jsx";
const PromptAssistant = lazy(() => import("./PromptAssistant.jsx").then((module) => ({ default: module.PromptAssistant })));
const LibraryAssetPicker = lazy(() => import("../library/LibraryAssetPicker.jsx").then((module) => ({ default: module.LibraryAssetPicker })));
import { moveItem, useDragSort } from "../shared/useDragSort.js";
import {
  promptFromTemplate,
  templatesForWorkflow,
} from "../storyboard/storyboard.js";
import { WORKFLOWS, getWorkflow } from "../shared/workflows.js";
import { useCreatorUploads } from "./creatorUploads.js";
import { CreatorStepPrompt } from "./CreatorStepPrompt.jsx";
import { CreatorStepReview } from "./CreatorStepReview.jsx";
import { useI18n } from "../i18n/i18n.jsx";

import {
  AUDIO_LABELS,
  DURATION_PRESETS,
  REF_KIND_LABELS,
  UPSCALE_WIZARD_STEPS,
  WIZARD_STEPS,
  WorkflowGuide,
  durationRisk,
  missingTemplateRequirements,
  normalizedRefKind,
  probeVideoURL,
} from "./creatorParts.jsx";

export function CreatorPanel({ creative, set, resolution, alignedFrames,
  loras, setLoras, refs, setRefs, firstFrame, setFirstFrame, lastFrame, setLastFrame,
  fileInputRef, preview, previewMeta, precheck = null, onApplyFix,
  modelReadiness, invalidModels,
  onSubmit, submitting, jobs, onCancel,
  settings, system, models, onOpenSettings, onRamAutoCleanChange, onModeChange, onWorkflowChange,
  refmods = [], onOpenRefModManager, onUseRefmod, step = 1, setStep,
  recipes = [], onSaveRecipe, onApplyRecipe, onDeleteRecipe, onImportRecipes, loading = false,
  promptLanguage = "zh", onPromptLanguageChange, onOpenAIConfig }) {
  const { t } = useI18n();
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
    first_frame: Boolean(firstFrame),
    last_frame: Boolean(lastFrame),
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
  const {
    applyCharacterVideoMetadata,
    cancelUpload,
    onExtendFile,
    onDubFile,
    onUpscaleFile,
    onLocalAsset,
    onFiles,
  } = useCreatorUploads({
    set, creative, showCharacter, submitting,
    firstFrame, lastFrame, setFirstFrame, setLastFrame, setRefs,
    uploadAbortRef, uploadActiveRef, frameTargetRef, setUploadState,
  });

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
      mode: "t2va", workflow: "text", aspect: "16:9", megapixels: DEFAULT_VIDEO_MEGAPIXELS, frames: 209, sampler: "euler",
      steps: 8, cfg: 1, seed: -1, audio: "generate", spark: true,
      prompt: "", negativePrompt: "", checkpoint: creative.checkpoint, preset: "", textEncoder: "",
      imageVae: "", upscaler: "", customRes: false, customWidth: 1312, customHeight: 736,
      pins: "", keyframeUntil: "", knots: "", shift: "",
      canvas: "", mask: "", maskInvert: false, maskGrow: "", maskFeather: "", denoise: "", diffDiffusion: "", colorMatch: "",
      controlnet: "", controlnetStrength: "", controlnetStart: "", controlnetEnd: "", control: "", facefix: false,
      latentUpscaler: "", latentUpscalerMode: "split", latentUpscalerS1: "", latentUpscalerS2: "", latentUpscalerSplitSigma: "",
      latentUpscalerDenoise: "", latentUpscalerScale: "", latentUpscalerSize: "", latentUpscalerSteps: "",
      dualPassEnabled: false, dualPassSplitStep: "", dualPassSampler: "", dualPassSparkMode: "", dualPassLora: "", dualPassLoraStrength: "", dualPassExtraLoras: [],
      lora2: "", lora2Strength: "", loraMode: "", extraLoras: "",
      batchCount: "1", batchSeedMode: "random", audioFile: "", keepRawPrompt: false,
      sparkTau: "", sparkWarmup: "", sparkMinRows: "", sparkTopk: "",
      guidance: "", slg: "", spectral: "", dials: "", refmods: "", quant: DEFAULT_VIDEO_DECODE_QUANT,
      crf: "", pixFmt: "", videoCodec: "", stepCache: "", metadata: "", name: "",
      refTokens: "", refMask: "", refVlmDrop: "", refCache: "",
      windowFrames: "", windowOverlap: "", windowRope: "", windowBlend: "",
      videoVae: "", videoVaeDecode: "", audioVae: "", videoPreset: "", previewMode: "", remake: "",
      cudaGraph: "auto", swiglu: "", sparkReblock: "", gpuLimit: "", qkvChunk: "", preloadCodecs: "",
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
          <h1>{t("创作主控台")}</h1>
          <span className="creator-workflow-label">{t(activeWorkflow.title)}</span>
        </div>
        <div className="wizard-heading-actions">
          <span className="wizard-progress-label">{t("步骤 {step} / {total}", { step, total: wizardSteps.length })}</span>
          <button type="button" className="text-button" onClick={resetAll}>{t("重置参数")}</button>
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
              <strong>{t(item.title)}</strong>
              <small>{t(item.hint)}</small>
            </span>
          </button>
        ))}
      </div>

      {uploadState && (
        <div className="upload-progress" role="status" aria-live="polite">
          <div className="upload-progress-head">
            <strong>
              {uploadState.count > 1 ? t("上传中 {i}/{n}：", { i: uploadState.index, n: uploadState.count }) : t("上传中：")}
              <span title={uploadState.name}>{uploadState.name}</span>
            </strong>
            <button type="button" className="mini-button" onClick={cancelUpload}>{t("取消上传")}</button>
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
            <div className="workflow-grid" role="tablist" aria-label={t("创作工作流")}>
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
                    <strong>{t(flow.title)}</strong>
                    <small>{t(flow.description)}</small>
                  </span>
                  {flow.storyboard || flow.extend || flow.edit ? <span className="workflow-badge">{t("工作流")}</span> : null}
                </button>
              ))}
            </div>
            <div className="workflow-desc">
              <strong>{t(activeWorkflow.title)}</strong>
              <span>{t(activeWorkflow.description)}</span>
            </div>

            <WorkflowGuide workflow={activeWorkflow} />

            {showStoryboard && (
              <div className="wizard-info-card workflow-info">
                <strong>{t("分段故事板")}</strong>
                <span>{t("在「提示词与素材」的「分段故事板」编辑器里逐镜填写提示词、时长、承接关系、seed 与 RefMod；每镜会通过 --shots 连续渲染。")}</span>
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
                      <h2>{t("超分源文件")}</h2>
                      <span className="section-meta">{t("上传或从作品库选择图片 / 视频；不会加载 DiT 主模型")}</span>
                    </div>
                    {creative.upscaleSource ? <span className="extension-badge">{t("已添加")}</span> : null}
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
                        <span>{creative.upscaleSourceKind === "video" ? t("视频 · 输出 MP4，保留 FPS / 音轨") : t("图片 · 输出保持原图片格式")}</span>
                      </div>
                      <button
                        type="button"
                        className="frame-library-swap"
                        onClick={() => setUpscaleLibraryOpen(true)}
                      >
                        {t("从作品库选择")}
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
                        {t("移除")}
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
                      <strong>{t("添加要放大的图片或视频")}</strong>
                      <span>{t("拖拽或点击上传；支持 PNG / JPG / WEBP / BMP / MP4 / MOV / WEBM / MKV")}</span>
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
                        {t("从作品库选择")}
                      </button>
                    </div>
                  )}
                  <small className="workflow-help">
                    {t("独立超分不需要提示词、checkpoint、步数或 CFG；视频会保留原 FPS 与音轨。")}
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
          <CreatorStepPrompt
            {...{ activeWorkflow, alignedFrames, applyPromptTemplate, availablePromptTemplates, changePromptLanguage, clearPrompt, creative, dubInputRef, extendInputRef, fileInputRef, firstFrame, frameTargetRef, lastFrame, onDubFile, onExtendFile, onFiles, onOpenRefModManager, onPromptLanguageChange, promptLanguage, refBadges, refSort, refmods, refs, resolution, selectedSwapModel, set, setFirstFrame, setFrameLibraryTarget, setLastFrame, setLibraryPickerOpen, setPreviewRef, setPromptAssistantOpen, setRefs, showCharacter, showDub, showExtend, showFrames, showPromptTemplates, showReferences, showStoryboard, showUpscale, watermarkMediaKind }}
          />
        )}

        {step === 4 && !showUpscale && (
          <div className="wizard-pane">
            <div className="section-card">
              <div className="section-title-row">
                <h2>{t("输出规格")}</h2>
                <span className="section-meta">{creative.mode === "image" ? "PNG · 1 FRAME" : "24 FPS"}</span>
              </div>
              <div className="output-grid">
                <SelectField label="画面比例" value={creative.aspect} onChange={(v) => set({ aspect: v })} options={ASPECTS} />
                <SelectField label="输出像素" value={creative.megapixels} onChange={(v) => set({ megapixels: v })} options={megapixelOptions} />
                <div className="resolution-display">
                  <span>{t("输出分辨率")}</span>
                  <strong>{resolution.width} × {resolution.height}</strong>
                  <small>{t("32 px 对齐")}</small>
                </div>
              </div>

              <div className="custom-resolution-row">
                <label className="switch-row inline">
                  <span><strong>{t("自定义分辨率")}</strong><small>{t("直接指定宽高，自动按 32 px 对齐。")}</small></span>
                  <input type="checkbox" checked={creative.customRes} onChange={(e) => set({ customRes: e.target.checked })} />
                  <span className="switch-track" />
                </label>
                {creative.customRes && (
                  <div className="custom-resolution-inputs">
                    <div className="form-field compact"><label>{t("宽 (W)")}</label>
                      <input type="number" min="64" step="32" value={creative.customWidth}
                        onChange={(e) => set({ customWidth: e.target.value })} /></div>
                    <div className="form-field compact"><label>{t("高 (H)")}</label>
                      <input type="number" min="64" step="32" value={creative.customHeight}
                        onChange={(e) => set({ customHeight: e.target.value })} /></div>
                  </div>
                )}
              </div>

              {creative.mode !== "image" && creative.storyboardEnabled && (
                <div className="frames-row storyboard-total-row">
                  <div className="frame-length-control">
                    <label>{t("总长度")}</label>
                    <strong className="storyboard-total-value">{alignedFrames} {t("帧")}</strong>
                  </div>
                  <div className="duration-box"><span>{t("总时长")}</span><strong>{(alignedFrames / 24).toFixed(2)} {t("秒")}</strong></div>
                  <div className="frame-note">
                    <span>{t("{n} 个分镜 · 每镜独立时长", { n: creative.storyboard.length })}</span>
                    <small className="long-video-hint">
                      {t("故事板将通过 --shots 连续渲染，不再使用窗口分窗；总帧数由各镜时长相加。")}
                    </small>
                  </div>
                </div>
              )}

              {creative.mode !== "image" && !creative.storyboardEnabled && (
                <div className="frames-row">
                  <div className="frame-length-control">
                    <label>{t("长度")}</label>
                    <div className="stepper">
                      <button type="button" onClick={() => set({ frames: Math.max(5, Number(creative.frames) - 17) })}>−</button>
                      <input value={alignedFrames} onChange={(e) => set({ frames: e.target.value })} />
                      <button type="button" onClick={() => set({ frames: Number(creative.frames) + 17 })}>＋</button>
                    </div>
                  </div>
                  <div className="duration-box"><span>{t("时长")}</span><strong>{(alignedFrames / 24).toFixed(2)} {t("秒")}</strong></div>
                  <div className="frame-note">
                    <span>{t("{n} 帧 · 17k + 5 对齐", { n: alignedFrames })}</span>
                    <div>
                      {DURATION_PRESETS.map(([frames, label]) => {
                        const risk = durationRisk(Number(frames));
                        return (
                          <button
                            type="button"
                            key={frames}
                            className={`chip-button duration-chip${alignedFrames === Number(frames) ? " active" : ""}`}
                            onClick={() => set({ frames })}
                            title={`${t(label)} · ${t("显存风险")}：${t(risk.label)}（${t(risk.hint)}）`}
                          >
                            <span>{t(label)}</span>
                            <em className={`risk-${risk.level}`}>{t(risk.label)}</em>
                          </button>
                        );
                      })}
                      <small className="duration-risk-hint">{t("低 ≤9 秒 · 中 ≤15 秒 · 高 ≤20 秒 · 极高 >20 秒；长视频建议拆镜。")}</small>
                    </div>
                    {isLongVideo && (
                      <small className={`long-video-hint${promptBeats < 2 ? " warn" : ""}`}>
                        {promptBeats < 2
                          ? t("超过约 22 秒需在提示词中用 || 拆分连续镜头；当前建议约 {n} 段，例如“镜头一… || 镜头二…”。", { n: recommendedBeats })
                          : t("检测到 {n} 段提示词，提交时将自动设置长视频分窗；建议约 {m} 段（每段 8–10 秒）。", { n: promptBeats, m: recommendedBeats })}
                      </small>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="section-card sampling-card">
              <div className="section-title-row"><h2>{t("采样参数")}</h2><span className="section-meta">{t("决定速度、稳定性与画面细节")}</span></div>
              {creative.mode === "image" && (
                <small className="workflow-help">
                  {t("H3-Image 默认使用 checkpoint 内置的 6 步 PDD Euler；手动改成其他步数会覆盖内置调度，并可能影响速度与画质。")}
                </small>
              )}
              <div className="sampling-grid">
                <SelectField label="采样器" value={creative.sampler} onChange={(v) => set({ sampler: v })} options={SAMPLERS} />
                <div className="form-field compact">
                  <label>{t("步数")}{creative.mode === "image" ? t("（默认 6）") : ""}</label>
                  <input type="number" min="1" max="200" value={creative.steps} onChange={(e) => set({ steps: e.target.value })} />
                  {creative.mode === "image" && <small>{t("6 = 内置 PDD；其他值 = 自定义调度")}</small>}
                </div>
                <div className="form-field compact"><label>CFG</label>
                  <input type="number" min="0" max="20" step="0.1" value={creative.cfg} onChange={(e) => set({ cfg: e.target.value })} /></div>
                <div className="form-field compact seed-field">
                  <label>SEED</label>
                  <div className="input-with-button">
                    <input type="number" min="-1" value={creative.seed} onChange={(e) => set({ seed: e.target.value })} />
                    <button type="button" className="inline-icon-button" onClick={() => set({ seed: -1 })} title={t("重新随机")}>↻</button>
                  </div>
                  <small>{Number(creative.seed) === -1 ? t("−1 表示每次生成随机种子") : t("固定种子，便于复现")}</small>
                </div>
                {activeWorkflow.mode !== "image" && !showDub && (
                  <div className="form-field compact" style={{ gridColumn: "span 2" }}>
                    <label>{t("音频模式")}</label>
                    <Select value={creative.audio} onChange={(e) => set({ audio: e.target.value })}>
                      <option value="generate">{t("自动生成音频")}</option>
                      <option value="forced">{t("沿用参考音频")}</option>
                      <option value="none">{t("不生成音频")}</option>
                    </Select>
                  </div>
                )}
              </div>
            </div>

            {showLocalEdit && (
              <div className="section-card local-edit-card">
                <div className="section-title-row">
                  <div>
                    <h2>{t("局部重绘素材")}</h2>
                    <span className="section-meta">{t("画布 + 遮罩 + 重绘强度；ControlNet 可在下方高级组接入")}</span>
                  </div>
                  <span className="workflow-badge">Canvas</span>
                </div>
                <div className="local-asset-grid">
                  <div className={`local-asset${creative.canvas ? " selected" : ""}`}>
                    <div className="local-asset-head">
                      <strong>{t("画布素材")}</strong>
                      {creative.canvas ? (
                        <button type="button" className="mini-button danger-button"
                          onClick={() => set({ canvas: "" })}>{t("移除")}</button>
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
                        <strong>{t("添加原图或原视频")}</strong>
                        <span>{t("拖拽或点击上传")}</span>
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
                      <strong>{t("遮罩")}</strong>
                      {creative.mask ? (
                        <button type="button" className="mini-button danger-button"
                          onClick={() => set({ mask: "" })}>{t("移除")}</button>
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
                        <strong>{t("添加黑白遮罩")}</strong>
                        <span>{t("白色区域会被重绘")}</span>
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
          <CreatorStepReview
            {...{ activeWorkflow, alignedFrames, creative, effectiveStepCount, firstFrame, invalidModels, lastFrame, loading, loras, modelReadiness, models, onApplyFix, onApplyRecipe, onDeleteRecipe, onImportRecipes, onOpenSettings, onRamAutoCleanChange, onSaveRecipe, precheck, preview, previewMeta, recipes, refmods, refs, resolution, selectedLoraList, settings, showCharacter, showDub, showUpscale, system }}
          />
        )}
      </div>

      <div className="wizard-footer">
        <div className="wizard-footer-left">
          {step > 1 ? (
            <button type="button" className="button secondary-button" onClick={() => goToStep(step - 1)}>{t("← 上一步")}</button>
          ) : (
            <span className="wizard-footer-hint">{t("按步骤完成配置，最后一步检查并生成。")}</span>
          )}
          {step === finalStep ? <span className="queue-hint">{t("任务会按顺序执行，避免多个渲染同时争抢显存。")}</span> : null}
        </div>
        <div className="wizard-footer-right">
          {step < finalStep ? (
            <button type="button" className="button model-path-button" onClick={() => goToStep(step + 1)}>{t("下一步 →")}</button>
          ) : (
            <button type="button" className="generate-button" onClick={onSubmit} disabled={submitting || Boolean(uploadState)} title={uploadState ? t("素材上传中，请等待完成") : undefined}>
              {submitting
                ? t("正在提交…")
                : hasLive
                  ? t("加入生成队列")
                  : showUpscale
                    ? t("开始超分")
                    : t("开始生成")}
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
            <strong>{t("正在提交任务…")}</strong>
            <span>{t("提交成功后会立即返回，任务在后台排队执行。")}</span>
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
              <span className="eyebrow">{t("参考素材预览")}</span>
              <h2 title={previewRef.name}>{previewRef.name}</h2>
            </div>
            <button type="button" className="icon-button" onClick={() => setPreviewRef(null)} aria-label={t("关闭预览")}>✕</button>
          </div>
          <div className="ref-preview-modal-body">
            {previewRef.kind === "image" && previewRef.url ? (
              <img src={previewRef.url} alt={previewRef.name} />
            ) : previewRef.kind === "video" && previewRef.url ? (
              <video src={previewRef.url} controls autoPlay />
            ) : previewRef.kind === "audio" && previewRef.url ? (
              <audio src={previewRef.url} controls />
            ) : (
              <span>{t("该素材没有可预览的内容。")}</span>
            )}
          </div>
          <div className="ref-preview-modal-foot">
            {previewRef.kind === "video" ? t("视频参考 · 提供动作、镜头与背景") : previewRef.kind === "audio" ? t("音频参考 · 提供声音") : t("图片参考 · 提供人物外观与身份")}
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
      title={t("从作品库选择超分源文件")}
      description={t("选择已完成的图片或视频作品，采用后会保存为当前超分任务的源文件，原作品删除也不影响本次任务。")}
      emptyTitle={t("作品库里还没有可用作品")}
      emptyHint={t("先完成一次图片或视频生成，再回来选择要放大的源文件。")}
      footHint={t("单选；图片作品放大后仍为图片，视频作品放大后仍为视频。")}
      confirmLabel={t("用作超分源文件")}
      successMessage={t("已设为超分源文件。")}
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
      title={t("从作品库选择{label}", { label: t(frameLibraryLabel) })}
      description={t("图片作品会直接用作{label}；视频作品会自动抽取{label}。采用后会复制到上传目录，原作品删除也不影响当前任务。", { label: t(frameLibraryLabel) })}
      emptyTitle={t("作品库里还没有可用素材")}
      emptyHint={t("先完成一次图片或视频生成，再回来选帧。")}
      footHint={t("单选；图片直接采用，视频自动抽取{label}。", { label: t(frameLibraryLabel) })}
      confirmLabel={t("用作{label}", { label: t(frameLibraryLabel) })}
      successMessage={t("已设为{label}。", { label: t(frameLibraryLabel) })}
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
        toast(t("已用 AI 结果替换当前提示词。"), "success", 3600);
      }}
      aiReady={Boolean(settings?.ai_base_url && settings?.ai_model)}
      onOpenAIConfig={onOpenAIConfig}
    />
    </Suspense>
    )}
    </>
  );
}
