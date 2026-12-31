import { describe, expect, it } from "vitest";

import {
  alignQuantForModel,
  buildAssetImagePayload,
  buildKeyframePayload,
  characterSafeText,
  composeShotPrompt,
  createDramaProject,
  dramaQcGate,
  dramaReviewStats,
  DRAMA_REF_NEUTRAL_LIGHTING,
  DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE,
  DRAMA_REF_VIEWS,
  normalizeDramaDialogue,
  patchDramaProjectForJob,
  pickDramaImageModel,
  pickDramaVideoModel,
  quickVideoModel,
  sceneRefText,
  sceneSafeText,
  stripLightClause,
  shotFromAiBlueprint,
  shotRequiresKeyframe,
} from "../src/drama/dramaHelpers.js";

const models = {
  checkpoints: [{
    name: "minimax_h3_image_pruned_int8.safetensors",
    path: "C:/models/minimax_h3_image_pruned_int8.safetensors",
  }],
  text_encoders: [{
    name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    path: "C:/models/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
  }],
  loras: [],
};

const project = {
  id: "drama-1",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  style: "9:16 竖屏，半写实二次元插画，细腻线稿；暖黄灯光与冷蓝天色相映，柔焦浅景深；肤质与布料带真实光泽；神态克制慵懒，暧昧靠距离与停顿；画面干净无文字水印。",
  characters: [],
  scenes: [],
  shots: [],
};

const scene = {
  id: "scene-parlor",
  name: "客厅与餐桌",
  description: "老洋房客厅与长餐桌，暖色吊灯，瓷器与酒杯，落地窗外是雨夜庭院；多人同框与试探的舞台。",
  style: "暖光餐桌，桌面浅景深，群像构图。",
  ref_path: "",
};

