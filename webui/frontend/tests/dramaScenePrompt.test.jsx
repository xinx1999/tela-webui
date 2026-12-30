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

  it("角色定妆图仍保留人物描述与视角要求", () => {
    const character = {
      id: "char-suwan",
      name: "苏晚",
      description: "白夜公馆女主人",
      appearance: "32 岁银白色长发女性，白色薄纱睡裙",
      style: "银白低挽发髻",
      ref_path: "",
    };
    const payload = buildAssetImagePayload(project, character, "character", models);
    expect(payload.prompt).toContain("角色定妆参考图");
    expect(payload.prompt).toContain("银白色长发");
    expect(payload.prompt).toContain("单人清晰可见");
    expect(payload.prompt).toContain("全身构图");
    expect(payload.prompt).toContain("从头顶到脚底");
    expect(payload.negative_prompt).toContain("半身");
    expect(payload.negative_prompt).toContain("裁切");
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

  it("角色定妆图强制全身入镜，并在负面词排除半身与裁切", () => {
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
    for (const cue of ["半身", "胸像", "头像", "裁切", "腿部缺失", "脚部缺失"]) {
      expect(payload.negative_prompt).toContain(cue);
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

  it("角色定妆图固定竖版 3:4，场景图仍跟随项目画幅", () => {
    const character = { id: "char-1", name: "林小凡", appearance: "", description: "", ref_path: "" };
    const charPayload = buildAssetImagePayload(project, character, "character", mixedModels);
    const scenePayload = buildAssetImagePayload(project, scene, "scene", mixedModels);
    expect(charPayload.height).toBeGreaterThan(charPayload.width);
    expect(Math.abs(charPayload.width / charPayload.height - 3 / 4)).toBeLessThan(0.02);
    expect(scenePayload.height).toBeGreaterThan(scenePayload.width);
    expect(Math.abs(scenePayload.width / scenePayload.height - 9 / 16)).toBeLessThan(0.02);
  });

  it("角色定妆图固定正面站姿，排除场景道具但保留随身配件", () => {
    const character = { id: "char-1", name: "林小凡", appearance: "", description: "", ref_path: "" };
    const payload = buildAssetImagePayload(project, character, "character", mixedModels);
    expect(payload.prompt).toContain("正面平视视角");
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

  it("三视图各自带视角姿态与正面参考，并写入作品库标题", () => {
    expect(DRAMA_REF_VIEWS.map((view) => view.id)).toEqual(["front", "three_quarter", "back"]);
    const front = buildAssetImagePayload(charProject, character, "character", models, "front");
    const side = buildAssetImagePayload(charProject, character, "character", models, "three_quarter");
    const back = buildAssetImagePayload(charProject, character, "character", models, "back");
    expect(front.prompt).toContain("正面平视视角");
    expect(side.prompt).toContain("向右转 45°");
    expect(back.prompt).toContain("背对镜头");
    expect(side.prompt).toContain("固定禁改项（各视图必须完全一致）：左耳银耳钉；右膝绷带");
    for (const payload of [front, side, back]) {
      expect(payload.prompt).toContain("当前造型：浅灰风衣");
      expect(payload.drama_label).toContain("林小凡");
    }
    expect(side.drama_label).toContain("45° 侧面全身");
    expect(back.drama_label).toContain("背面全身");
    expect(side.refs).toEqual([{ path: "C:/uploads/front.png", name: "front.png", kind: "image" }]);
    expect(back.refs).toEqual([{ path: "C:/uploads/front.png", name: "front.png", kind: "image" }]);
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

  it("按视图回写参考图，只有正面视图覆盖主参考路径", () => {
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
    const front = buildAssetImagePayload(project, character, "character", models, "front");
    const side = buildAssetImagePayload(project, character, "character", models, "three_quarter");
    const back = buildAssetImagePayload(project, character, "character", models, "back");
    const scenePayload = buildAssetImagePayload(project, scene, "scene", models);

    for (const payload of [front, side, back, scenePayload]) {
      expect(payload.prompt).toContain(DRAMA_REF_NEUTRAL_LIGHTING);
      expect(payload.negative_prompt).toContain(DRAMA_REF_NEUTRAL_LIGHTING_NEGATIVE);
      expect(payload.negative_prompt).toContain("冷暖色偏");
      expect(payload.negative_prompt).toContain("彩色氛围光");
    }
    expect(front.prompt).toContain("外观：18 岁黑色短碎发");
    expect(front.prompt).toContain("人物设定：落魄少年");
    expect(front.prompt).toContain("造型风格：银白低挽发髻");
    expect(front.prompt).toContain("当前造型：浅灰风衣");
    expect(front.prompt).toContain("固定禁改项（各视图必须完全一致）：左耳银耳钉；右膝绷带");
    expect(front.prompt).not.toContain("暖黄侧光");
    expect(front.prompt).not.toContain("雨夜中站在巷口");
    expect(front.prompt).not.toContain("冷蓝调肤色");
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
