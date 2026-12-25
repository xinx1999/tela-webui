import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson, toast } from "../src/shared/api.js";
import { buildRenderPayload, validateCreative } from "../src/shared/appPayload.js";
import { CreatorStepReview } from "../src/creator/CreatorStepReview.jsx";
import { DramaStudio } from "../src/drama/DramaStudio.jsx";
import { useCreatorUploads } from "../src/creator/creatorUploads.js";

const CREATIVE = {
  mode: "t2va",
  workflow: "text",
  aspect: "16:9",
  megapixels: "1",
  frames: 209,
  sampler: "lcm",
  steps: 6,
  cfg: 1,
  seed: -1,
  audio: "generate",
  spark: true,
  precision: "int4",
  watermarkEnabled: true,
  watermarkText: "xin",
  watermarkImage: true,
  watermarkVideo: true,
  prompt: "A calm tracking shot.",
  negativePrompt: "",
  checkpoint: "model.safetensors",
  preset: "",
  textEncoder: "",
  imageVae: "",
  snapback: "",
  videoVae: "",
  videoVaeDecode: "",
  audioVae: "",
  videoPreset: "",
  previewMode: "",
  remake: "",
  knots: "",
  shift: "",
  pins: "",
  keyframeUntil: "",
  upscaler: "",
  latentUpscaler: "",
  canvas: "",
  mask: "",
  denoise: "",
  diffDiffusion: "",
  facefix: false,
  controlnet: "",
  control: "",
  guidance: "",
  slg: "",
  spectral: "",
  dials: "",
  refmods: "",
  quant: "",
  crf: "",
  pixFmt: "",
  videoCodec: "",
  stepCache: "",
  metadata: "",
  name: "",
  refTokens: "",
  refMask: "",
  refVlmDrop: "",
  refCache: "",
  windowFrames: "",
  windowOverlap: "",
  windowRope: "",
  windowBlend: "",
  cudaGraph: "",
  swiglu: "",
  sparkReblock: "",
  gpuLimit: "",
  qkvChunk: "",
  preloadCodecs: "",
  refinerResidency: "",
  dub: "",
  platoKey: "",
  dwdAdapter: "",
  fromPath: "",
  requestPath: "",
  saveRequest: "",
  decode: "",
  stopAfterStep: "",
  stopPreview: "",
  resumeStep: "",
  saveDtype: "",
  stepCacheThresh: "",
  stepCacheAlpha: "",
  reuse: "",
  reuseBlocks: "",
  reuseAnchor: "",
  reuseSchedule: "",
  prefixNoiseAug: "",
  strictFastpath: "",
  guides: "",
  extraArgs: "",
  storyboardEnabled: false,
  storyboard: [],
  extendClip: "",
  extendClipName: "",
  extendClipUrl: "",
  extendFrames: "",
  extendAt: "",
  extendNoAudio: false,
  extendSoft: false,
  chainedUpscale: { enabled: false },
  upscaleSource: "",
  upscaleSourceName: "",
  upscaleSourceUrl: "",
  upscaleSourceKind: "",
  upscaleScale: "2",
  upscaleQuant: "auto",
  upscaleSeed: "123",
  upscaleVae: "",
  upscaleChunkEnabled: true,
  upscaleChunkSeconds: "30",
  upscaleChunkThreshold: "45",
};

