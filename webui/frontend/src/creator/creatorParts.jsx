import React, { useEffect, useState } from "react";
import {
  ASPECTS, alignedResolution, alignFramesUp, H3_FPS, H3_MAX_SINGLE_PASS_FRAMES,
  countPromptBeats, recommendedLongVideoBeats,
} from "../shared/api.js";
import { isCharacterSwapModel } from "../shared/modelPresets.js";
import { PreflightMemory } from "./PreflightMemory.jsx";
import { WORKFLOW_GUIDES } from "./workflowGuides.js";
import { WORKFLOW_GUIDES_EN } from "./workflowGuidesEn.js";
import { useI18n } from "../i18n/i18n.jsx";
import { WorkflowIcon } from "../ui/icons.jsx";

// 轻量分镜计数：避免创作台首屏静态依赖 storyboard.js（及其 120KB 模板正文/提示词）。
export function storyboardFrameCount(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((total, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return total + Math.round(frames);
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return total + alignFramesUp(Math.round(seconds * H3_FPS));
  }, 0);
}

export function storyboardSeconds(shots) {
  return storyboardFrameCount(shots) / H3_FPS;
}

export function storyboardMaxShotFrames(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((largest, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return Math.max(largest, Math.round(frames));
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return Math.max(largest, alignFramesUp(Math.round(seconds * H3_FPS)));
  }, 0);
}

let storyboardModulePromise = null;
/** 仅在套用模板等实际操作发生时按需载入完整 storyboard 模块。 */
export function loadStoryboardModule() {
  if (!storyboardModulePromise) {
    storyboardModulePromise = import("../storyboard/storyboard.js").catch((error) => {
      storyboardModulePromise = null;
      throw error;
    });
  }
  return storyboardModulePromise;
}

