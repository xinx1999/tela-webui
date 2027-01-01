import { describe, expect, it } from "vitest";
import { quickVideoModel } from "../src/drama/dramaHelpers.js";

import {
  CANVAS_STEP_OPTIONS,
  CANVAS_VIDEO_MODES,
  CANVAS_VIDEO_SECONDS,
  buildCanvasImagePayload,
  buildCanvasUpscalePayload,
  buildCanvasVideoPayload,
  canUpscaleAsset,
  canvasCheckpointGroups,
  canvasJobDisplayTitle,
  canvasPresetSummary,
  checkpointLabel,
  checkpointSizeLabel,
  filterCheckpointsForMode,
  isCheckpointAllowedForMode,
  isRef2vaSwapModel,
  resolveCanvasImagePreset,
  resolveCanvasVideoMode,
  resolveCanvasVideoPreset,
  resolveRememberedOptions,
} from "../src/canvas/canvasPayload.js";
import {
  canvasRefRole,
  duplicateCanvasSubgraph,
  orderedUpstreamImageNodes,
  upstreamNodeIds,
  upstreamPrompt,
} from "../src/canvas/canvasModel.js";
import {
  canvasExportFilename,
  canvasExportPayload,
  parseCanvasImport,
} from "../src/canvas/canvasExport.js";
import {
  assignMentionToken,
  filterAtCandidates,
  findAtTrigger,
  insertMentionAt,
  pruneMentions,
  resolveCanvasMentions,
} from "../src/canvas/canvasMentions.js";
import {
  buildGenMeta,
  buildRetryPayload,
  findMissingGenMetaInputs,
  isGenMetaInputsStale,
  snapshotInputsFromImages,
} from "../src/canvas/canvasGenMeta.js";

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
  it("uses project and card names as the library display title", () => {
    const displayTitle = canvasJobDisplayTitle(
      "雨夜画布",
      "02｜视频 · 5秒",
      { groupTitle: "02｜雨夜重逢", nodeType: "video" },
    );
    expect(displayTitle).toBe("第 2 镜「雨夜重逢」 · 视频 · 雨夜画布");
    expect(buildCanvasImagePayload({
      models: MODELS,
      prompt: "关键帧",
      displayTitle,
    }).display_title).toBe(displayTitle);
    expect(buildCanvasVideoPayload({
      models: MODELS,
      prompt: "缓慢推进",
      displayTitle,
    }).display_title).toBe(displayTitle);
    expect(canvasJobDisplayTitle(
      "雨夜画布",
      "人物锚点｜主角",
      { groupTitle: "人物锚点｜先建主角", nodeType: "image" },
    )).toBe("人物锚点｜主角 · 雨夜画布");
  });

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
    expect(payload.quant).toEqual(["dit=w4a8"]);
    expect(payload.first_frame).toBe("");
    expect(payload.frames).toBe(124);
    expect(payload.audio).toBe("generate");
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
    expect(overridden.quant).toEqual(["dit=w4a8"]);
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

    // 手选视频模型：仍按步数挂 LoRA/预设配方，仅替换主模型与精度相关参数
    const manual = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      checkpoint: VIDEO_INT8.path,
      steps: "4",
    });
    expect(manual.checkpoint).toBe(VIDEO_INT8.path);
    expect(manual.precision).toBe("int8");
    expect(manual.loras).toEqual([{
      path: MODELS.loras[0].path,
      strength: 1,
      modifier: "fold",
    }]);
    expect(manual.preset).toBe("anyflow2-t2va");
    expect(manual.steps).toBe(4);
    expect(manual.text_encoder).toBe(MODELS.text_encoders[0].path);
    expect(manual.quant).toEqual(["dit=int8"]);

    // 手选 INT4 主模型时避开含 fold LoRA 的内置 preset，改用 :branch
    const manualInt4 = buildCanvasVideoPayload({
      models: MODELS,
      prompt: "x",
      checkpoint: VIDEO_INT4.path,
      steps: "4",
    });
    expect(manualInt4.precision).toBe("int4");
    expect(manualInt4.preset).toBe("");
    expect(manualInt4.loras).toEqual([{
      path: MODELS.loras[0].path,
      strength: 1,
      modifier: "branch",
    }]);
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
      gen_mode: "",
    });
    expect(resolveRememberedOptions("video", stored, MODELS)).toEqual({
      checkpoint: VIDEO_INT4.path,
      steps: "7",
      aspect: "16:9",
      megapixels: "1",
      seconds: 8,
      gen_mode: "",
    });
    // 记错的模式（视频模型存进图片记忆）或模型已被移除：丢弃 checkpoint，步数默认 6
    expect(resolveRememberedOptions("image", { image: { checkpoint: VIDEO_INT4.path, aspect: "21:9", megapixels: "16" } }, MODELS))
      .toEqual({ checkpoint: "", steps: "6", aspect: "21:9", megapixels: "16", seconds: 5, gen_mode: "" });
    expect(resolveRememberedOptions("video", { video: { checkpoint: "C:/models/gone.safetensors" } }, MODELS))
      .toEqual({ checkpoint: "", steps: "6", aspect: "16:9", megapixels: "1", seconds: 5, gen_mode: "" });
    expect(resolveRememberedOptions("image", null, MODELS)).toEqual({
      checkpoint: "",
      steps: "6",
      aspect: "1:1",
      megapixels: "4",
      seconds: 5,
      gen_mode: "",
    });
    expect(resolveRememberedOptions("video", { video: { gen_mode: "ref2va" } }, MODELS)).toEqual({
      checkpoint: "",
      steps: "6",
      aspect: "16:9",
      megapixels: "1",
      seconds: 5,
      gen_mode: "ref2va",
    });
    // 记忆的多图参考模式必须连同手选的 Ref2VA 主模型一起恢复；未选多图参考时则不恢复它
    const ref2vaCheckpoint = {
      name: "minimax-h3-ref2va-int4.safetensors",
      path: "C:/models/minimax-h3-ref2va-int4.safetensors",
    };
    const withRef2va = { ...MODELS, checkpoints: [...MODELS.checkpoints, ref2vaCheckpoint] };
    expect(resolveRememberedOptions("video", {
      video: { checkpoint: ref2vaCheckpoint.path, gen_mode: "ref2va" },
    }, withRef2va)).toEqual({
      checkpoint: ref2vaCheckpoint.path,
      steps: "6",
      aspect: "16:9",
      megapixels: "1",
      seconds: 5,
      gen_mode: "ref2va",
    });
    expect(resolveRememberedOptions("video", {
      video: { checkpoint: ref2vaCheckpoint.path, gen_mode: "" },
    }, withRef2va).checkpoint).toBe("");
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

  it("excludes ref2va swap models from canvas and labels checkpoints semantically", () => {
    const swapInt4 = {
      name: "minimax-h3-ref2va-int4.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-ref2va-int4.safetensors",
      size: 11773628456,
    };
    const swapInt8 = {
      name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      path: "C:/models/diffusion_models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      size: 20967647456,
    };
    const withSwaps = { ...MODELS, checkpoints: [...MODELS.checkpoints, swapInt4, swapInt8] };

    expect(isRef2vaSwapModel(swapInt4)).toBe(true);
    expect(isRef2vaSwapModel(swapInt8)).toBe(true);
    expect(isRef2vaSwapModel(VIDEO_INT4)).toBe(false);
    expect(filterCheckpointsForMode(withSwaps.checkpoints, "video").map((item) => item.name))
      .not.toContain(swapInt4.name);
    // INT8 视频统一使用 Singularity Ref2VA，画布各视频模式均允许它。
    expect(filterCheckpointsForMode(withSwaps.checkpoints, "video").map((item) => item.name))
      .toContain(swapInt8.name);
    expect(isCheckpointAllowedForMode(swapInt4.path, withSwaps, "video")).toBe(false);
    expect(isCheckpointAllowedForMode(swapInt8.path, withSwaps, "video")).toBe(true);
    expect(() => resolveCanvasVideoPreset(withSwaps, "t2va", { checkpoint: swapInt4.path }))
      .toThrow(/多图参考/);
    expect(resolveCanvasVideoPreset(withSwaps, "t2va", { checkpoint: swapInt8.path }).precision)
      .toBe("int8");
    expect(quickVideoModel(withSwaps, "int8", 6).checkpoint).toBe(swapInt8.path);

    expect(checkpointLabel(IMAGE_INT8)).toBe("H3-Image");
    expect(checkpointLabel(IDEOGRAM)).toBe("Ideogram 4.6");
    expect(checkpointLabel(swapInt8)).toBe("Singularity v1.3 Ref2VA");
    expect(checkpointSizeLabel({ size: 11773628456 })).toBe("11 GB");
    expect(checkpointSizeLabel({ size: 0 })).toBe("");

    // 两个 Singularity Ref2VA 变体必须能区分，且下拉不再出现「换人」字样
    const singularityV3 = {
      name: "Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_pruned_int8_convrot.safetensors",
      path: "C:/models/diffusion_models/Minimax-h3_SingularityV3_x_10ErosMaxRaw_ref2va_pruned_int8_convrot.safetensors",
      size: 21054892664,
    };
    expect(checkpointLabel(singularityV3)).toBe("Singularity V3 10ErosMaxRaw Ref2VA");
    expect(checkpointLabel(singularityV3)).not.toBe(checkpointLabel(swapInt8));
    expect(checkpointLabel(swapInt8)).not.toContain("换人");
    expect(checkpointLabel({ name: "minimax-h3-ref2va-int4.safetensors" })).toBe("H3 Ref2VA");

    const groups = canvasCheckpointGroups(withSwaps.checkpoints, "video");
    expect(groups.map((group) => group.label)).toEqual(["INT4 低显存", "INT8 高画质"]);
    const allItems = groups.flatMap((group) => group.items);
    expect(allItems.some((item) => item.value === swapInt4.path)).toBe(false);
    expect(allItems.find((item) => item.value === VIDEO_INT4.path).text)
      .toContain("H3 FL2VA · INT4");
    expect(allItems.find((item) => item.value === VIDEO_INT4.path).title)
      .toContain(VIDEO_INT4.path);
  });

  it("shows effective config summary and keeps step-based LoRA on manual checkpoints", () => {
    const auto = resolveCanvasVideoPreset(MODELS, "t2va");
    const autoSummary = canvasPresetSummary(MODELS, auto);
    expect(autoSummary.main).toContain("INT4");
    expect(autoSummary.detail).toContain("AnyFlow2 4 步");
    expect(autoSummary.detail).toContain("dit=w4a8");
    expect(autoSummary.manualNote).toBe("");

    const manual = resolveCanvasVideoPreset(MODELS, "t2va", {
      checkpoint: VIDEO_INT8.path,
      steps: "4",
    });
    const manualSummary = canvasPresetSummary(MODELS, manual);
    expect(manualSummary.main).toContain("INT8");
    expect(manualSummary.detail).toContain("AnyFlow2 4 步");
    expect(manualSummary.detail).not.toContain("无加速 LoRA");
    expect(manualSummary.manualNote).toBe("");

    const imageManual = resolveCanvasImagePreset(MODELS, { checkpoint: IMAGE_INT4.path });
    expect(imageManual.manualNote).toContain("不套用自动预设");
  });

  it("picks LoRA by 4/6/8 steps even when the main checkpoint is chosen manually", () => {
    const singularity = {
      name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      path: "C:/models/diffusion_models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
    };
    const fullLoras = [
      ...MODELS.loras,
      { name: "anyflow2_h3_ref2va_33b_4step_bf16.safetensors", path: "C:/models/loras/anyflow2_h3_ref2va_33b_4step_bf16.safetensors" },
      { name: "pika_h3_flex_fl2va_v1_bf16.safetensors", path: "C:/models/loras/pika_h3_flex_fl2va_v1_bf16.safetensors" },
      { name: "pika_h3_flex_ref2va_v1_bf16.safetensors", path: "C:/models/loras/pika_h3_flex_ref2va_v1_bf16.safetensors" },
      { name: "minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", path: "C:/models/loras/minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors" },
      { name: "minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors", path: "C:/models/loras/minimax_h3_ref2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors" },
    ];
    const richModels = {
      ...MODELS,
      checkpoints: [...MODELS.checkpoints, singularity],
      loras: fullLoras,
    };

    const expectedBySteps = {
      "4": { mode: "fl2va", name: /anyflow2_h3_t2va.*4step/, preset: "anyflow2-t2va", sampler: "euler" },
      "6": { mode: "fl2va", name: /pika_h3_flex_fl2va/, preset: "", sampler: "lcm" },
      "8": { mode: "fl2va", name: /fl2v_turbo_8step/, preset: "", sampler: "euler" },
      "4-ref": { mode: "ref2va", name: /anyflow2_h3_ref2va.*4step/, preset: "anyflow2-ref2va", sampler: "euler" },
      "6-ref": { mode: "ref2va", name: /pika_h3_flex_ref2va/, preset: "", sampler: "lcm" },
      "8-ref": { mode: "ref2va", name: /ref2v_turbo_8step/, preset: "", sampler: "euler" },
    };
    for (const [key, expected] of Object.entries(expectedBySteps)) {
      const steps = key.slice(0, 1);
      const payload = buildCanvasVideoPayload({
        models: richModels,
        prompt: "x",
        genMode: expected.mode,
        refs: expected.mode === "ref2va" ? [{ path: "D:/data/uploads/a.png" }] : [],
        checkpoint: singularity.path,
        steps,
      });
      expect(payload.checkpoint).toBe(singularity.path);
      expect(payload.precision).toBe("int8");
      expect(payload.steps).toBe(Number(steps));
      expect(payload.sampler).toBe(expected.sampler);
      expect(payload.preset).toBe(expected.preset);
      expect(payload.loras).toHaveLength(1);
      expect(payload.loras[0].path).toMatch(expected.name);
      expect(payload.loras[0].modifier).toBe("fold");
    }
  });

  it("supports ref2va multi-image reference mode on video nodes", () => {
    const ref2vaInt4 = {
      name: "minimax-h3-ref2va-int4.safetensors",
      path: "C:/models/diffusion_models/minimax-h3-ref2va-int4.safetensors",
      size: 11773628456,
    };
    const ref2vaLora = {
      name: "anyflow2_h3_ref2va_33b_4step_bf16.safetensors",
      path: "C:/models/loras/anyflow2_h3_ref2va_33b_4step_bf16.safetensors",
    };
    const withRef2va = {
      ...MODELS,
      checkpoints: [...MODELS.checkpoints, ref2vaInt4],
      loras: [...MODELS.loras, ref2vaLora],
    };
    const refs = [
      { path: "D:/data/uploads/a.png", name: "a.png", kind: "image" },
      { path: "D:/data/uploads/b.png", name: "b.png", kind: "image" },
      { path: "D:/data/uploads/c.png", name: "c.png", kind: "image" },
    ];

    expect(CANVAS_VIDEO_MODES.map((item) => item.value)).toEqual(["", "t2va", "fl2va", "ref2va"]);
    expect(resolveCanvasVideoMode("", 0)).toBe("t2va");
    expect(resolveCanvasVideoMode("", 2)).toBe("fl2va");
    expect(resolveCanvasVideoMode("ref2va", 0)).toBe("ref2va");
    expect(resolveCanvasVideoMode("t2va", 3)).toBe("t2va");

    const payload = buildCanvasVideoPayload({
      models: withRef2va,
      prompt: "让三人同框",
      refs,
      genMode: "ref2va",
    });
    expect(payload.mode).toBe("ref2va");
    expect(payload.refs).toHaveLength(3);
    expect(payload.first_frame).toBe("");
    expect(payload.last_frame).toBe("");
    expect(payload.checkpoint).toBe(ref2vaInt4.path);
    expect(payload.precision).toBe("int4");
    expect(payload.steps).toBe(4);
    expect(payload.loras[0].path).toBe(ref2vaLora.path);
    expect(payload.loras[0].modifier).toBe("branch");

    // 多图参考至少要有一张参考图；手选非 Ref2VA 模型被拒绝
    expect(() => buildCanvasVideoPayload({ models: withRef2va, prompt: "x", genMode: "ref2va" }))
      .toThrow(/至少需要连接一张上游图片/);
    expect(() => resolveCanvasVideoPreset(withRef2va, "ref2va", { checkpoint: VIDEO_INT4.path }))
      .toThrow(/需要 Ref2VA 主模型/);

    // 模型下拉按模式切换：ref2va 只列 Ref2VA 模型，fl2va/t2va 排除它
    const refGroups = canvasCheckpointGroups(withRef2va.checkpoints, "video", "ref2va");
    expect(refGroups.flatMap((group) => group.items).map((item) => item.value))
      .toEqual([ref2vaInt4.path]);
    expect(isCheckpointAllowedForMode(ref2vaInt4.path, withRef2va, "video", "ref2va")).toBe(true);
    expect(isCheckpointAllowedForMode(ref2vaInt4.path, withRef2va, "video", "fl2va")).toBe(false);

    // 显式 t2va 忽略上游图片
    const t2va = buildCanvasVideoPayload({
      models: withRef2va,
      prompt: "x",
      firstFrame: "D:/data/uploads/a.png",
      genMode: "t2va",
    });
    expect(t2va.mode).toBe("t2va");
    expect(t2va.first_frame).toBe("");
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

describe("canvas upstream image order", () => {
  const imgNode = (id) => ({
    id,
    type: "image",
    title: id,
    asset: {
      media: "image",
      url: `/api/uploads/${id}.png`,
      path: `D:/uploads/${id}.png`,
      name: `${id}.png`,
    },
  });
  const edge = (from, to) => ({ id: `edge-${from}-${to}`, from, to });
  const target = { id: "target", type: "video" };

  it("follows edge creation order instead of node array order", () => {
    const nodes = [imgNode("A"), imgNode("B"), imgNode("C"), target];
    const edges = [edge("C", "target"), edge("A", "target"), edge("B", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target").map((node) => node.id))
      .toEqual(["C", "A", "B"]);
  });

  it("applies explicit ref_order and appends newly connected cards", () => {
    const nodes = [imgNode("A"), imgNode("B"), imgNode("C"), target];
    const edges = [edge("C", "target"), edge("A", "target"), edge("B", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target", ["B", "C"]).map((node) => node.id))
      .toEqual(["B", "C", "A"]);
  });

  it("ignores stale ids from removed edges and assets without url", () => {
    const nodes = [
      imgNode("A"),
      imgNode("B"),
      { ...imgNode("C"), asset: { media: "image", url: "", path: "", name: "" } },
      target,
    ];
    const edges = [edge("A", "target"), edge("B", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target", ["B", "C", "A"]).map((node) => node.id))
      .toEqual(["B", "A"]);
  });

  it("walks multi-hop upstream along edges and labels roles", () => {
    const nodes = [
      imgNode("A"), imgNode("B"), imgNode("D"),
      { id: "mid", type: "image" }, target,
    ];
    const edges = [
      edge("mid", "target"), edge("B", "target"),
      edge("D", "mid"), edge("A", "mid"),
    ];
    expect(orderedUpstreamImageNodes(nodes, edges, "target").map((node) => node.id))
      .toEqual(["B", "D", "A"]);
    expect([0, 1, 2].map((index) => canvasRefRole(index, "video", "fl2va")))
      .toEqual(["首帧", "尾帧", "忽略"]);
    expect(canvasRefRole(2, "video", "ref2va")).toBe("参考 3");
    expect(canvasRefRole(0, "video", "t2va")).toBe("不使用");
    expect(canvasRefRole(1, "image")).toBe("参考 2");
  });
});

describe("canvas duplicate subgraph with internal edges", () => {
  const node = (id, extras = {}) => ({
    id, type: "image", title: id, x: 10, y: 20, width: 100, height: 100,
    options: {}, ...extras,
  });
  const edge = (from, to) => ({ id: `edge-${from}-${to}`, from, to });

  it("copies selected nodes with internal edges only and remaps ids", () => {
    const nodes = [node("A"), node("B"), node("C"), node("X")];
    const edges = [edge("A", "B"), edge("B", "C"), edge("A", "X"), edge("X", "B")];
    const { nodes: copies, edges: internal, idMap } = duplicateCanvasSubgraph(
      nodes, edges, ["A", "B", "C"], 36
    );
    expect(copies.map((item) => item.id)).toEqual(["A", "B", "C"].map((id) => idMap.get(id)));
    expect(new Set(copies.map((item) => item.id)).size).toBe(3);
    expect(copies.every((item) => !["A", "B", "C", "X"].includes(item.id))).toBe(true);
    expect(copies[0].x).toBe(46);
    expect(copies[0].title).toBe("A 副本");
    expect(internal).toHaveLength(2);
    expect(internal.map((item) => [item.from, item.to]))
      .toEqual([[idMap.get("A"), idMap.get("B")], [idMap.get("B"), idMap.get("C")]]);
  });

  it("remaps explicit ref_order inside the copied subgraph", () => {
    const nodes = [
      node("A"), node("B"), node("X"),
      node("V", {
        type: "video",
        options: {
          ref_order: ["B", "A", "X"],
          mentions: [
            { token: "@图1", nodeId: "B", kind: "image" },
            { token: "@图2", nodeId: "X", kind: "image" },
          ],
        },
      }),
    ];
    const edges = [edge("A", "V"), edge("B", "V"), edge("X", "V")];
    const { nodes: copies, idMap } = duplicateCanvasSubgraph(nodes, edges, ["A", "B", "V"], 0);
    const copiedVideo = copies.find((item) => item.id === idMap.get("V"));
    expect(copiedVideo.options.ref_order)
      .toEqual([idMap.get("B"), idMap.get("A")]);
    // 副本内被引用的 B 重映射为新 id；副本外的 X 保持原绑定由提交时上游校验兜底。
    expect(copiedVideo.options.mentions).toEqual([
      { token: "@图1", nodeId: idMap.get("B"), kind: "image" },
      { token: "@图2", nodeId: "X", kind: "image" },
    ]);
  });

  it("returns empty when no copyable cards are selected", () => {
    const nodes = [node("A"), { id: "G", type: "group", group_members: ["A"] }];
    expect(duplicateCanvasSubgraph(nodes, [], ["G"], 36))
      .toEqual({ nodes: [], edges: [], idMap: new Map() });
  });
});

describe("canvas group as generation input", () => {
  const image = (id) => ({
    id, type: "image", title: id,
    asset: {
      media: "image", url: `/api/uploads/${id}.png`,
      path: `D:/uploads/${id}.png`, name: `${id}.png`,
    },
  });
  const text = (id, value) => ({ id, type: "text", text: value });
  const edge = (from, to) => ({ id: `edge-${from}-${to}`, from, to });

  it("expands group members in group_members order along the connection", () => {
    const nodes = [
      image("A"), image("B"), image("C"),
      { id: "G", type: "group", group_members: ["B", "A", "C"] },
      { id: "target", type: "video" },
    ];
    const edges = [edge("G", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target").map((item) => item.id))
      .toEqual(["B", "A", "C"]);
    expect(upstreamNodeIds(edges, "target", nodes)).toEqual(["B", "A", "C"]);
  });

  it("keeps group order relative to other connected cards and respects ref_order", () => {
    const nodes = [
      image("A"), image("B"), image("X"),
      { id: "G", type: "group", group_members: ["B", "A"] },
      { id: "target", type: "video" },
    ];
    const edges = [edge("G", "target"), edge("X", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target").map((item) => item.id))
      .toEqual(["B", "A", "X"]);
    expect(orderedUpstreamImageNodes(nodes, edges, "target", ["X", "A"]).map((item) => item.id))
      .toEqual(["X", "A", "B"]);
  });

  it("collects text inside a connected group into the prompt", () => {
    const nodes = [
      { ...text("T1", "第一句"), y: 10 },
      { ...text("T2", "第二句"), y: 20 },
      { id: "G", type: "group", group_members: ["T2", "T1"] },
      { id: "target", type: "video" },
    ];
    const edges = [edge("G", "target")];
    expect(upstreamPrompt(nodes, edges, "target")).toBe("第一句\n\n第二句");
  });

  it("deduplicates members connected both via group and directly", () => {
    const nodes = [
      image("A"), image("B"),
      { id: "G", type: "group", group_members: ["A", "B"] },
      { id: "target", type: "video" },
    ];
    const edges = [edge("G", "target"), edge("B", "target")];
    expect(orderedUpstreamImageNodes(nodes, edges, "target").map((item) => item.id))
      .toEqual(["A", "B"]);
  });
});

describe("canvas JSON export and import payload", () => {
  it("exports a safe filename and keeps options, ref_order and group edges", () => {
    expect(canvasExportFilename("雨夜/分镜: v1?")).toBe("雨夜_分镜_ v1.json");
    expect(canvasExportFilename("   ")).toBe("未命名画布.json");

    const project = {
      schema: 1,
      id: "canvas-1",
      title: "雨夜分镜",
      viewport: { x: 12, y: -30, zoom: 0.8 },
      created_at: "2026-12-24T00:00:00Z",
      nodes: [
        { id: "A", type: "image", asset: { media: "image", url: "/api/uploads/a.png" } },
        { id: "G", type: "group", group_members: ["A"] },
        {
          id: "V",
          type: "video",
          options: { gen_mode: "ref2va", megapixels: "1.5", ref_order: ["A"] },
        },
      ],
      edges: [{ id: "e1", from: "G", to: "V" }],
    };
    const exported = canvasExportPayload(project);
    expect(exported.schema).toBe(1);
    expect(exported.id).toBe("canvas-1");
    expect(exported.viewport).toEqual(project.viewport);
    expect(exported.created_at).toBe(project.created_at);
    expect(exported.nodes[2].options).toEqual({ gen_mode: "ref2va", megapixels: "1.5", ref_order: ["A"] });
    expect(exported.edges).toEqual([{ id: "e1", from: "G", to: "V" }]);
    // 导出是浅拷贝，改动导出结构不会污染当前画布。
    exported.nodes[0].id = "changed";
    expect(project.nodes[0].id).toBe("A");
  });

  it("imports a backup as a new project without keeping its id", () => {
    const text = JSON.stringify({
      schema: 1,
      id: "canvas-old",
      title: "备份画布",
      viewport: { x: 5, y: 6, zoom: 1.2 },
      nodes: [
        { id: "A", type: "image" },
        { id: "V", type: "video", options: { gen_mode: "ref2va", megapixels: "1.5", ref_order: ["A"] } },
      ],
      edges: [{ from: "A", to: "V" }],
    });
    const parsed = parseCanvasImport(text);
    expect(parsed.ok).toBe(true);
    expect(parsed.project.id).toBe("");
    expect(parsed.project.title).toBe("备份画布");
    expect(parsed.project.viewport).toEqual({ x: 5, y: 6, zoom: 1.2 });
    expect(parsed.project.nodes[1].options.ref_order).toEqual(["A"]);
    expect(parsed.project.edges).toEqual([{ from: "A", to: "V" }]);
  });

  it("rejects malformed JSON and non-canvas structures", () => {
    expect(parseCanvasImport("{not json").ok).toBe(false);
    expect(parseCanvasImport("[]").ok).toBe(false);
    expect(parseCanvasImport('{"title":"无节点"}').ok).toBe(false);
    expect(parseCanvasImport('{"nodes":[],"edges":"bad"}').ok).toBe(false);
  });
});

describe("canvas @ mentions", () => {
  const img = (id, url = `/api/uploads/${id}.png`) => ({
    id, type: "image", asset: { media: "image", url, path: `D:/uploads/${id}.png` },
  });
  const edge = (from, to) => ({ id: `e-${from}-${to}`, from, to });

  it("detects @ trigger without misfiring on emails and prunes stale bindings", () => {
    expect(findAtTrigger("你好 @参", 5)).toEqual({ start: 3, end: 5, query: "参" });
    expect(findAtTrigger("contact a@b.com", 9)).toBeNull();
    expect(pruneMentions("保留 @图1 和 @图10", [
      { token: "@图1", nodeId: "A", kind: "image" },
      { token: "@图2", nodeId: "B", kind: "image" },
    ])).toEqual([{ token: "@图1", nodeId: "A", kind: "image" }]);
  });

  it("assigns unique tokens and inserts them at the @ trigger", () => {
    const existing = [{ token: "@图1", nodeId: "A", kind: "image" }];
    expect(assignMentionToken("image", "A", "@图1 场景", existing)).toBe("@图1");
    expect(assignMentionToken("image", "B", "@图1 场景", existing)).toBe("@图2");
    const inserted = insertMentionAt("参考 @参 完成", 5, "@图2");
    expect(inserted.text).toBe("参考 @图2 完成");
    expect(inserted.text.slice(0, inserted.caret)).toBe("参考 @图2");
  });

  it("resolves explicit @ images in mention order and rewrites prompt labels", () => {
    const nodes = [img("A"), img("B"), img("C"), { id: "V", type: "video" }];
    const edges = [edge("A", "V"), edge("B", "V"), edge("C", "V")];
    // @ 顺序：B 然后 A（与连线顺序 A,B 不同），只发送这两张。
    const resolved = resolveCanvasMentions({
      prompt: "让@图2的角色在@图1的场景里奔跑",
      mentions: [
        { token: "@图1", nodeId: "A", kind: "image" },
        { token: "@图2", nodeId: "B", kind: "image" },
      ],
      nodes,
      edges,
      nodeId: "V",
      targetType: "video",
      videoMode: "fl2va",
    });
    expect(resolved.hasExplicitImages).toBe(true);
    expect(resolved.imageNodes.map((node) => node.id)).toEqual(["B", "A"]);
    expect(resolved.prompt).toBe("让首帧的角色在尾帧的场景里奔跑");
    expect(resolved.ignoredTokens).toEqual([]);
  });

  it("inlines text mentions and upgrades t2va to fl2va when an image is mentioned", () => {
    const nodes = [
      img("A"),
      { id: "T", type: "text", text: "霓虹灯下的雨夜街道" },
      { id: "V", type: "video" },
    ];
    const edges = [edge("A", "V"), edge("T", "V")];
    const resolved = resolveCanvasMentions({
      prompt: "@图1 配合 @文1 的镜头",
      mentions: [
        { token: "@图1", nodeId: "A", kind: "image" },
        { token: "@文1", nodeId: "T", kind: "text" },
      ],
      nodes,
      edges,
      nodeId: "V",
      targetType: "video",
      videoMode: "t2va",
    });
    expect(resolved.videoMode).toBe("fl2va");
    expect(resolved.upgradedMode).toBe(true);
    expect(resolved.prompt).toBe("首帧 配合 霓虹灯下的雨夜街道 的镜头");
  });

  it("drops detached or unusable mentions and reports them instead of leaving raw tokens", () => {
    const nodes = [img("A", ""), { id: "V", type: "video" }];
    const edges = [edge("A", "V")];
    const resolved = resolveCanvasMentions({
      prompt: "@图1 和 @图2 参考",
      mentions: [
        { token: "@图1", nodeId: "A", kind: "image" },
        { token: "@图2", nodeId: "GONE", kind: "image" },
      ],
      nodes,
      edges,
      nodeId: "V",
      targetType: "video",
      videoMode: "t2va",
    });
    expect(resolved.hasExplicitImages).toBe(false);
    expect(resolved.prompt).not.toContain("@图");
    expect(resolved.ignoredTokens.map((item) => item.token)).toEqual(["@图1", "@图2"]);
  });

  it("filters candidates by label or index hint", () => {
    const items = [{ label: "红伞女孩", hint: "图片 1" }, { label: "雨夜街景", hint: "图片 2" }];
    expect(filterAtCandidates(items, "红伞")).toHaveLength(1);
    expect(filterAtCandidates(items, "2")).toEqual([items[1]]);
    expect(filterAtCandidates(items, "")).toHaveLength(2);
  });
});

describe("canvas gen_meta snapshot and retry", () => {
  it("builds snapshot meta with role labels and rebuilds a faithful retry payload", () => {
    const payload = {
      mode: "fl2va", prompt: "首帧奔跑，尾帧停下", width: 1024, height: 576, steps: 4,
      first_frame: "D:/u/b.png", last_frame: "D:/u/a.png", seed: -1,
    };
    const inputs = snapshotInputsFromImages(
      [{ name: "b.png", url: "/api/uploads/b.png", path: "D:/u/b.png" }, { name: "a.png", url: "/api/uploads/a.png", path: "D:/u/a.png" }],
      ["B", "A"],
      "video",
      "fl2va"
    );
    expect(inputs.map((item) => item.role)).toEqual(["首帧", "尾帧"]);
    const meta = buildGenMeta({ payload, jobId: "job-1", inputs, submittedAt: "2026-12-24T10:00:00Z" });
    expect(meta.job_id).toBe("job-1");
    expect(meta.inputs[0].node_id).toBe("B");

    const retry = buildRetryPayload(meta);
    expect(retry).toEqual(payload);
    expect(retry.first_frame).toBe("D:/u/b.png");
    expect(isGenMetaInputsStale(meta, ["D:/u/b.png", "D:/u/a.png"])).toBe(false);
    expect(isGenMetaInputsStale(meta, ["D:/u/c.png"])).toBe(true);
  });

  it("detects missing or unreachable snapshot assets via HEAD checks", async () => {
    const meta = {
      inputs: [
        { name: "ok.png", path: "D:/u/ok.png", url: "/api/uploads/ok.png" },
        { name: "gone.png", path: "D:/u/gone.png", url: "/api/uploads/gone.png" },
        { name: "nopath.png", path: "", url: "/api/uploads/nopath.png" },
      ],
    };
    const fakeFetch = async (url) => ({ ok: url.endsWith("ok.png") });
    const missing = await findMissingGenMetaInputs(meta, fakeFetch);
    expect(missing.sort()).toEqual(["gone.png", "nopath.png"]);
  });
});
