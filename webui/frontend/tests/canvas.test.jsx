import { describe, expect, it } from "vitest";

import {
  CANVAS_STEP_OPTIONS,
  buildCanvasImagePayload,
  buildCanvasUpscalePayload,
  buildCanvasVideoPayload,
  canUpscaleAsset,
  resolveCanvasImagePreset,
  resolveCanvasVideoPreset,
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
  ],
  vaes: [],
  upscalers: [],
};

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
    expect(payload.checkpoint).toBe(MODELS.checkpoints[0].path);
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
    expect(payload.checkpoint).toBe(MODELS.checkpoints[1].path);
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
    expect(autoPreset.base.path).toBe(MODELS.checkpoints[0].path);
    expect(autoPreset.steps).toBe(6);

    const preset = resolveCanvasImagePreset(MODELS, { steps: "4" });
    expect(preset.steps).toBe(4);
    expect(preset.base.path).toBe(MODELS.checkpoints[0].path);

    expect(buildCanvasImagePayload({ models: MODELS, prompt: "x", steps: "8" }).steps).toBe(8);

    // 手选 int4 模型：精度、文本编码器、量化参数同步切换
    const overridden = buildCanvasImagePayload({
      models: MODELS,
      prompt: "x",
      checkpoint: MODELS.checkpoints[1].path,
    });
    expect(overridden.checkpoint).toBe(MODELS.checkpoints[1].path);
    expect(overridden.precision).toBe("int4");
    expect(overridden.text_encoder).toBe(MODELS.text_encoders[1].path);
    expect(overridden.quant).toEqual(["dit=w4a8", "text=w4a8"]);
    expect(overridden.steps).toBe(6);
  });

  it("honors explicit steps and manual checkpoint overrides for video", () => {
    expect(CANVAS_STEP_OPTIONS.map((option) => option.value)).toEqual(["", "4", "6", "8"]);
    const auto = resolveCanvasVideoPreset(MODELS, "t2va");
    expect(auto.precision).toBe("int4");
    expect(auto.steps).toBe(4);
    expect(auto.lora?.path).toBe(MODELS.loras[0].path);

    const eight = buildCanvasVideoPayload({ models: MODELS, prompt: "x", steps: "8" });
    expect(eight.steps).toBe(8);
    expect(eight.loras).toEqual([]);

    // 手选 checkpoint：不再自动挂 preset/LoRA，按模型文件名推断精度
    const manual = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      checkpoint: MODELS.checkpoints[0].path,
    });
    expect(manual.checkpoint).toBe(MODELS.checkpoints[0].path);
    expect(manual.precision).toBe("int8");
    expect(manual.loras).toEqual([]);
    expect(manual.preset).toBe("");
    expect(manual.text_encoder).toBe(MODELS.text_encoders[0].path);
    expect(manual.quant).toEqual(["dit=int8", "text=int8"]);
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
