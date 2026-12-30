import { alignFramesUp, alignedResolution, basename } from "../shared/api.js";

import { resolveQuickPreset } from "../shared/modelPresets.js";

import { dramaModelText, isDramaImageModel, pickDramaImageModel } from "./dramaModelUtils.js";

import { compact, composeShotPrompt, sceneSafeText, videoBasePayload } from "./dramaPromptUtils.js";

import { dramaShotSeconds } from "./dramaShotUtils.js";

// Asset, storyboard, single-shot and job payload builders

export function dramaAssetReadiness(project) {
  const characters = project.characters || [];
  const scenes = project.scenes || [];
  const shots = project.shots || [];
  return {
    characters: characters.length,
    charactersReady: characters.filter((item) => item.ref_path).length,
    scenes: scenes.length,
    scenesReady: scenes.filter((item) => item.ref_path).length,
    referencedCharacters: shots
      .flatMap((shot) => shot.character_ids || [])
      .filter((id, index, list) => list.indexOf(id) === index),
    referencedScenes: shots
      .map((shot) => shot.scene_id)
      .filter(Boolean)
      .filter((id, index, list) => list.indexOf(id) === index),
  };
}

export function buildAssetImagePayload(project, asset, kind, models) {
  const preset = resolveQuickPreset("image", 6, models, project.precision || "int8");
  const presetBase = preset.base && isDramaImageModel(preset.base) && !/ideogram/i.test(dramaModelText(preset.base))
    ? preset.base
    : null;
  const fallback = pickDramaImageModel(models);
  const checkpoint = presetBase?.path || fallback?.path || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，请先在模型路径中配置。");
  }
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const characterPrompt = [
    project.style ? `统一风格：${compact(project.style, 1000)}` : "",
    `电影短剧角色定妆参考图，角色名「${asset.name}」。`,
    asset.appearance ? `外观：${compact(asset.appearance, 1200)}` : "",
    asset.description ? `人物设定：${compact(asset.description, 1200)}` : "",
    asset.style ? `造型风格：${compact(asset.style, 600)}` : "",
    "单人清晰可见，正面或四分之三视角，自然站姿，面部、发型、年龄和服装细节明确。",
    "纯色无背景：背景为均匀的纯白或浅灰色，不出现任何场景、家具、建筑、风景、道具、地面投影或其他人物。",
    "不出现文字与水印。",
  ];
  // 场景图必须是空镜：项目统一风格里常带「肤质/神态/暧昧」等人物向词句，场景描述里
  // 也可能写着人物用途或群像构图，直接拼进场景提示词就会把角色画进空场景。
  const sceneStyle = sceneSafeText(
    [project.style, asset.style].filter(Boolean).join("；"),
    1000
  );
  const scenePrompt = [
    sceneStyle ? `统一美术风格：${sceneStyle}` : "",
    `电影场景设定图，空镜，场景「${asset.name}」。`,
    asset.description ? `空间与陈设：${sceneSafeText(asset.description, 1400)}` : "",
    "纯环境空镜：空无一人，画面只表现建筑空间、家具陈设、材质与道具。",
    "广角全景，空间布局、光线方向、时间与天气氛围明确，不出现文字与水印。",
  ];
  const characterNegative = "杂乱背景，场景，环境，家具，建筑，风景，道具，其他人物，地面投影，低清晰度，畸形，多余肢体，错误手指，文字，字幕，标志，水印，模糊";
  const sceneNegative = "人物，人像，人影，人群，群像，肖像，面孔，身体，肢体，手，角色，低清晰度，文字，字幕，标志，水印，模糊";
  // 作品库直接显示「剧名 · 角色名/场景名」，与分镜任务的命名方式保持一致。
  const dramaLabel = `${dramaJobLabel(project).series} · ${String(asset.name || "").trim() || (kind === "scene" ? "场景" : "角色")}`;
  return {
    mode: "image",
    origin: "drama",
    drama_project_id: project?.id || "",
    drama_label: dramaLabel,
    precision: preset.precision,
    prompt: (kind === "character" ? characterPrompt : scenePrompt).filter(Boolean).join("\n"),
    negative_prompt: kind === "character" ? characterNegative : sceneNegative,
    checkpoint,
    preset: "",
    text_encoder: preset.textEncoder?.path || "",
    image_vae: "",
    width,
    height,
    frames: 1,
    sampler: preset.recipe?.sampler || "euler",
    steps: Math.round(Number(preset.steps) || 6),
    cfg: Number(preset.recipe?.cfg) || 1,
    seed: -1,
    spark: true,
    audio: "none",
    refs: asset.ref_path ? [{
      path: asset.ref_path,
      name: basename(asset.ref_path),
      kind: "image",
    }] : [],
    loras: [],
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
    watermark_enabled: false,
  };
}