/** 首屏轻量模板索引（仅 id / 标题 / 说明 / 素材提示 / 推荐音频 / 依赖），不含模板正文。 */
export const TEMPLATE_INDEX = [
  { id: "text", workflow: "text", label: "单镜叙事", labelEn: "Single-shot narrative", hint: "主体、因果动作链、镜头运动、光线和环境声，适合普通叙事镜头。", hintEn: "Subject, causal action chain, camera movement, lighting and ambience for a standard narrative shot.", assetHint: "无素材", assetHintEn: "No assets", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "text-dialogue", workflow: "text", label: "对白口播", labelEn: "Direct-to-camera dialogue", hint: "基础三段式结构，包含说话人 (S1)、语气、逐字台词和近景手机口播画面。", hintEn: "Three-part structure with speaker (S1), delivery, verbatim line and a close-up phone-style talking-head shot.", assetHint: "无素材", assetHintEn: "No assets", recommended: { aspect: "9:16", audio: "generate", cfg: 1 } },
  { id: "text-product", workflow: "text", label: "产品广告", labelEn: "Product commercial", hint: "强调产品外观、材质、功能细节、商业镜头和克制的棚拍声音。", hintEn: "Emphasizes product appearance, material, functional details, commercial camera work and restrained studio sound.", assetHint: "无素材", assetHintEn: "No assets", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "text-long", workflow: "text", label: "长视频分段", labelEn: "Long video segments", hint: "适合 10 秒以上的长镜头；超过约 22 秒（532 帧）会自动按 || 拆分连续动作阶段，避免一个镜头塞满剧情。", hintEn: "For long shots over 10 seconds; above ~22 seconds (532 frames) it auto-splits continuous action beats with || so one shot does not carry the whole story.", assetHint: "无素材", assetHintEn: "No assets", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "frames", workflow: "frames", label: "自动匹配关键帧", labelEn: "Auto match keyframes", hint: "根据你已经上传的首帧或尾帧，自动生成对应的单帧或首尾转场提示词。", hintEn: "Generates opening-frame, closing-frame or transition prompts based on the frames you uploaded.", assetHint: "先传图片", assetHintEn: "Upload image first", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["anyFrame"] },
  { id: "frames-first", workflow: "frames", label: "首帧动画", labelEn: "First-frame animation", hint: "只锁定开头画面，适合人物从静止姿态开始走路、转身或做动作。", hintEn: "Locks only the opening image; good for a character starting to walk, turn or act from a still pose.", assetHint: "需首帧", assetHintEn: "Needs first frame", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["firstFrame"] },
  { id: "frames-last", workflow: "frames", label: "尾帧抵达", labelEn: "Arrive at last frame", hint: "只锁定最终画面，适合让人物或物体从合理前态进入指定结束姿态。", hintEn: "Locks only the final image; lets a subject or object move from a plausible earlier state into the specified end pose.", assetHint: "需尾帧", assetHintEn: "Needs last frame", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["lastFrame"] },
  { id: "frames-transition", workflow: "frames", label: "首尾转场", labelEn: "First-to-last transition", hint: "同时锁定起点与终点，重点描述中间运动路径、镜头和环境变化。", hintEn: "Locks both start and end, focusing on the motion path, camera and environmental changes in between.", assetHint: "需首帧 + 尾帧", assetHintEn: "Needs first + last frame", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["firstFrame", "lastFrame"] },
  { id: "frames-loop", workflow: "frames", label: "无缝循环", labelEn: "Seamless loop", hint: "同一张图作为首尾帧，适合雨滴、火焰、呼吸、布料或环境微动。", hintEn: "Uses the same image as opening and closing frame for rain, fire, breathing, fabric or subtle ambient motion.", assetHint: "同一张图传两次", assetHintEn: "Same image twice", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["firstFrame", "lastFrame"] },
  { id: "character", workflow: "character", label: "视频换人", labelEn: "Character swap", hint: "人物图或 RefMod + 表演视频，完整替换脸、发型、身材和整套服装，保留动作、机位和场景。原声、静音或自动生成由参数决定。", hintEn: "Character image or RefMod plus a performance video; fully replaces face, hair, body and outfit while keeping motion, camera and scene. Audio mode follows the parameter.", assetHint: "人物图/RefMod + 表演视频", assetHintEn: "Character image/RefMod + performance video", recommended: { aspect: "9:16", cfg: 1 }, requires: ["identity", "video"] },
  { id: "character-speech", workflow: "character", label: "换人并生成台词", labelEn: "Swap character and generate dialogue", hint: "使用人物图或 RefMod，保留参考视频动作与镜头，生成新的声音和同步口型台词。", hintEn: "Uses a character image or RefMod to keep reference motion and camera while generating a new voice and synchronized lip-sync dialogue.", assetHint: "人物图/RefMod + 参考视频", assetHintEn: "Character image/RefMod + reference video", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["identity", "video"] },
  { id: "character-still", workflow: "reference", label: "人物一致性镜头", labelEn: "Character consistency shot", hint: "只用人物图或 RefMod 生成新动作，背景和机位允许重新设计。", hintEn: "Uses only a character image or RefMod to generate a new action; background and camera can be redesigned.", assetHint: "人物图或 RefMod", assetHintEn: "Character image or RefMod", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["identity"] },
  { id: "character-dialogue", workflow: "reference", label: "双人对白", labelEn: "Two-person dialogue", hint: "两张人物图 + 两段音色参考，按 S1/S2 生成连续双人对话。", hintEn: "Two character images + two voice references for a continuous S1/S2 dialogue.", assetHint: "2 人物图 + 2 音频", assetHintEn: "2 character images + 2 audio", recommended: { aspect: "16:9", audio: "generate", cfg: 1 }, requires: ["picture2", "audio2"] },
  { id: "reference", workflow: "reference", label: "主体/风格参考", labelEn: "Subject/style reference", hint: "只用一张图片固定人物、产品或风格，再生成全新的场景与动作。", hintEn: "Uses one image to lock a person, product or style, then generates a new scene and action.", assetHint: "图片参考", assetHintEn: "Image reference", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["picture"] },
  { id: "reference-motion", workflow: "reference", label: "动作迁移", labelEn: "Motion transfer", hint: "图片负责人物造型，静音视频负责舞蹈、动作节奏和镜头运动。", hintEn: "The image defines the character; the muted video defines dance, action rhythm and camera movement.", assetHint: "人物图 + 动作视频", assetHintEn: "Character image + motion video", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["picture", "video"] },
  { id: "reference-voice", workflow: "reference", label: "声音/对白参考", labelEn: "Voice/dialogue reference", hint: "图片负责身份，音频只提供音色、语速和说话节奏，生成新的台词。", hintEn: "The image defines identity; audio only provides timbre, pace and speaking rhythm for a new line.", assetHint: "人物图 + 音频", assetHintEn: "Character image + audio", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["picture", "audio"] },
  { id: "reference-fusion", workflow: "reference", label: "多素材融合", labelEn: "Multi-reference fusion", hint: "人物图 + 动作视频 + 音频，同时控制身份、动作和声音或节奏。", hintEn: "Character image + motion video + audio control identity, motion and voice or rhythm together.", assetHint: "图片 + 视频 + 音频", assetHintEn: "Image + video + audio", recommended: { aspect: "9:16", audio: "generate", cfg: 1 }, requires: ["picture", "video", "audio"] },
  { id: "storyboard", workflow: "storyboard", label: "剧情短剧", labelEn: "Drama short", hint: "建立 → 动作 → 反应 → 收束的四段式剧情节奏，适合 15–30 秒短剧。", hintEn: "Four-beat establish → action → reaction → payoff rhythm for 15–30 second shorts.", assetHint: "可选角色 RefMod", assetHintEn: "Optional character RefMod", recommended: { aspect: "9:16", audio: "generate", cfg: 1 } },
  { id: "storyboard-dialogue", workflow: "storyboard", label: "双人对白", labelEn: "Two-person dialogue", hint: "双人建立、正反打、倾听反应和共同收束，包含 (S1)/(S2) 对白节奏。", hintEn: "Two-shot setup, shot/reverse-shot, listening reactions and a shared ending with (S1)/(S2) dialogue rhythm.", assetHint: "2 个人物 RefMod", assetHintEn: "2 character RefMods", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "storyboard-product", workflow: "storyboard", label: "产品广告", labelEn: "Product commercial", hint: "Hook、产品英雄镜头、材质特写、使用动作、利益点和干净收尾。", hintEn: "Hook, product hero shot, material insert, usage action, benefit and clean ending.", assetHint: "产品参考图", assetHintEn: "Product reference image", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "storyboard-action", workflow: "storyboard", label: "动作段落", labelEn: "Action sequence", hint: "全景、跟拍、冲击、细节、反应和落地，适合跑动、打斗或运动短片。", hintEn: "Wide, tracking, impact, detail, reaction and recovery for running, fighting or sports shorts.", assetHint: "可选角色 RefMod", assetHintEn: "Optional character RefMod", recommended: { aspect: "16:9", audio: "generate", cfg: 1 } },
  { id: "extend", workflow: "extend", label: "动作续写", labelEn: "Action continuation", hint: "从上一段结尾继续主体动作，保持服装、空间、光线和镜头方向。", hintEn: "Continue the subject's action from the previous clip while keeping wardrobe, space, light and screen direction.", assetHint: "前续视频", assetHintEn: "Previous clip", recommended: { aspect: "16:9", audio: "generate", cfg: 1 }, requires: ["extendClip"] },
  { id: "extend-dialogue", workflow: "extend", label: "对白续写", labelEn: "Dialogue continuation", hint: "从上一段结尾继续说话，带 (S1) 与 <d>[Chinese] 台词</d>，注意口型和停顿。", hintEn: "Continue speaking from the previous clip with (S1) and <d>[English] line</d>; watch lip-sync and pauses.", assetHint: "前续视频", assetHintEn: "Previous clip", recommended: { aspect: "16:9", audio: "generate", cfg: 1 }, requires: ["extendClip"] },
  { id: "extend-ambient", workflow: "extend", label: "环境/空镜续写", labelEn: "Environment/B-roll continuation", hint: "人物不动时继续雨势、风、烟雾、灯光、交通或人群变化。", hintEn: "Continue rain, wind, smoke, lights, traffic or crowd changes when the subject is still.", assetHint: "前续视频", assetHintEn: "Previous clip", recommended: { aspect: "16:9", audio: "generate", cfg: 1 }, requires: ["extendClip"] },
  { id: "dub", workflow: "dub", label: "配音重制", labelEn: "Dub regeneration", hint: "画面保持不变；请写新的对白、音色、环境声与配乐。", hintEn: "Keep the picture unchanged; write new dialogue, voice, ambience and music." },
  { id: "edit", workflow: "edit", label: "局部重绘", labelEn: "Local repaint", hint: "配合画布与遮罩，描述遮罩内要替换成什么。", hintEn: "Works with canvas and mask; describe what the masked area should become." },
  { id: "image", workflow: "image", label: "H3 文生图", labelEn: "H3 text-to-image", hint: "2–3 句写清主体、景别、场景、光线、镜头与材质，不需要上传参考图。", hintEn: "2–3 sentences for subject, framing, scene, lighting, lens and material; no reference image needed.", assetHint: "无素材", assetHintEn: "No assets", recommended: { aspect: "1:1", megapixels: "4", audio: "none", cfg: 1 } },
  { id: "image-outfit", workflow: "image", label: "人物换装", labelEn: "Character outfit swap", hint: "<Picture 1> 锁定人物，<Picture 2> 提供上衣、下装、鞋、配饰与材质。", hintEn: "<Picture 1> locks the person; <Picture 2> provides top, bottom, shoes, accessories and material.", assetHint: "人物图 + 服装图", assetHintEn: "Character image + outfit image", recommended: { aspect: "3:4", megapixels: "4", audio: "none", cfg: 1 }, requires: ["picture2"] },
  { id: "image-face", workflow: "image", label: "人物换脸海报", labelEn: "Character face poster", hint: "<Picture 1> 提供身份，<Picture 2> 提供场景、构图、服装方向与光线。", hintEn: "<Picture 1> supplies identity; <Picture 2> provides scene, composition, wardrobe direction and lighting.", assetHint: "人物图 + 场景图", assetHintEn: "Character image + scene image", recommended: { aspect: "2:3", megapixels: "4", audio: "none", cfg: 1 }, requires: ["picture2"] },
  { id: "image-faceswap", workflow: "image", label: "人物换脸", labelEn: "Character face swap", hint: "<Picture 1> 只提供脸部身份，<Picture 2> 保留身体、姿态、服装、背景与光线，只换脸不换场景。", hintEn: "<Picture 1> supplies only the face identity; <Picture 2> keeps its body, pose, outfit, background and lighting. Swap the face, not the scene.", assetHint: "人脸图 + 目标人像图", assetHintEn: "Face image + target portrait", recommended: { aspect: "1:1", megapixels: "4", audio: "none", cfg: 1 }, requires: ["picture2"] },
  { id: "image-edit", workflow: "image", label: "图片编辑/精修", labelEn: "Image edit/retouch", hint: "以 <Picture 1> 为原图，明确最终要改什么，并写清哪些身份、构图和背景保持不变。", hintEn: "Use <Picture 1> as the source; state exactly what changes and which identity, composition and background stay fixed.", assetHint: "原图 1 张", assetHintEn: "1 source image", recommended: { aspect: "3:4", megapixels: "4", audio: "none", cfg: 1 }, requires: ["picture"] },
  { id: "image-product", workflow: "image", label: "产品多参考", labelEn: "Multi-reference product", hint: "<Picture 1> 锁定产品外形与文字，<Picture 2> 提供台面、背景和光线。", hintEn: "<Picture 1> locks product shape and typography; <Picture 2> provides surface, background and lighting.", assetHint: "产品图 + 场景图", assetHintEn: "Product image + scene image", recommended: { aspect: "1:1", megapixels: "4", audio: "none", cfg: 1 }, requires: ["picture2"] },
];

