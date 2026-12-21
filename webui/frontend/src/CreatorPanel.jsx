import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  SAMPLERS, ASPECTS, basename, shortName, toast,
  alignedResolution, nearestAlignedFrames,
  H3_MAX_SINGLE_PASS_FRAMES, countPromptBeats, recommendedLongVideoBeats,
  DEFAULT_VIDEO_MEGAPIXELS, megapixelOptionsForMode, normalizeMegapixels,
} from "./api.js";
import { Select, SelectField } from "./Select.jsx";
import { AdvancedPanel } from "./AdvancedPanel.jsx";
import {
  ModelStep, isH3Ref2vaSwapModel, isCharacterSwapModel,
} from "./ModelPanel.jsx";
import { StoryboardEditor } from "./StoryboardEditor.jsx";
import { RefModPicker } from "./RefModPicker.jsx";
import { UpscaleModelStep, UpscaleOptions } from "./UpscalePanel.jsx";
import { PromptViewer } from "./PromptViewer.jsx";
import { PromptTemplatePicker } from "./PromptTemplatePicker.jsx";
import { PromptAssistant } from "./PromptAssistant.jsx";
import { RecipeManager } from "./RecipeManager.jsx";
import { LibraryAssetPicker } from "./LibraryAssetPicker.jsx";
import { moveItem, useDragSort } from "./useDragSort.js";
import {
  promptFromTemplate,
  storyboardMaxShotFrames,
  storyboardSeconds,
  templatesForWorkflow,
} from "./storyboard.js";
import { WORKFLOW_GUIDES } from "./workflowGuides.js";
import { WORKFLOWS, getWorkflow } from "./workflows.js";

const WIZARD_STEPS = [
  { id: 1, title: "工作流与素材", hint: "选择创作页面" },
  { id: 2, title: "模型与步数", hint: "主模型、加速 LoRA 与步数预设" },
  { id: 3, title: "提示词与素材", hint: "上传素材并填写提示词" },
  { id: 4, title: "输出与参数", hint: "输出规格与采样参数" },
  { id: 5, title: "检查与生成", hint: "运行前检查并提交任务" },
];
const UPSCALE_WIZARD_STEPS = [
  { id: 1, title: "工作流与素材", hint: "选择独立超分工作流" },
  { id: 2, title: "超分模型", hint: "上传源文件并选择 RelayVSR 或 SeedVR2 模型族" },
  { id: 3, title: "超分参数", hint: "缩放、量化与模型专属参数" },
  { id: 4, title: "检查与超分", hint: "检查源文件与命令并提交任务" },
];
const DURATION_PRESETS = [
  ["73", "3 秒"],
  ["124", "5 秒"],
  ["209", "9 秒"],
  ["362", "15 秒"],
  ["481", "20 秒"],
  ["736", "30 秒"],
  ["1093", "45 秒"],
  ["1450", "60 秒"],
];
const AUDIO_LABELS = { generate: "自动生成", forced: "沿用参考", none: "静音" };
const REF_KIND_LABELS = { image: "图片", video: "视频", audio: "音频" };

function normalizedRefKind(ref) {
  return ref?.kind === "video" || ref?.kind === "audio" ? ref.kind : "image";
}

const TEMPLATE_REQUIREMENT_LABELS = {
  anyFrame: "至少 1 张首帧或尾帧",
  firstFrame: "首帧图片",
  lastFrame: "尾帧图片",
  picture: "图片参考",
  picture2: "至少 2 张图片",
  video: "视频参考",
  audio: "音频参考",
  audio2: "至少 2 段音频",
  identity: "人物图或角色 RefMod",
  extendClip: "前续视频",
  refmod: "角色 RefMod",
};

