import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson } from "../src/shared/api.js";
import { DramaStudio } from "../src/drama/DramaStudio.jsx";
import { ScriptPanel } from "../src/drama/dramaScriptViews.jsx";
import { keyframeMissingShots } from "../src/drama/dramaShotUtils.js";
import { patchDramaProjectForJob } from "../src/drama/dramaRenderPlan.js";

const SERIES = { id: "s1", name: "系列A", characters: [], scenes: [] };
const VIDEO_MODEL = { path: "C:/models/minimax-h3_int8.safetensors", name: "minimax-h3_int8", role: "ref2va", precision: "int8" };
const IMAGE_MODEL = { path: "C:/models/h3-image_int8.safetensors", name: "h3-image_int8", role: "image", precision: "int8" };
const MODELS = { checkpoints: [VIDEO_MODEL, IMAGE_MODEL], loras: [], text_encoders: [] };

const shot = (id, extra = {}) => ({
  id, prompt: `prompt ${id}`, seconds: 5, chain: true, character_ids: [], scene_id: "", status: "draft", ...extra,
});

const makeProject = (shots = []) => ({
  id: "p1",
  title: "系列A·第一集",
  series_id: "s1",
  script: "",
  style: "",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  audio: "generate",
  state_carry: "",
  characters: [],
  scenes: [],
  shots,
  extensions: [],
  render_job_id: "",
  render_output_url: "",
  render_status: "",
  render_queue: [],
  render_job_ids: {},
  render_fingerprints: {},
  qc_gate: true,
  require_keyframe_all: false,
  model: {
    checkpoint: VIDEO_MODEL.path, steps: 6, sampler: "lcm", loras: [], knots: "", quant: "", shift: "", text_encoder: "",
  },
});

let state;

function mockDrama(shots) {
  state = { jobSeq: 0, jobPayloads: [], savedProjects: [], project: makeProject(shots) };
  api.mockImplementation((path) => {
    if (path === "/api/drama/projects") return Promise.resolve({ projects: [state.project] });
    if (path === "/api/drama/series") return Promise.resolve({ series: [SERIES] });
    if (path === `/api/drama/projects/${state.project.id}`) return Promise.resolve({ ...state.project });
    if (path === `/api/drama/series/${SERIES.id}`) return Promise.resolve({ ...SERIES });
    return Promise.resolve({});
  });
  postJson.mockImplementation((path, payload) => {
    if (path === `/api/drama/projects/${state.project.id}/preflight`) {
      return Promise.resolve({ ok: true, status: "ok", errors: [], warnings: [], counts: {} });
    }
    if (path === "/api/precheck") return Promise.resolve({ ok: true, conflicts: [] });
    if (path === "/api/jobs") {
      state.jobSeq += 1;
      state.jobPayloads.push(payload);
      return Promise.resolve({ id: `job-${state.jobSeq}` });
    }
    if (path === `/api/drama/projects/${state.project.id}`) {
      state.savedProjects.push(payload);
      state.project = JSON.parse(JSON.stringify(payload));
      return Promise.resolve({ ...payload });
    }
    if (path === `/api/drama/series/${SERIES.id}`) return Promise.resolve({ ...SERIES });
    return Promise.resolve({});
  });
}

const jobCalls = () => postJson.mock.calls.filter(([path]) => path === "/api/jobs");

async function openShotsTab() {
  fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
  fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
  await waitFor(() => expect(screen.getByRole("tab", { name: /^分镜/ }).classList.contains("active")).toBe(true));
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup();
});

