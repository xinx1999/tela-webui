import { alignedResolution } from "../shared/api.js";

import { buildChainedUpscalePayload } from "../shared/appPayload.js";

import { text } from "./dramaModelUtils.js";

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
    watermark_enabled: true,
    watermark_text: "xin",
    watermark_image: true,
    watermark_video: true,
    chained_upscale,
  };
}

export function compact(value, limit) {
  return text(value, limit);
}

function characterLine(character) {
  return [
    character.appearance,
    character.description,
    character.voice ? `声音：${character.voice}` : "",
  ].filter(Boolean).join("；");
}

// 场景设定只描述空间、陈设、材质与光线。人物外观/神态/表演、剧情用途（「适合摊牌」）
// 以及「群像构图」「多人同框」这类词句，既会把人物画进场景参考图，也会污染分镜提示词，
// 所以拼装前按分句剔除，不改动用户保存的原文。
const SCENE_CHARACTER_CUE = /(人物|角色|主角|配角|群像|多人|人群|众人|人影|剪影|身影|同框|肖像|人脸|面孔|背影|肩膀|手指|指尖|眼神|目光|神情|表情|神态|肤色|肤质|皮肤|肌肤|发型|发丝|头发|服装|衣着|服饰|穿搭|妆容|站姿|坐姿|姿态|姿势|表演|对白|台词|擦肩|对视|对峙|摊牌|暧昧|慵懒|妩媚)/;
const SCENE_USAGE_CUE = /^(?:适合|适于|用于|便于|可作|作为|方便|专门)/;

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

function sceneLine(scene) {
  return [sceneSafeText(scene.description), sceneSafeText(scene.style)].filter(Boolean).join("；");
}

export function composeShotPrompt(project, shot) {
  const characters = (shot.character_ids || [])
    .map((id) => project.characters.find((item) => item.id === id))
    .filter(Boolean);
  const scene = project.scenes.find((item) => item.id === shot.scene_id);
  const prefix = [
    project.style ? `统一风格：${compact(project.style, 600)}` : "",
    project.state_carry ? `剧情状态承接：${compact(project.state_carry, 400)}` : "",
    ...characters.map((item) => (
      `角色「${item.name}」：${compact(characterLine(item) || "保持参考图中的同一人物身份与外观", 520)}`
    )),
    scene
      ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}`
      : "",
  ].filter(Boolean).join("\n").slice(0, 1900);
  const shotBudget = Math.max(700, 3900 - prefix.length - 8);
  return `${prefix ? `${prefix}\n` : ""}本镜：${compact(shot.prompt, shotBudget)}`.slice(0, 3900);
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
    ...characters.map((item) => (
      `角色「${item.name}」：${compact(characterLine(item) || "保持参考图中的同一人物身份与外观", 520)}`
    )),
    scene ? `场景「${scene.name}」：${compact(sceneLine(scene) || "保持参考图中的同一空间与光线", 520)}` : "",
    compact(extension.prompt, 2600),
  ].filter(Boolean).join("\n");
}