function missingTemplateRequirements(template, { firstFrame, lastFrame, refs, creative }) {
  const requirements = Array.isArray(template.requires) ? template.requires : [];
  const refsList = Array.isArray(refs) ? refs : [];
  return requirements
    .filter((requirement) => {
      if (requirement === "anyFrame") return !firstFrame && !lastFrame;
      if (requirement === "firstFrame") return !firstFrame;
      if (requirement === "lastFrame") return !lastFrame;
      if (requirement === "picture") return !refsList.some((ref) => ref.kind === "image");
      if (requirement === "picture2") return refsList.filter((ref) => ref.kind === "image").length < 2;
      if (requirement === "video") return !refsList.some((ref) => ref.kind === "video");
      if (requirement === "audio") return !refsList.some((ref) => ref.kind === "audio");
      if (requirement === "audio2") return refsList.filter((ref) => ref.kind === "audio").length < 2;
      if (requirement === "identity") {
        return !refsList.some((ref) => ref.kind === "image")
          && !String(creative.refmods || "").trim();
      }
      if (requirement === "extendClip") return !String(creative.extendClip || "").trim();
      if (requirement === "refmod") return !String(creative.refmods || "").trim();
      return false;
    })
    .map((requirement) => TEMPLATE_REQUIREMENT_LABELS[requirement] || requirement);
}

function WorkflowGuide({ workflow, onNext }) {
  const guide = WORKFLOW_GUIDES[workflow.id];
  if (!guide) return null;
  return (
    <div className="workflow-guide">
      <div className="workflow-guide-main">
        <div className="workflow-guide-head">
          <div>
            <span className="eyebrow">WORKFLOW GUIDE</span>
            <h2>{workflow.icon} {workflow.title} · 操作步骤</h2>
          </div>
          <span>{guide.steps.length} 步</span>
        </div>
        <p className="workflow-guide-summary">{guide.summary}</p>
        <ol className="workflow-guide-steps">
          {guide.steps.map((item) => (
            <li key={item.title}>
              <div>
                <strong>{item.title}</strong>
                <span>{item.detail}</span>
              </div>
            </li>
          ))}
        </ol>
      </div>
      <aside className="workflow-guide-aside">
        <div className="workflow-guide-materials">
          <span className="eyebrow">MATERIALS</span>
          <h3>准备素材</h3>
          <ul>
            {guide.materials.map((item) => (
              <li key={item.name}>
                <div>
                  <strong>{item.name}</strong>
                  <span>{item.hint}</span>
                </div>
                <em className={item.optional ? "optional" : ""}>{item.optional ? "可选" : "需要"}</em>
              </li>
            ))}
          </ul>
        </div>
        <div className="workflow-guide-tip">
          <strong>推荐做法</strong>
          {guide.tips.map((tip) => <span key={tip}>{tip}</span>)}
        </div>
        <button type="button" className="button model-path-button workflow-guide-next" onClick={onNext}>
          下一步：{workflow.upscale ? "超分模型" : "模型与步数"}
        </button>
      </aside>
    </div>
  );
}

function WatermarkControls({ creative, set, mediaKind, note = "" }) {
  const enabled = creative.watermarkEnabled !== false;
  const text = String(creative.watermarkText || "xin").trim() || "xin";
  const currentEnabled = mediaKind === "image"
    ? creative.watermarkImage !== false
    : creative.watermarkVideo !== false;
  return (
    <div className="section-card watermark-card">
      <div className="section-title-row">
        <div>
          <h2>成片水印</h2>
          <span className="section-meta">由 ffmpeg 在生成完成后叠加，不改写提示词</span>
        </div>
        <label className="switch-row inline watermark-master">
          <span><strong>{enabled ? "已开启" : "已关闭"}</strong></span>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(event) => set({ watermarkEnabled: event.target.checked })}
          />
          <span className="switch-track" />
        </label>
      </div>

      {enabled && (
        <div className="watermark-grid">
          <div className="form-field compact">
            <label>水印文字</label>
            <input
              value={creative.watermarkText}
              maxLength="40"
              placeholder="xin"
              onChange={(event) => set({ watermarkText: event.target.value })}
            />
            <small>默认 `xin`，支持中文；留空时使用 `xin`。</small>
          </div>

          <div className="watermark-targets">
            <span>应用范围</span>
            <label className={`watermark-target${creative.watermarkImage !== false ? " active" : ""}`}>
              <input
                type="checkbox"
                checked={creative.watermarkImage !== false}
                onChange={(event) => set({ watermarkImage: event.target.checked })}
              />
              <span><strong>图片</strong><small>图片创作 / 图片超分</small></span>
            </label>
            <label className={`watermark-target${creative.watermarkVideo !== false ? " active" : ""}`}>
              <input
                type="checkbox"
                checked={creative.watermarkVideo !== false}
                onChange={(event) => set({ watermarkVideo: event.target.checked })}
              />
              <span><strong>视频</strong><small>视频生成 / 视频超分</small></span>
            </label>
          </div>

          <div className="watermark-preview" aria-label="水印效果预览">
            <span>右下角预览</span>
            <div className="watermark-preview-stage">
              <em>{text}</em>
            </div>
            <small>灰色 · 右下角{mediaKind === "image" ? " · 当前图片" : " · 当前视频"}</small>
          </div>
        </div>
      )}

      <small className={`workflow-help watermark-help${enabled && !currentEnabled ? " warn" : ""}`}>
        {enabled
          ? currentEnabled
            ? `当前${mediaKind === "image" ? "图片" : "视频"}任务会添加「${text}」水印。`
            : `当前${mediaKind === "image" ? "图片" : "视频"}任务未勾选，不会添加水印。`
          : "已关闭；输出将保持无水印原片。"}
        {note ? ` ${note}` : ""}
      </small>
    </div>
  );
}

