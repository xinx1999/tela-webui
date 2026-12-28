import { describe, expect, it } from "vitest";

import {
  buildAssetImagePayload,
  buildKeyframePayload,
  composeShotPrompt,
  createDramaProject,
  normalizeDramaDialogue,
  pickDramaImageModel,
  pickDramaVideoModel,
  quickVideoModel,
  sceneSafeText,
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
    for (const cue of ["肤质", "神态", "暧昧", "裙", "笑容", "多人", "群像", "同框", "适合"]) {
      expect(payload.prompt).not.toContain(cue);
    }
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