const RESOLUTION = { width: 736, height: 1312 };

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("useCreatorUploads", () => {
  it("cancelling an upload aborts it, warns once and resets state", async () => {
    class FakeXHR {
      static instances = [];

      constructor() {
        this.upload = {};
        FakeXHR.instances.push(this);
      }

      open(method, url) {
        this.method = method;
        this.url = url;
      }

      send() {
        this.sent = true;
      }

      abort() {
        this.aborted = true;
        this.onabort?.();
      }
    }
    vi.stubGlobal("XMLHttpRequest", FakeXHR);

    const setUploadState = vi.fn();
    const uploadAbortRef = { current: null };
    const uploadActiveRef = { current: false };
    const handler = vi.fn();
    const { result } = renderHook(() => useCreatorUploads({
      set: vi.fn(),
      creative: CREATIVE,
      showCharacter: false,
      submitting: false,
      firstFrame: null,
      lastFrame: null,
      setFirstFrame: vi.fn(),
      setLastFrame: vi.fn(),
      setRefs: vi.fn(),
      uploadAbortRef,
      uploadActiveRef,
      frameTargetRef: { current: null },
      setUploadState,
    }));

    let pending;
    act(() => {
      pending = result.current.runUpload(new File(["x"], "clip.mp4", { type: "video/mp4" }), handler);
    });
    await waitFor(() => expect(FakeXHR.instances).toHaveLength(1));
    expect(uploadActiveRef.current).toBe(true);

    act(() => {
      result.current.cancelUpload();
    });
    await act(async () => {
      await pending;
    });

    expect(FakeXHR.instances[0].aborted).toBe(true);
    expect(handler).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("上传已取消。", "warning", 2800);
    expect(uploadActiveRef.current).toBe(false);
    expect(setUploadState).toHaveBeenLastCalledWith(null);
  });
});

describe("CreatorStepReview", () => {
  it("clicking a precheck fix button forwards the conflict to onApplyFix", () => {
    const conflict = {
      code: "ideogram_sampler_euler",
      severity: "warning",
      message: "Ideogram 4.6 仅支持 euler 采样器，将自动改为 euler。",
      fix_label: "切换为 euler",
      fix_patch: { sampler: "euler" },
    };
    const onApplyFix = vi.fn();
    render(
      <CreatorStepReview
        activeWorkflow={{ title: "文生视频" }}
        alignedFrames={209}
        creative={CREATIVE}
        effectiveStepCount={6}
        firstFrame={null}
        invalidModels={[]}
        lastFrame={null}
        loading={false}
        loras={new Map()}
        modelReadiness={{}}
        models={{ checkpoints: [], loras: [], text_encoders: [], vaes: [] }}
        onApplyFix={onApplyFix}
        onApplyRecipe={vi.fn()}
        onDeleteRecipe={vi.fn()}
        onImportRecipes={vi.fn()}
        onOpenSettings={vi.fn()}
        onSaveRecipe={vi.fn()}
        precheck={{ ok: false, conflicts: [conflict], errors: [], warnings: [] }}
        preview=""
        previewMeta={{}}
        recipes={[]}
        refmods={[]}
        refs={[]}
        resolution={RESOLUTION}
        selectedLoraList={[]}
        settings={{ tela_exists: true }}
        showCharacter={false}
        showDub={false}
        showUpscale={false}
        system={{ version: "0.5.26", gpu: { ok: true, support: "supported", kernel_image_ok: true } }}
      />
    );
    const button = screen.getByRole("button", { name: "切换为 euler" });
    fireEvent.click(button);
    expect(onApplyFix).toHaveBeenCalledTimes(1);
    expect(onApplyFix).toHaveBeenCalledWith(conflict);
  });

  it("renders actionable preview conflicts inside the effective panel", () => {
    const conflict = {
      code: "dual_pass_invalid_split_step",
      severity: "error",
      message: "双采切分步数无效",
      fix_label: "设为 5 步切分",
      fix_patch: { dual_pass_split_step: 5 },
    };
    const onApplyFix = vi.fn();
    render(
      <CreatorStepReview
        activeWorkflow={{ title: "文生视频" }}
        alignedFrames={209}
        creative={CREATIVE}
        effectiveStepCount={6}
        firstFrame={null}
        invalidModels={[]}
        lastFrame={null}
        loading={false}
        loras={new Map()}
        modelReadiness={{}}
        models={{ checkpoints: [], loras: [], text_encoders: [], vaes: [] }}
        onApplyFix={onApplyFix}
        onApplyRecipe={vi.fn()}
        onDeleteRecipe={vi.fn()}
        onImportRecipes={vi.fn()}
        onOpenSettings={vi.fn()}
        onSaveRecipe={vi.fn()}
        precheck={{ ok: true, conflicts: [], errors: [], warnings: [] }}
        preview="tela render ..."
        previewMeta={{
          effective: {
            mode: "t2va", checkpoint: "model.safetensors", width: 736, height: 1312,
            frames: 209, steps: 6, sampler: "lcm", cfg: 1, seed: -1, quant: [], loras: [],
            audio: "generate", spark: true,
          },
          readiness: { ready: false, reasons: ["双采切分步数无效"] },
          conflicts: [conflict],
          ignoredFields: [],
          warnings: [],
          loading: false,
          error: "",
        }}
        recipes={[]}
        refmods={[]}
        refs={[]}
        resolution={RESOLUTION}
        selectedLoraList={[]}
        settings={{ tela_exists: true }}
        showCharacter={false}
        showDub={false}
        showUpscale={false}
        system={{ version: "0.5.26", gpu: { ok: true, support: "supported", kernel_image_ok: true } }}
      />
    );
    const button = screen.getByRole("button", { name: "设为 5 步切分" });
    fireEvent.click(button);
    expect(onApplyFix).toHaveBeenCalledWith(conflict);
  });
});