function durationRisk(frames) {
  const value = Number(frames) || 0;
  if (value <= 209) return { label: "低", level: "safe", hint: "单次生成，显存压力低" };
  if (value <= 362) return { label: "中", level: "medium", hint: "接近单次上限，建议关注显存" };
  if (value <= 481) return { label: "高", level: "high", hint: "进入分窗模式，CFG 需保持 1.0" };
  return { label: "极高", level: "danger", hint: "长视频高风险，建议拆分为故事板多镜" };
}

function closestAspectForVideo(width, height) {
  const ratio = Number(width) / Number(height);
  let best = "9:16";
  let bestError = Infinity;
  for (const [value] of ASPECTS) {
    const [left, right] = value.split(":").map(Number);
    const error = Math.abs(Math.log((left / right) / ratio));
    if (error < bestError) {
      best = value;
      bestError = error;
    }
  }
  return best;
}

function swapOutputForVideo(width, height) {
  const aspect = closestAspectForVideo(width, height);
  return { aspect, ...alignedResolution(aspect, "0.57") };
}

function probeVideoFile(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      URL.revokeObjectURL(url);
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 8000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish({
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        duration: Number(video.duration) || 0,
      });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    video.src = url;
  });
}

function probeVideoURL(url) {
  return new Promise((resolve) => {
    const video = document.createElement("video");
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      video.removeAttribute("src");
      video.load();
      resolve(value);
    };
    const timer = window.setTimeout(() => finish(null), 8000);
    video.preload = "metadata";
    video.muted = true;
    video.onloadedmetadata = () => {
      window.clearTimeout(timer);
      finish({
        width: video.videoWidth || 0,
        height: video.videoHeight || 0,
        duration: Number(video.duration) || 0,
      });
    };
    video.onerror = () => {
      window.clearTimeout(timer);
      finish(null);
    };
    video.src = url;
  });
}

