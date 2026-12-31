import { alignedResolution } from "../shared/api.js";

import { buildChainedUpscalePayload } from "../shared/appPayload.js";

import { text } from "./dramaModelUtils.js";

import { resolveCharacterLook } from "./dramaLooks.js";

// Scene-safe text and shot/extension prompt composition

export function videoBasePayload(project) {
  const model = project.model || {};
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const chained_upscale = buildChainedUpscalePayload(project?.chained_upscale);
  if (chained_upscale.enabled && !String(chained_upscale.upscaler || "").trim()) {
    throw new Error("已开启两阶段超分，请先在「项目设定」中选择第二阶段超分模型。");
  }
  return {
    mode: "t2va",
    origin: "drama",
    drama_project_id: project?.id || "",
    precision: project.precision || "int8",
    prompt: "",
    negative_prompt: "",
    checkpoint: model.checkpoint || "",
    preset: model.preset || "",
    text_encoder: model.text_encoder || "",
    image_vae: "",
    width,
    height,
    frames: 124,
    sampler: model.sampler || "lcm",
    steps: Math.round(Number(model.steps) || 6),
    cfg: Number(model.cfg) || 1,
    seed: -1,
    spark: model.spark !== false,
    audio: project.audio || "generate",
    dual_pass_preview: Boolean(project.preview_refine),
    refs: [],
    first_frame: "",
    last_frame: "",
    loras: Array.isArray(model.loras) ? model.loras : [],
    knots: model.knots || "",
    shift: model.shift || "",
    quant: String(model.quant || "").split(/\s+/).filter(Boolean),
    storyboard: [],
    extend_clip: "",
    extend_frames: "",
    extend_at: null,
    extend_no_audio: false,
    extend_soft: false,
    chained_upscale,
  };
}

export function compact(value, limit) {
  return text(value, limit);
}

const DEFAULT_FLEX_FIELDS = "表情、手势、姿态、发丝散落程度";

function characterLine(character) {
  const flex = String(character.flex_fields || "").trim() || DEFAULT_FLEX_FIELDS;
  return [
    character.appearance,
    character.hairstyle ? `发型与妆容：${character.hairstyle}` : "",
    character.description,
    character.wardrobe ? `当前造型：${character.wardrobe}` : "",
    character.lock_fields ? `禁改项（必须保持一致）：${character.lock_fields}` : "",
    flex ? `可变项（允许随剧情变化）：${flex}` : "",
    character.voice ? `声音：${character.voice}` : "",
  ].filter(Boolean).join("；");
}

// 场景设定只描述空间、陈设、材质与光线。人物外观/神态/表演、剧情用途（「适合摊牌」）
// 以及「群像构图」「多人同框」这类词句，既会把人物画进场景参考图，也会污染分镜提示词，
// 所以拼装前按分句剔除，不改动用户保存的原文。
const SCENE_CHARACTER_CUE = /(人物|角色|主角|配角|群像|多人|人群|众人|人影|剪影|身影|同框|肖像|人脸|面孔|背影|肩膀|手指|指尖|眼神|目光|神情|表情|神态|肤色|肤质|皮肤|肌肤|发型|发丝|头发|服装|衣着|服饰|穿搭|妆容|站姿|坐姿|姿态|姿势|表演|对白|台词|擦肩|对视|对峙|摊牌|暧昧|慵懒|妩媚|男人|女人|男子|女子|男孩|女孩|男生|女生|少年|少女|老人|老者|孩子|儿童|路人|行人|游客|观众|顾客|客人|侍者|服务生|宾客|保镖|侍卫|士兵|模特|演员|舞者|歌手|互动|交谈|说笑|拥抱|牵手|端着|靠着|坐在|站在|躺在|趴在|走过|俯身|抬手)/;
const SCENE_USAGE_CUE = /^(?:适合|适于|用于|便于|可作|作为|方便|专门|他|她)/;

export function sceneSafeText(value, limit = 1400) {
  const kept = [];
  for (const raw of String(value || "").split(/[；;。\n]+/)) {
    for (const piece of raw.split(/[，,]/)) {
      const clause = piece.trim();
      if (!clause || SCENE_USAGE_CUE.test(clause) || SCENE_CHARACTER_CUE.test(clause)) continue;
      if (!kept.includes(clause)) kept.push(clause);
    }
  }
  return kept.join("，").slice(0, limit);
}