export function templatesForWorkflowLite(workflowId, lang = "zh-CN") {
  const english = lang === "en";
  return TEMPLATE_INDEX
    .filter((template) => template.workflow === workflowId)
    .map((template) => ({
      ...template,
      label: english && template.labelEn ? template.labelEn : template.label,
      hint: english && template.hintEn ? template.hintEn : template.hint,
      assetHint: english && template.assetHintEn ? template.assetHintEn : template.assetHint,
    }));
}

/** 复刻 App.jsx previewReady / validate 的必填语义，供向导步骤条与「下一步」门禁使用。 */
export function stepMissingRequirements(stepId, { creative, refs, firstFrame, lastFrame }) {
  const c = creative || {};
  const refsList = Array.isArray(refs) ? refs : [];
  if (stepId === 2) {
    if (c.mode === "upscale" || c.workflow === "upscale") {
      return String(c.upscaler || "").trim() ? [] : ["缺超分模型"];
    }
    return c.checkpoint ? [] : ["缺主模型"];
  }
  if (stepId === 3) {
    if (c.mode === "upscale" || c.workflow === "upscale") {
      return c.upscaleSource ? [] : ["缺超分源文件"];
    }
    const missing = [];
    if (c.storyboardEnabled) {
      if (!Array.isArray(c.storyboard) || !c.storyboard.length
        || c.storyboard.some((shot) => !String(shot.prompt || "").trim())) {
        missing.push("缺提示词");
      }
    } else if (!String(c.prompt || "").trim()) {
      missing.push("缺提示词");
    }
    if (c.mode === "fl2va" && !firstFrame && !lastFrame) missing.push("缺首帧");
    if (c.mode === "ref2va" && !refsList.length && !String(c.refmods || "").trim()) missing.push("缺参考素材");
    if (c.workflow === "character" && !refsList.some((ref) => ref.kind === "video")) missing.push("缺参考素材");
    if (c.extend && !String(c.extendClip || "").trim()) missing.push("缺前续视频");
    if (c.dub && !String(c.dub || "").trim()) missing.push("缺配音源视频");
    return missing;
  }
  if (stepId === 4) {
    const steps = Math.round(Number(c.steps) || 6);
    const cfg = Number(c.cfg) || 1;
    const missing = [];
    if (steps < 1 || steps > 200) missing.push("步数需在 1–200 之间");
    if (cfg < 0 || cfg > 20) missing.push("CFG 需在 0–20 之间");
    return missing;
  }
  return [];
}