const SERIES = { id: "s1", name: "系列A", characters: [], scenes: [] };
const PROJECT = {
  id: "p1",
  title: "系列A·第一集",
  series_id: "s1",
  script: "",
  style: "",
  aspect: "9:16",
  megapixels: "1",
  precision: "int4",
  audio: "generate",
  state_carry: "",
  characters: [],
  scenes: [],
  shots: [],
  extensions: [],
  model: { checkpoint: "", steps: 6, sampler: "lcm", loras: [], knots: "", quant: "", shift: "" },
};

function mockDramaApi(overrides = {}) {
  api.mockImplementation((path, options) => {
    if (overrides.api) {
      const result = overrides.api(path, options);
      if (result !== undefined) return result;
    }
    if (path === "/api/drama/projects") return Promise.resolve({ projects: [PROJECT] });
    if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
    if (path === `/api/drama/projects/${PROJECT.id}` && !options?.method) {
      return Promise.resolve({ ...PROJECT });
    }
    if (path.startsWith("/api/drama/projects/") && options?.method === "DELETE") {
      return Promise.resolve({ ok: true });
    }
    if (path.startsWith("/api/drama/series/") && options?.method === "DELETE") {
      return Promise.resolve({ ok: true });
    }
    return Promise.resolve({});
  });
  postJson.mockImplementation((path) => {
    if (overrides.postJson) {
      const result = overrides.postJson(path);
      if (result !== undefined) return result;
    }
    if (path.startsWith("/api/drama/projects/")) return Promise.resolve({ ...PROJECT });
    if (path.startsWith("/api/drama/series/")) return Promise.resolve({ ...SERIES });
    return Promise.resolve({});
  });
}

