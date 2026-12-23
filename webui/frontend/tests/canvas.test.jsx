import { describe, expect, it } from "vitest";

import {
  CANVAS_STEP_OPTIONS,
  CANVAS_VIDEO_SECONDS,
  buildCanvasImagePayload,
  buildCanvasUpscalePayload,
  buildCanvasVideoPayload,
  canUpscaleAsset,
  filterCheckpointsForMode,
  isCheckpointAllowedForMode,
  resolveCanvasImagePreset,
  resolveCanvasVideoPreset,
  resolveRememberedOptions,
} from "../src/canvasPayload.js";

const MODELS = {
  checkpoints: [
    {
      name: "minimax-h3-image_pruned_int8_convrot.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-image_pruned_int8_convrot.safetensors",
    },
    {
      name: "minimax-h3-fl2va-int4.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-fl2va-int4.safetensors",
    },
    {
      name: "minimax-h3-image_pruned_int4_convrot.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-image_pruned_int4_convrot.safetensors",
    },
    {
      name: "minimax-h3-fl2va-int8.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-fl2va-int8.safetensors",
    },
    {
      name: "ideogram_4.6_int8_convrot.safetensors",
      path: "C:/models/diffusion_models/ideogram_4.6_int8_convrot.safetensors",
    },
  ],
  loras: [
    {
      name: "anyflow2_h3_t2va_33b_4step_bf16.safetensors",
      path: "C:/models/loras/anyflow2_h3_t2va_33b_4step_bf16.safetensors",
    },
  ],
  text_encoders: [
    {
      name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
      path: "C:/models/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    },
    {
      name: "qwen3vl_32b_minimax_h3_int4.safetensors",
      path: "C:/models/text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors",
    },
    {
      name: "qwen3vl_8b_ideogram_int8.safetensors",
      path: "C:/models/text_encoders/qwen3vl_8b_ideogram_int8.safetensors",
    },
  ],
  vaes: [],
  upscalers: [],
};

const IMAGE_INT8 = MODELS.checkpoints[0];
const VIDEO_INT4 = MODELS.checkpoints[1];
const IMAGE_INT4 = MODELS.checkpoints[2];
const VIDEO_INT8 = MODELS.checkpoints[3];
const IDEOGRAM = MODELS.checkpoints[4];

describe("canvas payload builders", () => {
  it("builds an image payload from the H3-Image preset and keeps upstream refs", () => {
    const payload = buildCanvasImagePayload({
      models: MODELS,
      prompt: "  雨夜咖啡馆  ",
      refs: [
        { path: "D:/data/uploads/ref.png", name: "ref.png", kind: "image" },
        { path: "" },
      ],
      aspect: "9:16",
      megapixels: "2",
    });
    expect(payload.mode).toBe("image");
    expect(payload.prompt).toBe("雨夜咖啡馆");
    expect(payload.checkpoint).toBe(IMAGE_INT8.path);
    expect(payload.text_encoder).toBe(MODELS.text_encoders[0].path);
    expect(payload.precision).toBe("int8");
    expect(payload.steps).toBe(6);
    expect(payload.sampler).toBe("euler");
    expect(payload.frames).toBe(1);
    expect(payload.refs).toHaveLength(1);
    expect(payload.width % 32).toBe(0);
    expect(payload.height % 32).toBe(0);
    expect(payload.loras).toEqual([]);
    expect(() => buildCanvasImagePayload({ models: MODELS, prompt: "  " })).toThrow(/提示词/);
    expect(() => buildCanvasImagePayload({ models: { checkpoints: [] }, prompt: "x" })).toThrow(/主模型/);
  });

  it("builds a text-to-video payload using the int4 branch preset", () => {
    const payload = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "镜头缓慢推进",
      seconds: 5,
      aspect: "16:9",
      megapixels: "1",
    });
    expect(payload.mode).toBe("t2va");
    expect(payload.checkpoint).toBe(VIDEO_INT4.path);
    expect(payload.precision).toBe("int4");
    expect(payload.steps).toBe(4);
    expect(payload.loras[0]).toEqual({
      path: MODELS.loras[0].path,
      strength: 1,
      modifier: "branch",
    });
    expect(payload.quant).toEqual(["dit=w4a8", "text=w4a8"]);
    expect(payload.first_frame).toBe("");
    expect(payload.frames).toBe(124);
    expect(payload.audio).toBe("generate");
    expect(payload.watermark_enabled).toBe(true);
  });

  it("switches to fl2va when a first frame is provided", () => {
    const payload = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "从这一帧继续",
      firstFrame: "D:/data/uploads/first.png",
      seconds: 3,
    });
    expect(payload.mode).toBe("fl2va");
    expect(payload.first_frame).toBe("D:/data/uploads/first.png");
    expect(payload.frames).toBe(73);
    expect(payload.refs).toEqual([]);
  });

  it("overrides checkpoint and steps for image generation", () => {
    const autoPreset = resolveCanvasImagePreset(MODELS);
    expect(autoPreset.base.path).toBe(IMAGE_INT8.path);
    expect(autoPreset.steps).toBe(6);

    const preset = resolveCanvasImagePreset(MODELS, { steps: "4" });
    expect(preset.steps).toBe(4);
    expect(preset.base.path).toBe(IMAGE_INT8.path);

    expect(buildCanvasImagePayload({ models: MODELS, prompt: "x", steps: "8" }).steps).toBe(8);

    // 手选 int4 图片模型：精度、文本编码器、量化参数同步切换
    const overridden = buildCanvasImagePayload({
      models: MODELS,
      prompt: "x",
      checkpoint: IMAGE_INT4.path,
    });
    expect(overridden.checkpoint).toBe(IMAGE_INT4.path);
    expect(overridden.precision).toBe("int4");
    expect(overridden.text_encoder).toBe(MODELS.text_encoders[1].path);
    expect(overridden.quant).toEqual(["dit=w4a8", "text=w4a8"]);
    expect(overridden.steps).toBe(6);
  });

  it("honors explicit steps and manual checkpoint overrides for video", () => {
    expect(CANVAS_STEP_OPTIONS.map((option) => option.value)).toEqual(["", "4", "6", "8"]);
    expect(CANVAS_VIDEO_SECONDS).toEqual([3, 5, 8, 10]);
    const auto = resolveCanvasVideoPreset(MODELS, "t2va");
    expect(auto.precision).toBe("int4");
    expect(auto.steps).toBe(4);
    expect(auto.lora?.path).toBe(MODELS.loras[0].path);

    const eight = buildCanvasVideoPayload({ models: MODELS, prompt: "x", steps: "8" });
    expect(eight.steps).toBe(8);
    expect(eight.loras).toEqual([]);
    expect(buildCanvasVideoPayload({ models: MODELS, prompt: "x", steps: "7" }).steps).toBe(7);

    // 手选视频模型：不再自动挂 preset/LoRA，按模型文件名推断精度
    const manual = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      checkpoint: VIDEO_INT8.path,
    });
    expect(manual.checkpoint).toBe(VIDEO_INT8.path);
    expect(manual.precision).toBe("int8");
    expect(manual.loras).toEqual([]);
    expect(manual.preset).toBe("");
    expect(manual.text_encoder).toBe(MODELS.text_encoders[0].path);
    expect(manual.quant).toEqual(["dit=int8", "text=int8"]);
  });

  it("filters checkpoints by generation mode and rejects mismatched manual picks", () => {
    const imageNames = filterCheckpointsForMode(MODELS.checkpoints, "image").map((item) => item.name);
    const videoNames = filterCheckpointsForMode(MODELS.checkpoints, "video").map((item) => item.name);
    expect(imageNames.some((name) => /fl2v/i.test(name))).toBe(false);
    expect(imageNames).toContain(IMAGE_INT8.name);
    expect(imageNames).toContain(IMAGE_INT4.name);
    expect(imageNames).toContain(IDEOGRAM.name);
    expect(videoNames.some((name) => /ideogram|h3-image/i.test(name))).toBe(false);
    expect(videoNames).toContain(VIDEO_INT4.name);
    expect(videoNames).toContain(VIDEO_INT8.name);
    // 无法从名称判断角色的模型两边都保留
    const custom = { name: "custom_ckpt.safetensors", path: "C:/models/custom_ckpt.safetensors" };
    expect(filterCheckpointsForMode([custom], "image")).toHaveLength(1);
    expect(filterCheckpointsForMode([custom], "video")).toHaveLength(1);

    expect(isCheckpointAllowedForMode("", MODELS, "video")).toBe(true);
    expect(isCheckpointAllowedForMode(VIDEO_INT8.path, MODELS, "image")).toBe(false);
    expect(isCheckpointAllowedForMode(IMAGE_INT8.path, MODELS, "video")).toBe(false);
    expect(isCheckpointAllowedForMode(IDEOGRAM.path, MODELS, "video")).toBe(false);
    expect(isCheckpointAllowedForMode(VIDEO_INT8.path, MODELS, "video")).toBe(true);

    expect(() => resolveCanvasImagePreset(MODELS, { checkpoint: VIDEO_INT4.path })).toThrow(/仅支持视频/);
    expect(() => resolveCanvasVideoPreset(MODELS, "t2va", { checkpoint: IMAGE_INT8.path })).toThrow(/仅支持图片/);
    expect(() => resolveCanvasVideoPreset(MODELS, "t2va", { checkpoint: IDEOGRAM.path })).toThrow(/仅支持图片/);
    expect(() => resolveCanvasImagePreset(MODELS, { checkpoint: "C:/models/gone.safetensors" })).toThrow(/不在模型列表/);
  });

  it("uses the Ideogram 12-step recipe when Ideogram is selected or is the only image model", () => {
    const preset = resolveCanvasImagePreset(MODELS, { checkpoint: IDEOGRAM.path });
    expect(preset.kind).toBe("ideogram");
    expect(preset.steps).toBe(12);
    expect(preset.precision).toBe("int8");
    expect(preset.quant).toBe("");
    expect(preset.recipe.sampler).toBe("euler");
    expect(preset.recipe.cfg).toBe(1);
    expect(preset.textEncoder.path).toBe(MODELS.text_encoders[2].path);

    const payload = buildCanvasImagePayload({ models: MODELS, prompt: "x", checkpoint: IDEOGRAM.path });
    expect(payload.steps).toBe(12);
    expect(payload.quant).toEqual([]);
    expect(payload.text_encoder).toBe(MODELS.text_encoders[2].path);

    // 显式步数优先于 Ideogram 默认 12 步
    expect(resolveCanvasImagePreset(MODELS, { checkpoint: IDEOGRAM.path, steps: "6" }).steps).toBe(6);

    // 没有 H3-Image 模型时，自动预设回退到 Ideogram
    const noH3 = {
      ...MODELS,
      checkpoints: MODELS.checkpoints.filter((item) => !/h3[-_]image/i.test(item.name)),
    };
    const auto = resolveCanvasImagePreset(noH3);
    expect(auto.kind).toBe("ideogram");
    expect(auto.base.path).toBe(IDEOGRAM.path);
    expect(auto.steps).toBe(12);
  });

  it("validates remembered generation options before reusing them", () => {
    const stored = {
      image: { checkpoint: IMAGE_INT4.path, steps: "8", aspect: "4:3", seconds: 9 },
      video: { checkpoint: VIDEO_INT4.path, steps: "7", aspect: "bad", seconds: 8 },
    };
    expect(resolveRememberedOptions("image", stored, MODELS)).toEqual({
      checkpoint: IMAGE_INT4.path,
      steps: "8",
      aspect: "4:3",
      megapixels: "4",
      seconds: 5,
    });
    expect(resolveRememberedOptions("video", stored, MODELS)).toEqual({
      checkpoint: VIDEO_INT4.path,
      steps: "7",
      aspect: "16:9",
      megapixels: "1",
      seconds: 8,
    });
    // 记错的模式（视频模型存进图片记忆）或模型已被移除：丢弃 checkpoint，步数默认 6
    expect(resolveRememberedOptions("image", { image: { checkpoint: VIDEO_INT4.path, aspect: "21:9", megapixels: "16" } }, MODELS))
      .toEqual({ checkpoint: "", steps: "6", aspect: "21:9", megapixels: "16", seconds: 5 });
    expect(resolveRememberedOptions("video", { video: { checkpoint: "C:/models/gone.safetensors" } }, MODELS))
      .toEqual({ checkpoint: "", steps: "6", aspect: "16:9", megapixels: "1", seconds: 5 });
    expect(resolveRememberedOptions("image", null, MODELS)).toEqual({
      checkpoint: "",
      steps: "6",
      aspect: "1:1",
      megapixels: "4",
      seconds: 5,
    });
    expect(resolveRememberedOptions("video", {}, MODELS)).toEqual({
      checkpoint: "",
      steps: "6",
      aspect: "16:9",
      megapixels: "1",
      seconds: 5,
    });
  });

  it("sends first_frame and last_frame only when two upstream images are given", () => {
    const both = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      firstFrame: "D:/data/uploads/a.png",
      lastFrame: "D:/data/uploads/b.png",
      seconds: 3,
    });
    expect(both.mode).toBe("fl2va");
    expect(both.first_frame).toBe("D:/data/uploads/a.png");
    expect(both.last_frame).toBe("D:/data/uploads/b.png");
    expect(both.frames).toBe(73);

    const single = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      firstFrame: "D:/data/uploads/a.png",
    });
    expect(single.mode).toBe("fl2va");
    expect(single.first_frame).toBe("D:/data/uploads/a.png");
    expect(single.last_frame).toBe("");

    // 只有尾帧时兜底为首帧，避免 fl2va 缺首帧
    const onlyLast = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      lastFrame: "D:/data/uploads/b.png",
    });
    expect(onlyLast.mode).toBe("fl2va");
    expect(onlyLast.first_frame).toBe("D:/data/uploads/b.png");
    expect(onlyLast.last_frame).toBe("");
  });

  it("builds a relayvsr upscale payload and guards unsupported assets", () => {
    const payload = buildCanvasUpscalePayload({
      source: "D:/data/uploads/a.png",
      sourceName: "a.png",
      sourceUrl: "/api/uploads/a.png",
    });
    expect(payload.kind).toBe("upscale");
    expect(payload.upscaler).toBe("relayvsr");
    expect(payload.scale).toBe("2");
    expect(payload.source).toBe("D:/data/uploads/a.png");
    expect(() => buildCanvasUpscalePayload({ source: "" })).toThrow(/源文件/);
    expect(canUpscaleAsset({ url: "/api/uploads/a.png", name: "a.png", media: "image" })).toBe(true);
    expect(canUpscaleAsset({ url: "/api/uploads/a.mp3", name: "a.mp3", media: "image" })).toBe(false);
    expect(canUpscaleAsset({ url: "", name: "a.png", media: "image" })).toBe(false);
  });
});