export const WIZARD_STEPS = [
  { id: 1, title: "选择工作流", hint: "选择创作页面" },
  { id: 2, title: "模型与步数", hint: "主模型、加速 LoRA 与步数预设" },
  { id: 3, title: "提示词与素材", hint: "上传素材并填写提示词" },
  { id: 4, title: "输出与参数", hint: "输出规格与采样参数" },
  { id: 5, title: "检查与生成", hint: "运行前检查并提交任务" },
];
export const UPSCALE_WIZARD_STEPS = [
  { id: 1, title: "选择工作流", hint: "选择独立超分工作流" },
  { id: 2, title: "超分模型", hint: "上传源文件并选择 RelayVSR 或 SeedVR2 模型族" },
  { id: 3, title: "超分参数", hint: "缩放、量化与模型专属参数" },
  { id: 4, title: "检查与超分", hint: "检查源文件与命令并提交任务" },
];
export const DURATION_PRESETS = [
  ["73", "3 秒"],
  ["124", "5 秒"],
  ["209", "9 秒"],
  ["362", "15 秒"],
  ["481", "20 秒"],
  ["736", "30 秒"],
  ["1093", "45 秒"],
  ["1450", "60 秒"],
];
export const AUDIO_LABELS = { generate: "自动生成", forced: "沿用参考", none: "静音" };
export const REF_KIND_LABELS = { image: "图片", video: "视频", audio: "音频" };