describe("DramaStudio", () => {
  it("warns instead of silently swallowing series cleanup failure on delete", async () => {
    mockDramaApi({
      api: (path, options) => {
        if (path.startsWith("/api/drama/series/") && options?.method === "DELETE") {
          return Promise.reject(new Error("series boom"));
        }
        return undefined;
      },
    });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    render(<DramaStudio settings={{}} />);

    const deleteButton = await screen.findByLabelText("删除短剧 系列A");
    fireEvent.click(deleteButton);
    fireEvent.click(await screen.findByRole("button", { name: "确认删除" }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.stringContaining("分组清理失败"),
        "warning",
        6500
      );
    });
    expect(toast).not.toHaveBeenCalledWith(expect.stringContaining("已删除"), "success", 3600);
    expect(api).toHaveBeenCalledWith("/api/drama/series/s1", { method: "DELETE" });
    expect(warn).toHaveBeenCalled();
  });

  it("shows a series-sync warning toast when saving an episode but series update fails", async () => {
    mockDramaApi({
      postJson: (path) => {
        if (path.startsWith("/api/drama/series/")) {
          return Promise.reject(new Error("sync boom"));
        }
        return undefined;
      },
    });
    const { container } = render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    const saveChip = await waitFor(() => {
      const chip = container.querySelector(".drama-save-chip");
      if (!chip) throw new Error("save chip not rendered");
      return chip;
    });
    fireEvent.click(saveChip);

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        expect.stringContaining("系列资产同步失败：sync boom"),
        "error",
        8000
      );
    });
    expect(postJson).toHaveBeenCalledWith(
      "/api/drama/series/s1",
      expect.objectContaining({ characters: [], scenes: [] })
    );
  });

  it("reloads projects, series and library jobs whenever the view is re-entered", async () => {
    mockDramaApi();
    const view = render(<DramaStudio settings={{}} refreshKey={0} />);
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith("/api/drama/projects");
      expect(api).toHaveBeenCalledWith("/api/drama/series");
    });
    const initialProjects = api.mock.calls.filter(([path]) => path === "/api/drama/projects").length;
    const initialJobs = api.mock.calls.filter(([path]) => path === "/api/jobs").length;

    view.rerender(<DramaStudio settings={{}} refreshKey={1} />);
    await waitFor(() => {
      expect(api.mock.calls.filter(([path]) => path === "/api/drama/projects").length)
        .toBe(initialProjects + 1);
      expect(api.mock.calls.filter(([path]) => path === "/api/drama/series").length)
        .toBeGreaterThanOrEqual(2);
      expect(api.mock.calls.filter(([path]) => path === "/api/jobs").length)
        .toBe(initialJobs + 1);
    });
  });
});

