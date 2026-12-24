import React from "react";
import { cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import {
  buildExtensionPayload,
  buildSingleShotPayload,
  buildStoryboardPayload,
  createDramaProject,
  dramaChainedUpscale,
  dramaModelLabel,
  projectFromJob,
} from "../src/drama/dramaHelpers.js";

afterEach(cleanup);

const makeProject = (chained = {}) => ({
  id: "drama-1",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  audio: "generate",
  style: "统一风格",
  state_carry: "",
  model: {
    checkpoint: "C:/models/minimax.safetensors",
    text_encoder: "",
    sampler: "euler",
    steps: "4",
    cfg: "1",
    preset: "",
    knots: "",
    shift: "",
    quant: "",
    spark: true,
    loras: [],
  },
  characters: [],
  scenes: [],
  shots: [{ id: "shot-1", prompt: "镜头一", seconds: 5, chain: false }],
  extensions: [{
    id: "ext-1",
    source_path: "C:/uploads/source.mp4",
    prompt: "继续",
    seconds: 5,
    character_ids: [],
  }],
  chained_upscale: {
    enabled: true,
    upscaler: "relayvsr",
    scale: "2",
    upscaler_quant: "auto",
    ...chained,
  },
});

describe("drama chained upscale", () => {
  it("injects chained_upscale into storyboard, single-shot and extension payloads", () => {
    const project = makeProject();
    for (const payload of [
      buildStoryboardPayload(project),
      buildSingleShotPayload(project, project.shots[0]),
      buildExtensionPayload(project, project.extensions[0]),
    ]) {
      expect(payload.chained_upscale.enabled).toBe(true);
      expect(payload.chained_upscale.upscaler).toBe("relayvsr");
      expect(payload.chained_upscale.scale).toBe("2");
      expect(payload.chained_upscale.chunk_enabled).toBe(true);
      expect(payload.chained_upscale.upscaler_detail).toBe("1");
      expect(payload.chained_upscale.upscaler_color_fix).toBeUndefined();
    }
  });

  it("keeps the feature disabled by default and passes seedvr2 options only for seedvr2", () => {
    const disabled = buildStoryboardPayload(makeProject({ enabled: false }));
    expect(disabled.chained_upscale.enabled).toBe(false);

    const seed = buildStoryboardPayload(makeProject({
      upscaler: "seedvr2-7b",
      upscaler_color_fix: "wavelet",
      upscaler_tile: "512",
    }));
    expect(seed.chained_upscale.upscaler).toBe("seedvr2-7b");
    expect(seed.chained_upscale.upscaler_color_fix).toBe("wavelet");
    expect(seed.chained_upscale.upscaler_tile).toBe("512");
    expect(seed.chained_upscale.upscaler_detail).toBeUndefined();
  });

  it("rejects an enabled upscale config without a model", () => {
    expect(() => buildStoryboardPayload(makeProject({ upscaler: "" }))).toThrow(/超分模型/);
  });

  it("defaults new projects/storage and imports to a disabled config", () => {
    const created = createDramaProject({ models: { checkpoints: [], loras: [], text_encoders: [] } });
    expect(created.chained_upscale.enabled).toBe(false);
    expect(dramaChainedUpscale({}).enabled).toBe(false);
    expect(dramaModelLabel(created)).not.toContain("两阶段超分");

    const imported = projectFromJob({
      title: "导入任务",
      params: {
        checkpoint: "C:/models/minimax.safetensors",
        chained_upscale: { enabled: true, upscaler: "relayvsr", scale: "4" },
      },
    }, { checkpoints: [], loras: [], text_encoders: [] }, "int8");
    expect(imported.project.chained_upscale.enabled).toBe(true);
    expect(imported.project.chained_upscale.scale).toBe("4");
    expect(dramaModelLabel(imported.project)).toContain("两阶段超分 relayvsr x4");
  });
});