function PreflightPanel({
  creative, refs, firstFrame, lastFrame, settings, system, models, refmods = [],
  modelReadiness, invalidModels, resolution, alignedFrames, onOpenSettings, previewMeta, loading = false,
  precheck = null, onApplyFix,
}) {
  if (loading) {
    return (
      <div className="preflight-card" data-state="checking">
        <div className="preflight-head">
          <div><span className="eyebrow">PRE-FLIGHT</span><h2>运行前检查</h2></div>
          <span className="preflight-badge">检测中…</span>
        </div>
        <div className="preflight-item checking">
          <span className="preflight-icon">…</span>
          <span className="preflight-text">正在检测 Tela 引擎、显卡与本地模型，请稍候。</span>
        </div>
      </div>
    );
  }
  if (!settings) return null;
  const issues = [];
  const normalizeIssue = (text) => String(text || "").replace(/[\s，。；、：:（）()]/g, "");
  const sameAction = (a, b) => Boolean(a && b && a.label === b.label && a.onClick === b.onClick);
  const hasAction = (action) => issues.some((item) => sameAction(item.action, action));
  const add = (level, text, action) => {
    const key = normalizeIssue(text);
    const existing = issues.find((item) => {
      const other = normalizeIssue(item.text);
      return other === key || other.includes(key) || key.includes(other);
    });
    if (existing) {
      if (!existing.action && action && !hasAction(action)) existing.action = action;
      if (level === "error") existing.level = "error";
      if (String(text).length > String(existing.text).length) existing.text = text;
      return;
    }
    // 同一动作（如「打开模型路径」）只在第一条相关问题上展示一次，避免重复按钮。
    issues.push({ level, text, action: action && hasAction(action) ? null : action });
  };
  const openSettings = onOpenSettings ? { label: "打开模型路径", onClick: onOpenSettings } : null;

  if (!settings?.tela_exists) add("error", "找不到 Tela 可执行文件，请在模型路径中重新选择。", openSettings);
  else if (!system?.version) add("warning", system?.error || "Tela 引擎尚未就绪，请检查可执行文件与驱动。", openSettings);

  // 显卡支持度：gpu.ok 只是 cuda_ok，还要看 support / kernel_image_ok。
  const gpuInfo = system?.gpu || {};
  const gpuSupport = String(gpuInfo.support || "");
  const gpuError = gpuInfo.ok === false
    ? "未检测到可用的 CUDA 显卡；请检查 NVIDIA 驱动是否安装并更新。"
    : gpuSupport === "unsupported"
      ? `当前显卡（${gpuInfo.name || "未知"}${gpuInfo.cc ? ` · sm_${gpuInfo.cc}` : ""}）不受当前 Tela 包支持；请确认显卡架构与安装包匹配。`
      : gpuSupport === "no_kernel_image"
        ? `当前 Tela 包缺少该显卡架构的内核镜像${gpuInfo.cc ? `（sm_${gpuInfo.cc}）` : ""}；请安装与显卡匹配的安装包。`
        : gpuSupport === "cuda_error"
          ? `CUDA 初始化失败${gpuInfo.kernel_image_error ? `：${gpuInfo.kernel_image_error}` : ""}；请检查显卡驱动。`
          : gpuInfo.kernel_image_ok === false
            ? "当前显卡的内核镜像不可用；请检查 Tela 安装包与驱动版本。"
            : "";
  if (system?.version && gpuError) add("error", gpuError, openSettings);
  else if (system?.version && gpuSupport === "untested") {
    add("warning", "当前显卡未经过 Tela 官方测试，可以尝试生成；若失败请关注实时日志。", openSettings);
  } else if (system?.version) {
    const media = system.media || {};
    if (media.ffmpeg === false || media.ffprobe === false) {
      add("warning", "未检测到 ffmpeg / ffprobe；水印叠加与部分媒体处理会不可用，请安装并加入 PATH。", openSettings);
    } else if (system.ok === false && models.checkpoints.length > 0) {
      add("warning", "Tela 环境自检未通过（可能缓存或暂存目录不可写）；请运行 tela doctor 查看详情。", openSettings);
    }
  }

  const readiness = modelReadiness?.[creative.mode];
  if (readiness) {
    for (const reason of readiness.reasons || []) add("error", reason, openSettings);
    for (const warning of readiness.warnings || []) add("warning", warning, openSettings);
  } else if (!models.checkpoints.length) {
    add("warning", "模型目录中未发现 DiT 主模型。", openSettings);
  } else if (!creative.checkpoint) {
    add("error", "还没有选择 DiT 主模型。");
  }

  const selectedModel = models.checkpoints.find((item) => item.path === creative.checkpoint);
  if (
    selectedModel
    && Array.isArray(selectedModel.compatible_modes)
    && !selectedModel.compatible_modes.includes(creative.mode)
  ) {
    add(
      "error",
      `当前主模型「${selectedModel.name}」属于 ${selectedModel.role_label || "其他"}，不适用于当前模式。`
    );
  }
  if (invalidModels?.length) {
    const details = invalidModels
      .slice(0, 3)
      .map((item) => `${item.name}：${item.reason}`)
      .join("；");
    const suffix = invalidModels.length > 3 ? "；其余请在模型目录中检查" : "";
    add(
      "warning",
      `模型目录中有 ${invalidModels.length} 个文件损坏或未下载完整，已自动排除。${details}${suffix}`,
      openSettings
    );
  }

  const capabilities = system?.capabilities;
  if (capabilities && !capabilities.probed) {
    add("warning", capabilities.error || "无法探测当前 Tela 支持的参数，将按完整兼容模式运行。", openSettings);
  }

  const storyboardActive = Boolean(creative.storyboardEnabled);
  const storyboardShots = storyboardActive ? (creative.storyboard || []) : [];
  if (storyboardActive) {
    if (creative.mode === "image") add("error", "H3-Image 模式不支持故事板分镜。");
    if (!storyboardShots.length) add("error", "故事板至少需要添加一个分镜。");
    if (storyboardShots.some((shot) => !String(shot.prompt || "").trim())) {
      add("error", "故事板中还有分镜没有填写提示词。");
    }
    if (storyboardShots.length > 64) add("error", "故事板最多支持 64 个分镜。");
  } else if (!creative.prompt.trim()) {
    add("error", "正向提示词为空。");
  }
  if (creative.mode === "ref2va" && !refs.length && !String(creative.refmods || "").trim()) {
    add("error", "Ref2VA 至少需要添加一个参考素材，或选择已烘焙的 RefMod。");
  }
  if (creative.mode === "ref2va" && refs.length > 16) add("warning", `参考素材共 ${refs.length} 个，后端最多使用前 16 个。`);
  if (creative.mode === "fl2va" && !firstFrame && !lastFrame) add("error", "首尾帧模式至少需要提供首帧或尾帧图片。");
  if (creative.mode === "image" && refs.some((ref) => ref.kind !== "image")) add("error", "H3 生图模式仅支持图片参考素材。");

  if (creative.workflow === "character" && creative.mode === "ref2va") {
    const promptText = String(creative.prompt || "").trim();
    const sourceVideos = refs.filter((ref) => ref.kind === "video");
    if (!refs.some((ref) => ref.kind === "image") && !String(creative.refmods || "").trim()) {
      add("error", "视频换人需要人物参考图或已选择的角色 RefMod，不能只上传参考视频。");
    }
    if (!sourceVideos.length) {
      add("error", "视频换人必须先上传一段带表演的参考视频。");
    } else if (sourceVideos.length > 1) {
      add("error", "视频换人一次只能使用一段表演参考视频。");
    }
    const swapModel = (models.checkpoints || []).find(isCharacterSwapModel);
    const selectedSwapModel = (models.checkpoints || []).find(
      (item) => item.path === creative.checkpoint
    );
    if (!swapModel) {
      add("error", "未安装可用于换人的 H3 Ref2VA（推荐 Singularity）主模型。");
    } else if (!selectedSwapModel || !isCharacterSwapModel(selectedSwapModel)) {
      add("error", "当前主模型不是换人模型；请回到「模型与步数」重新应用 H3 Ref2VA 换人管线。");
    }
    const sourceVideo = sourceVideos[0];
    if (sourceVideo?.width && sourceVideo?.height) {
      const sourceRatio = sourceVideo.width / sourceVideo.height;
      const outputRatio = resolution.width / resolution.height;
      if (Math.abs(Math.log(sourceRatio / outputRatio)) > 0.04) {
        add(
          "warning",
          `参考视频是 ${sourceVideo.width}×${sourceVideo.height}，输出却是 ${resolution.width}×${resolution.height}；画幅差异过大会裁切人物，建议重新上传视频让系统自动匹配。`
        );
      }
    }
    if (resolution.width * resolution.height > 750_000) {
      add("warning", "当前换人输出高于约 0.75 MP；H3 Ref2VA 首测建议约 0.57 MP。");
    }
    if (promptText.length > 0 && promptText.length < 80) {
      add("warning", "人物替换提示词偏短。CFG=1.0 时 Ref2VA 容易直接复刻参考画面，建议点击“人物替换”工作流模板补全动作、镜头、环境与声音。");
    }
    if (promptText && !/<Subject\s*1>/i.test(promptText)) {
      add("warning", "换人提示词没有定义 <Subject 1>；只写「所选角色 RefMod」时模型可能直接复刻原表演者。请重新点一次「视频换人」模板。");
    }
    if (promptText && !/retention|preserv|identity|same person|consistent|一致|保持|同一人物/i.test(promptText)) {
      add("warning", "提示词没有描述身份保持范围，建议写明保留哪些面部/发型/服装特征，以及允许变化的表情、动作和背景。");
    }
    if (refs.some((ref) => ref.kind === "video") && creative.audio === "generate") {
      add("warning", "参考素材包含视频且音频模式为“自动生成”。如需沿用原声，请把音频模式改为“沿用参考音频”。");
    }
  }

  const hasExtendClip = Boolean(creative.extendClip?.trim());
  const hasDub = Boolean(creative.dub?.trim());
  if (hasExtendClip && storyboardActive) add("error", "故事板分镜与视频续写暂不支持同时使用，请二选一。");
  if (hasExtendClip && hasDub) add("error", "视频续写与配音视频不能同时使用。");
  if (hasExtendClip && creative.canvas?.trim() && !creative.extendSoft) {
    add("error", "视频续写与画布重绘同时使用时，需要开启续写软引导（:soft）。");
  }
  if (
    !hasExtendClip
    && (String(creative.extendFrames || "").trim() || creative.extendAt !== "" || creative.extendNoAudio || creative.extendSoft)
  ) {
    add("error", "已填写续写选项，但还没有选择前续视频。");
  }
  if (creative.workflow === "dub" && !hasDub) {
    add("error", "配音重制需要先上传源视频。");
  }

  const steps = Math.round(Number(creative.steps) || 6);
  const cfg = Number(creative.cfg) || 1;
  if (steps < 1 || steps > 200) add("error", "采样步数应在 1 到 200 之间。");
  if (cfg < 0 || cfg > 20) add("error", "CFG 应在 0 到 20 之间。");

  const denoise = Number(creative.denoise);
  if (Number.isFinite(denoise) && denoise !== 0 && denoise < 1 && !creative.canvas.trim()) add("error", "使用重绘强度前需要提供画布素材。");
  if (creative.facefix && !(creative.canvas.trim() && creative.mask.trim())) add("error", "人脸修复需要同时提供画布与遮罩。");
  if (creative.pins.trim()) {
    const invalid = creative.pins.split(",").map((t) => t.trim().toLowerCase())
      .filter((t) => t && t !== "none" && !/^f\d+$/.test(t));
    if (invalid.length) add("error", `关键帧固定仅支持 f0、f1 等帧号或 none（无效：${invalid.join("、")}）。`);
  }

  const gpus = system?.gpus || [];
  const selectedGpu = gpus.find((g) => String(g.index) === String(settings?.device ?? "0")) || gpus[0];
  const vramGb = selectedGpu?.vram_total_mb ? Math.round(selectedGpu.vram_total_mb / 1024) : 0;
  const budget = String(settings?.vram_budget || "");
  if (vramGb && budget) {
    const budgetGb = Number(budget.replace(/gb$/i, ""));
    if (Number.isFinite(budgetGb) && budgetGb > vramGb) {
      add("warning", `显存预算 ${budget} 高于所选显卡的 ${vramGb} GB 显存，可能触发换出或 OOM。`, openSettings);
    }
  } else if (vramGb && vramGb <= 8 && !budget) {
    add("warning", `检测到 ${vramGb} GB 显存，建议在设置中设置显存预算，避免长视频或高分辨率时显存不足。`, openSettings);
  }
  const workloadFrames = storyboardActive
    ? storyboardMaxShotFrames(storyboardShots) || alignedFrames
    : alignedFrames;
  if (creative.mode !== "image" && vramGb && vramGb <= 8 && (workloadFrames > 209 || resolution.width * resolution.height > 2_500_000)) {
    add("warning", `当前 ${resolution.width}×${resolution.height} / ${workloadFrames} 帧${storyboardActive ? "单镜" : ""}在 ${vramGb} GB 显存下负担较高，可降低像素或帧数。`);
  }

  if (!storyboardActive && creative.mode !== "image" && alignedFrames > H3_MAX_SINGLE_PASS_FRAMES) {
    const promptBeats = countPromptBeats(creative.prompt);
    const recommendedBeats = recommendedLongVideoBeats(alignedFrames);
    if (promptBeats < 2) {
      add(
        "error",
        `视频约 ${(alignedFrames / 24).toFixed(1)} 秒，超过 Tela 约 22 秒的单次稳定上限。请在正向提示词中用 || 拆成连续镜头段，当前时长建议约 ${recommendedBeats} 段。`
      );
    } else if (promptBeats < recommendedBeats) {
      add(
        "warning",
        `已检测到 ${promptBeats} 段 ||，建议扩展到约 ${recommendedBeats} 段（每段 8–10 秒），可降低长视频重复和显存压力。`
      );
    }
  }

  const estimate = previewMeta?.estimate;
  if (estimate && vramGb) {
    if (Number(estimate.estimated_vram_gb) > vramGb) {
      add(
        "warning",
        `预计单窗显存约 ${estimate.estimated_vram_gb} GB，高于当前显卡 ${vramGb} GB；建议提高显存预算、开启换出或降低分辨率/时长。`,
        openSettings
      );
    } else if (Number(estimate.estimated_vram_gb) > vramGb * 0.88) {
      add("warning", `预计单窗显存约 ${estimate.estimated_vram_gb} GB，已接近 ${vramGb} GB 显卡上限，建议关注实时日志。`);
    }
  }

  for (const conflict of precheck?.conflicts || []) {
    add(
      conflict.severity === "error" ? "error" : "warning",
      conflict.message,
      conflict.fix_label && conflict.fix_patch
        ? { label: conflict.fix_label, onClick: () => onApplyFix?.(conflict) }
        : null
    );
  }

  const errors = issues.filter((item) => item.level === "error");
  const warnings = issues.filter((item) => item.level === "warning");
  const state = errors.length ? "error" : warnings.length ? "warn" : "ok";
  const badge = errors.length ? `${errors.length} 项阻塞` : warnings.length ? `${warnings.length} 项提示` : "全部通过";

  return (
    <div className="preflight-card" data-state={state}>
      <div className="preflight-head">
        <div><span className="eyebrow">PRE-FLIGHT</span><h2>运行前检查</h2></div>
        <span className="preflight-badge">{badge}</span>
      </div>
      {issues.length === 0 ? (
        <div className="preflight-item ok">
          <span className="preflight-icon">✓</span>
          <span className="preflight-text">引擎、模型、提示词与素材检查通过，可以开始生成。</span>
        </div>
      ) : (
        <div className="preflight-list">
          {issues.map((item, index) => (
            <div key={index} className={`preflight-item ${item.level}`}>
              <span className="preflight-icon">{item.level === "error" ? "×" : "!"}</span>
              <span className="preflight-text">{item.text}</span>
              {item.action ? <button type="button" className="mini-button" onClick={item.action.onClick}>{item.action.label}</button> : null}
            </div>
          ))}
        </div>
      )}
      {estimate ? (
        <div className="preflight-estimate">
          <div><span>预计窗口</span><strong>{estimate.windows} 个 · {estimate.window_seconds} 秒/窗</strong></div>
          <div><span>预计显存</span><strong>{estimate.estimated_vram_gb} GB</strong></div>
          <div>
            <span>预计耗时{estimate.estimate_source === "history" ? "（历史均值）" : ""}</span>
            <strong>{Math.max(1, Math.round(Number(estimate.estimated_seconds || 0) / 60))} 分钟</strong>
          </div>
          <div><span>任务类型</span><strong>{estimate.storyboard ? "故事板" : estimate.extend ? "续写" : "标准"}</strong></div>
        </div>
      ) : null}
      {previewMeta?.history?.total ? (
        <div className="preflight-history">
          近期同类任务 {previewMeta.history.total} 个 · 成功 {previewMeta.history.completed} · 失败 {previewMeta.history.failed}
          {previewMeta.history.average_elapsed_s ? ` · 平均耗时 ${Math.round(previewMeta.history.average_elapsed_s / 60 * 10) / 10} 分钟` : ""}
        </div>
      ) : null}
    </div>
  );
}