describe("appPayload", () => {
  it("builds upscale and render payloads and validates required fields", () => {
    const upscale = buildRenderPayload({
      creative: {
        ...CREATIVE,
        workflow: "upscale",
        mode: "upscale",
        upscaleSource: "src.png",
        upscaleSourceName: "src.png",
        upscaleSourceUrl: "/api/uploads/src.png",
        upscaler: "relayvsr",
        upscaleDetail: "high",
        upscaleInterval: "2",
      },
      resolution: RESOLUTION,
      effectiveFrames: 209,
      refs: [],
      firstFrame: null,
      lastFrame: null,
      selectedLoras: [],
    });
    expect(upscale.kind).toBe("upscale");
    expect(upscale.upscaler_detail).toBe("high");
    expect(upscale.chunk_enabled).toBe(true);

    const payload = buildRenderPayload({
      creative: CREATIVE,
      resolution: RESOLUTION,
      effectiveFrames: 209,
      refs: [],
      firstFrame: null,
      lastFrame: null,
      selectedLoras: [],
    });
    expect(payload.mode).toBe("t2va");
    expect(payload.frames).toBe(209);
    expect(payload.watermark_enabled).toBe(true);
    const featurePayload = buildRenderPayload({
      creative: {
        ...CREATIVE,
        latentUpscaler: "upsampler.safetensors",
        latentUpscalerMode: "refine",
        latentUpscalerDenoise: "0.5",
        latentUpscalerSize: "1920x1088",
        dualPassEnabled: true,
        dualPassSplitStep: "4",
        dualPassSampler: "lcm",
        dualPassSparkMode: "off",
        dualPassLora: "none",
        dualPassLoraStrength: "0.7",
        dualPassExtraLoras: [{ path: "extra.safetensors", strength: 0.5 }],
      },
      resolution: RESOLUTION,
      effectiveFrames: 209,
      refs: [],
      firstFrame: null,
      lastFrame: null,
      selectedLoras: [],
    });
    expect(featurePayload.latent_upscaler).toBe("upsampler.safetensors");
    expect(featurePayload.latent_upscaler_mode).toBe("refine");
    expect(featurePayload.latent_upscaler_denoise).toBe("0.5");
    expect(featurePayload.latent_upscaler_size).toBe("1920x1088");
    expect(featurePayload.dual_pass_enabled).toBe(true);
    expect(featurePayload.dual_pass_split_step).toBe("4");
    expect(featurePayload.dual_pass_sampler).toBe("lcm");
    expect(featurePayload.dual_pass_spark_mode).toBe("off");
    expect(featurePayload.dual_pass_lora).toBe("none");
    expect(featurePayload.dual_pass_lora_strength).toBe("0.7");
    expect(featurePayload.dual_pass_extra_loras).toEqual([{ path: "extra.safetensors", strength: 0.5 }]);

    const p1Payload = buildRenderPayload({
      creative: {
        ...CREATIVE,
        controlnet: "cn.safetensors",
        controlnetStrength: "1.5",
        controlnetStart: "0.1",
        controlnetEnd: "0.8",
        mask: "mask.png",
        maskInvert: true,
        maskGrow: "10",
        maskFeather: "4",
        lora2: "style.safetensors",
        lora2Strength: "0.7",
        loraMode: "branch",
        extraLoras: "detail.safetensors:0.8:branch\nstyle.safetensors",
        batchCount: "3",
        batchSeedMode: "increment",
        sparkTau: "1.2",
        sparkWarmup: "0.1",
        sparkMinRows: "0",
        sparkTopk: "0.15",
        audioFile: "voice.wav",
        keepRawPrompt: false,
        colorMatch: "reinhard",
      },
      resolution: RESOLUTION,
      effectiveFrames: 209,
      refs: [],
      firstFrame: null,
      lastFrame: null,
      selectedLoras: [],
    });
    expect(p1Payload.controlnet_strength).toBe("1.5");
    expect(p1Payload.controlnet_start).toBe("0.1");
    expect(p1Payload.controlnet_end).toBe("0.8");
    expect(p1Payload.mask_invert).toBe(true);
    expect(p1Payload.mask_grow).toBe("10");
    expect(p1Payload.mask_feather).toBe("4");
    expect(p1Payload.lora2).toBe("style.safetensors");
    expect(p1Payload.lora2_strength).toBe("0.7");
    expect(p1Payload.lora_mode).toBe("branch");
    expect(p1Payload.extra_loras).toEqual([
      { file: "detail.safetensors", strength: 0.8, mode: "branch" },
      { file: "style.safetensors", strength: 1, mode: "" },
    ]);
    expect(p1Payload.batch_count).toBe("3");
    expect(p1Payload.batch_seed_mode).toBe("increment");
    expect(p1Payload.spark_tau).toBe("1.2");
    expect(p1Payload.spark_warmup).toBe("0.1");
    expect(p1Payload.spark_min_rows).toBe("0");
    expect(p1Payload.spark_topk).toBe("0.15");
    expect(p1Payload.audio_file).toBe("voice.wav");
    expect(p1Payload.keep_raw_prompt).toBe(false);
    expect(p1Payload.color_match).toBe("reinhard");
    expect(() => validateCreative({
      settings: { tela_exists: true },
      creative: { ...CREATIVE, prompt: "  " },
      refs: [],
      firstFrame: null,
      lastFrame: null,
      effectiveFrames: 209,
      models: { checkpoints: [] },
    })).toThrow("请先填写正向提示词。");
  });

  it("5000 帧上限按故事板开关给出对应文案", () => {
    const base = {
      settings: { tela_exists: true },
      creative: { ...CREATIVE, prompt: "雨夜街头", checkpoint: "C:/models/a.safetensors" },
      refs: [],
      firstFrame: null,
      lastFrame: null,
      effectiveFrames: 5001,
      models: { checkpoints: [{ path: "C:/models/a.safetensors" }] },
    };
    expect(() => validateCreative(base)).toThrow("帧数过大，请控制在 5000 帧以内。");
    expect(() => validateCreative({
      ...base,
      creative: { ...base.creative, storyboardEnabled: true, storyboard: [{ prompt: "a", seconds: 500 }] },
    })).toThrow("故事板总帧数过大，请控制在 5000 帧以内。");
  });
});
