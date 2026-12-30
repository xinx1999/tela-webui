import {
  alignFramesUp,
  H3_FPS,
  H3_MAX_SINGLE_PASS_FRAMES,
  recommendedLongVideoBeats,
} from "../shared/api.js";

import { BASE_TOKEN, containsFullReferencePrompt, joinPromptParts } from "./storyboardPrompts.js";
import {
  WORKFLOW_PROMPT_TEMPLATES,
  CONTINUATION_BEATS,
  CONTINUATION_BEATS_EN,
  H3_PROMPT_SOFT_LIMIT,
  COMPACT_BEAT_PROMPTS,
  COMPACT_BEAT_CONTEXT,
  COMPACT_BEAT_SOUNDSCAPE,
} from "./storyboardData.js";

let shotUid = 0;

export function nextShotId() {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid || `shot-${++shotUid}`;
}

/** 旧分镜数据可能没有 id；读取时补齐，避免列表用 index 作 key 导致焦点/输入法串位。 */
export function ensureShotIds(shots) {
  if (!Array.isArray(shots)) return [];
  let changed = false;
  const next = shots.map((shot) => {
    if (shot && typeof shot === "object" && shot.id) return shot;
    changed = true;
    return { ...(shot && typeof shot === "object" ? shot : {}), id: nextShotId() };
  });
  return changed ? next : shots;
}

import { neutralizeTemplatePlaceholders } from "../shared/templatePlaceholders.js";
export { neutralizeTemplatePlaceholders };


export function templatesForWorkflow(workflowId) {
  return WORKFLOW_PROMPT_TEMPLATES.filter((template) => template.workflow === workflowId);
}

export function templatePresetSummary(templateId, { includeFrames = true, language = "zh" } = {}) {
  const preset = templateByID(templateId).recommended || {};
  const en = language === "en";
  const parts = [];
  if (includeFrames && preset.frames) {
    const seconds = Number(preset.frames) / H3_FPS;
    parts.push(`${seconds.toFixed(1).replace(/\.0$/, "")} ${en ? "sec" : "秒"}`);
  }
  if (preset.aspect) parts.push(preset.aspect);
  if (preset.megapixels) parts.push(`${preset.megapixels} MP`);
  if (preset.audio === "forced") parts.push(en ? "reuse reference audio" : "沿用参考音频");
  if (preset.audio === "generate") parts.push(en ? "auto audio" : "自动音频");
  if (preset.audio === "none") parts.push(en ? "no audio" : "无音频");
  if (preset.cfg !== undefined) parts.push(`CFG ${preset.cfg}`);
  return parts.join(" · ");
}

export function templateParameterPatch(templateId, { includeFrames = true } = {}) {
  const preset = templateByID(templateId).recommended || {};
  return {
    ...(includeFrames && preset.frames ? { frames: String(preset.frames) } : {}),
    ...(preset.aspect ? { aspect: preset.aspect, customRes: false } : {}),
    ...(preset.megapixels ? { megapixels: String(preset.megapixels) } : {}),
    ...(preset.audio ? { audio: preset.audio } : {}),
    ...(preset.cfg !== undefined ? { cfg: String(preset.cfg) } : {}),
    windowFrames: "",
    windowOverlap: "",
  };
}