// 角色定妆图只保留画风与材质质感，剔除画幅、景别、布光、氛围、剧情用途与背景词，
// 避免项目统一风格里的镜头/氛围描述污染纯色定妆参考。
const CHARACTER_STYLE_NOISE_CUE = /(画幅|竖屏|横屏|\d+\s*[:：]\s*\d+|分辨率|像素|宽高比|广角|全景|远景|中景|近景|特写|景别|机位|视角|构图|镜头|景深|柔焦|虚化|对焦|焦段|俯拍|仰拍|运镜|跟拍|推拉|灯光|光线|光照|布光|侧光|逆光|顺光|轮廓光|阴影|投影|曝光|色调|色温|冷暖|暖黄|冷蓝|氛围|时段|清晨|黄昏|夜色|雨夜|午后|晴天|阴天|背景|场景|环境|空间|家具|建筑|风景|街道|道具|地面|窗|桌|神态|表情|眼神|目光|姿态|动作|表演|对白|台词|语气|节奏|距离|停顿|暧昧|慵懒|妩媚|群像|多人|人群|同框|擦肩|对视|对峙|摊牌|文字|水印|字幕|标志|logo)/i;

export function characterSafeText(value, limit = 1000) {
  const kept = [];
  for (const raw of String(value || "").split(/[；;。\n]+/)) {
    for (const piece of raw.split(/[，,]/)) {
      const clause = piece.trim();
      if (!clause || SCENE_USAGE_CUE.test(clause) || CHARACTER_STYLE_NOISE_CUE.test(clause)) continue;
      if (!kept.includes(clause)) kept.push(clause);
    }
  }
  return kept.join("，").slice(0, limit);
}

// P2 参考图校色基准：角色三视图与场景空镜必须共用同一套中性布光与色温，
// 否则不同角色/场景参考图之间会互相带偏色，后续分镜与关键帧极易出现光线/色温跳变。
// 注意：这里不出现肤色、服装等人物向词，避免把人物带进场景空镜。
export const DRAMA_REF_NEUTRAL_LIGHTING =
  "统一中性校色基准：均匀柔和的中性棚拍光，5500K 中性白光，柔和低对比、无明显硬阴影；不采用侧光、逆光、顶光、彩色氛围光或冷暖色偏，材质与色彩真实还原，所有角色与场景参考图保持一致的色温与曝光。";
export const DRAMA_CHARACTER_BEAUTY =
  "高审美选角与电影级定妆摄影：颜值出众、五官精致立体且左右对称、脸型流畅、眼神清澈有神、皮肤干净通透有自然光泽、妆容自然精致、发型蓬松有层次、身材比例修长协调、体态挺拔、服装剪裁合体质感高级；画面清晰锐利、细节丰富。";
export const DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE =
  "冷暖色偏，偏黄，偏蓝，暖黄光，冷蓝光，彩色氛围光，霓虹光，强侧光，强逆光，硬阴影，高对比光比，过曝，欠曝";
const REF_NEUTRAL_LIGHT_CUE = /(灯光|光线|光照|布光|侧光|逆光|顺光|顶光|轮廓光|底光|硬光|柔光|光斑|光比|阴影|投影|曝光|色调|色温|冷暖|暖色|暖黄|冷蓝|冷色|金黄|橘红|霓虹|彩色|氛围|时段|清晨|黄昏|傍晚|夜色|雨夜|午后|晴天|阴天|月光|烛光|阳光|日光|昏黄|暗调|高对比)/i;

/** 按分句剔除戏剧光效与时段氛围词，只留身份、造型、空间与陈设信息。 */
export function stripLightClause(value, limit = 1000) {
  const kept = [];
  for (const raw of String(value || "").split(/[；;。\n]+/)) {
    for (const piece of raw.split(/[，,]/)) {
      const clause = piece.trim();
      if (!clause || REF_NEUTRAL_LIGHT_CUE.test(clause)) continue;
      if (!kept.includes(clause)) kept.push(clause);
    }
  }
  return kept.join("，").slice(0, limit);
}

export function sceneRefText(value, limit = 1400) {
  return stripLightClause(sceneSafeText(value), limit);
}

function sceneLine(scene) {
  return [sceneSafeText(scene.description), sceneSafeText(scene.style)].filter(Boolean).join("；");
}

const DIALOGUE_LINE_RE = /^\s*(?:台词|对白|旁白)\s*[:：]\s*(.+)$/;
const CJK_TEXT_RE = /[\u3400-\u9fff]/;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseDialogueSegments(content, names) {
  const text = String(content || "").trim();
  if (!text) return [];
  const known = [...new Set((names || []).map((name) => String(name || "").trim()).filter(Boolean))]
    .sort((a, b) => b.length - a.length);
  if (known.length) {
    const pattern = new RegExp(`(^|[。！？!?]\\s*)(${known.map(escapeRegExp).join("|")})\\s*[:：]`, "g");
    const matches = [...text.matchAll(pattern)];
    if (matches.length) {
      return matches.map((match, index) => {
        const start = match.index + match[0].length;
        const end = index + 1 < matches.length
          ? matches[index + 1].index + matches[index + 1][1].length
          : text.length;
        return { speaker: match[2], text: text.slice(start, end).trim() };
      }).filter((item) => item.text);
    }
  }
  const generic = text.match(/^\s*([^：:\n]{1,12}?)\s*[:：]\s*([\s\S]+)$/);
  if (generic) {
    return [{ speaker: generic[1].trim(), text: generic[2].trim() }];
  }
  return [];
}

