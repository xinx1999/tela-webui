import { describe, expect, it } from "vitest";

import {
  buildAssetImagePayload,
  composeShotPrompt,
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