export function normalizedRefKind(ref) {
  return ref?.kind === "video" || ref?.kind === "audio" ? ref.kind : "image";
}

export const TEMPLATE_REQUIREMENT_LABELS = {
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

export function missingTemplateRequirements(template, { firstFrame, lastFrame, refs, creative }) {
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

export function WorkflowGuide({ workflow }) {
  const { lang, t } = useI18n();
  const zhGuide = WORKFLOW_GUIDES[workflow.id];
  const guide = lang === "en" && WORKFLOW_GUIDES_EN[workflow.id]
    ? WORKFLOW_GUIDES_EN[workflow.id]
    : zhGuide;
  if (!guide) return null;
  return (
    <div className="workflow-guide">
      <div className="workflow-guide-main">
        <div className="workflow-guide-head">
          <div>
            <span className="eyebrow">WORKFLOW GUIDE</span>
            <h2><WorkflowIcon name={workflow.icon} size={20} /> {t(workflow.title)} · {t("操作步骤")}</h2>
          </div>
          <span>{t("{n} 步", { n: guide.steps.length })}</span>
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
          <h3>{t("准备素材")}</h3>
          <ul>
            {guide.materials.map((item) => (
              <li key={item.name}>
                <div>
                  <strong>{item.name}</strong>
                  <span>{item.hint}</span>
                </div>
                <em className={item.optional ? "optional" : ""}>{item.optional ? t("可选") : t("需要")}</em>
              </li>
            ))}
          </ul>
        </div>
        <div className="workflow-guide-tip">
          <strong>{t("推荐做法")}</strong>
          {guide.tips.map((tip) => <span key={tip}>{tip}</span>)}
        </div>
      </aside>
    </div>
  );
}

export function WatermarkControls({ creative, set, mediaKind, note = "" }) {
  const { t } = useI18n();
  const enabled = creative.watermarkEnabled !== false;
  const text = String(creative.watermarkText || "xin").trim() || "xin";
  const currentEnabled = mediaKind === "image"
    ? creative.watermarkImage !== false
    : creative.watermarkVideo !== false;
  return (
    <div className="section-card watermark-card">
      <div className="section-title-row">
        <div>
          <h2>{t("成片水印")}</h2>
          <span className="section-meta">{t("由 ffmpeg 在生成完成后叠加，不改写提示词")}</span>
        </div>
        <label className="switch-row inline watermark-master" htmlFor="watermark-master-toggle">
          <span><strong>{t(enabled ? "已开启" : "已关闭")}</strong></span>
          <input
            id="watermark-master-toggle"
            type="checkbox"
            checked={enabled}
            onChange={(event) => set({ watermarkEnabled: event.target.checked })}
            aria-label={t("成片水印总开关")}
          />
          <span className="switch-track" />
        </label>
      </div>

      {enabled && (
        <div className="watermark-grid">
          <div className="form-field compact">
            <label htmlFor="watermark-text-input">{t("水印文字")}</label>
            <input
              id="watermark-text-input"
              value={creative.watermarkText}
              maxLength="40"
              placeholder="xin"
              onChange={(event) => set({ watermarkText: event.target.value })}
            />
            <small>{t("默认 `xin`，支持中文；留空时使用 `xin`。")}</small>
          </div>

          <div className="watermark-targets">
            <span>{t("应用范围")}</span>
            <label className={`watermark-target${creative.watermarkImage !== false ? " active" : ""}`} htmlFor="watermark-image-toggle">
              <input
                id="watermark-image-toggle"
                type="checkbox"
                checked={creative.watermarkImage !== false}
                onChange={(event) => set({ watermarkImage: event.target.checked })}
              />
              <span><strong>{t("图片")}</strong><small>{t("图片创作 / 图片超分")}</small></span>
            </label>
            <label className={`watermark-target${creative.watermarkVideo !== false ? " active" : ""}`} htmlFor="watermark-video-toggle">
              <input
                id="watermark-video-toggle"
                type="checkbox"
                checked={creative.watermarkVideo !== false}
                onChange={(event) => set({ watermarkVideo: event.target.checked })}
              />
              <span><strong>{t("视频")}</strong><small>{t("视频生成 / 视频超分")}</small></span>
            </label>
          </div>

          <div className="watermark-preview" role="img" aria-label={t("水印效果预览：{text}，灰色，右下角", { text })}>
            <span>{t("右下角预览")}</span>
            <div className="watermark-preview-stage">
              <em aria-hidden="true">{text}</em>
            </div>
            <small aria-hidden="true">{t("灰色 · 右下角")}{mediaKind === "image" ? ` · ${t("当前图片")}` : ` · ${t("当前视频")}`}</small>
          </div>
        </div>
      )}

      <small className={`workflow-help watermark-help${enabled && !currentEnabled ? " warn" : ""}`}>
        {enabled
          ? currentEnabled
            ? t(mediaKind === "image" ? "当前图片任务会添加「{text}」水印。" : "当前视频任务会添加「{text}」水印。", { text })
            : t(mediaKind === "image" ? "当前图片任务未勾选，不会添加水印。" : "当前视频任务未勾选，不会添加水印。")
          : t("已关闭；输出将保持无水印原片。")}
        {note ? ` ${t(note)}` : ""}
      </small>
    </div>
  );
}

export function durationRisk(frames) {
  const value = Number(frames) || 0;
  if (value <= 209) return { label: "低", level: "safe", hint: "单次生成，显存压力低" };
  if (value <= 362) return { label: "中", level: "medium", hint: "接近单次上限，建议关注显存" };
  if (value <= 481) return { label: "高", level: "high", hint: "进入分窗模式，CFG 需保持 1.0" };
  return { label: "极高", level: "danger", hint: "长视频高风险，建议拆分为故事板多镜" };
}

export function closestAspectForVideo(width, height) {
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

export function swapOutputForVideo(width, height) {
  const aspect = closestAspectForVideo(width, height);
  return { aspect, ...alignedResolution(aspect, "0.57") };
}

export function probeVideoFile(file) {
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

export function probeVideoURL(url) {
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

export function PreflightPanel({
  creative, refs, firstFrame, lastFrame, settings, system, models, refmods = [],
  modelReadiness, invalidModels, resolution, alignedFrames, onOpenSettings, onRamAutoCleanChange,
  previewMeta, loading = false, precheck = null, onApplyFix,
}) {
  const { t } = useI18n();
  const videoMode = creative?.mode !== "image";
  const [memoryLevel, setMemoryLevel] = useState("");
  useEffect(() => {
    if (!videoMode) setMemoryLevel("");
  }, [videoMode]);
  if (loading) {
    return (
      <div className="preflight-card" data-state="checking">
        <div className="preflight-head">
          <div><span className="eyebrow">PRE-FLIGHT</span><h2>{t("运行前检查")}</h2></div>
          <span className="preflight-badge">{t("检测中…")}</span>
        </div>
        <div className="preflight-item checking">
          <span className="preflight-icon">…</span>
          <span className="preflight-text">{t("正在检测 Tela 引擎、显卡与本地模型，请稍候。")}</span>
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
  const memoryError = videoMode && memoryLevel === "error";
  const memoryWarning = videoMode && memoryLevel === "warn";
  const blockingCount = errors.length + (memoryError ? 1 : 0);
  const cautionCount = warnings.length + (memoryWarning ? 1 : 0);
  const state = blockingCount ? "error" : cautionCount ? "warn" : "ok";
  const badge = blockingCount ? t("{n} 项阻塞", { n: blockingCount }) : cautionCount ? t("{n} 项提示", { n: cautionCount }) : t("全部通过");

  return (
    <div className="preflight-card" data-state={state}>
      <div className="preflight-head">
        <div><span className="eyebrow">PRE-FLIGHT</span><h2>{t("运行前检查")}</h2></div>
        <span className="preflight-badge">{badge}</span>
      </div>
      {videoMode ? (
        <PreflightMemory
          mode={creative.mode}
          frames={alignedFrames}
          width={resolution.width}
          height={resolution.height}
          preloadCodecs={creative.preloadCodecs || settings?.preload_codecs || ""}
          qkvChunk={creative.qkvChunk || settings?.qkv_chunk || ""}
          quant={creative.quant || ""}
          onOpenSettings={onOpenSettings}
          onVerdict={setMemoryLevel}
        />
      ) : null}
      {issues.length === 0 ? (
        !videoMode || memoryLevel === "ok" ? (
          <div className="preflight-item ok">
            <span className="preflight-icon">✓</span>
            <span className="preflight-text">
              {videoMode
                ? t("引擎、模型、提示词、素材与提交内存检查通过，可以开始生成。")
                : t("引擎、模型、提示词与素材检查通过，可以开始生成。")}
            </span>
          </div>
        ) : null
      ) : (
        <div className="preflight-list">
          {issues.map((item, index) => (
            <div key={index} className={`preflight-item ${item.level}`} data-preflight-error={item.level === "error" ? "true" : undefined}>
              <span className="preflight-icon" aria-hidden="true">{item.level === "error" ? "×" : "!"}</span>
              <span className="preflight-text">{t(item.text)}</span>
              {item.action ? <button type="button" className="mini-button" onClick={item.action.onClick}>{t(item.action.label)}</button> : null}
            </div>
          ))}
        </div>
      )}
      {estimate ? (
        <div className="preflight-estimate">
          <div><span>{t("预计窗口")}</span><strong>{t("{n} 个 · {s} 秒/窗", { n: estimate.windows, s: estimate.window_seconds })}</strong></div>
          <div><span>{t("预计显存")}</span><strong>{estimate.estimated_vram_gb} GB</strong></div>
          <div>
            <span>{t("预计耗时")}{estimate.estimate_source === "history" ? t("（历史均值）") : ""}</span>
            <strong>{t("{n} 分钟", { n: Math.max(1, Math.round(Number(estimate.estimated_seconds || 0) / 60)) })}</strong>
          </div>
          <div><span>{t("任务类型")}</span><strong>{estimate.storyboard ? t("故事板") : estimate.extend ? t("续写") : t("标准")}</strong></div>
        </div>
      ) : null}
      {previewMeta?.history?.total ? (
        <div className="preflight-history">
          {t("近期同类任务 {total} 个 · 成功 {ok} · 失败 {fail}", { total: previewMeta.history.total, ok: previewMeta.history.completed, fail: previewMeta.history.failed })}
          {previewMeta.history.average_elapsed_s ? t(" · 平均耗时 {n} 分钟", { n: Math.round(previewMeta.history.average_elapsed_s / 60 * 10) / 10 }) : ""}
        </div>
      ) : null}
      {creative?.mode !== "image" ? (
        <label className="switch-row preflight-switch" htmlFor="preflight-ram-auto-clean" title={t("低内存时实时释放可安全清理的主机内存")}>
          <span>
            <strong>{t("低内存实时清理")}</strong>
            <small id="preflight-ram-auto-clean-hint">
              {t("渲染前检查余量（不足时先等待释放），渲染中每 1~2 秒实时守护：余量偏低就自动卸载本地 LLM、清理残留溢出目录、整理工作集并清缓存；以管理员启动时启用内核级深度整理（等价电脑管家一键清理），普通启动自动降级。不结束其它程序（白名单除外），也不删文件。关闭后只等待内存释放。")}
            </small>
          </span>
          <input
            id="preflight-ram-auto-clean"
            type="checkbox"
            checked={settings.ram_auto_clean !== false}
            disabled={!onRamAutoCleanChange}
            aria-describedby="preflight-ram-auto-clean-hint"
            onChange={(event) => onRamAutoCleanChange?.(event.target.checked)}
          />
          <span className="switch-track" />
        </label>
      ) : null}
    </div>
  );
}