/**
 * Convert plain ``台词：角色：内容`` lines into the H3 dialogue markup
 * (``角色（S1）说：<d>[Chinese]内容</d>``). Prompts that already carry <d>
 * tags are left untouched so manual markup is never doubled.
 */
export function normalizeDramaDialogue(prompt, characters = []) {
  const source = String(prompt || "");
  if (!source.trim()) return source;
  const names = (Array.isArray(characters) ? characters : []).map((item) => (
    typeof item === "string" ? item : item?.name
  ));
  const speakerIds = new Map();
  const speakerId = (speaker) => {
    const key = speaker || "__speaker__";
    if (!speakerIds.has(key)) speakerIds.set(key, `S${speakerIds.size + 1}`);
    return speakerIds.get(key);
  };
  return source.split(/\r?\n/).map((line) => {
    const match = line.match(DIALOGUE_LINE_RE);
    if (!match || /<d>/i.test(line)) return line;
    const segments = parseDialogueSegments(match[1], names);
    if (!segments.length) {
      const content = match[1].trim();
      if (!content) return line;
      const lang = CJK_TEXT_RE.test(content) ? "Chinese" : "English";
      return `(${speakerId("")}) 说：<d>[${lang}]${content}</d>`;
    }
    return segments.map(({ speaker, text }) => {
      const lang = CJK_TEXT_RE.test(text) ? "Chinese" : "English";
      return `${speaker} (${speakerId(speaker)}) 说：<d>[${lang}]${text}</d>`;
    }).join("\n");
  }).join("\n");
}

export function composeShotPrompt(project, shot) {
  const characters = (shot.character_ids || [])
    .map((id) => project.characters.find((item) => item.id === id))
    .filter(Boolean);
  const scene = project.scenes.find((item) => item.id === shot.scene_id);
  const prefix = [
    project.style ? `统一风格：${compact(project.style, 600)}` : "",
    project.state_carry ? `剧情状态承接：${compact(project.state_carry, 400)}` : "",
    ...characters.map((item) => {
      // 镜头可按角色绑定造型：绑定了就用该造型的发型与服装；否则沿用默认造型，
      // 并兼容历史的本镜换装文本覆盖（shot.wardrobe）。
      const boundLookId = String((shot?.looks || {})[item.id] || "").trim();
      const look = resolveCharacterLook(item, boundLookId);
      const legacyWardrobe = String(shot?.wardrobe || "").trim();
      const wardrobe = boundLookId ? look.wardrobe : (legacyWardrobe || look.wardrobe);
      return `角色「${item.name}」：${compact(characterLine({ ...item, wardrobe, hairstyle: look.hairstyle }) || "保持参考图中的同一人物身份与外观", 900)}`;
    }),
    scene
      ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}`
      : "",
  ].filter(Boolean).join("\n").slice(0, 2400);
  // 预留对白标记（角色 (S1) 说：<d>[Chinese]…</d>）的长度，避免末尾 </d> 被截断。
  const shotBudget = Math.max(700, 3900 - prefix.length - 120);
  const shotBody = normalizeDramaDialogue(compact(shot.prompt, shotBudget), project.characters);
  return `${prefix ? `${prefix}\n` : ""}本镜：${shotBody}`.slice(0, 3900);
}

export function composeExtensionPrompt(project, extension) {
  const characters = (project.characters || []).filter((item) => (
    (extension.character_ids || []).includes(item.id)
  ));
  const scene = (project.scenes || []).find((item) => item.id === extension.scene_id);
  return [
    project.style ? `统一风格：${compact(project.style, 1200)}` : "",
    project.state_carry ? `剧情状态承接：${compact(project.state_carry, 600)}` : "",
    "从上一段视频的结尾继续，保持人物、服装、场景、光线和动作方向连续，不重新交代已经发生的剧情。",
    ...characters.map((item) => {
      const boundLookId = String((extension?.looks || {})[item.id] || "").trim();
      const look = resolveCharacterLook(item, boundLookId);
      return (
        `角色「${item.name}」：${compact(characterLine({ ...item, wardrobe: look.wardrobe, hairstyle: look.hairstyle }) || "保持参考图中的同一人物身份与外观", 900)}`
      );
    }),
    scene ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}` : "",
    normalizeDramaDialogue(compact(extension.prompt, 2600), project.characters),
  ].filter(Boolean).join("\n");
}