describe("scene reference image stays an empty set", () => {
  it("场景提示词剔除人物向风格与群像/用途描述", () => {
    const payload = buildAssetImagePayload(project, scene, "scene", models);
    expect(payload.prompt).toContain("空镜");
    expect(payload.prompt).toContain("空无一人");
    expect(payload.prompt).toContain("老洋房客厅与长餐桌");
    expect(payload.prompt).toContain("柔焦浅景深");
    expect(payload.prompt).toContain("不出现人物");
    for (const cue of ["肤质", "神态", "暧昧", "裙", "笑容", "多人", "群像", "同框", "适合"]) {
      expect(payload.prompt).not.toContain(cue);
    }
  });

  it("场景描述里的人物、动作与群像分句会被过滤", () => {
    expect(sceneSafeText(
      "老洋房木质走廊与窄楼梯，壁灯昏黄，栏杆雕花；两个穿西装的男子站在尽头交谈；穿长裙的女人走过，她回头微笑；桌上摆着茶具。"
    )).toBe("老洋房木质走廊与窄楼梯，壁灯昏黄，栏杆雕花，桌上摆着茶具");
  });

  it("角色定妆提示词包含高审美选角与五官质感要求", () => {
    const character = {
      id: "char-suwan",
      name: "苏晚",
      description: "白夜公馆女主人",
      appearance: "32 岁银白色长发女性，白色薄纱睡裙",
      ref_path: "",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("高审美选角");
    expect(payload.prompt).toContain("五官精致立体");
    expect(payload.prompt).toContain("皮肤干净通透");
    expect(payload.negative_prompt).toContain("面部不对称");
    expect(payload.negative_prompt).toContain("路人感");
  });

  it("角色没有任何外观描述时也补默认形象，避免随机生成", () => {
    const character = { id: "char-blank", name: "林小凡", description: "", appearance: "", ref_path: "" };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("默认形象");
    expect(payload.prompt).toContain("高审美选角");
  });

  it("场景负面提示词包含人物与人影类词", () => {
    const payload = buildAssetImagePayload(project, scene, "scene", models);
    expect(payload.negative_prompt).toContain("人物");
    expect(payload.negative_prompt).toContain("人影");
    expect(payload.negative_prompt).toContain("群像");
  });

  it("服装参考图作为第二张参考图进入设定图任务，提示词要求款式照搬", () => {
    const character = {
      id: "char-suwan",
      name: "苏晚",
      appearance: "25 岁黑长直女性",
      ref_path: "output/sheet.png",
      wardrobe: "香槟色露肩礼服",
      wardrobe_ref_path: "uploads/gown.png",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.refs.map((item) => item.path)).toEqual(["output/sheet.png", "uploads/gown.png"]);
    expect(payload.prompt).toContain("严格按照服装参考图执行");
    expect(payload.prompt).toContain("完全照搬");
    expect(payload.prompt).toContain("忽略服装参考图中的人体姿态");
  });

  it("没有服装参考图时行为不变：单参考图，提示词不出现服装参考图要求", () => {
    const character = {
      id: "char-lu",
      name: "陆沉",
      appearance: "30 岁男性",
      ref_path: "output/sheet.png",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.refs.map((item) => item.path)).toEqual(["output/sheet.png"]);
    expect(payload.prompt).not.toContain("服装参考图");
  });

  it("额外造型带服装参考图：脸取第 1 张身份参考，服装照搬服装图", () => {
    const character = {
      id: "char-suwan",
      name: "苏晚",
      appearance: "25 岁黑长直女性",
      ref_path: "output/sheet.png",
      looks: [{
        id: "look-gown",
        name: "礼服",
        wardrobe: "香槟色露肩礼服",
        wardrobe_ref_path: "uploads/gown.png",
      }],
    };
    const payload = buildAssetImagePayload(project, character, "character", models, "look-gown");
    expect(payload.refs.map((item) => item.path)).toEqual(["output/sheet.png", "uploads/gown.png"]);
    expect(payload.prompt).toContain("与第 1 张参考图为同一角色");
    expect(payload.prompt).toContain("严格按照服装参考图执行");
    expect(payload.prompt).not.toContain("彻底更换为新的发型、妆容、服装与配饰");
  });

  it("形象参考图进入 refs 并要求五官脸型体型照搬，服装跟随形象图", () => {
    const character = {
      id: "char-persona",
      name: "艾莎",
      appearance: "金色高马尾女性",
      identity_ref_path: "uploads/persona.jpg",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.refs.map((item) => item.path)).toEqual(["uploads/persona.jpg"]);
    expect(payload.prompt).toContain("人物形象严格参照形象参考图");
    expect(payload.prompt).toContain("服装与配饰按形象参考图执行");
    expect(payload.prompt).not.toContain("严格按照服装参考图执行");
  });

  it("形象参考图与服装参考图叠加：形象图管人、服装图管衣", () => {
    const character = {
      id: "char-persona",
      name: "艾莎",
      appearance: "金色高马尾女性",
      identity_ref_path: "uploads/persona.jpg",
      wardrobe_ref_path: "uploads/gown.png",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.refs.map((item) => item.path)).toEqual(["uploads/persona.jpg", "uploads/gown.png"]);
    expect(payload.prompt).toContain("人物形象严格参照形象参考图");
    expect(payload.prompt).toContain("严格按照服装参考图执行");
    expect(payload.prompt).not.toContain("服装与配饰按形象参考图执行");
  });

  it("额外造型没有默认设定图时，用形象参考图做身份锚，不重复传图", () => {
    const character = {
      id: "char-persona",
      name: "艾莎",
      appearance: "金色高马尾女性",
      identity_ref_path: "uploads/persona.jpg",
      looks: [{ id: "look-gown", name: "礼服", wardrobe: "香槟色礼服" }],
    };
    const payload = buildAssetImagePayload(project, character, "character", models, "look-gown");
    expect(payload.refs.map((item) => item.path)).toEqual(["uploads/persona.jpg"]);
  });

  it("图优先：传服装图不再拼造型文字；传形象图时外观降级为补充、发型文字跳过", () => {
    const character = {
      id: "char-img-first",
      name: "林夏",
      appearance: "22 岁年轻女性，气质清新",
      hairstyle: "黑色长直发",
      wardrobe: "粉色粗花呢套装",
      identity_ref_path: "uploads/persona.jpg",
      wardrobe_ref_path: "uploads/gown.png",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("形象补充（与形象参考图冲突时以形象参考图为准）");
    expect(payload.prompt).not.toContain("外观：22 岁年轻女性");
    expect(payload.prompt).not.toContain("发型与妆容：黑色长直发");
    expect(payload.prompt).not.toContain("当前造型：粉色粗花呢套装");
    expect(payload.prompt).not.toContain("默认形象");
    // 参考图与指令仍在
    expect(payload.prompt).toContain("人物形象严格参照形象参考图");
    expect(payload.prompt).toContain("严格按照服装参考图执行");
  });

  it("无图时文字行为不变：外观/发型/造型照拼，全空才用默认形象", () => {
    const character = {
      id: "char-text",
      name: "林夏",
      appearance: "22 岁年轻女性",
      hairstyle: "黑色长直发",
      wardrobe: "浅灰风衣",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("外观：22 岁年轻女性");
    expect(payload.prompt).toContain("发型与妆容：黑色长直发");
    expect(payload.prompt).toContain("当前造型：浅灰风衣");
    expect(payload.prompt).not.toContain("默认形象");
  });

  it("画质三档：draft 降到 1.0mp、hd 提到 2.5mp，非法值按 standard", () => {
    const character = { id: "char-q", name: "林夏", appearance: "22 岁女性" };
    // 标准 1.5mp（与项目设置默认一致）；fixture 项目本身是 1mp，避免与 draft 档重合。
    const standard = buildAssetImagePayload({ ...project, megapixels: "1.5" }, character, "character", models);
    const draft = buildAssetImagePayload(
      { ...project, megapixels: "1.5", sheet_quality: "draft" }, character, "character", models);
    const hd = buildAssetImagePayload(
      { ...project, megapixels: "1.5", sheet_quality: "hd" }, character, "character", models);
    const invalid = buildAssetImagePayload(
      { ...project, megapixels: "1.5", sheet_quality: "ultra" }, character, "character", models);
    const area = (payload) => payload.width * payload.height;
    expect(area(draft)).toBeLessThan(area(standard));
    expect(area(hd)).toBeGreaterThan(area(standard));
    // H3-Image 是固定 6 步配方，画质档只调分辨率、不动步数。
    expect(hd.steps).toBe(standard.steps);
    expect(draft.steps).toBe(6);
    expect(invalid.width).toBe(standard.width);
    expect(invalid.steps).toBe(standard.steps);
    // 场景图不受设定图画质影响
    const sceneHd = buildAssetImagePayload({ ...project, sheet_quality: "hd" }, scene, "scene", models);
    const sceneStandard = buildAssetImagePayload(project, scene, "scene", models);
    expect(sceneHd.width).toBe(sceneStandard.width);
    expect(sceneHd.steps).toBe(sceneStandard.steps);
  });

  it("图片设置：项目选择的图片模型、步数、采样器与 CFG 对角色/场景/关键帧生效，留空沿用推荐配方", () => {
    const character = { id: "char-i", name: "林夏", appearance: "22 岁女性" };
    const defaults = buildAssetImagePayload(project, character, "character", models);
    expect(defaults.checkpoint).toBe(models.checkpoints[0].path);
    expect(defaults.steps).toBe(6);
    expect(defaults.sampler).toBe("euler");
    expect(defaults.cfg).toBe(1);

    const custom = buildAssetImagePayload(
      { ...project, image_model: { checkpoint: models.checkpoints[0].path, sampler: "lcm", steps: "12", cfg: "2.5" } },
      character,
      "character",
      models
    );
    expect(custom.checkpoint).toBe(models.checkpoints[0].path);
    expect(custom.steps).toBe(12);
    expect(custom.sampler).toBe("lcm");
    expect(custom.cfg).toBe(2.5);

    // 场景图与分镜关键帧共用同一套图片设置
    const sceneCustom = buildAssetImagePayload(
      { ...project, image_model: { steps: "9" } },
      scene,
      "scene",
      models
    );
    expect(sceneCustom.steps).toBe(9);
    const shot = { id: "shot-1", prompt: "雨夜街道", seconds: 5, chain: false, status: "draft" };
    const keyframe = buildKeyframePayload(
      { ...project, shots: [shot], image_model: { steps: "8", sampler: "lcm", cfg: "1.5" } },
      shot,
      models
    );
    expect(keyframe.steps).toBe(8);
    expect(keyframe.sampler).toBe("lcm");
    expect(keyframe.cfg).toBe(1.5);

    // 不存在的图片模型回落到推荐 H3-Image，不传非法 checkpoint
    const fallback = buildAssetImagePayload(
      { ...project, image_model: { checkpoint: "C:/not-there.safetensors" } },
      character,
      "character",
      models
    );
    expect(fallback.checkpoint).toBe(models.checkpoints[0].path);
  });

  it("单张定妆设定图保留人物描述，并要求面部特写与三视图同画布", () => {
    const character = {
      id: "char-suwan",
      name: "苏晚",
      description: "白夜公馆女主人",
      appearance: "32 岁银白色长发女性，白色薄纱睡裙",
      style: "银白低挽发髻",
      ref_path: "",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("角色定妆设定图");
    expect(payload.prompt).toContain("银白色长发");
    expect(payload.prompt).toContain("左侧栏");
    expect(payload.prompt).toContain("面部大特写");
    expect(payload.prompt).toContain("正面全身");
    expect(payload.prompt).toContain("45° 侧面全身");
    expect(payload.prompt).toContain("背面全身");
    expect(payload.prompt).toContain("同一角色");
    expect(payload.negative_prompt).toContain("不同人物");
    expect(payload.negative_prompt).not.toContain("人影");
  });
});

describe("scene text sanitizing", () => {
  it("按分句去掉用途、群像与人物动作，保留空间陈设", () => {
    const text = sceneSafeText(
      "老洋房木质走廊与窄楼梯，壁灯昏黄，栏杆雕花；适合擦肩与对峙。多人同框与试探的舞台；群像构图。"
    );
    expect(text).toBe("老洋房木质走廊与窄楼梯，壁灯昏黄，栏杆雕花");
  });

  it("分镜提示词拼装场景时同样滤掉舞台/用途词", () => {
    const shot = {
      id: "shot-1",
      prompt: "她走下楼梯",
      seconds: 5,
      character_ids: [],
      scene_id: scene.id,
    };
    const prompt = composeShotPrompt(
      { ...project, scenes: [scene] },
      shot
    );
    expect(prompt).toContain("老洋房客厅与长餐桌");
    expect(prompt).not.toContain("多人同框");
    expect(prompt).not.toContain("群像构图");
    expect(prompt).toContain("她走下楼梯");
  });
});

describe("短剧默认精度与模型自动识别", () => {
  const videoInt8 = {
    name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
    path: "C:/models/diffusion_models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
  };
  const videoInt4 = {
    name: "minimax-h3-fl2va-int4.safetensors",
    path: "C:/models/diffusion_models/minimax-h3-fl2va-int4.safetensors",
  };
  const imageInt8 = {
    name: "minimax_h3_image_pruned_int8_convrot.safetensors",
    path: "C:/models/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors",
  };
  const ideogram = {
    name: "ideogram_4.6_int8_convrot.safetensors",
    path: "C:/models/diffusion_models/ideogram_4.6_int8_convrot.safetensors",
  };
  const mixedModels = {
    checkpoints: [ideogram, videoInt8, imageInt8, videoInt4],
    text_encoders: models.text_encoders,
    loras: [],
  };

  it("新建短剧默认 INT8，并自动选用视频主模型而不是图片模型", () => {
    const project = createDramaProject({ models: mixedModels });
    expect(project.precision).toBe("int8");
    expect(project.model.checkpoint).toBe(videoInt8.path);
    expect(project.model.quant).toBe("dit=int8");
  });

  it("角色、场景与关键帧自动使用图片模型，分镜自动使用视频模型", () => {
    const character = {
      id: "char-1",
      name: "林小凡",
      description: "落魄少年",
      appearance: "18 岁黑色短碎发",
      ref_path: "",
    };
    const assetPayload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(assetPayload.checkpoint).toBe(imageInt8.path);
    expect(assetPayload.mode).toBe("image");

    const scenePayload = buildAssetImagePayload(project, scene, "scene", mixedModels);
    expect(scenePayload.checkpoint).toBe(imageInt8.path);

    const keyframePayload = buildKeyframePayload(
      { ...project, characters: [character] },
      { id: "shot-1", prompt: "推门", seconds: 5, character_ids: ["char-1"], scene_id: scene.id },
      mixedModels,
    );
    expect(keyframePayload.checkpoint).toBe(imageInt8.path);

    expect(pickDramaImageModel(mixedModels).path).toBe(imageInt8.path);
    expect(pickDramaVideoModel(mixedModels, "int8").path).toBe(videoInt8.path);
    expect(quickVideoModel(mixedModels, "int8", 6).checkpoint).toBe(videoInt8.path);
    expect(quickVideoModel(mixedModels, "int4", 6).checkpoint).toBe(videoInt4.path);
  });

  it("模型缺少名称特征时按 role 元数据区分图片与视频模型", () => {
    const roleModels = {
      checkpoints: [
        { name: "model-a.safetensors", path: "C:/models/model-a.safetensors", role: "image", precision: "int8" },
        { name: "model-b.safetensors", path: "C:/models/model-b.safetensors", role: "ref2va", precision: "int8" },
      ],
      text_encoders: models.text_encoders,
      loras: [],
    };
    const character = { id: "char-1", name: "林小凡", description: "", appearance: "", ref_path: "" };
    expect(buildAssetImagePayload(project, character, "character", roleModels).checkpoint)
      .toBe("C:/models/model-a.safetensors");
    expect(quickVideoModel(roleModels, "int8", 6).checkpoint)
      .toBe("C:/models/model-b.safetensors");
  });

  it("任意命名的 INT8 视频模型能按元数据对齐 quant 并被自动选用", () => {
    const renamed = {
      name: "completely_custom.safetensors",
      path: "C:/models/completely_custom.safetensors",
      role: "ref2va",
      precision: "int8",
    };
    const customModels = {
      checkpoints: [videoInt4, renamed, imageInt8],
      text_encoders: models.text_encoders,
      loras: [],
    };
    expect(pickDramaVideoModel(customModels, "int8").path).toBe(renamed.path);
    expect(quickVideoModel(customModels, "int8", 6).checkpoint).toBe(renamed.path);
    expect(quickVideoModel(customModels, "int8", 6).quant).toBe("dit=int8");
    expect(alignQuantForModel("dit=w4a8", renamed.path, renamed)).toBe("dit=int8");
  });

  it("角色定妆图要求纯色无背景，并在负面词排除场景与背景元素", () => {
    const character = {
      id: "char-1",
      name: "林小凡",
      description: "落魄少年",
      appearance: "18 岁黑色短碎发",
      ref_path: "",
    };
    const payload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(payload.prompt).toContain("纯色无背景");
    expect(payload.prompt).toContain("纯白或浅灰");
    expect(payload.prompt).not.toContain("背景简洁");
    expect(payload.negative_prompt).toContain("杂乱背景");
    expect(payload.negative_prompt).toContain("场景");
    expect(payload.negative_prompt).toContain("家具");
  });

  it("三视图全身完整入镜，负面词不再排斥面部特写", () => {
    const character = {
      id: "char-1",
      name: "林小凡",
      description: "落魄少年",
      appearance: "18 岁黑色短碎发",
      ref_path: "",
    };
    const payload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(payload.prompt).toContain("全身构图");
    expect(payload.prompt).toContain("从头顶到脚底");
    expect(payload.prompt).toContain("双脚鞋子");
    expect(payload.prompt).toContain("左侧面部特写只取胸部以上");
    for (const cue of ["腿部缺失", "脚部缺失", "不完整身体"]) {
      expect(payload.negative_prompt).toContain(cue);
    }
    for (const cue of ["半身", "胸像", "头像", "特写"]) {
      expect(payload.negative_prompt).not.toContain(cue);
    }
  });

  it("角色风格只保留画风与质感，剔除画幅、景别、灯光与氛围词", () => {
    expect(characterSafeText(project.style)).toBe(
      "半写实二次元插画，细腻线稿，肤质与布料带真实光泽"
    );
    const character = { id: "char-1", name: "林小凡", appearance: "", description: "", ref_path: "" };
    const payload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(payload.prompt).toContain("统一画风与质感：半写实二次元插画，细腻线稿，肤质与布料带真实光泽");
    for (const cue of ["9:16 竖屏", "暖黄灯光", "柔焦浅景深", "神态克制慵懒", "暧昧靠距离与停顿", "文字水印"]) {
      expect(payload.prompt).not.toContain(cue);
    }
  });

  it("角色定妆设定图固定横版 4:3，场景图仍跟随项目画幅", () => {
    const character = { id: "char-1", name: "林小凡", appearance: "", description: "", ref_path: "" };
    const charPayload = buildAssetImagePayload(project, character, "character", mixedModels);
    const scenePayload = buildAssetImagePayload(project, scene, "scene", mixedModels);
    expect(charPayload.width).toBeGreaterThan(charPayload.height);
    expect(Math.abs(charPayload.width / charPayload.height - 4 / 3)).toBeLessThan(0.02);
    expect(scenePayload.height).toBeGreaterThan(scenePayload.width);
    expect(Math.abs(scenePayload.width / scenePayload.height - 9 / 16)).toBeLessThan(0.02);
  });

  it("角色定妆设定图要求自然站姿，排除场景道具但保留随身配件", () => {
    const character = { id: "char-1", name: "林小凡", appearance: "", description: "", ref_path: "" };
    const payload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(payload.prompt).toContain("正面平视镜头");
    expect(payload.prompt).toContain("双臂自然垂于身体两侧");
    expect(payload.prompt).toContain("场景道具");
    expect(payload.prompt).toContain("保留角色自身服装配饰与标志性随身物件");
    expect(payload.negative_prompt).toContain("场景道具");
    expect(payload.negative_prompt).not.toContain("，道具，");
  });
});

describe("短剧分镜对白符合 H3 标记要求", () => {
  const characters = [
    { id: "c1", name: "沈青岩" },
    { id: "c2", name: "沈青禾" },
    { id: "c3", name: "裴砚" },
  ];
  const baseProject = {
    ...project,
    style: "",
    characters,
    scenes: [scene],
  };

  it("把「台词：角色：内容」转换为 (S1) 与 <d>[Chinese]…</d>", () => {
    const prompt = normalizeDramaDialogue(
      "特写，固定机位，沈青岩气息微弱地抓住沈青禾手腕。\n台词：沈青岩：青禾，别去……擂台是柳家的局。",
      characters,
    );
    expect(prompt).toContain("沈青岩 (S1) 说：<d>[Chinese]青禾，别去……擂台是柳家的局。</d>");
    expect(prompt).not.toContain("台词：");
  });

  it("同一镜多说话人按顺序分配 (S1)/(S2)", () => {
    const prompt = normalizeDramaDialogue(
      "台词：裴砚：姑娘的针，比剑快。沈青禾：公子看错了。",
      characters,
    );
    expect(prompt).toContain("裴砚 (S1) 说：<d>[Chinese]姑娘的针，比剑快。</d>");
    expect(prompt).toContain("沈青禾 (S2) 说：<d>[Chinese]公子看错了。</d>");
  });

  it("未登记角色的台词也会套用稳定说话人标记", () => {
    const prompt = normalizeDramaDialogue("台词：壮汉：绣娘也敢上擂？", characters);
    expect(prompt).toBe("壮汉 (S1) 说：<d>[Chinese]绣娘也敢上擂？</d>");
  });

  it("已经带 <d> 标记的提示词不会重复包装", () => {
    const tagged = "沈青岩 (S1) 说：<d>[Chinese]青禾，别去。</d>";
    expect(normalizeDramaDialogue(tagged, characters)).toBe(tagged);
  });

  it("composeShotPrompt 输出可直接渲染的合规对白", () => {
    const shot = {
      id: "shot-1",
      prompt: "特写，固定机位，沈青岩气息微弱地开口。\n台词：沈青岩：青禾，别去……擂台是柳家的局。",
      seconds: 6,
      character_ids: ["c1"],
      scene_id: scene.id,
    };
    const prompt = composeShotPrompt(baseProject, shot);
    expect(prompt).toContain("沈青岩 (S1) 说：<d>[Chinese]青禾，别去……擂台是柳家的局。</d>");
    expect(prompt).toContain("本镜：特写，固定机位");
  });
});

describe("角色多视图资产与禁改项", () => {
  const character = {
    id: "char-1",
    name: "林小凡",
    appearance: "18 岁黑色短碎发",
    lock_fields: "左耳银耳钉；右膝绷带",
    flex_fields: "表情、发丝散落程度",
    wardrobe: "浅灰风衣",
    ref_path: "C:/uploads/front.png",
    ref_views: { front: { path: "C:/uploads/front.png", url: "/api/uploads/front.png", job_id: "job-front" } },
  };
  const charProject = { ...project, characters: [character], scenes: [scene] };

  it("角色定妆只生成一张设定图，并写入作品库标题", () => {
    const payload = buildAssetImagePayload(charProject, character, "character", models);
    expect(payload.prompt).toContain("电影短剧角色定妆设定图");
    expect(payload.prompt).toContain("左侧栏");
    expect(payload.prompt).toContain("右侧栏");
    expect(payload.prompt).toContain("固定禁改项（四栏必须完全一致）：左耳银耳钉；右膝绷带");
    expect(payload.prompt).toContain("当前造型：浅灰风衣");
    expect(payload.drama_label).toContain("林小凡");
    expect(payload.drama_label).toContain("定妆设定图");
    // 重新生成时以已有主参考图为参考，不再拆出侧/背面单独任务。
    expect(payload.refs).toEqual([{ path: "C:/uploads/front.png", name: "front.png", kind: "image" }]);
  });

  it("每镜拼接原样带上禁改项、可变项与当前造型，并支持本镜换装覆盖", () => {
    const shot = { id: "s1", prompt: "她走进雨里", seconds: 5, character_ids: ["char-1"], scene_id: scene.id };
    const prompt = composeShotPrompt(charProject, shot);
    expect(prompt).toContain("禁改项（必须保持一致）：左耳银耳钉；右膝绷带");
    expect(prompt).toContain("可变项（允许随剧情变化）：表情、发丝散落程度");
    expect(prompt).toContain("当前造型：浅灰风衣");

    const changed = composeShotPrompt(charProject, { ...shot, wardrobe: "黑色雨衣" });
    expect(changed).toContain("当前造型：黑色雨衣");
    expect(changed).not.toContain("当前造型：浅灰风衣");
  });

  it("历史三视图项目仍按视图回写参考图，只有正面视图覆盖主参考路径", () => {
    expect(DRAMA_REF_VIEWS.map((view) => view.id)).toEqual(["front", "three_quarter", "back"]);
    const adopted = { path: "C:/uploads/side.png", url: "/api/uploads/side.png", name: "side.png" };
    const patched = patchDramaProjectForJob(
      charProject,
      { type: "asset", assetKind: "character", assetView: "three_quarter", targetId: "char-1" },
      { id: "job-side", status: "completed" },
      adopted,
    );
    expect(patched.characters[0].ref_path).toBe("C:/uploads/front.png");
    expect(patched.characters[0].ref_views.three_quarter).toEqual({
      path: "C:/uploads/side.png",
      url: "/api/uploads/side.png",
      job_id: "job-side",
    });
  });

  it("单张设定图回写只覆盖主参考图，不写入 ref_views", () => {
    const sheetChar = {
      id: "char-1",
      name: "林小凡",
      ref_path: "",
      ref_url: "",
      ref_views: {},
      status: "generating",
      generation_job_id: "job-sheet",
    };
    const patched = patchDramaProjectForJob(
      { ...project, characters: [sheetChar], scenes: [scene] },
      { type: "asset", assetKind: "character", assetView: "front", targetId: "char-1" },
      { id: "job-sheet", status: "completed" },
      { path: "C:/output/asset-sheet.png", url: "/api/output/drama/asset-sheet.png", name: "asset-sheet.png" },
    );
    expect(patched.characters[0].status).toBe("ready");
    expect(patched.characters[0].ref_path).toBe("C:/output/asset-sheet.png");
    expect(patched.characters[0].ref_url).toBe("/api/output/drama/asset-sheet.png");
    expect(patched.characters[0].generation_job_id).toBe("job-sheet");
    expect(patched.characters[0].ref_views).toEqual({});
  });

  it("AI 分镜蓝图转换保留进入/结束状态、衔接、风险与换装字段", () => {
    const shot = shotFromAiBlueprint({
      prompt: "她转身关灯",
      seconds: 5,
      entry_state: "站在门边",
      exit_state: "背对镜头关灯",
      transition: "动作接续",
      risk_flags: ["侧脸或背面", "换装"],
      wardrobe: "黑色雨衣",
    }, 1);
    expect(shot.prompt).toBe("她转身关灯");
    expect(shot.entry_state).toBe("站在门边");
    expect(shot.exit_state).toBe("背对镜头关灯");
    expect(shot.transition).toBe("动作接续");
    expect(shot.risk_flags).toEqual(["侧脸或背面", "换装"]);
    expect(shot.wardrobe).toBe("黑色雨衣");
    expect(shot.anchor).toBe(false);
  });
});

describe("P2 参考图统一中性色温与布光", () => {
  it("按分句剔除戏剧光效、冷暖色偏与时段氛围，保留画风质感与空间陈设", () => {
    expect(stripLightClause("32 岁银白色长发女性，暖黄逆光下肤色偏金，白色薄纱睡裙"))
      .toBe("32 岁银白色长发女性，白色薄纱睡裙");
    expect(sceneRefText(scene.description)).toBe("老洋房客厅与长餐桌，瓷器与酒杯");
    expect(sceneRefText([project.style, scene.style].join("；"))).toContain("柔焦浅景深");
    expect(sceneRefText([project.style, scene.style].join("；"))).not.toContain("暖黄灯光");
  });

  it("角色三视图与场景空镜共用同一中性布光基准，并在负面词排除色偏", () => {
    const character = {
      id: "char-1",
      name: "林小凡",
      appearance: "18 岁黑色短碎发，暖黄侧光勾勒轮廓",
      description: "落魄少年，雨夜中站在巷口",
      style: "冷蓝调肤色，银白低挽发髻",
      wardrobe: "浅灰风衣",
      lock_fields: "左耳银耳钉；右膝绷带",
      ref_path: "",
    };
    const sheetPayload = buildAssetImagePayload(project, character, "character", models);
    const scenePayload = buildAssetImagePayload(project, scene, "scene", models);

    for (const payload of [sheetPayload, scenePayload]) {
      expect(payload.prompt).toContain(DRAMA_REF_NEUTRAL_LIGHTING);
      expect(payload.negative_prompt).toContain(DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE);
      expect(payload.negative_prompt).toContain("冷暖色偏");
      expect(payload.negative_prompt).toContain("彩色氛围光");
    }
    expect(sheetPayload.prompt).toContain("外观：18 岁黑色短碎发");
    expect(sheetPayload.prompt).toContain("人物设定：落魄少年");
    expect(sheetPayload.prompt).toContain("造型风格：银白低挽发髻");
    expect(sheetPayload.prompt).toContain("当前造型：浅灰风衣");
    expect(sheetPayload.prompt).toContain("固定禁改项（四栏必须完全一致）：左耳银耳钉；右膝绷带");
    expect(sheetPayload.prompt).not.toContain("暖黄侧光");
    expect(sheetPayload.prompt).not.toContain("雨夜中站在巷口");
    expect(sheetPayload.prompt).not.toContain("冷蓝调肤色");
    expect(scenePayload.prompt).toContain("空间与陈设：老洋房客厅与长餐桌，瓷器与酒杯");
    expect(scenePayload.prompt).not.toContain("暖色吊灯");
    expect(scenePayload.prompt).not.toContain("雨夜庭院");
    expect(scenePayload.prompt).not.toContain("光线方向、时间与天气氛围明确");
  });
});

describe("QC 关键帧关卡与重抽统计", () => {
  it("高风险镜需关键帧核验，严格模式覆盖全部镜头，可关闭关卡", () => {
    expect(shotRequiresKeyframe({ risk_flags: ["多人同框"] })).toBe(true);
    expect(shotRequiresKeyframe({ risk_flags: ["侧脸或背面"] })).toBe(false);
    expect(shotRequiresKeyframe({ risk_flags: [] }, true)).toBe(true);

    const shots = [
      { id: "s1", prompt: "a", risk_flags: ["手部特写"], keyframe_path: "", review: "" },
      { id: "s2", prompt: "b", risk_flags: [], output_url: "/api/clip.mp4", review: "needs_fix", qc_code: "hand_artifact", rerun_count: 2 },
    ];
    const gate = dramaQcGate({ shots, qc_gate: true });
    expect(gate.ok).toBe(false);
    expect(gate.keyframePending).toEqual([1]);
    expect(gate.needsFix).toEqual([2]);
    expect(gate.errors).toHaveLength(2);

    const passed = dramaQcGate({
      qc_gate: true,
      shots: [
        { ...shots[0], keyframe_path: "C:/kf.png", review: "approved" },
        { ...shots[1], review: "" },
      ],
    });
    expect(passed.ok).toBe(true);
    expect(dramaQcGate({ shots, qc_gate: false }).ok).toBe(false);
    expect(dramaQcGate({ shots: [shots[0]], qc_gate: false }).ok).toBe(true);
  });

  it("审片统计包含重抽次数与原因码分布", () => {
    const stats = dramaReviewStats([
      { review: "approved" },
      { review: "needs_fix", qc_code: "hand_artifact", rerun_count: 2 },
      { review: "needs_fix", qc_code: "identity_drift", rerun_count: 1 },
      { review: "", qc_code: "hand_artifact" },
    ]);
    expect(stats).toMatchObject({
      total: 4, approved: 1, needsFix: 2, unreviewed: 1, reruns: 3,
      reasonCounts: { hand_artifact: 2, identity_drift: 1 },
    });
  });

  it("镜头重跑完成后清空审片状态但保留原因码与重抽次数", () => {
    const project = {
      characters: [],
      scenes: [],
      shots: [{
        id: "s1", prompt: "a", review: "needs_fix", qc_code: "hand_artifact",
        qc_note: "右手多指", rerun_count: 2,
      }],
    };
    const patched = patchDramaProjectForJob(
      project,
      { type: "shot", targetId: "s1" },
      { id: "job-2", status: "completed" },
      { path: "C:/clip.mp4", url: "/api/clip.mp4", name: "clip.mp4" },
    );
    expect(patched.shots[0].review).toBe("");
    expect(patched.shots[0].qc_code).toBe("hand_artifact");
    expect(patched.shots[0].qc_note).toBe("右手多指");
    expect(patched.shots[0].rerun_count).toBe(2);
  });
});

describe("角色多造型（looks）", () => {
  const character = {
    id: "char-gown",
    name: "苏晚",
    appearance: "25 岁年轻女性，鹅蛋脸，肤色白皙",
    hairstyle: "黑色长直发配空气刘海",
    wardrobe: "粉色衬衫 + 黑色百褶短裙",
    lock_fields: "左耳珍珠耳坠",
    ref_path: "C:/output/default-sheet.png",
    looks: [{
      id: "look-gown",
      name: "礼服",
      hairstyle: "黑色大波浪卷发",
      wardrobe: "香槟色露肩缎面礼服",
      ref_path: "",
      ref_url: "",
      status: "draft",
      generation_job_id: "",
      source_job_id: "",
    }],
  };
  const lookProject = { ...project, characters: [character], scenes: [scene] };

  it("额外造型设定图以默认造型为参考，提示词换发型服装并保持身份", () => {
    const payload = buildAssetImagePayload(lookProject, character, "character", models, "look-gown");
    expect(payload.prompt).toContain("造型「礼服」");
    expect(payload.prompt).toContain("发型与妆容：黑色大波浪卷发");
    expect(payload.prompt).toContain("当前造型：香槟色露肩缎面礼服");
    expect(payload.prompt).not.toContain("粉色衬衫 + 黑色百褶短裙");
    expect(payload.prompt).toContain("与参考图为同一角色");
    expect(payload.prompt).toContain("固定禁改项（四栏必须完全一致）：左耳珍珠耳坠");
    expect(payload.drama_label).toContain("苏晚 · 礼服造型");
    expect(payload.refs).toEqual([{ path: "C:/output/default-sheet.png", name: "default-sheet.png", kind: "image" }]);
  });

  it("默认造型设定图使用自身发型服装，不带额外造型提示", () => {
    const payload = buildAssetImagePayload(lookProject, character, "character", models);
    expect(payload.prompt).toContain("发型与妆容：黑色长直发配空气刘海");
    expect(payload.prompt).toContain("当前造型：粉色衬衫 + 黑色百褶短裙");
    expect(payload.prompt).not.toContain("与参考图为同一角色");
    expect(payload.drama_label).toContain("定妆设定图");
  });

  it("镜头绑定造型后提示词改用该造型的发型与服装", () => {
    const shot = {
      id: "s1", prompt: "她转身微笑", seconds: 5, character_ids: ["char-gown"], scene_id: scene.id,
      looks: { "char-gown": "look-gown" },
    };
    const bound = composeShotPrompt(lookProject, shot);
    expect(bound).toContain("发型与妆容：黑色大波浪卷发");
    expect(bound).toContain("当前造型：香槟色露肩缎面礼服");
    expect(bound).not.toContain("粉色衬衫 + 黑色百褶短裙");
    expect(bound).toContain("禁改项（必须保持一致）：左耳珍珠耳坠");
    const fallback = composeShotPrompt(lookProject, { ...shot, looks: {} });
    expect(fallback).toContain("发型与妆容：黑色长直发配空气刘海");
    expect(fallback).toContain("当前造型：粉色衬衫 + 黑色百褶短裙");
  });

  it("未填写可变项时使用内置默认值", () => {
    const shot = { id: "s1", prompt: "她转身", seconds: 5, character_ids: ["char-gown"], scene_id: "" };
    expect(composeShotPrompt(lookProject, shot)).toContain("可变项（允许随剧情变化）：表情、手势、姿态、发丝散落程度");
  });

  it("额外造型任务回写只更新对应造型，不动默认造型", () => {
    const patched = patchDramaProjectForJob(
      lookProject,
      { type: "asset", assetKind: "character", targetId: "char-gown", lookId: "look-gown" },
      { id: "job-gown", status: "completed" },
      { path: "C:/output/gown-sheet.png", url: "/api/output/gown-sheet.png", name: "gown-sheet.png" },
    );
    const patchedChar = patched.characters[0];
    expect(patchedChar.ref_path).toBe("C:/output/default-sheet.png");
    expect(patchedChar.looks[0].ref_path).toBe("C:/output/gown-sheet.png");
    expect(patchedChar.looks[0].status).toBe("ready");
    expect(patchedChar.looks[0].generation_job_id).toBe("job-gown");
    expect(patchedChar.looks[0].source_job_id).toBe("job-gown");
  });
});