function normalizeBasePrompt(basePrompt = "", language = "zh") {
  let text = String(basePrompt || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  for (const template of WORKFLOW_PROMPT_TEMPLATES) {
    const globalStyle = language === "en"
      ? (template.global || template.globalZh)
      : (template.globalZh || template.global);
    if (!globalStyle) continue;
    const style = globalStyle.replace(/\s+/g, " ").trim();
    if (text === style) return "";
    if (text.startsWith(`${style} `)) {
      text = text.slice(style.length).trim();
      break;
    }
  }
  return text;
}

function templateBeatAt(template, index, language = "zh") {
  const preferred = language === "en" ? template.beatsEn : (template.beatsZh || template.beats);
  const fallback = language === "en" ? CONTINUATION_BEATS_EN : CONTINUATION_BEATS;
  const beats = Array.isArray(preferred) && preferred.length ? preferred : fallback;
  if (index < beats.length) return beats[index];
  return fallback[(index - beats.length) % fallback.length];
}

export function storyboardSeconds(shots) {
  return storyboardFrameCount(shots) / H3_FPS;
}

export function storyboardFrameCount(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((total, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return total + Math.round(frames);
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return total + alignFramesUp(Math.round(seconds * H3_FPS));
  }, 0);
}

export function storyboardMaxShotFrames(shots) {
  return (Array.isArray(shots) ? shots : []).reduce((largest, shot) => {
    const frames = Number(shot?.frames);
    if (Number.isFinite(frames) && frames > 0) return Math.max(largest, Math.round(frames));
    const seconds = Math.max(0, Number(shot?.seconds) || 0);
    return Math.max(largest, alignFramesUp(Math.round(seconds * H3_FPS)));
  }, 0);
}

export function templateByID(id) {
  const normalized = id === "character-silent" ? "character" : id;
  return WORKFLOW_PROMPT_TEMPLATES.find((item) => item.id === normalized) || WORKFLOW_PROMPT_TEMPLATES[0];
}

export function buildStoryboardFromTemplate({
  templateId = "storyboard",
  totalSeconds = 30,
  basePrompt = "",
  shotCount = 0,
  language = "zh",
  preserveBase = false,
} = {}) {
  const template = templateByID(templateId);
  const style = String(
    language === "en"
      ? (template.global || template.globalZh || "")
      : (template.globalZh || template.global || "")
  ).trim();
  const requestedShots = Number(shotCount) || Number(template.shotCount) || 0;
  const count = Math.max(
    1,
    Math.min(12, requestedShots || Math.max(2, Math.ceil(Number(totalSeconds || 30) / 8)))
  );
  const seconds = Math.max(1, Number(totalSeconds || 30) / count);
  const base = preserveBase
    ? normalizeBasePrompt(basePrompt, language).replace(/\s*\|\|\s*/g, "；")
    : "";
  const shots = Array.from({ length: count }, (_, index) => {
    const beat = templateBeatAt(template, index, language);
    return {
      id: nextShotId(),
      prompt: neutralizeTemplatePlaceholders(joinPromptParts([style, base, beat]), language),
      seconds: Number(seconds.toFixed(2)),
      chain: index > 0,
    };
  });
  return {
    prompt: neutralizeTemplatePlaceholders(style, language),
    shots,
    template,
  };
}

export function splitStoryboardFromPrompt(prompt, totalSeconds, language = "zh") {
  const beats = String(prompt || "")
    .split("||")
    .map((part) => part.trim())
    .filter(Boolean);
  const total = Math.max(1, Number(totalSeconds) || 30);
  const count = Math.max(1, Math.min(12, Math.ceil(total / 8)));
  const seconds = Number((total / count).toFixed(2));
  const context = String(beats[0] || "").replace(/\s+/g, " ").slice(0, 180);
  return Array.from({ length: count }, (_, index) => {
    let shotPrompt = beats[index];
    if (!shotPrompt) {
      if (language === "en") {
        const reference = context ? `Reference from the previous shot: ${context}.` : "";
        shotPrompt = `Shot ${index + 1}: continue the subject, wardrobe, scene and lighting from the previous shot. ${reference} Add a new action beat, framing, camera movement and synchronized ambience for this shot.`;
      } else {
        const reference = context ? `参考前一段：${context}。` : "";
        shotPrompt = `镜头 ${index + 1}：承接上一镜的主体、服装、场景与光线。${reference}补写本镜新的动作阶段、景别、镜头运动与同步环境声。`;
      }
    }
    return {
      id: nextShotId(),
      prompt: neutralizeTemplatePlaceholders(shotPrompt, language),
      seconds,
      chain: index > 0,
    };
  });
}

function cleanCharacterReferenceBody(text) {
  let value = String(text || "").trim();
  const generatedProse = [
    /实拍镜头，匹配\s*<Video\s*1>\s*的镜头视角、构图与摄影机运动。/gi,
    /Live-action shot matching the lens perspective, framing and camera movement of\s*<Video\s*1>\./gi,
    /主体完成一个清晰的主要动作，镜头方向清晰，环境声自然。/g,
    /The subject performs [^.]*clear camera direction and environment sound\./gi,
    /描述起始姿态、因果动作链、镜头运动、环境、光线方向与最终画面。/g,
    /Describe the starting pose, causal action chain, camera movement, environment, light direction and final frame\./gi,
    /除非明确要求，不要复制(?:参考图|角色参考素材)的背景。/g,
    /Do not copy the (?:reference photo's|character-reference) background unless explicitly requested\./gi,
    /保持表演连贯(?:，并始终保持[^。]*)?。/g,
    /Keep one coherent performance(?: and keep the identity from [^.]*)?\./gi,
    /<Subject\s*1>\s*完成与\s*<Video\s*1>\s*表演者一致的[^。]*。/gi,
    /<Subject\s*1>\s*完成原表演者相同的[^。]*。/gi,
    /<Subject\s*1>\s*performs the exact head turns[^.]*\./gi,
    /人物身份、面部与服装始终以[^。]*。/g,
    /Identity, face and clothing remain consistent with[^.]*\./gi,
    /背景表面、(?:场景布局、)?阴影与景深(?:保持)?与\s*<Video\s*1>\s*一致。/g,
    /(?:Scene layout, )?background surfaces, shadows and depth remain consistent with\s*<Video\s*1>\./gi,
    /嘴唇与\s*<Audio\s*1>\s*保持同步[^。]*。/g,
    /Lips stay synchronized with\s*<Audio\s*1>[^.]*\./gi,
    /沿用原声时不要添加\s*\(S1\)\s*或\s*<d>\s*标签。/g,
    /Do not add \(S1\) or <d> tags when reusing the original audio\./gi,
    /沿用原声时不要写说话人或对白标记。/g,
    /Do not use speaker or dialogue markup when reusing the original audio\./gi,
    /保持参考视频的场景布局与镜头运动。/g,
    /口型、呼吸与细微面部反应贴合新台词。/g,
    /对话控制在本镜时长内，保留自然停顿、呼吸与手势。/g,
    /<Subject\s*1>（S1）以[^。]*?说：<d>[\s\S]*?<\/d>。/g,
    /<Subject\s*2>（S2）先做出反应[^。]*?<\/d>。/g,
    /<Subject\s*1>\s*\(S1\),\s*speaking in[^.]*?says:\s*<d>[\s\S]*?<\/d>\./gi,
    /Match lip movement, breathing and small facial reactions to the new line\./gi,
    /Preserve the (?:guide video's|scene layout and camera movement of <Video 1>)[^.]*\./gi,
  ];
  for (const pattern of generatedProse) value = value.replace(pattern, " ");
  value = value.replace(/^\[Shot\s+\d+\]\s*/i, "").replace(/\s+/g, " ").trim();
  const sentences = value
    .split(/(?<=[。！？.!?])\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
  return sentences.filter((part, index) => sentences.indexOf(part) === index).join(" ");
}

function extractReferenceBody(text, template = null) {
  const match = String(text || "").match(
    /detailed_description\s*:\s*([\s\S]*?)(?=\n\s*(?:overall_soundscape|non_diegetic_music)\s*:|$)/i
  );
  let body = String(match ? match[1] : text).trim();
  const shotIndex = body.search(/\[Shot\s+\d+\]/i);
  if (shotIndex >= 0) body = body.slice(shotIndex);
  body = body.replace(/^\[Shot\s+\d+\]\s*/i, "").trim();
  return template?.workflow === "character" ? cleanCharacterReferenceBody(body) : body;
}

function extractBasePrompt(template, prompt, options = {}) {
  const text = String(prompt || "").trim();
  if (!text) return "";
  if (containsFullReferencePrompt(text)) return extractReferenceBody(text, template);
  const language = options.language === "en" ? "en" : "zh";
  const alternateLanguage = language === "en" ? "zh" : "en";
  const candidates = WORKFLOW_PROMPT_TEMPLATES.filter((candidate) => (
    candidate.workflow === template.workflow
    && (typeof candidate.build === "function" || typeof candidate.buildZh === "function")
  ));
  for (const candidate of candidates) {
    for (const candidateLanguage of [language, alternateLanguage]) {
      const builder = candidateLanguage === "en"
        ? candidate.build
        : (candidate.buildZh || candidate.build);
      if (typeof builder !== "function") continue;
      const built = neutralizeTemplatePlaceholders(
        builder({ ...options, base: BASE_TOKEN, beat: "" }),
        candidateLanguage
      );
      const marker = built.indexOf(BASE_TOKEN);
      if (marker < 0) continue;
      const prefix = built.slice(0, marker);
      const suffix = built.slice(marker + BASE_TOKEN.length);
      if ((prefix || suffix) && text.startsWith(prefix) && text.endsWith(suffix)) {
        return text.slice(prefix.length, text.length - suffix.length).trim();
      }
    }
  }
  return text;
}


function truncatePromptText(text, maxLength) {
  const value = String(text || "").trim();
  if (maxLength <= 0) return "";
  if (value.length <= maxLength) return value;
  if (maxLength < 8) return "";
  const sliced = value.slice(0, maxLength - 1);
  const lastSpace = sliced.lastIndexOf(" ");
  const cut = /[\u3400-\u9fff]/.test(sliced) ? sliced : (lastSpace > maxLength * 0.5 ? sliced.slice(0, lastSpace) : sliced);
  return `${cut.replace(/[\s,;:，；：、.。!?！？]+$/u, "")}…`;
}

function takePromptChunk(text, cursor, budget) {
  if (cursor >= text.length || budget < 8) return { chunk: "", next: cursor };
  const remaining = text.slice(cursor).replace(/^[\s,;:，；：、。]+/u, "");
  if (!remaining) return { chunk: "", next: text.length };
  if (remaining.length <= budget) return { chunk: remaining, next: text.length };
  let raw = remaining.slice(0, Math.max(1, budget - 1));
  const breakIndex = Math.max(
    raw.lastIndexOf(" "),
    raw.lastIndexOf("，"),
    raw.lastIndexOf("、"),
    raw.lastIndexOf("；")
  );
  if (breakIndex > raw.length * 0.5) raw = raw.slice(0, breakIndex);
  const chunk = raw.replace(/[\s,;:，；：、.。!?！？]+$/u, "");
  if (!chunk) return { chunk: "", next: cursor };
  const consumed = text.indexOf(raw, cursor);
  return {
    chunk: `${chunk}…`,
    next: consumed >= 0 ? consumed + raw.length : cursor + raw.length,
  };
}

function compactBeatText(templateId, index, language = "en") {
  const key = COMPACT_BEAT_PROMPTS[templateId] ? templateId : "text";
  const list = COMPACT_BEAT_PROMPTS[key][language] || COMPACT_BEAT_PROMPTS[key].en;
  return list[index % list.length];
}

function compactSegmentPrompt({
  template,
  base = "",
  language = "en",
  beatCount,
}) {
  const templateKey = COMPACT_BEAT_PROMPTS[template.id] ? template.id : "text";
  const header = "integrated_multimodal_description: [Shot 1] ";
  const soundscape = neutralizeTemplatePlaceholders(
    COMPACT_BEAT_SOUNDSCAPE[templateKey][language] || COMPACT_BEAT_SOUNDSCAPE[templateKey].en,
    language
  );
  const footer = `\noverall_soundscape: ${soundscape}\nnon_diegetic_music: N/A`;
  const fixedLength = header.length + footer.length;
  const separator = " || ";
  const available = Math.max(0, H3_PROMPT_SOFT_LIMIT - fixedLength * beatCount - separator.length * (beatCount - 1));
  const perBeatBudget = Math.floor(available / beatCount);
  const contextDefault = neutralizeTemplatePlaceholders(
    COMPACT_BEAT_CONTEXT[templateKey][language] || COMPACT_BEAT_CONTEXT[templateKey].en,
    language
  );
  const cleanBase = neutralizeTemplatePlaceholders(
    String(base || "").replace(/\s*\|\|\s*/g, language === "zh" ? "；" : "; ").replace(/\s+/g, " ").trim(),
    language
  );
  const beatTexts = Array.from({ length: beatCount }, (_, index) => (
    neutralizeTemplatePlaceholders(compactBeatText(template.id, index, language), language)
  ));
  const longestBeat = Math.max(...beatTexts.map((text) => text.length));
  const repeatBase = Boolean(
    cleanBase
    && cleanBase.length + 1 + longestBeat <= perBeatBudget
  );
  let baseCursor = 0;
  const beats = Array.from({ length: beatCount }, (_, index) => {
    let beatText = beatTexts[index];
    if (beatText.length > perBeatBudget) {
      beatText = truncatePromptText(beatText, perBeatBudget);
    }
    const bodyBudget = Math.max(0, perBeatBudget - beatText.length - 1);
    let context = "";
    if (repeatBase) {
      context = cleanBase;
    } else if (cleanBase) {
      if (baseCursor < cleanBase.length && bodyBudget >= 8) {
        const taken = takePromptChunk(cleanBase, baseCursor, bodyBudget);
        context = taken.chunk;
        baseCursor = taken.next;
      }
    } else if (contextDefault.length <= bodyBudget) {
      context = contextDefault;
    }
    const lead = joinPromptParts([context, beatText]);
    return `${header}${lead}${footer}`;
  });
  return beats.join(separator);
}

export function promptFromTemplate(templateId, basePrompt = "", options = {}) {
  const template = templateByID(templateId);
  const language = options.language === "en" ? "en" : "zh";
  const builder = language === "en"
    ? template.build
    : (template.buildZh || template.build);
  const base = options.preserveBase === true
    ? extractBasePrompt(template, basePrompt, options)
    : "";
  const frames = Number(options.frames)
    || Math.round((Number(options.seconds) || 0) * H3_FPS);
  const beatCount = template.split !== true || frames <= H3_MAX_SINGLE_PASS_FRAMES
    ? 1
    : recommendedLongVideoBeats(frames);

  if (beatCount <= 1) {
    return neutralizeTemplatePlaceholders(
      builder({ ...options, base, frames, beat: "" }),
      language
    );
  }
  return compactSegmentPrompt({
    template,
    base,
    language,
    beatCount,
  });
}