describe("S1 防回归：全部重绘", () => {
  it("先确认再执行：取消不发任务，确认后才清空并提交", async () => {
    mockDrama([
      shot("s1", { status: "rendered", output_url: "/api/output/drama/o1.mp4", review: "approved" }),
      shot("s2", { status: "rendered", output_url: "/api/output/drama/o2.mp4" }),
    ]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();

    fireEvent.click(screen.getByRole("button", { name: "全部重新生成" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("将清空全部 2 个镜头的成片并重新生成。")).toBeTruthy();
    expect(within(dialog).getByText(/其中 2 镜已有成片（含已通过 1 镜）/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(jobCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "全部重新生成" }));
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "清空并重新生成" }));
    await waitFor(() => expect(jobCalls()).toHaveLength(2));
  });
});

describe("S1 防回归：关键帧试拍", () => {
  it("默认只补缺失：只提交无 keyframe_url 的镜头，已有 keyframe_url 不会被清空", async () => {
    mockDrama([
      shot("s1", { keyframe_url: "/api/output/drama/k1.png", keyframe_path: "C:/output/k1.png" }),
      shot("s2"),
      shot("s3"),
    ]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();

    fireEvent.click(screen.getByRole("button", { name: "补拍缺失关键帧（2）" }));
    await waitFor(() => expect(jobCalls()).toHaveLength(2));
    expect(jobCalls().every(([, payload]) => payload.mode === "image")).toBe(true);
    const prompts = jobCalls().map(([, payload]) => String(payload.prompt || "")).join("\n");
    expect(prompts).toContain("prompt s2");
    expect(prompts).toContain("prompt s3");
    expect(prompts).not.toContain("prompt s1");

    await waitFor(() => expect(state.savedProjects.length).toBeGreaterThan(0));
    const saved = state.savedProjects[state.savedProjects.length - 1];
    const savedS1 = saved.shots.find((item) => item.id === "s1");
    expect(savedS1.keyframe_url).toBe("/api/output/drama/k1.png");
    expect(savedS1.keyframe_path).toBe("C:/output/k1.png");
    expect(savedS1.keyframe_status).not.toBe("generating");
    const savedS2 = saved.shots.find((item) => item.id === "s2");
    expect(savedS2.keyframe_status).toBe("generating");
  });

  it("重拍全部关键帧需确认；取消不发任务，确认后提交全部且保留旧图", async () => {
    mockDrama([
      shot("s1", { keyframe_url: "/api/output/drama/k1.png", keyframe_path: "C:/output/k1.png" }),
      shot("s2"),
    ]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();

    fireEvent.click(screen.getByRole("button", { name: "重拍全部关键帧" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByText("将重新试拍全部 2 个镜头的关键帧。")).toBeTruthy();
    expect(within(dialog).getByText(/其中 1 镜已有关键帧/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(jobCalls()).toHaveLength(0);

    fireEvent.click(screen.getByRole("button", { name: "重拍全部关键帧" }));
    const again = await screen.findByRole("alertdialog");
    fireEvent.click(within(again).getByRole("button", { name: "全部重拍" }));
    await waitFor(() => expect(jobCalls()).toHaveLength(2));

    await waitFor(() => expect(state.savedProjects.length).toBeGreaterThan(0));
    const saved = state.savedProjects[state.savedProjects.length - 1];
    const savedS1 = saved.shots.find((item) => item.id === "s1");
    expect(savedS1.keyframe_url).toBe("/api/output/drama/k1.png");
    expect(savedS1.keyframe_status).toBe("generating");
  });

  it("keyframeMissingShots 只挑出带提示词、无关键帧且非生成中的分镜", () => {
    const shots = [
      { id: "a", prompt: "p", keyframe_url: "/k.png" },
      { id: "b", prompt: "p" },
      { id: "c", prompt: "p", keyframe_status: "generating" },
      { id: "d", prompt: "   " },
      { id: "e", prompt: "p", keyframe_status: "failed" },
    ];
    expect(keyframeMissingShots(shots).map((item) => item.id)).toEqual(["b", "e"]);
  });

  it("关键帧任务失败只改状态并保留旧图引用", () => {
    const project = {
      shots: [{
        id: "s1", keyframe_url: "/old.png", keyframe_path: "C:/old.png", keyframe_status: "generating", review: "approved",
      }],
    };
    const next = patchDramaProjectForJob(
      project,
      { type: "keyframe", targetId: "s1" },
      { id: "job-2", status: "failed" },
      null,
    );
    expect(next.shots[0].keyframe_url).toBe("/old.png");
    expect(next.shots[0].keyframe_path).toBe("C:/old.png");
    expect(next.shots[0].keyframe_status).toBe("failed");
  });

  it("ScriptPanel 关键帧按钮按「有带提示词分镜」判定禁用，而不是剧本是否为空", () => {
    const onPreviewKeyframes = vi.fn();
    render(<ScriptPanel script="" splitCount={4} hasPromptShots onPreviewKeyframes={onPreviewKeyframes} />);
    const enabled = screen.getByRole("button", { name: "补拍缺失关键帧" });
    expect(enabled.disabled).toBe(false);
    fireEvent.click(enabled);
    expect(onPreviewKeyframes).toHaveBeenCalledTimes(1);

    cleanup();
    render(<ScriptPanel script="已有剧本" splitCount={4} hasPromptShots={false} onPreviewKeyframes={onPreviewKeyframes} />);
    expect(screen.getByRole("button", { name: "补拍缺失关键帧" }).disabled).toBe(true);
  });
});

describe("S1 防回归：删除镜头撤销", () => {
  it("删除后显示撤销条，点撤销把镜头插回原位置", async () => {
    mockDrama([shot("s1", { chain: false }), shot("s2", { chain: true }), shot("s3", { chain: true })]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();
    const cardIds = () => Array.from(document.querySelectorAll(".drama-shot-card")).map((el) => el.id);
    expect(cardIds()).toEqual(["drama-shot-s1", "drama-shot-s2", "drama-shot-s3"]);

    fireEvent.click(screen.getAllByTitle("删除镜头")[1]);
    await waitFor(() => expect(cardIds()).toEqual(["drama-shot-s1", "drama-shot-s3"]));
    expect(screen.getByText("已删除镜头 2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    await waitFor(() => expect(cardIds()).toEqual(["drama-shot-s1", "drama-shot-s2", "drama-shot-s3"]));
    expect(screen.queryByText("已删除镜头 2")).toBeNull();
  });

  it("关闭撤销条后镜头保持删除状态", async () => {
    mockDrama([shot("s1", { chain: false }), shot("s2", { chain: true })]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();
    const cardIds = () => Array.from(document.querySelectorAll(".drama-shot-card")).map((el) => el.id);

    fireEvent.click(screen.getAllByTitle("删除镜头")[0]);
    await waitFor(() => expect(cardIds()).toEqual(["drama-shot-s2"]));
    fireEvent.click(screen.getByRole("button", { name: "关闭撤销提示" }));
    expect(screen.queryByText("已删除镜头 1")).toBeNull();
    expect(cardIds()).toEqual(["drama-shot-s2"]);
  });
});

describe("S2 路由与阶段条", () => {
  it("T1.2 route.project 直接进入详情并按状态选页签", async () => {
    window.location.hash = "#/drama?project=p1&tab=shots";
    mockDrama([shot("s1")]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} route={{ project: "p1", tab: "shots" }} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: /^分镜/ }).classList.contains("active")).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe("#/drama?project=p1&tab=shots"));
  });

  it("T1.2 无 tab 参数时按项目状态选默认页签并回写 hash", async () => {
    window.location.hash = "#/drama?project=p1";
    mockDrama([shot("s1")]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} route={{ project: "p1" }} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: /^分镜/ }).classList.contains("active")).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe("#/drama?project=p1&tab=shots"));

    cleanup();
    window.location.hash = "#/drama?project=p1";
    mockDrama([]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} route={{ project: "p1" }} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    await waitFor(() => expect(window.location.hash).toBe("#/drama?project=p1&tab=script"));
  });

  it("T1.2 同一分集内切页签用 replaceState 写回 hash", async () => {
    window.location.hash = "#/drama?project=p1&tab=shots";
    mockDrama([shot("s1")]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} route={{ project: "p1", tab: "shots" }} />);
    await waitFor(() => expect(screen.getByRole("tab", { name: /^分镜/ }).classList.contains("active")).toBe(true));
    fireEvent.click(screen.getByRole("tab", { name: /^时间线/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/drama?project=p1&tab=timeline"));
  });

  it("T1.1 阶段条：页签带 aria-selected 与副标题，下一步只导航不提交", async () => {
    mockDrama([shot("s1", { chain: false, risk_flags: ["多人同框"] })]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();
    const tabs = document.querySelectorAll('.drama-tabs [role="tab"]');
    expect(tabs).toHaveLength(5);
    expect(tabs[2].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].textContent).toContain("未填写");
    expect(tabs[2].textContent).toContain("1 镜 · 成片 0/1");
    const next = screen.getByRole("button", { name: "下一步：补拍缺失关键帧" });
    fireEvent.click(next);
    await waitFor(() => expect(postJson.mock.calls.filter(([path]) => path === "/api/jobs")).toHaveLength(0));
  });

  it("T1.3 空白项目的剧本页显示三步上手清单", async () => {
    mockDrama([]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("tab", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    expect(screen.getByText("三步开始你的短剧")).toBeTruthy();
    expect(screen.getByRole("button", { name: "下一步：去写剧本或 AI 拆解" })).toBeTruthy();
  });
});


describe("S4/T3.7 剧情状态承接迁移", () => {
  it("剧本页只读摘要「去编辑」跳到 系列资产·剧情状态，编辑写回并保存", async () => {
    mockDrama([]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    fireEvent.click(await screen.findByRole("button", { name: /打开短剧 系列A/ }));
    fireEvent.click(await screen.findByRole("button", { name: /进入 第一集/ }));
    await waitFor(() => expect(screen.getByRole("tab", { name: /^剧本/ }).classList.contains("active")).toBe(true));
    expect(screen.getByText("剧情状态承接 · 0 字 · 系列共享")).toBeTruthy();
    expect(document.getElementById("drama-state-carry-input")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "去编辑" }));
    await waitFor(() => expect(screen.getByRole("tab", { name: /^系列资产/ }).classList.contains("active")).toBe(true));
    const carryTab = screen.getByRole("button", { name: /剧情状态承接/ });
    expect(carryTab.getAttribute("aria-pressed")).toBe("true");
    const textarea = await screen.findByLabelText("剧情状态承接（全剧共享，自动注入每集每镜）");
    fireEvent.change(textarea, { target: { value: "沈砚左肩有伤，不能提重物。" } });
    expect(textarea.value).toBe("沈砚左肩有伤，不能提重物。");
    await waitFor(() => {
      expect(state.savedProjects.some((item) => item.state_carry === "沈砚左肩有伤，不能提重物。")).toBe(true);
    }, { timeout: 4000 });
  });
});


describe("S6/T4.3 无障碍", () => {
  it("阶段条 tab 的 aria-controls 指向对应 tabpanel", async () => {
    mockDrama([shot("s1")]);
    render(<DramaStudio models={MODELS} settings={{ tela_exists: true }} />);
    await openShotsTab();
    for (const tab of ["assets", "script", "shots", "timeline", "extensions"]) {
      const button = document.getElementById(`drama-tab-${tab}`);
      expect(button?.getAttribute("aria-controls")).toBe(`drama-tabpanel-${tab}`);
      const panel = document.getElementById(`drama-tabpanel-${tab}`);
      if (tab === "shots") {
        expect(panel?.getAttribute("role")).toBe("tabpanel");
        expect(panel?.textContent).toContain("分镜台");
      }
    }
  });
});