export function CreatorPanel({ creative, set, resolution, alignedFrames,
  loras, setLoras, refs, setRefs, firstFrame, setFirstFrame, lastFrame, setLastFrame,
  fileInputRef, preview, previewMeta, precheck = null, onApplyFix,
  modelReadiness, invalidModels,
  onSubmit, submitting, jobs, onCancel,
  settings, system, models, onOpenSettings, onModeChange, onWorkflowChange,
  refmods = [], onOpenRefModManager, onUseRefmod, step = 1, setStep,
  recipes = [], onSaveRecipe, onApplyRecipe, onDeleteRecipe, loading = false,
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
  const [frameLibraryTarget, setFrameLibraryTarget] = useState(null);
  const [promptAssistantOpen, setPromptAssistantOpen] = useState(false);
  const refSort = useDragSort((from, to) => setRefs((prev) => moveItem(prev, from, to)));
  const appliedPromptTemplateRef = useRef(null);
  const creatorPanelRef = useRef(null);
  const [submitRect, setSubmitRect] = useState(null);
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

  const uploadOne = async (file) => {
    const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, { method: "POST", body: file });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.error || "上传失败");
    return payload;
  };

  const onExtendFile = async (file) => {
    if (!file) return;
    try {
      const payload = await uploadOne(file);
      set({
        extendClip: payload.path,
        extendClipName: file.name,
        extendClipUrl: payload.url || "",
      });
      toast("已添加续写前续视频。", "success", 3600);
    } catch (error) {
      toast(error.message, "error");
    }
  };

  const onDubFile = async (file) => {
    if (!file) return;
    try {
      const payload = await uploadOne(file);
      set({
        dub: payload.path,
        dubName: file.name,
        dubUrl: payload.url || "",
      });
      toast("已添加配音源视频。", "success", 3600);
    } catch (error) {
      toast(error.message, "error");
    }
  };

  const onUpscaleFile = async (file) => {
    if (!file) return;
    try {
      const payload = await uploadOne(file);
      set({
        upscaleSource: payload.path,
        upscaleSourceName: file.name,
        upscaleSourceKind: payload.kind === "video" ? "video" : "image",
        upscaleSourceUrl: payload.url || "",
        upscaleSourceSize: payload.size || 0,
      });
      toast("已添加超分源文件。", "success", 3200);
    } catch (error) {
      toast(error.message, "error");
    }
  };

  const onLocalAsset = async (file, field) => {
    if (!file) return;
    try {
      const payload = await uploadOne(file);
      set({ [field]: payload.path });
      toast(field === "canvas" ? "已添加画布素材。" : "已添加遮罩素材。", "success", 3200);
    } catch (error) {
      toast(error.message, "error");
    }
  };

  const onFiles = async (fileList, frameSetter = null) => {
    const files = [...fileList];
    for (const file of files) {
      try {
        const payload = await uploadOne(file);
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
      } catch (error) { toast(error.message, "error"); }
    }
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
      mode: "t2va", workflow: "text", aspect: "16:9", megapixels: DEFAULT_VIDEO_MEGAPIXELS, frames: 124, sampler: "lcm",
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

            <WorkflowGuide workflow={activeWorkflow} onNext={() => goToStep(2)} />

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
                      <span className="section-meta">上传一张图片或一段视频；不会加载 DiT 主模型</span>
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
                      className="drop-zone"
                      onDragOver={(event) => event.preventDefault()}
                      onDrop={(event) => {
                        event.preventDefault();
                        onUpscaleFile(event.dataTransfer.files?.[0]);
                      }}
                      onClick={() => upscaleInputRef.current?.click()}
                    >
                      <strong>添加要放大的图片或视频</strong>
                      <span>支持 PNG / JPG / WEBP / BMP / MP4 / MOV / WEBM / MKV</span>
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
                  className="drop-zone"
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={(e) => { e.preventDefault(); onFiles(e.dataTransfer.files); }}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <strong>{activeWorkflow.mode === "image" ? "添加参考图片" : showCharacter ? "添加角色参考素材" : "添加参考素材"}</strong>
                  <span>
                    拖拽到此处，或点击上传
                    {activeWorkflow.mode === "image" ? "图片" : showCharacter ? "角色图片、视频或音频" : "图片、视频和音频"}
                  </span>
                  <input ref={fileInputRef} type="file" multiple hidden
                    accept={activeWorkflow.mode === "image" ? "image/*" : "image/*,video/*,audio/*"}
                    onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
                </div>
                <div className="asset-source-row">
                  <span>也可以直接采用作品库中已生成的图片或视频</span>
                  <button
                    type="button"
                    className="mini-button accent-outline"
                    onClick={() => setLibraryPickerOpen(true)}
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
            <button type="button" className="generate-button" onClick={onSubmit} disabled={submitting}>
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
    </>
  );
}
