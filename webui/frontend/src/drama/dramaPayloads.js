import { alignFramesUp, alignedResolution, basename } from "../shared/api.js";

import { resolveDramaImageSettings } from "./dramaModelUtils.js";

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

import { characterLooks, resolveCharacterLook } from "./dramaLooks.js";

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

/**
 * 角色定妆统一改为「单张设定图」：一张 4:3 画布上左侧面部大特写、右侧正面/45°/背面
 * 三个全身视图并排。同一角色在同一张图里一次成型，脸型、发型、服装不会因分开生成而漂移。
 */
export const DRAMA_SHEET_ASPECT = "4:3";

/** 历史多视图定义（仅用于旧项目 ref_views 的展示与回写兼容，新生成不再拆分为多张）。 */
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

export function buildAssetImagePayload(project, asset, kind, models, lookId = "") {
  // 设定图画质三档（仅角色）：draft=1.0mp 快速试稿、standard=项目设置（默认 1.5mp）、
  // hd=2.5mp，用作定稿后的系列身份锚。步数保持 H3-Image 固定 6 步配方不变，非法值按 standard。
  const sheetQualityRaw = String(project.sheet_quality || "standard").trim();
  const sheetQuality = ["draft", "standard", "hd"].includes(sheetQualityRaw) ? sheetQualityRaw : "standard";
  // 画质档只作用于角色设定图；场景图始终跟项目设置。
  const qualityMegapixels = kind !== "character"
    ? ""
    : sheetQuality === "draft" ? "1" : sheetQuality === "hd" ? "2.5" : "";
  const image = resolveDramaImageSettings(project, models);
  const checkpoint = image?.checkpoint || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，请先在模型路径中配置。");
  }
  // 角色定妆设定图固定横版 4:3（与分镜画幅解耦）：左侧面部特写 + 右侧三张全身视图并排，
  // 卡片 4:3 预览也能完整显示整张设定稿。
  const aspect = kind === "character" ? DRAMA_SHEET_ASPECT : project.aspect;
  const { width, height } = alignedResolution(aspect, qualityMegapixels || project.megapixels);
  const characterStyle = characterSafeText(project.style, 1000);
  // 角色造型：默认造型走角色内联字段，额外造型走 character.looks[]（各自一张设定图）。
  const isExtraLook = kind === "character" && Boolean(lookId);
  const look = isExtraLook ? resolveCharacterLook(asset, lookId) : null;
  const lookHairstyle = look ? look.hairstyle : String(asset.hairstyle || "");
  const lookWardrobe = look ? look.wardrobe : String(asset.wardrobe || "");
  // 形象参考图（可选，角色级、跨造型不变）：上传一张人物图（正面站姿、纯色背景最佳），
  // 生成设定图时五官、脸型、发型发色与体型照搬形象图；与服装图叠加时形象图管人、服装图管衣。
  const identityRefPath = kind === "character" ? String(asset.identity_ref_path || "").trim() : "";
  // 服装参考图（可选）：角色换装时可上传一张服装图（纯色背景平铺/模特图最佳），
  // 生成设定图时作为第二张参考图传入，服装款式照搬参考图；脸仍由第 1 张（默认造型设定图）锁定。
  const wardrobeRefPath = kind === "character"
    ? String((look || asset).wardrobe_ref_path || "").trim()
    : "";
  // 额外造型的身份锚：默认造型设定图 > 形象参考图 > 造型自己的旧图。
  const identitySheetPath = kind === "character" ? (characterLooks(asset)[0]?.ref_path || "") : "";
  const characterPrompt = [
    characterStyle ? `统一画风与质感：${characterStyle}` : "",
    `电影短剧角色定妆设定图（单张多视图设定稿），角色名「${asset.name}」${look ? `，造型「${look.name}」` : ""}。同一张画布、纯白背景，左右分栏并排：`,
    "左侧栏（约占画面宽度 40%）：角色面部大特写 / 胸像，正面平视镜头，五官清晰，眼神有神，妆发完整；",
    "右侧栏（约占画面宽度 60%）：从左到右并排三个全身视图——正面全身、45° 侧面全身、背面全身，同一人等高并排、头顶与脚底对齐，自然站立，双臂自然垂于身体两侧、双脚与肩同宽、不交叉不遮挡；",
    "四栏必须是同一角色：脸型五官、年龄感、肤色、发型发色、身高体型、服装鞋履与随身配饰完全一致，只改变视角与景别。",
    ...(kind === "character" && identityRefPath && !isExtraLook
      ? [
          "人物形象严格参照形象参考图：五官、脸型、眼神、发型发色与体型完全照搬形象参考图；只参考人物形象，忽略形象参考图中的背景与画面风格。",
          ...(wardrobeRefPath
            ? []
            : ["服装与配饰按形象参考图执行：款式、颜色与配饰照搬形象参考图中的穿搭。"]),
        ]
      : []),
    ...(isExtraLook
      ? [
          wardrobeRefPath
            ? "与第 1 张参考图为同一角色：只参考第 1 张参考图的五官、脸型与年龄感；彻底更换发型与妆容；服装与配饰严格按照服装参考图执行（款式、颜色、材质、配饰完全照搬），不保留第 1 张参考图中的原服装。"
            : "与参考图为同一角色：只参考参考图的五官、脸型与年龄感；彻底更换为新的发型、妆容、服装与配饰，不保留参考图中的原服装（不保留原上衣、原裙子、原袖子、原鞋袜）。",
        ]
      : []),
    ...(kind === "character" && wardrobeRefPath && !isExtraLook
      ? [
          identityRefPath
            ? "服装与配饰严格按照服装参考图执行：款式、颜色、材质与配饰完全照搬参考图；彻底替换形象参考图中的原服装（不保留形象参考图里的上衣、裙子、裤袜与鞋）；只参考服装本身，忽略服装参考图中的人体姿态、肤色、脸型与背景。"
            : "服装与配饰严格按照服装参考图执行：款式、颜色、材质与配饰完全照搬参考图；只参考服装本身，忽略服装参考图中的人体姿态、肤色、脸型与背景。",
        ]
      : []),
    // 图优先：有形象参考图时外观文字降级为补充（冲突以图为准）；默认造型的发型
    // 已含在形象图里，不再拼接发型文字（换发型请添加造型）；人物设定/风格仍保留。
    ...(asset.appearance
      ? [
        identityRefPath && !isExtraLook
          ? `形象补充（与形象参考图冲突时以形象参考图为准）：${compact(stripLightClause(asset.appearance, 1200), 1200)}`
          : `外观：${compact(stripLightClause(asset.appearance, 1200), 1200)}`,
      ]
      : []),
    asset.description ? `人物设定：${compact(stripLightClause(asset.description, 1200), 1200)}` : "",
    asset.style ? `造型风格：${compact(stripLightClause(asset.style, 600), 600)}` : "",
    ...(lookHairstyle && !(identityRefPath && !isExtraLook)
      ? [`发型与妆容：${compact(stripLightClause(lookHairstyle, 600), 600)}`]
      : []),
    // 有服装参考图时不再拼接造型文字：实测文字会压过「照搬服装图」的指令，直接移除冲突源。
    ...(lookWardrobe && !wardrobeRefPath
      ? [`当前造型：${compact(stripLightClause(lookWardrobe, 300), 300)}`]
      : []),
    asset.lock_fields ? `固定禁改项（四栏必须完全一致）：${compact(asset.lock_fields, 800)}` : "",
    ...([asset.appearance, asset.description, asset.style, lookWardrobe].some((value) => String(value || "").trim())
      || (kind === "character" && identityRefPath)
      ? []
      : ["默认形象：气质干净的短剧主角，五官精致耐看、妆发自然、服装剪裁合体，按角色名自然发挥。"]),
    DRAMA_CHARACTER_BEAUTY,
    "全身构图：右侧三张全身视图从头顶到脚底完整入镜，包含头部、双手、双腿和双脚鞋子，人物占画面高度的主要部分，身体任何部位都不被裁切或出画；左侧面部特写只取胸部以上，不遮住五官。",
    "纯色无背景：背景为均匀的纯白或浅灰色，不出现任何场景、家具、建筑、风景、场景道具、地面投影、分隔线、边框、编号或标签文字，也不出现其它人物；保留角色自身服装配饰与标志性随身物件。",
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
  const characterNegative = `杂乱背景，场景，环境，家具，建筑，风景，场景道具，地面投影，分隔线，分栏线，边框，画框，拼图黑边，文字，字幕，编号，标签，标注，标志，水印，保留原服装，旧服装，沿用旧衣服，${DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE}，不同人物，换脸，不同服装，不同发型，不同体型，丑陋，路人感，五官拥挤，面部不对称，脸型崎岖，皮肤粗糙，油腻，僵硬表情，眼神呆滞，身材走样，比例失调，含胸驼背，廉价服装，腿部缺失，脚部缺失，不完整身体，肢体遮挡，低清晰度，畸形，多余肢体，错误手指，模糊`;
  const sceneNegative = `人物，人，男人，女人，男子，女子，男孩，女孩，儿童，路人，行人，游客，观众，人群，群像，多人，人像，肖像，面孔，脸部，眼睛，人影，剪影，背影，侧影，身体，肢体，手，手臂，腿，脚，角色，模特，雕像，人体模型，玩偶，镜子中的人，画中的人像，海报人像，${DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE}，低清晰度，畸变，文字，字幕，标志，水印，模糊`;
  // 作品库直接显示「剧名 · 角色名/场景名」，与分镜任务的命名方式保持一致。
  const baseLabel = `${dramaJobLabel(project).series} · ${String(asset.name || "").trim() || (kind === "scene" ? "场景" : "角色")}`;
  const dramaLabel = kind === "character"
    ? `${baseLabel} · ${look ? `${look.name}造型` : "定妆设定图"}`
    : baseLabel;
  // 额外造型的身份参考优先级：默认造型设定图 > 形象参考图 > 造型自己的旧图；
  // 默认造型重生成仍参考自己的旧图。
  const defaultLookRef = kind === "character" ? identitySheetPath : "";
  const refPath = isExtraLook
    ? (defaultLookRef || identityRefPath || look?.ref_path || "")
    : (asset.ref_path || "");
  // 参考图顺序：身份锚（默认造型设定图或形象图兜底）→ 形象参考图 → 服装参考图；
  // 同一张图不重复传入。
  const refs = [];
  if (refPath) refs.push({ path: refPath, name: basename(refPath), kind: "image" });
  // 形象图只补进默认造型（身份锚已固化进设定图的额外造型不再重复传，
  // 三图同传还会触发引擎退出码 15）。
  if (kind === "character" && identityRefPath && !isExtraLook && identityRefPath !== refPath) {
    refs.push({ path: identityRefPath, name: basename(identityRefPath), kind: "image" });
  }
  if (kind === "character" && wardrobeRefPath && wardrobeRefPath !== refPath) {
    refs.push({ path: wardrobeRefPath, name: basename(wardrobeRefPath), kind: "image" });
  }
  return {
    mode: "image",
    origin: "drama",
    drama_project_id: project?.id || "",
    drama_label: dramaLabel,
    precision: image.precision,
    prompt: (kind === "character" ? characterPrompt : scenePrompt).filter(Boolean).join("\n"),
    negative_prompt: kind === "character" ? characterNegative : sceneNegative,
    checkpoint,
    preset: "",
    text_encoder: image.textEncoder,
    image_vae: "",
    width,
    height,
    frames: 1,
    sampler: image.sampler,
    steps: image.steps,
    cfg: image.cfg,
    seed: -1,
    spark: true,
    audio: "none",
    refs,
    loras: [],
    quant: String(image.quant || "").split(/\s+/).filter(Boolean),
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
