import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson, toast } from "../src/shared/api.js";
import { buildRenderPayload, validateCreative } from "../src/shared/appPayload.js";
import App from "../src/App.jsx";
import { useCreatorForm } from "../src/creator/useCreatorForm.js";
import { CreatorStepReview } from "../src/creator/CreatorStepReview.jsx";
import { PromptAssistant } from "../src/creator/PromptAssistant.jsx";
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
  Element.prototype.scrollIntoView = vi.fn();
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
  postJson.mockImplementation((path, payload) => {
    if (overrides.postJson) {
      const result = overrides.postJson(path, payload);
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

  it("系列缺少或给出非法镜头数时不把镜头数输入框写成 NaN", async () => {
    mockDramaApi();
    render(<DramaStudio settings={{}} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));

    const countInput = await screen.findByLabelText("镜头数");
    await waitFor(() => expect(countInput.value).toBe("4"));
    expect(countInput.value).not.toBe("NaN");
  });

  it("系列给出合法镜头数时仍按规划回填镜头数", async () => {
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/series") {
          return Promise.resolve({ series: [{ ...SERIES, shots_per_episode: 8 }] });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));

    const countInput = await screen.findByLabelText("镜头数");
    await waitFor(() => expect(countInput.value).toBe("8"));
  });

  it("进入剧集无论有无分镜都默认打开剧本页，点击系列资产时拉取最新系列角色", async () => {
    const projectWithShots = {
      ...PROJECT,
      shots: [{ id: "shot-1", prompt: "推门", seconds: 5 }],
      characters: [{ id: "c1", name: "缓存里的旧名字" }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [projectWithShots] });
        if (path === `/api/drama/projects/${PROJECT.id}`) return Promise.resolve(projectWithShots);
        if (path === "/api/drama/series/s1") {
          return Promise.resolve({
            ...SERIES,
            characters: [{ id: "c1", name: "服务端最新角色名" }],
          });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    const tabLabels = Array.from(document.querySelector(".drama-tabs").querySelectorAll("button")).map((button) => button.textContent);
    expect(tabLabels[0]).toMatch(/^系列资产/);
    expect(tabLabels[1]).toMatch(/^剧本/);
    expect(tabLabels[2]).toMatch(/^分镜/);

    fireEvent.click(screen.getByRole("button", { name: /^系列资产/ }));
    expect(await screen.findByDisplayValue("服务端最新角色名")).toBeTruthy();
    // 系列资产是详情页内的第一个页签：切入后主步骤条仍在，不整页跳走，也能直接切到其它页签。
    expect(screen.getByRole("button", { name: /^系列资产/ }).classList.contains("active")).toBe(true);
    expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(false);
    expect(document.querySelector(".drama-workspace .drama-assets-page.is-embedded")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "返回本集" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^分镜/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^分镜/ }).classList.contains("active")).toBe(true));
    expect(document.querySelector(".drama-assets-page.is-embedded")).toBeNull();
  });

  it("生成入口只留在分镜台：剧本页改为跳转分镜", async () => {
    mockDramaApi();
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    expect(screen.queryByRole("button", { name: "生成短剧成片" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "去分镜台生成 ›" }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^分镜/ }).classList.contains("active")).toBe(true));
    expect(screen.getByRole("button", { name: "生成短剧成片" })).toBeTruthy();
  });

  it("高风险镜头未通过关键帧核验时，点生成只提示缺哪一步，不提交任务", async () => {
    const gated = {
      ...PROJECT,
      model: { ...PROJECT.model, checkpoint: "C:/models/minimax.safetensors" },
      shots: [{ id: "shot-1", prompt: "雨夜街头对峙", seconds: 5, chain: false, status: "draft", risk_flags: ["多人同框"] }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [gated] });
        if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
        if (path === `/api/drama/projects/${gated.id}`) return Promise.resolve({ ...gated });
        return undefined;
      },
    });
    render(<DramaStudio settings={{ tela_exists: true }} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^分镜/ }));
    fireEvent.click(await screen.findByRole("button", { name: "生成短剧成片" }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(
        "还不能生成整集：第 1 镜还没试拍关键帧，请先试拍并点「通过」。",
        "warning",
        7200
      );
    });
    expect(postJson.mock.calls.filter(([path]) => path === "/api/jobs")).toEqual([]);
  });

  it("删除角色/场景前先弹确认：取消不删，确认后才删除", async () => {
    const withAssets = {
      ...PROJECT,
      characters: [{ id: "c1", name: "林夏" }],
      scenes: [{ id: "s1", name: "咖啡馆" }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [withAssets] });
        if (path === `/api/drama/projects/${withAssets.id}`) return Promise.resolve({ ...withAssets });
        if (path === "/api/drama/series/s1") {
          return Promise.resolve({ ...SERIES, characters: withAssets.characters, scenes: withAssets.scenes });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    fireEvent.click(screen.getByRole("button", { name: /^系列资产/ }));
    expect(await screen.findByDisplayValue("林夏")).toBeTruthy();

    fireEvent.click(screen.getByTitle("删除角色"));
    const dialog = screen.getByRole("alertdialog");
    expect(within(dialog).getByText("确定删除「林夏」吗？")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getByDisplayValue("林夏")).toBeTruthy();

    fireEvent.click(screen.getByTitle("删除角色"));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(screen.queryByDisplayValue("林夏")).toBeNull());
  });

  it("系列资产页不会被仍停留在生成中的旧系列资产覆盖，并把已就绪参考图回写修复系列", async () => {
    const readyCharacter = {
      id: "c1",
      name: "林小凡",
      status: "ready",
      generation_job_id: "job-1",
      source_job_id: "job-1",
      ref_path: "C:/output/asset-job-1.png",
      ref_url: "/api/output/drama/asset-job-1.png",
    };
    const staleSeriesCharacter = {
      id: "c1",
      name: "林小凡",
      status: "generating",
      generation_job_id: "job-1",
      ref_path: "",
      ref_url: "",
    };
    const projectWithReady = { ...PROJECT, characters: [readyCharacter] };
    const seriesPosts = [];
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [projectWithReady] });
        if (path === `/api/drama/projects/${PROJECT.id}`) return Promise.resolve(projectWithReady);
        if (path === "/api/drama/series/s1") {
          return Promise.resolve({ ...SERIES, characters: [staleSeriesCharacter], rev: 3 });
        }
        return undefined;
      },
      postJson: (path, payload) => {
        if (path === "/api/drama/series/s1") {
          seriesPosts.push(payload);
          return Promise.resolve({ ...payload, id: "s1", rev: 4 });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /系列资产/ }));

    await waitFor(() => {
      expect(screen.getByRole("img", { name: "林小凡" }).getAttribute("src"))
        .toBe("/api/output/drama/asset-job-1.png");
    });
    expect(screen.getByText("已就绪")).toBeTruthy();
    await waitFor(() => expect(seriesPosts.length).toBeGreaterThan(0));
    expect(seriesPosts.at(-1).characters[0]).toMatchObject({
      id: "c1",
      status: "ready",
      ref_path: "C:/output/asset-job-1.png",
      ref_url: "/api/output/drama/asset-job-1.png",
    });
  });

  it("无分镜的剧集进入时也默认打开剧本页", async () => {
    mockDramaApi();
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true));
  });

  it("从其他视图切回短剧页时回到剧本页，不保留上次停留的页签", async () => {
    mockDramaApi();
    const view = render(<DramaStudio settings={{}} refreshKey={0} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^分镜/ }));
    expect(screen.getByRole("button", { name: /^分镜/ }).classList.contains("active")).toBe(true);

    view.rerender(<DramaStudio settings={{}} refreshKey={1} />);
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true);
    });
  });

  it("从任务入口进入当前已打开的剧集时同样回到剧本页", async () => {
    mockDramaApi();
    const view = render(<DramaStudio settings={{}} initialTarget={null} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^分镜/ }));
    expect(screen.getByRole("button", { name: /^分镜/ }).classList.contains("active")).toBe(true);

    view.rerender(
      <DramaStudio settings={{}} initialTarget={{ projectId: PROJECT.id, token: "job-1:1" }} />
    );
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true);
    });
  });

  it("reloads projects and series on refreshKey change without local /api/jobs polling", async () => {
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
    });
    expect(api.mock.calls.filter(([path]) => path === "/api/jobs").length).toBe(initialJobs);
  });

  it("AI 起稿确认后创建短剧、首集和分镜并直接进入剧本页", async () => {
    const draft = {
      title: "雨夜来电",
      logline: "刑警接到自己的预告电话",
      script: "雨夜，林夏走进咖啡馆。",
      style: "冷色写实",
      characters: [{ id: "character-ai", name: "林夏" }],
      scenes: [{ id: "scene-ai", name: "咖啡馆" }],
      shots: [{
        id: "shot-ai",
        prompt: "林夏推门进入咖啡馆。",
        seconds: 5,
        character_ids: ["character-ai"],
        scene_id: "scene-ai",
      }],
    };
    const createdSeries = {
      ...SERIES,
      id: "series-ai",
      title: "雨夜来电",
      name: "雨夜来电",
      characters: draft.characters,
      scenes: draft.scenes,
    };
    const createdProject = {
      ...PROJECT,
      id: "project-ai",
      series_id: "series-ai",
      title: "雨夜来电·第一集",
      script: draft.script,
      style: draft.style,
      characters: draft.characters,
      scenes: draft.scenes,
      shots: draft.shots,
    };
    mockDramaApi({
      postJson: (path) => {
        if (path === "/api/drama/ai-draft") return Promise.resolve({ draft, model: "draft-model" });
        if (path === "/api/drama/series") return Promise.resolve(createdSeries);
        if (path === "/api/drama/projects") return Promise.resolve(createdProject);
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /AI 帮我起稿/ }));
    fireEvent.change(screen.getByLabelText("故事创意"), {
      target: { value: "刑警在雨夜接到自己打来的电话" },
    });
    fireEvent.click(screen.getByRole("button", { name: "生成短剧草稿" }));
    expect((await screen.findAllByText("刑警接到自己的预告电话")).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "创建并查看剧本" }));

    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/drama/projects", expect.objectContaining({
        title: "雨夜来电·第一集",
        script: draft.script,
        shots: expect.arrayContaining([expect.objectContaining({ prompt: "林夏推门进入咖啡馆。" })]),
      }));
    });
    expect(postJson).toHaveBeenCalledWith("/api/drama/series", expect.objectContaining({
      title: "雨夜来电",
      characters: draft.characters,
      scenes: draft.scenes,
      episode_seconds: 0,
    }));
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true);
    });
  });

  it("AI 多集起稿确认后一次创建全部分集，首集带分镜，后续分集保留剧情规划", async () => {
    const draft = {
      title: "长安夜行",
      logline: "女捕快追查牵动朝局的密室案",
      script: "第一集，长安雨夜。",
      style: "国风 3D 动画",
      genre: "古装权谋",
      aspect: "9:16",
      episode_count: 3,
      shots_per_episode: 8,
      episodes: [
        { number: 1, title: "雨夜密令", synopsis: "沈砚收到匿名密令。", hook: "密令落款是她自己。" },
        { number: 2, title: "旧案重启", synopsis: "沈砚重查十年前旧案。", hook: "证人称凶手早已死去。" },
        { number: 3, title: "宫门对峙", synopsis: "线索指向宫中权臣。", hook: "幕后主使终于现身。" },
      ],
      characters: [{ id: "character-ai", name: "沈砚" }],
      scenes: [{ id: "scene-ai", name: "长安御街" }],
      shots: [{
        id: "shot-ai",
        prompt: "沈砚撑伞穿过雨夜御街。",
        seconds: 5,
        character_ids: ["character-ai"],
        scene_id: "scene-ai",
      }],
    };
    const createdSeries = {
      ...SERIES,
      id: "series-ai",
      title: "长安夜行",
      name: "长安夜行",
      characters: draft.characters,
      scenes: draft.scenes,
    };
    const projectPosts = [];
    let seriesPayload = null;
    mockDramaApi({
      postJson: (path, payload) => {
        if (path === "/api/drama/ai-draft") return Promise.resolve({ draft, model: "draft-model" });
        if (path === "/api/drama/series") {
          seriesPayload = payload;
          return Promise.resolve(createdSeries);
        }
        if (path === "/api/drama/projects") {
          projectPosts.push(payload);
          return Promise.resolve({
            ...PROJECT,
            ...payload,
            id: `project-ai-${projectPosts.length}`,
            series_id: createdSeries.id,
          });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /AI 帮我起稿/ }));
    fireEvent.change(screen.getByLabelText("故事创意"), {
      target: { value: "女捕快在长安雨夜追查密室案" },
    });
    fireEvent.change(screen.getByLabelText("集数"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "生成短剧草稿" }));
    await screen.findByText("女捕快追查牵动朝局的密室案");
    fireEvent.click(screen.getByRole("button", { name: "创建 3 集短剧" }));

    await waitFor(() => expect(projectPosts).toHaveLength(3));
    expect(seriesPayload).toEqual(expect.objectContaining({
      title: "长安夜行",
      logline: draft.logline,
      genre: "古装权谋",
      aspect: "9:16",
      episode_count: 3,
      shots_per_episode: 8,
      episodes: draft.episodes,
    }));
    expect(projectPosts[0]).toEqual(expect.objectContaining({
      title: "长安夜行·第一集",
      script: draft.script,
      aspect: "9:16",
      shots: [expect.objectContaining({ prompt: "沈砚撑伞穿过雨夜御街。" })],
    }));
    expect(projectPosts[1]).toEqual(expect.objectContaining({
      title: "长安夜行·第二集",
      aspect: "9:16",
      shots: [],
    }));
    expect(projectPosts[1].script).toContain("剧情梗概：沈砚重查十年前旧案。");
    expect(projectPosts[1].script).toContain("结尾钩子：证人称凶手早已死去。");
    expect(projectPosts[2]).toEqual(expect.objectContaining({
      title: "长安夜行·第三集",
      shots: [],
    }));
    expect(projectPosts[2].script).toContain("剧情梗概：线索指向宫中权臣。");
    await waitFor(() => {
      expect(screen.getByRole("button", { name: /^剧本/ }).classList.contains("active")).toBe(true);
    });
  });

  it("AI 扩写本集读取系列规划与承接状态，确认预览后才写入当前集", async () => {
    const characters = [{ id: "character-plan", name: "沈砚" }];
    const scenes = [{ id: "scene-plan", name: "长安御街" }];
    const seriesPlan = {
      ...SERIES,
      id: "series-plan",
      title: "长安夜行",
      name: "长安夜行",
      logline: "女捕快追查密室案",
      genre: "古装权谋",
      style: "国风 3D 动画",
      aspect: "9:16",
      shots_per_episode: 6,
      characters,
      scenes,
      episodes: [
        { number: 1, title: "雨夜密令", synopsis: "收到密令", hook: "密令落款是她自己" },
        { number: 2, title: "旧案重启", synopsis: "重查十年前旧案", hook: "证人称凶手早已死去" },
      ],
    };
    const firstEpisode = {
      ...PROJECT,
      id: "project-plan-1",
      series_id: seriesPlan.id,
      title: "长安夜行·第一集",
      characters,
      scenes,
      shots: [{ id: "shot-first", prompt: "第一集镜头。", seconds: 5 }],
    };
    const secondEpisode = {
      ...PROJECT,
      id: "project-plan-2",
      series_id: seriesPlan.id,
      title: "长安夜行·第二集",
      script: "【第2集】\n\n剧情梗概：重查十年前旧案。",
      state_carry: "沈砚左肩有伤，不能提重物。",
      characters,
      scenes,
      shots: [],
    };
    let expandPayload = null;
    mockDramaApi({
      api: (path, options) => {
        if (path === "/api/drama/projects") {
          return Promise.resolve({ projects: [firstEpisode, secondEpisode] });
        }
        if (path === "/api/drama/series") {
          return Promise.resolve({ series: [seriesPlan] });
        }
        if (path === "/api/drama/projects/project-plan-2" && !options?.method) {
          return Promise.resolve(secondEpisode);
        }
        return undefined;
      },
      postJson: (path, payload) => {
        if (path === "/api/drama/ai-episode") {
          expandPayload = payload;
          return Promise.resolve({
            episode_number: 2,
            title: "旧案重启",
            script: "第二集，沈砚带伤重查旧案。",
            shots: [{
              prompt: "沈砚在御街翻看旧案卷宗。",
              seconds: 5,
              character_ids: ["character-plan"],
              scene_id: "scene-plan",
            }],
            model: "episode-model",
          });
        }
        if (path === "/api/drama/projects/project-plan-2") {
          return Promise.resolve({ ...secondEpisode, ...payload });
        }
        return undefined;
      },
    });
    render(
      <DramaStudio
        settings={{}}
        initialTarget={{ projectId: "project-plan-2", token: "open-episode-2" }}
      />
    );

    fireEvent.click(await screen.findByRole("button", { name: /^剧本/ }));
    const expandButton = await screen.findByRole("button", { name: "AI 扩写本集" });
    await waitFor(() => expect(expandButton.disabled).toBe(false));
    fireEvent.click(expandButton);

    expect(await screen.findByRole("region", { name: "AI 本集扩写预览" })).toBeTruthy();
    expect(expandPayload).toEqual({
      series_id: "series-plan",
      episode_number: 2,
      shot_count: 6,
      state_carry: "沈砚左肩有伤，不能提重物。",
      script: "【第2集】\n\n剧情梗概：重查十年前旧案。",
    });
    expect(screen.getByText("第二集，沈砚带伤重查旧案。")).toBeTruthy();
    expect(screen.getByText("沈砚在御街翻看旧案卷宗。")).toBeTruthy();
    expect(postJson).not.toHaveBeenCalledWith(
      "/api/drama/projects/project-plan-2",
      expect.objectContaining({ script: "第二集，沈砚带伤重查旧案。" })
    );

    fireEvent.click(screen.getByRole("button", { name: "确认应用到本集" }));
    expect(await screen.findByText("镜头 1")).toBeTruthy();
    expect(screen.getByText("沈砚在御街翻看旧案卷宗。")).toBeTruthy();
  });

  it("AI 多集起稿中途失败会回滚已创建的分集和系列", async () => {
    const draft = {
      title: "雨夜回滚",
      logline: "创建中途失败时清理残留项目",
      script: "第一集。",
      episode_count: 3,
      shots_per_episode: 4,
      episodes: [
        { number: 1, title: "第一集", synopsis: "第一集梗概", hook: "" },
        { number: 2, title: "第二集", synopsis: "第二集梗概", hook: "" },
        { number: 3, title: "第三集", synopsis: "第三集梗概", hook: "" },
      ],
      characters: [],
      scenes: [],
      shots: [{ id: "shot-ai", prompt: "雨夜街道。", seconds: 5 }],
    };
    const createdSeries = {
      ...SERIES,
      id: "series-rollback",
      title: "雨夜回滚",
      name: "雨夜回滚",
    };
    const deletes = [];
    let projectPosts = 0;
    mockDramaApi({
      api: (path, options) => {
        if (options?.method === "DELETE") {
          deletes.push(path);
          return Promise.resolve({ ok: true });
        }
        return undefined;
      },
      postJson: (path, payload) => {
        if (path === "/api/drama/ai-draft") return Promise.resolve({ draft, model: "draft-model" });
        if (path === "/api/drama/series") return Promise.resolve(createdSeries);
        if (path === "/api/drama/projects") {
          projectPosts += 1;
          if (projectPosts === 2) return Promise.reject(new Error("第二集保存失败"));
          return Promise.resolve({
            ...PROJECT,
            ...payload,
            id: `project-rollback-${projectPosts}`,
            series_id: createdSeries.id,
          });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /AI 帮我起稿/ }));
    fireEvent.change(screen.getByLabelText("故事创意"), {
      target: { value: "一场发生在雨夜的失败回滚" },
    });
    fireEvent.change(screen.getByLabelText("集数"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "生成短剧草稿" }));
    await screen.findByText("创建中途失败时清理残留项目");
    fireEvent.click(screen.getByRole("button", { name: "创建 3 集短剧" }));

    await waitFor(() => {
      expect(deletes).toEqual([
        "/api/drama/projects/project-rollback-1",
        "/api/drama/series/series-rollback",
      ]);
    });
    expect((await screen.findByRole("alert")).textContent).toContain("第二集保存失败");
  });

  it("AI 拆镜先停留在预览，确认后才追加并进入分镜页", async () => {
    mockDramaApi({
      postJson: (path, payload) => {
        if (path === "/api/drama/ai-storyboard") {
          return Promise.resolve({
            model: "split-model",
            shots: [{
              prompt: "林夏推门进入咖啡馆。",
              seconds: 5,
              character_ids: [],
              scene_id: "",
            }],
          });
        }
        if (path.startsWith("/api/drama/projects/")) return Promise.resolve(payload);
        return undefined;
      },
    });
    const { container } = render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /剧本/ }));
    fireEvent.change(container.querySelector(".drama-script-input"), {
      target: { value: "雨夜，林夏推门走进咖啡馆。" },
    });
    fireEvent.click(screen.getByRole("button", { name: "AI 智能拆解" }));

    expect(await screen.findByRole("region", { name: "AI 分镜拆解预览" })).toBeTruthy();
    expect(container.querySelector(".drama-shot-card")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "确认追加到分镜" }));

    await waitFor(() => expect(container.querySelector(".drama-shot-card")).toBeTruthy());
    expect(container.querySelector(".drama-shot-card").textContent).toContain("林夏推门进入咖啡馆。");
  });

  it("opens a linked drama episode without creating a copy", async () => {
    mockDramaApi();
    render(
      <DramaStudio
        settings={{}}
        initialTarget={{ projectId: PROJECT.id, token: "job:1" }}
      />
    );

    expect(await screen.findByRole("button", { name: "← 返回分集" })).toBeTruthy();
    expect(api).toHaveBeenCalledWith(`/api/drama/projects/${PROJECT.id}`);
    expect(postJson).not.toHaveBeenCalledWith("/api/drama/projects", expect.anything());
  });

  it("names 试拍本镜 jobs with the episode and shot label", async () => {
    const auditionProject = {
      ...PROJECT,
      model: { ...PROJECT.model, checkpoint: "C:/models/minimax.safetensors" },
      shots: [{
        id: "shot-1",
        prompt: "她推门而入。",
        seconds: 5,
        chain: false,
        character_ids: [],
        scene_id: "",
      }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [auditionProject] });
        if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
        if (path === `/api/drama/projects/${auditionProject.id}`) {
          return Promise.resolve({ ...auditionProject });
        }
        return undefined;
      },
      postJson: (path) => {
        if (path.endsWith("/preflight")) {
          return Promise.resolve({ ok: true, errors: [], warnings: [] });
        }
        if (path === "/api/jobs") return Promise.resolve({ id: "job-audition" });
        return undefined;
      },
    });
    render(<DramaStudio settings={{ tela_exists: true }} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^分镜/ }));
    fireEvent.click(await screen.findByRole("button", { name: /镜头 1/ }));
    fireEvent.click(await screen.findByRole("button", { name: "试拍本镜" }));

    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({
        drama_label: "系列A·第一集",
        drama_shot_index: 1,
        drama_shot_total: 1,
      }));
    });
  });

  it("validates every shot before submitting any storyboard job", async () => {
    const project = {
      ...PROJECT,
      model: { ...PROJECT.model, checkpoint: "C:/models/minimax.safetensors" },
      shots: [
        { id: "shot-1", prompt: "第一镜完整描述", seconds: 5, chain: false, status: "draft" },
        { id: "shot-2", prompt: "", seconds: 5, chain: true, status: "draft" },
      ],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [project] });
        if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
        if (path === `/api/drama/projects/${project.id}`) return Promise.resolve({ ...project });
        return undefined;
      },
      postJson: (path) => {
        if (path.endsWith("/preflight")) {
          return Promise.resolve({ ok: true, errors: [], warnings: [] });
        }
        if (path === "/api/jobs") return Promise.resolve({ id: "should-not-submit" });
        return undefined;
      },
    });
    render(<DramaStudio settings={{ tela_exists: true }} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^分镜/ }));
    fireEvent.click(await screen.findByRole("button", { name: "生成短剧成片" }));

    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith("还有分镜没有填写提示词。", "error", 6500);
    });
    expect(postJson.mock.calls.filter(([path]) => path === "/api/jobs")).toEqual([]);
  });

  it("locks storyboard mutation and submission controls while a render queue is active", async () => {
    const busyProject = {
      ...PROJECT,
      model: { ...PROJECT.model, checkpoint: "C:/models/minimax.safetensors" },
      render_queue: ["shot-1"],
      render_job_ids: { "shot-1": "job-busy" },
      render_status: "running",
      shots: [{
        id: "shot-1",
        prompt: "正在生成的镜头",
        seconds: 5,
        chain: false,
        status: "queued",
        job_id: "job-busy",
      }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [busyProject] });
        if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
        if (path === `/api/drama/projects/${busyProject.id}`) return Promise.resolve({ ...busyProject });
        if (path === "/api/jobs/job-busy") {
          return Promise.resolve({ id: "job-busy", status: "running", progress: 30 });
        }
        return undefined;
      },
    });
    render(<DramaStudio settings={{ tela_exists: true }} />);

    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    fireEvent.click(await screen.findByRole("button", { name: /^分镜/ }));

    const renderButton = await screen.findByRole("button", { name: "生成中…" });
    expect(renderButton.disabled).toBe(true);
    expect(screen.getByRole("button", { name: "＋ 添加镜头" }).disabled).toBe(true);
  });

  it("blocks deleting a series while an episode still has active tasks", async () => {
    const busyProject = {
      ...PROJECT,
      shots: [{
        id: "shot-1",
        prompt: "镜一",
        seconds: 5,
        chain: false,
        status: "generating",
        job_id: "job-busy",
      }],
    };
    mockDramaApi({
      api: (path) => {
        if (path === "/api/drama/projects") return Promise.resolve({ projects: [busyProject] });
        if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
        return undefined;
      },
    });
    render(<DramaStudio settings={{}} />);

    fireEvent.click(await screen.findByLabelText("删除短剧 系列A"));
    expect(toast).toHaveBeenCalledWith(
      "该短剧还有任务在排队或运行，请先等待完成或到任务日志停止后再删除。",
      "warning",
      6500,
    );
    expect(screen.queryByRole("button", { name: "确认删除" })).toBeNull();
    expect(api.mock.calls.filter(([, options]) => options?.method === "DELETE")).toEqual([]);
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
      { file: "detail.safetensors", strength: 0.8, mode: "branch", sigma: "", blocks: "" },
      { file: "style.safetensors", strength: 1, mode: "", sigma: "", blocks: "" },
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
    const gatedPayload = buildRenderPayload({
      creative: {
        ...CREATIVE,
        extendClip: "prev.latent.safetensors",
        extendFrames: "39",
        extendSide: "tail",
      },
      resolution: RESOLUTION,
      effectiveFrames: 209,
      refs: [],
      firstFrame: null,
      lastFrame: null,
      selectedLoras: [
        { path: "style.safetensors", strength: 0.8, modifier: "branch", sigma: "0.76..1.0", blocks: "0..41" },
      ],
    });
    expect(gatedPayload.extend_side).toBe("tail");
    expect(gatedPayload.loras).toEqual([
      { path: "style.safetensors", strength: 0.8, modifier: "branch", sigma: "0.76..1.0", blocks: "0..41" },
    ]);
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

describe("AI 提示词助手的技能下拉框", () => {
  const SKILLS = [
    { id: "base.role", name: "角色与输出格式", layer: "base", enabled: true },
    { id: "constraint.timeline", name: "时间轴写法", layer: "constraint", enabled: true, auto_apply: false },
    { id: "schema.h3-edit", name: "局部重绘约束", layer: "schema", enabled: false },
  ];

  function stubAssistantFetch() {
    const assistant = vi.fn(async (_url, _options) => ({
      ok: true,
      json: async () => ({ prompt: "雨夜霓虹街头，女孩撑伞回头", skills: ["base.role"], skill_version: "1.0" }),
    }));
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      if (url === "/api/prompt/skills") {
        return { ok: true, json: async () => ({ skills: SKILLS, skill_version: "1.0" }) };
      }
      if (url === "/api/prompt/assistant") return assistant(url, options);
      return { ok: false, status: 404, json: async () => ({}) };
    }));
    return assistant;
  }

  it("下拉框支持搜索、多选与清空，并把所选技能发往后端", async () => {
    const assistant = stubAssistantFetch();
    const onApply = vi.fn();
    const view = render(
      <PromptAssistant open onClose={vi.fn()} currentPrompt="" workflow="text" onApply={onApply} />,
    );
    const trigger = view.getByRole("combobox", { name: "指定提示词技能" });
    expect(trigger.textContent).toContain("按工作流自动匹配");

    fireEvent.click(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByRole("dialog", { name: "选择提示词技能" })).toBeTruthy();
    expect(view.getByLabelText("搜索提示词技能")).toBeTruthy();
    await waitFor(() => expect(view.getByRole("checkbox", { name: /时间轴写法/ })).toBeTruthy());

    fireEvent.change(view.getByLabelText("搜索提示词技能"), { target: { value: "timeline" } });
    expect(view.queryByText("角色与输出格式")).toBeNull();
    fireEvent.click(view.getByRole("checkbox", { name: /时间轴写法/ }));
    fireEvent.change(view.getByLabelText("搜索提示词技能"), { target: { value: "角色" } });
    fireEvent.click(view.getByRole("checkbox", { name: /角色与输出格式/ }));
    expect(trigger.textContent).toContain("自动匹配 + 追加 2 项");

    fireEvent.change(view.getByPlaceholderText("例如：雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作，电影感…"), {
      target: { value: "雨夜街头" },
    });
    fireEvent.click(view.getByRole("button", { name: "生成提示词" }));
    await waitFor(() => expect(assistant).toHaveBeenCalled());
    expect(JSON.parse(assistant.mock.calls[0][1].body).skill_ids).toEqual(["constraint.timeline", "base.role"]);
    expect(JSON.parse(assistant.mock.calls[0][1].body).skill_exclusive).toBe(false);

    fireEvent.click(trigger);
    fireEvent.click(view.getByRole("checkbox", { name: /仅用勾选/ }));
    expect(trigger.textContent).toContain("仅用勾选 2 项");
    fireEvent.click(view.getByRole("button", { name: "清空选择" }));
    expect(trigger.textContent).toContain("按工作流自动匹配");
  });

  it("仅用勾选模式随请求发送 skill_exclusive，并标记仅手动技能", async () => {
    const assistant = stubAssistantFetch();
    const view = render(<PromptAssistant open onClose={vi.fn()} currentPrompt="" workflow="text" />);
    fireEvent.click(view.getByRole("combobox", { name: "指定提示词技能" }));
    await waitFor(() => expect(view.getByRole("checkbox", { name: /时间轴写法/ })).toBeTruthy());
    expect(view.getByRole("checkbox", { name: /仅用勾选/ }).disabled).toBe(true);
    expect(view.getByText("仅手动")).toBeTruthy();

    fireEvent.click(view.getByRole("checkbox", { name: /时间轴写法/ }));
    fireEvent.click(view.getByRole("checkbox", { name: /仅用勾选/ }));
    fireEvent.change(view.getByPlaceholderText("例如：雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作，电影感…"), {
      target: { value: "雨夜街头" },
    });
    fireEvent.click(view.getByRole("button", { name: "生成提示词" }));
    await waitFor(() => expect(assistant).toHaveBeenCalled());
    expect(JSON.parse(assistant.mock.calls[0][1].body).skill_exclusive).toBe(true);
  });

  it("优化结果与原提示词并排对照、自动滚入视野，主操作固定在底部", async () => {
    stubAssistantFetch();
    const scrollIntoView = vi.fn();
    const hadScrollIntoView = Object.prototype.hasOwnProperty.call(Element.prototype, "scrollIntoView");
    const original = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = scrollIntoView;
    try {
      const view = render(
        <PromptAssistant open onClose={vi.fn()} currentPrompt="雨夜街头，女孩撑伞" workflow="text" />,
      );
      const body = view.container.querySelector(".prompt-ai-body");
      const foot = view.container.querySelector(".prompt-ai-foot");
      expect(foot.querySelector(".prompt-ai-run")).toBeTruthy();
      expect(body.querySelector(".prompt-ai-run")).toBeNull();

      fireEvent.click(view.getByRole("button", { name: "开始优化" }));
      await waitFor(() => expect(view.container.querySelector(".prompt-ai-compare.has-result")).toBeTruthy());
      const compare = view.container.querySelector(".prompt-ai-compare.has-result");
      expect(compare.querySelector(".prompt-ai-current pre").textContent).toContain("雨夜街头");
      expect(compare.querySelector(".prompt-ai-result textarea").value).toContain("雨夜霓虹街头");
      expect(scrollIntoView).toHaveBeenCalled();
    } finally {
      if (hadScrollIntoView) Element.prototype.scrollIntoView = original;
      else delete Element.prototype.scrollIntoView;
    }
  });

  it("下拉框宽度对齐触发器，靠近底部时仍向下展开", async () => {
    stubAssistantFetch();
    const view = render(<PromptAssistant open onClose={vi.fn()} currentPrompt="" workflow="text" />);
    const trigger = view.getByRole("combobox", { name: "指定提示词技能" });
    trigger.getBoundingClientRect = () => ({ top: 520, bottom: 554, left: 40, right: 920, width: 880, height: 34 });
    const originalHeight = window.innerHeight;
    Object.defineProperty(window, "innerHeight", { value: 1200, configurable: true });
    try {
      fireEvent.click(trigger);
      const menu = view.getByRole("dialog", { name: "选择提示词技能" });
      expect(menu.style.width).toBe("880px");
      expect(menu.style.left).toBe("40px");
      expect(menu.style.transform).toBe("");
      expect(menu.style.top).toBe("560px");
    } finally {
      Object.defineProperty(window, "innerHeight", { value: originalHeight, configurable: true });
    }
  });

  it("Escape 仅关闭技能下拉框，不关闭助手弹窗", async () => {
    stubAssistantFetch();
    const onClose = vi.fn();
    const view = render(<PromptAssistant open onClose={onClose} currentPrompt="" workflow="text" />);
    const trigger = view.getByRole("combobox", { name: "指定提示词技能" });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("区分只读原文与可编辑结果，提供复制入口", async () => {
    stubAssistantFetch();
    const view = render(
      <PromptAssistant open onClose={vi.fn()} currentPrompt="雨夜街头，女孩撑伞" workflow="text" />,
    );
    fireEvent.click(view.getByRole("button", { name: "开始优化" }));
    await waitFor(() => expect(view.container.querySelector(".prompt-ai-compare.has-result")).toBeTruthy());
    const compare = view.container.querySelector(".prompt-ai-compare.has-result");
    expect(compare.querySelector(".prompt-ai-current .prompt-ai-tag.is-readonly").textContent).toBe("只读原文");
    expect(compare.querySelector(".prompt-ai-result .prompt-ai-tag").textContent).toBe("可编辑");
    expect(view.getByRole("button", { name: "复制" })).toBeTruthy();
    expect(view.getByRole("textbox", { name: "AI 结果，可编辑" })).toBeTruthy();
  });

  it("加载态显示等待秒数，可随时取消在途请求", async () => {
    const pendingFetch = vi.fn((_url, options) => new Promise((resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        const error = new Error("aborted");
        error.name = "AbortError";
        reject(error);
      });
    }));
    vi.stubGlobal("fetch", vi.fn(async (url, options) => {
      if (url === "/api/prompt/skills") {
        return { ok: true, json: async () => ({ skills: SKILLS, skill_version: "1.0" }) };
      }
      return pendingFetch(url, options);
    }));
    const onApply = vi.fn();
    const view = render(
      <PromptAssistant open onClose={vi.fn()} currentPrompt="雨夜街头，女孩撑伞" workflow="text" onApply={onApply} />,
    );
    fireEvent.click(view.getByRole("button", { name: "开始优化" }));
    expect(view.getByRole("status").textContent).toContain("已等待 0 秒");
    expect(view.getByRole("button", { name: "取消请求" })).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "取消请求" }));
    expect(view.queryByRole("status")).toBeNull();
    expect(view.getByRole("button", { name: "开始优化" })).toBeTruthy();
    expect(view.container.querySelector(".prompt-ai-error")).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  });

  it("未配置 AI 模型时显示状态并引导去配置，不发起请求", async () => {
    const assistant = stubAssistantFetch();
    const onClose = vi.fn();
    const onOpenAIConfig = vi.fn();
    const view = render(
      <PromptAssistant
        open onClose={onClose} currentPrompt="雨夜街头" workflow="text"
        aiReady={false} onOpenAIConfig={onOpenAIConfig}
      />,
    );
    expect(view.getByRole("button", { name: "未配置模型 · 去配置" })).toBeTruthy();
    expect(view.getByRole("button", { name: "去配置 AI 模型" })).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "去配置 AI 模型" }));
    expect(onClose).toHaveBeenCalled();
    expect(onOpenAIConfig).toHaveBeenCalled();
    expect(assistant).not.toHaveBeenCalled();
  });

  it("打开时聚焦弹框内元素，Tab 在弹框内循环", async () => {
    stubAssistantFetch();
    const view = render(<PromptAssistant open onClose={vi.fn()} currentPrompt="" workflow="text" />);
    const card = view.container.querySelector(".prompt-ai-card");
    await waitFor(() => expect(card.contains(document.activeElement)).toBe(true));
    const selector = "button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled)";
    const items = [...card.querySelectorAll(selector)];
    items[items.length - 1].focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(items[0]);
  });

  it("技能下拉按层级分组，与技能面板一致，示例默认只露 3 条并可换一批", async () => {
    stubAssistantFetch();
    const view = render(<PromptAssistant open onClose={vi.fn()} currentPrompt="" workflow="text" />);
    expect(view.getByRole("combobox", { name: "指定提示词技能" })).toBeTruthy();
    fireEvent.click(view.getByRole("combobox", { name: "指定提示词技能" }));
    await waitFor(() => expect(document.querySelector(".prompt-ai-skills-group")).toBeTruthy());
    expect([...document.querySelectorAll(".prompt-ai-skills-group")].map((el) => el.textContent))
      .toEqual(["基础base", "约束constraint", "结构schema"]);
    fireEvent.keyDown(document, { key: "Escape" });

    const examples = view.container.querySelector(".prompt-ai-examples");
    expect(examples.querySelectorAll("button:not(.prompt-ai-examples-more)").length).toBe(3);
    const first = examples.querySelector("button").textContent;
    fireEvent.click(view.getByRole("button", { name: "换一批" }));
    expect(examples.querySelector("button").textContent).not.toBe(first);
  });

  it("优化结果带差异高亮、操作行跨两栏；一句话生成也切换为等高双栏", async () => {
    stubAssistantFetch();
    const view = render(
      <PromptAssistant open onClose={vi.fn()} currentPrompt="雨夜街头，女孩撑伞，慢镜头" workflow="text" />,
    );
    fireEvent.click(view.getByRole("button", { name: "开始优化" }));
    await waitFor(() => expect(view.container.querySelector(".prompt-ai-compare.has-result")).toBeTruthy());
    expect(view.container.querySelector(".prompt-ai-current .prompt-ai-diff-del")).toBeTruthy();
    expect(view.container.querySelector(".prompt-ai-diff-summary mark")).toBeTruthy();
    expect(view.container.querySelector(".prompt-ai-compare-actions .prompt-ai-result-actions")).toBeTruthy();

    fireEvent.click(view.getByRole("tab", { name: "一句话生成" }));
    fireEvent.change(view.getByPlaceholderText("例如：雨夜霓虹街头，女孩撑着透明伞回头看向镜头，慢动作，电影感…"), {
      target: { value: "清晨厨房，手冲咖啡" },
    });
    fireEvent.click(view.getByRole("button", { name: "生成提示词" }));
    await waitFor(() => expect(view.container.querySelector(".prompt-ai-compare.has-result")).toBeTruthy());
    const compare = view.container.querySelector(".prompt-ai-compare.has-result");
    expect(compare.querySelectorAll("textarea").length).toBe(2);
    expect(compare.querySelector(".prompt-ai-compare-actions")).toBeTruthy();
  });
});

