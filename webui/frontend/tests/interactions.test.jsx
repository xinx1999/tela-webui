import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson, toast } from "../src/api.js";
import { buildRenderPayload, validateCreative } from "../src/appPayload.js";
import { CreatorStepReview } from "../src/CreatorStepReview.jsx";
import { DramaStudio } from "../src/DramaStudio.jsx";
import { useCreatorUploads } from "../src/creatorUploads.js";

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
});