export function buildStoryboardPayload(project) {
  const shots = Array.isArray(project.shots) ? project.shots : [];
  if (!shots.length) throw new Error("至少添加一个分镜后才能生成。");
  if (shots.some((shot) => !String(shot.prompt || "").trim())) {
    throw new Error("还有分镜没有填写提示词。");
  }
  const base = videoBasePayload(project);
  if (!base.checkpoint) throw new Error("请先选择视频主模型。");
  const compiled = shots.map((shot, index) => {
    const characters = (shot.character_ids || [])
      .map((id) => project.characters.find((item) => item.id === id))
      .filter(Boolean);
    const scene = project.scenes.find((item) => item.id === shot.scene_id);
    const refs = [...characters, scene]
      .filter((item) => item?.ref_path)
      .map((item) => item.ref_path)
      .filter((path, pathIndex, list) => list.indexOf(path) === pathIndex);
    const refmods = characters
      .map((item) => String(item.refmod || "").trim())
      .filter(Boolean);
    return {
      prompt: composeShotPrompt(project, shot),
      seconds: dramaShotSeconds(shot),
      chain: index > 0 && shot.chain !== false && !shot.keyframe_first,
      ...(refs.length ? { ref: refs } : {}),
      ...(refmods.length ? { refmod: refmods } : {}),
      ...(String(shot.negative_prompt || "").trim()
        ? { prompt_neg: String(shot.negative_prompt).trim() }
        : {}),
      ...(shot.seed !== null && shot.seed !== "" ? { seed: Number(shot.seed) } : {}),
      ...(shot.steps !== null && shot.steps !== "" ? { steps: Number(shot.steps) } : {}),
      ...(shot.cfg !== null && shot.cfg !== "" ? { cfg: Number(shot.cfg) } : {}),
    };
  });
  return {
    ...base,
    prompt: compiled.map((shot) => shot.prompt).join(" || ").slice(0, 19000),
    frames: compiled.reduce(
      (total, shot) => total + alignFramesUp(Math.round(shot.seconds * 24)),
      0
    ),
    storyboard: compiled,
  };
}

export function buildSingleShotPayload(project, shot, {
  firstFramePath = "",
  dramaLabel = "",
  shotIndex = 0,
  shotTotal = 0,
  firstFrameFromJob = "",
} = {}) {
  const payload = buildStoryboardPayload({ ...project, shots: [shot] });
  if (firstFramePath && Array.isArray(payload.storyboard) && payload.storyboard.length) {
    payload.storyboard = payload.storyboard.map((item, index) => (
      index === 0 ? { ...item, first_frame: firstFramePath } : item
    ));
  }
  // 整集一次性入队的排序标识：服务端据此生成「剧名·集 · 第 N/M 镜」标题，
  // 并在任务真正执行前从依赖任务抽上一镜尾帧。
  if (dramaLabel) {
    payload.drama_label = dramaLabel;
    payload.drama_shot_index = shotIndex;
    payload.drama_shot_total = shotTotal;
  }
  if (firstFrameFromJob) payload.first_frame_from_job = firstFrameFromJob;
  return payload;
}

/** Human-readable episode label used as the prefix of every queued shot job. */
export function dramaJobLabel(project) {
  const raw = String(project?.title || "").trim() || "未命名短剧";
  const match = raw.match(/^(.*?)\s*[·•・]\s*(第.+集|EP.?\d+|第\d+集.*)$/i);
  const series = match ? match[1].trim() : raw;
  const episode = match ? match[2].trim() : "正片";
  return { series, episode, label: `${series}·${episode}` };
}