describe("草稿恢复条移除回归", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("旧草稿不被恢复也不回写 localStorage，hook 不再暴露草稿 API", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const preset = JSON.stringify({ creative: { prompt: "九个字的测试提示词" }, refs: [], step: 1 });
    localStorage.setItem("tela.creator.draft", preset);
    const setItemSpy = vi.spyOn(Storage.prototype, "setItem");

    const models = { checkpoints: [], loras: [] };
    const navigate = vi.fn();
    const setDramaImport = vi.fn();
    const { result } = renderHook(() => useCreatorForm({
      settings: null,
      models,
      navigate,
      setDramaImport,
    }));
    act(() => {
      vi.advanceTimersByTime(500);
    });

    expect(result.current.draftInfo).toBeUndefined();
    expect(result.current.restoreDraft).toBeUndefined();
    expect(result.current.discardDraft).toBeUndefined();
    expect(result.current.creative.prompt).toBe("");
    expect(localStorage.getItem("tela.creator.draft")).toBe(preset);
    expect(setItemSpy.mock.calls.some(([key]) => key === "tela.creator.draft")).toBe(false);
  });

  it("创作台 .view-layer 下 .main-grid 是唯一 flex 子项且无 margin-top 补偿", () => {
    api.mockResolvedValue({});
    const { container } = render(<App />);
    const layer = container.querySelector(".view-layer.is-active");
    expect(layer).toBeTruthy();
    expect(document.querySelector(".draft-restore-bar")).toBeNull();
    expect(layer.children).toHaveLength(1);
    expect(layer.children[0].classList.contains("main-grid")).toBe(true);
    expect(layer.children[0].style.marginTop).toBe("");
  });
});
