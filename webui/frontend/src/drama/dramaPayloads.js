import { alignFramesUp, alignedResolution, basename } from "../shared/api.js";

import { resolveQuickPreset } from "../shared/modelPresets.js";

import { dramaModelText, isDramaImageModel, pickDramaImageModel } from "./dramaModelUtils.js";

import {
  DRAMA_CHARACTER_BEAUTY,
  DRAMA_REF_NEUTRAL_LIGHTING,
  DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE,
  characterSafeText,
  compact,
  composeShotPrompt,
  sceneRefText,
  stripLightClause,
  videoBasePayload,
} from "./dramaPromptUtils.js";

import { dramaShotRefPaths, dramaShotSeconds } from "./dramaShotUtils.js";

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

/** 角色定妆多视角视图：一次补齐三张，让侧脸、回头与背面镜头有稳定锚点。 */
export const DRAMA_REF_VIEWS = [
  {
    id: "front",
    label: "正面全身",
    pose: "单人清晰可见，正面平视视角，自然站立，双臂自然垂于身体两侧、双脚与肩同宽、不交叉不遮挡，面部、发型、年龄、全身服装与鞋履细节明确。",
  },
  {
    id: "three_quarter",
    label: "45° 侧面全身",
    pose: "单人清晰可见，身体向右转 45° 的四分之三侧面平视视角，自然站立，双臂自然垂于身体两侧、双脚与肩同宽、不交叉不遮挡，侧脸轮廓、发型层次、服装侧面与鞋履细节明确。",
  },
  {
    id: "back",
    label: "背面全身",
    pose: "单人清晰可见，背对镜头的背面平视视角，自然站立，双臂自然垂于身体两侧、双脚与肩同宽、不交叉不遮挡，后脑发型、背部服装结构与鞋履细节明确。",
  },
];

export function buildAssetImagePayload(project, asset, kind, models, view = "front") {
  const preset = resolveQuickPreset("image", 6, models, project.precision || "int8");
  const presetBase = preset.base && isDramaImageModel(preset.base) && !/ideogram/i.test(dramaModelText(preset.base))
    ? preset.base
    : null;
  const fallback = pickDramaImageModel(models);
  const checkpoint = presetBase?.path || fallback?.path || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，请先在模型路径中配置。");
  }
  // 角色定妆图固定竖版 3:4，与分镜画幅解耦：全身人物占画面高度更充分，卡片预览也更完整。
  const aspect = kind === "character" ? "3:4" : project.aspect;
  const { width, height } = alignedResolution(aspect, project.megapixels);
  const characterStyle = characterSafeText(project.style, 1000);
  const viewSpec = DRAMA_REF_VIEWS.find((item) => item.id === view) || DRAMA_REF_VIEWS[0];
  const characterPrompt = [
    characterStyle ? `统一画风与质感：${characterStyle}` : "",
    `电影短剧角色定妆参考图，角色名「${asset.name}」，视图：${viewSpec.label}。`,
    asset.appearance ? `外观：${compact(stripLightClause(asset.appearance, 1200), 1200)}` : "",
    asset.description ? `人物设定：${compact(stripLightClause(asset.description, 1200), 1200)}` : "",
    asset.style ? `造型风格：${compact(stripLightClause(asset.style, 600), 600)}` : "",
    asset.wardrobe ? `当前造型：${compact(stripLightClause(asset.wardrobe, 300), 300)}` : "",
    asset.lock_fields ? `固定禁改项（各视图必须完全一致）：${compact(asset.lock_fields, 800)}` : "",
    ...([asset.appearance, asset.description, asset.style, asset.wardrobe].some((value) => String(value || "").trim())
      ? []
      : ["默认形象：气质干净的短剧主角，五官精致耐看、妆发自然、服装剪裁合体，按角色名自然发挥。"]),
    DRAMA_CHARACTER_BEAUTY,
    viewSpec.pose,
    ...(viewSpec.id !== "front"
      ? ["与正面定妆参考为同一人物，保持相同身高体型、年龄感、发型发色、服装与随身配饰。"]
      : []),
    "全身构图：从头顶到脚底完整入镜，包含头部、双手、双腿和双脚鞋子，人物占画面高度的主要部分，身体任何部位都不被裁切或出画。",
    "纯色无背景：背景为均匀的纯白或浅灰色，不出现任何场景、家具、建筑、风景、场景道具、地面投影或其他人物；保留角色自身服装配饰与标志性随身物件。",
    DRAMA_REF_NEUTRAL_LIGHTING,
    "不出现文字与水印。",
  ];
  // 场景图必须是空镜：项目统一风格里常带「肤质/神态/暧昧」等人物向词句，场景描述里
  // 也可能写着人物用途或群像构图，直接拼进场景提示词就会把角色画进空场景。
  // 同时剥离灯光、时段与天气氛围，让场景空镜与角色三视图共用中性校色基准。
  const sceneStyle = sceneRefText(
    [project.style, asset.style].filter(Boolean).join("；"),
    1000
  );
  const scenePrompt = [
    sceneStyle ? `统一美术风格：${sceneStyle}` : "",
    `电影场景设定图，空镜，场景「${asset.name}」。`,
    asset.description ? `空间与陈设：${sceneRefText(asset.description, 1400)}` : "",
    "纯环境空镜：空无一人，画面主体是建筑空间、家具陈设、材质与道具；画面中不出现人物、人影、人群、剪影、面孔或任何生物，镜面与画框里也不出现人像。",
    "专业建筑与室内空间摄影，广角全景，透视准确，空间布局、建筑结构、家具陈设与材质细节清晰，画面通透干净，不出现文字与水印。",
    DRAMA_REF_NEUTRAL_LIGHTING,
  ];
  const characterNegative = `杂乱背景，场景，环境，家具，建筑，风景，场景道具，其他人物，地面投影，半身，胸像，头像，近景，特写，裁切，截断，出画，腿部缺失，脚部缺失，不完整身体，肢体遮挡，丑陋，路人感，五官拥挤，面部不对称，脸型崎岖，皮肤粗糙，油腻，僵硬表情，眼神呆滞，身材走样，比例失调，含胸驼背，廉价服装，${DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE}，低清晰度，畸形，多余肢体，错误手指，文字，字幕，标志，水印，模糊`;
  const sceneNegative = `人物，人，男人，女人，男子，女子，男孩，女孩，儿童，路人，行人，游客，观众，人群，群像，多人，人像，肖像，面孔，脸部，眼睛，人影，剪影，背影，侧影，身体，肢体，手，手臂，腿，脚，角色，模特，雕像，人体模型，玩偶，镜子中的人，画中的人像，海报人像，${DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE}，低清晰度，畸变，文字，字幕，标志，水印，模糊`;
  // 作品库直接显示「剧名 · 角色名/场景名」，与分镜任务的命名方式保持一致。
  const baseLabel = `${dramaJobLabel(project).series} · ${String(asset.name || "").trim() || (kind === "scene" ? "场景" : "角色")}`;
  const dramaLabel = kind === "character" ? `${baseLabel} · ${viewSpec.label}` : baseLabel;
  const frontRefPath = asset.ref_views?.front?.path || asset.ref_path || "";
  const refPath = kind === "character" && viewSpec.id !== "front"
    ? frontRefPath
    : (asset.ref_path || "");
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
    refs: refPath ? [{ path: refPath, name: basename(refPath), kind: "image" }] : [],
    loras: [],
    quant: String(preset.quant || "").split(/\s+/).filter(Boolean),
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
    const refs = dramaShotRefPaths(project, shot);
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
