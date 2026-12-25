import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { PreflightMemory } from "../src/creator/PreflightMemory.jsx";
import { CreatorPanel } from "../src/creator/CreatorPanel.jsx";
import { useCreatorForm } from "../src/creator/useCreatorForm.js";
import { OutputPanel } from "../src/creator/OutputPanel.jsx";
import {
  TEMPLATE_INDEX,
  stepMissingRequirements,
  storyboardFrameCount,
  storyboardSeconds,
  templatesForWorkflowLite,
} from "../src/creator/creatorParts.jsx";

const BASE_CREATIVE = {
  mode: "t2va", workflow: "text", aspect: "16:9", megapixels: "0.57", frames: 209,
  sampler: "euler", steps: 8, cfg: 1, seed: -1, audio: "generate", prompt: "雨夜女孩撑伞",
  negativePrompt: "", checkpoint: "model.safetensors", refmods: "", storyboardEnabled: false,
  storyboard: [], extendClip: "", dub: "", upscaleSource: "", upscaler: "",
  pins: "", canvas: "", mask: "", denoise: "", facefix: false, keyframeUntil: "",
  knots: "", shift: "", extraLoras: "", controlnet: "", latentUpscaler: "",
};

function renderCreator(overrides = {}) {
  const props = {
    creative: BASE_CREATIVE,
    set: vi.fn(),
    resolution: { width: 1312, height: 736 },
    alignedFrames: 209,
    loras: new Map(),
    setLoras: vi.fn(),
    refs: [],
    setRefs: vi.fn(),
    firstFrame: null,
    setFirstFrame: vi.fn(),
    lastFrame: null,
    setLastFrame: vi.fn(),
    fileInputRef: { current: null },
    preview: "",
    previewMeta: {},
    precheck: { ok: true, loading: false, stale: false, errors: [], warnings: [], conflicts: [] },
    modelReadiness: {},
    invalidModels: [],
    onSubmit: vi.fn(),
    submitting: false,
    jobs: [],
    onCancel: vi.fn(),
    settings: {},
    system: {},
    models: { checkpoints: [], loras: [], text_encoders: [], vaes: [] },
    step: 1,
    setStep: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<CreatorPanel {...props} />) };
}

const MEMORY_GREEN = {
  available: true,
  commit_available_gib: 6.0,
  commit_limit_gib: 26.0,
  traffic_light: {
    level: "ok",
    label: "绿灯",
    applicable: true,
    summary: "绿灯：提交内存充足。提交余量 6.00 GiB / 上限 26.36 GiB；可以直接开始生成。",
    reasons: [],
    need_gib: 0.5,
    required_gib: 1.0,
    headroom_gib: 3.0,
    commit_available_gib: 6.0,
    commit_limit_gib: 26.0,
    commit_required_gib: 3.0,
  },
};

const MEMORY_RED = {
  available: true,
  traffic_light: {
    level: "error",
    label: "红灯",
    applicable: true,
    summary: "红灯：提交内存不足。直接渲染很可能在 VAE 解码阶段失败。",
    reasons: ["当前内存余量低于本次解码安全线"],
    need_gib: 0.56,
    required_gib: 1.06,
    headroom_gib: 0.4,
    commit_available_gib: 1.2,
    commit_limit_gib: 25.8,
    commit_required_gib: 3.1,
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PreflightMemory", () => {
  it("polls the memory endpoint with the current render parameters and reports a green light", async () => {
    api.mockResolvedValue(MEMORY_GREEN);
    const onVerdict = vi.fn();
    render(
      <PreflightMemory
        mode="t2va"
        frames={209}
        width={1312}
        height={736}
        preloadCodecs="off"
        qkvChunk="auto"
        quant="dit=w4a8 vae-video-dec=int8"
        onVerdict={onVerdict}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("绿灯")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("ok");
    });
    expect(screen.getByText(/提交内存充足/)).toBeTruthy();
    expect(screen.getByText("0.50 GB")).toBeTruthy();
    const url = api.mock.calls[0][0];
    expect(url).toContain("/api/system/memory?");
    expect(url).toContain("mode=t2va");
    expect(url).toContain("frames=209");
    expect(url).toContain("width=1312");
    expect(url).toContain("height=736");
    expect(url).toContain("preload_codecs=off");
    expect(url).toContain("vae-video-dec%3Dint8");
  });

  it("shows a red light with settings shortcut when commit memory is insufficient", async () => {
    api.mockResolvedValue(MEMORY_RED);
    const onVerdict = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <PreflightMemory
        mode="fl2va"
        frames={209}
        width={1312}
        height={736}
        onOpenSettings={onOpenSettings}
        onVerdict={onVerdict}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("红灯")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("error");
    });
    expect(screen.getByText(/提交内存不足/)).toBeTruthy();
    expect(screen.getByText("1.20 GB / 25.8 GB")).toBeTruthy();
    fireEvent.click(screen.getByText("内存设置"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("degrades to an unavailable state instead of throwing", async () => {
    api.mockRejectedValue(new Error("boom"));
    const onVerdict = vi.fn();
    render(
      <PreflightMemory mode="t2va" frames={73} width={736} height={1312} onVerdict={onVerdict} />,
    );
    await waitFor(() => {
      expect(screen.getByText("暂不可用")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("");
    });
    expect(screen.getByText(/读取内存状态失败：boom/)).toBeTruthy();
  });
});

describe("creator wizard lightweight helpers (A6 / P0-4)", () => {
  it("keeps a lightweight template index without heavy prompt builders", () => {
    expect(TEMPLATE_INDEX.length).toBeGreaterThan(20);
    expect(TEMPLATE_INDEX.every((item) => item.id && item.label && item.workflow)).toBe(true);
    expect(TEMPLATE_INDEX.some((item) => "build" in item || "buildZh" in item || "beats" in item)).toBe(false);
    expect(templatesForWorkflowLite("text").length).toBeGreaterThan(0);
    expect(templatesForWorkflowLite("text", "en")[0].label).toBeTruthy();
    expect(storyboardFrameCount([{ seconds: 1 }, { frames: 209 }])).toBe(39 + 209);
    expect(storyboardSeconds([{ frames: 48 }])).toBe(2);
  });

  it("reports missing required fields matching previewReady semantics", () => {
    expect(stepMissingRequirements(2, { creative: BASE_CREATIVE })).toEqual([]);
    expect(stepMissingRequirements(2, { creative: { ...BASE_CREATIVE, checkpoint: "" } })).toEqual(["缺主模型"]);
    expect(stepMissingRequirements(3, { creative: { ...BASE_CREATIVE, prompt: "" } })).toEqual(["缺提示词"]);
    expect(stepMissingRequirements(3, { creative: { ...BASE_CREATIVE, mode: "fl2va" } })).toEqual(["缺首帧"]);
    expect(stepMissingRequirements(3, { creative: { ...BASE_CREATIVE, workflow: "extend", extend: true } })).toEqual(["缺前续视频"]);
    expect(stepMissingRequirements(3, { creative: { ...BASE_CREATIVE, mode: "upscale" } })).toEqual(["缺超分源文件"]);
    expect(stepMissingRequirements(4, { creative: { ...BASE_CREATIVE, steps: -1 } })).toEqual(["步数需在 1–200 之间"]);
  });
});

describe("CreatorPanel wizard gates and reset undo (P0-4 / P0-7 / B2 / B9)", () => {
  it("slims step 1 to 6 workflow cards, a guide button and a collapsible hidden-workflow zone", async () => {
    renderCreator();
    expect(screen.getAllByRole("tab")).toHaveLength(6);
    expect(screen.getByRole("button", { name: "打开工作流指南" })).toBeTruthy();
    expect(screen.getByText("更多能力：视频续写 / 配音重制 / 局部重绘")).toBeTruthy();
    expect(screen.queryByText("WORKFLOW GUIDE")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "打开工作流指南" }));
    expect(await screen.findByText("WORKFLOW GUIDE")).toBeTruthy();
    expect(screen.getByText("MATERIALS")).toBeTruthy();
  });

  it("gates the generate button on precheck ok/stale and offers jump-to-error", () => {
    const onPrecheckJump = vi.fn();
    const onSubmit = vi.fn();
    const { rerender, props } = renderCreator({
      step: 5, onPrecheckJump, onSubmit,
      precheck: { ok: false, loading: false, stale: false, errors: ["主模型缺失"], warnings: [], conflicts: [] },
    });
    fireEvent.click(screen.getByRole("button", { name: "先修复 1 项问题" }));
    expect(onPrecheckJump).toHaveBeenCalledTimes(1);
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText("× 1 项阻塞 · 点击查看")).toBeTruthy();
    rerender(<CreatorPanel {...props} precheck={{ ok: true, loading: true, stale: true, errors: [], warnings: [], conflicts: [] }} />);
    expect(screen.getAllByText("检查中…").length).toBeGreaterThan(0);
    expect(screen.getByRole("button", { name: "检查中…" }).disabled).toBe(true);
    rerender(<CreatorPanel {...props} precheck={{ ok: true, loading: false, stale: false, errors: [], warnings: [], conflicts: [] }} />);
    expect(screen.getByText("✓ 可生成")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "开始生成" }));
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it("confirms workflow switch when advancing from step 1 but not when going back", () => {
    const onConfirmWorkflow = vi.fn();
    const setStep = vi.fn();
    const { rerender, props } = renderCreator({ step: 1, setStep, onConfirmWorkflow });
    fireEvent.click(screen.getByRole("button", { name: "下一步 →" }));
    expect(onConfirmWorkflow).toHaveBeenCalledTimes(1);
    expect(setStep).toHaveBeenCalledWith(2);
    expect(onConfirmWorkflow.mock.invocationCallOrder[0])
      .toBeLessThan(setStep.mock.invocationCallOrder[0]);

    onConfirmWorkflow.mockClear();
    setStep.mockClear();
    rerender(<CreatorPanel {...props} step={2} />);
    fireEvent.click(screen.getByRole("button", { name: "← 上一步" }));
    expect(onConfirmWorkflow).not.toHaveBeenCalled();
    expect(setStep).toHaveBeenCalledWith(1);
  });

  it("disables next step with the missing requirement and supports undo after reset", () => {
    const setStep = vi.fn();
    const set = vi.fn();
    const setRefs = vi.fn();
    renderCreator({ step: 2, setStep, set, setRefs, creative: { ...BASE_CREATIVE, checkpoint: "" } });
    const next = screen.getByRole("button", { name: "下一步 →" });
    expect(next.disabled).toBe(true);
    expect(screen.getByText("步骤未完成：缺主模型")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "更多" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "重置全部参数" }));
    expect(set).toHaveBeenCalled();
    const undo = screen.getByRole("button", { name: "撤销" });
    fireEvent.click(undo);
    expect(setRefs).toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "撤销" })).toBeNull();
  });
});

describe("CreatorPanel split wizard rail (Phase 3)", () => {
  it("keeps the left rail mounted across steps 2–5 with footer outside wizard-layout and aria-current tracked", () => {
    const { container, rerender, props } = renderCreator({ step: 1 });
    const panel = container.querySelector(".wizard-panel");
    const layout = container.querySelector(".wizard-layout");
    const rail = container.querySelector(".wizard-rail");
    expect(layout).toBeTruthy();
    expect(rail).toBeTruthy();
    expect(rail.parentElement).toBe(layout);
    expect(container.querySelector(".wizard-main").parentElement).toBe(layout);
    expect(layout.contains(rail)).toBe(true);
    expect(layout.contains(container.querySelector(".wizard-step-body"))).toBe(true);
    expect(panel.lastElementChild.classList.contains("wizard-footer")).toBe(true);
    expect(layout.contains(panel.querySelector(".wizard-footer"))).toBe(false);

    const railButtons = rail.querySelectorAll("button.wizard-step");
    expect(railButtons).toHaveLength(5);
    for (const nextStep of [2, 3, 4, 5, 1]) {
      rerender(<CreatorPanel {...props} step={nextStep} />);
      expect(container.querySelector(".wizard-rail")).toBe(rail);
      expect(rail.querySelectorAll("button.wizard-step")[nextStep - 1].getAttribute("aria-current")).toBe("step");
      expect(rail.querySelectorAll("button.wizard-step").length).toBe(5);
    }
    expect(rail.querySelector(".wizard-rail-subtitle").textContent).toContain("1/5");
  });

  it("allows backward jumps, redirects blocked forward jumps to first missing step and announces it", () => {
    const setStep = vi.fn();
    renderCreator({
      step: 1,
      setStep,
      creative: { ...BASE_CREATIVE, checkpoint: "", prompt: "雨夜" },
    });
    const step4Btn = screen.getByRole("button", { name: "输出与参数" });
    fireEvent.click(step4Btn);
    expect(setStep).not.toHaveBeenCalledWith(4);
    expect(setStep).toHaveBeenLastCalledWith(2);
    expect(document.activeElement).toBe(step4Btn);

    const railNav = screen.getByRole("navigation", { name: "创作步骤" });
    const liveRegion = railNav.parentElement.querySelector(".wizard-nav-live");
    expect(liveRegion.textContent).toBe("需先完成「模型与步数」：缺主模型");
    expect(screen.getByRole("button", { name: "模型与步数" }).className).toContain("attention");

    setStep.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "选择工作流" }));
    expect(setStep).toHaveBeenLastCalledWith(1);
  });

  it("jumps directly forward when intermediate steps are satisfied and never binds global 1-5 keys", () => {
    const setStep = vi.fn();
    const { rerender, props } = renderCreator({ step: 1, setStep });
    fireEvent.click(screen.getByRole("button", { name: "检查与生成" }));
    expect(setStep).toHaveBeenLastCalledWith(5);

    rerender(<CreatorPanel {...props} step={3} creative={{ ...BASE_CREATIVE, prompt: "" }} />);
    setStep.mockClear();
    fireEvent.click(screen.getByRole("button", { name: "检查与生成" }));
    expect(setStep).not.toHaveBeenCalled();
    expect(railLiveText()).toContain("缺提示词");
    expect(screen.getByRole("button", { name: "选择工作流" })).toBeTruthy();

    function railLiveText() {
      return document.querySelector(".wizard-rail .wizard-nav-live").textContent;
    }
  });

  it("supports ArrowUp/ArrowDown/Home/End focus movement and Enter/Space activation in rail", () => {
    const setStep = vi.fn();
    renderCreator({ step: 1, setStep });
    const nav = screen.getByRole("navigation", { name: "创作步骤" });
    const buttons = within(nav).getAllByRole("button");
    expect(buttons).toHaveLength(5);

    buttons[0].focus();
    fireEvent.keyDown(buttons[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[1]);
    fireEvent.keyDown(buttons[1], { key: "ArrowDown" });
    expect(document.activeElement).toBe(buttons[2]);
    fireEvent.keyDown(buttons[2], { key: "ArrowUp" });
    expect(document.activeElement).toBe(buttons[1]);
    expect(setStep).not.toHaveBeenCalled();

    fireEvent.keyDown(document.activeElement, { key: "Enter" });
    expect(setStep).toHaveBeenLastCalledWith(2);

    fireEvent.keyDown(buttons[1], { key: "End" });
    expect(document.activeElement).toBe(buttons[4]);
    fireEvent.keyDown(buttons[4], { key: "Home" });
    expect(document.activeElement).toBe(buttons[0]);
    setStep.mockClear();
    fireEvent.keyDown(buttons[0], { key: " " });
    expect(setStep).toHaveBeenLastCalledWith(1);

    setStep.mockClear();
    fireEvent.keyDown(document.body, { key: "4" });
    expect(setStep).not.toHaveBeenCalled();
  });

  it("uses one scrollport on .creator-panel, left-aligns the panel and drives grid columns by container width", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/styles.css"), "utf8");
    const block = (selector, allowIndent = false) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = [...css.matchAll(new RegExp(`(?:^|\\n)${allowIndent ? "\\s*" : ""}${escaped}\\s*\\{([^}]*)\\}`, "g"))];
      expect(matches.length, `missing CSS rule ${selector}`).toBeGreaterThan(0);
      return matches.map((m) => m[1]).join("\n");
    };

    const gridPanel = block(".main-grid .creator-panel");
    expect(gridPanel).toContain("max-width: 1600px");
    expect(gridPanel).toContain("justify-self: start");
    expect(gridPanel).toContain("align-self: stretch");
    expect(gridPanel).toContain("max-height: 100%");
    expect(block(".main-grid")).toContain("--col-stage: clamp(380px, 22vw, 440px)");
    expect(block(".main-grid")).toContain("--col-recent: clamp(320px, 18vw, 360px)");
    expect(block(".main-grid")).toContain("minmax(0, 1fr) var(--col-stage) var(--col-recent)");
    expect(css).toContain(".main-grid.preview-compact { grid-template-columns: minmax(0, 1fr) var(--col-stage) var(--col-recent); }");
    expect(css).toContain(".main-grid.recent-collapsed { grid-template-columns: minmax(0, 1fr) var(--col-stage) 44px; }");
    expect(css).toContain(".main-grid.recent-collapsed.preview-compact { grid-template-columns: minmax(0, 1fr) var(--col-stage) 44px; }");

    expect(block(".creator-panel")).toContain("overflow-y: auto");
    expect(block(".creator-panel")).toContain("padding: 16px 16px 0");
    expect(block(".creator-panel")).toContain("scroll-padding-bottom: 80px");
    expect(block(".wizard-panel")).toContain("overflow-y: auto");
    expect(css).toContain(".creator-panel { container-type: inline-size; }");
    expect(block(".wizard-layout")).toContain("flex: 1 0 auto");
    expect(block(".wizard-layout")).toContain("min-height: 0");
    expect(block(".wizard-layout")).toContain("position: relative");
    expect(block(".wizard-layout")).not.toContain("overflow-y: auto");
    for (const selector of [".wizard-main", ".wizard-step-body"]) {
      const decl = block(selector);
      expect(decl).toContain("flex: 0 0 auto");
      expect(decl).toContain("overflow: visible");
      expect(decl).not.toContain("overflow-y: auto");
    }
    expect(css).toMatch(/\.wizard-footer\s*\{\s*position: sticky; bottom: 0;/);

    expect(css).toContain("@container (min-width: 600px)");
    expect(css).toContain("@container (min-width: 1100px)");
    expect(css).toContain("grid-template-columns: 200px minmax(0, 1fr)");
    expect(css).toContain("grid-template-rows: minmax(0, 1fr)");
    expect(css).toContain("position: sticky; top: -16px; align-self: flex-start;");
    const rail = block(".wizard-rail", true);
    expect(rail).toContain("background: transparent");
    expect(rail).not.toContain("border-right");
    expect(block(".wizard-layout", true)).toContain("grid-template-rows: minmax(0, 1fr)");
    const band = block(".wizard-layout::before", true);
    expect(band).toContain("inset: -16px auto -16px -16px");
    expect(band).toContain("width: 216px");
    expect(band).toContain("background: var(--surface-sunk)");
    expect(band).toContain("border-right: 1px solid var(--border)");
    expect(band).toContain("pointer-events: none");
  });

  it("sizes the watermark grid by card container tiers and keeps viewport media queries in the legacy fallback", () => {
    const css = readFileSync(resolve(process.cwd(), "src/styles/styles.library.css"), "utf8");
    const block = (selector) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const matches = [...css.matchAll(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`, "g"))];
      expect(matches.length, `missing CSS rule ${selector}`).toBeGreaterThan(0);
      return matches.map((m) => m[1]).join("\n");
    };
    const section = (start, end) => {
      const from = css.indexOf(start);
      const to = css.indexOf(end, from);
      expect(from, `missing CSS anchor ${start}`).toBeGreaterThan(-1);
      expect(to, `missing CSS anchor ${end}`).toBeGreaterThan(from);
      return css.slice(from, to);
    };

    const card = block(".watermark-card");
    expect(card).toContain("container-type: inline-size");
    expect(card).toContain("container-name: watermark");
    expect(block(".watermark-card .section-title-row")).toContain("align-items: center");
    expect(block(".watermark-card .section-title-row > div")).toContain("min-width: 0");
    expect(block(".watermark-grid")).toContain("grid-template-columns: minmax(0, 1fr)");
    expect(block(".watermark-target")).toContain("min-height: 44px");
    expect(block(".watermark-target > span")).toContain("flex: 1");
    expect(block(".watermark-target small")).toContain("overflow-wrap: anywhere");
    expect(block(".watermark-preview > small")).toContain("overflow-wrap: anywhere");
    expect(block(".watermark-preview-stage")).toContain("min-height: 72px");
    expect(block(".watermark-preview-stage::before")).toContain("inset: 10px 12px");
    expect(block(".watermark-preview-stage em")).toContain("max-width: calc(100% - 24px)");

    const twoCols = section("@container watermark (min-width: 420px)", "@container watermark (min-width: 644px)");
    expect(twoCols).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 1.1fr)");
    expect(twoCols).toContain(".watermark-preview { grid-column: 1 / -1; }");
    expect(twoCols).toContain("min-height: 72px");

    const threeCols = section("@container watermark (min-width: 644px)", "@supports not (container-type: inline-size)");
    expect(threeCols).toContain("grid-template-columns: minmax(170px, .9fr) minmax(240px, 1.1fr) minmax(210px, .9fr)");
    expect(threeCols).toContain(".watermark-preview { grid-column: auto; }");
    expect(threeCols).toContain("min-height: 64px");

    const watermarkStart = css.indexOf(".watermark-card {");
    const fallbackStart = css.indexOf("@supports not (container-type: inline-size)", watermarkStart);
    expect(fallbackStart).toBeGreaterThan(watermarkStart);
    expect(css.slice(watermarkStart, fallbackStart)).not.toContain("@media");
    const fallback = css.slice(fallbackStart);
    expect(fallback).toContain("@media (max-width: 980px)");
    expect(fallback).toContain("@media (max-width: 620px)");
    expect(fallback).toContain(".watermark-master { width: 100%; }");
  });
});

describe("OutputPanel ETA, SSE badge and cancel confirmation (B1 / B3 / D2)", () => {
  const makeJob = (status = "running") => ({
    id: "job-1", status, progress: 40, started_epoch: Date.now() / 1000 - 120,
    stage_label: "采样 3/8", estimate: { estimated_seconds: 900 },
  });

  it("shows remaining ETA, completed steps and SSE disconnect badge", () => {
    render(
      <OutputPanel
        selectedJobId="job-1"
        selectedJob={makeJob()}
        logs={{ text: "采样中…", hudLines: [], hudStatus: "" }}
        sseConnected={false}
        activeJobProgress={{ etaSeconds: 540, percent: 40 }}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText(/预计剩余 ≈ 9 分/)).toBeTruthy();
    expect(screen.getByText(/已完成 3 \/ 8 步/)).toBeTruthy();
    expect(screen.getByText("实时连接中断，每 2 秒刷新")).toBeTruthy();
  });

  it("confirms stopping a running job and skips confirmation for queued jobs", () => {
    const onCancel = vi.fn();
    const setConfirmDialog = vi.fn();
    const { rerender } = render(
      <OutputPanel selectedJobId="job-1" selectedJob={makeJob("running")} logs={{ text: "" }}
        onCancel={onCancel} setConfirmDialog={setConfirmDialog} onRetry={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "停止任务" }));
    expect(setConfirmDialog).toHaveBeenCalledTimes(1);
    expect(setConfirmDialog.mock.calls[0][0].detail).toContain("已完成的部分不会保留");
    rerender(
      <OutputPanel selectedJobId="job-1" selectedJob={makeJob("queued")} logs={{ text: "" }}
        onCancel={onCancel} setConfirmDialog={setConfirmDialog} onRetry={vi.fn()} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "停止任务" }));
    expect(onCancel).toHaveBeenCalledWith("job-1");
    expect(screen.getByRole("button", { name: "重新排队" })).toBeTruthy();
  });
});

describe("useCreatorForm workflow switch reset", () => {
  const MODELS = {
    checkpoints: [],
    loras: [{ path: "l1.safetensors", name: "l1.safetensors" }],
    text_encoders: [],
    vaes: [],
  };

  function setup() {
    return renderHook(() => useCreatorForm({
      settings: null,
      models: MODELS,
      navigate: vi.fn(),
      setDramaImport: vi.fn(),
      onToast: vi.fn(),
    }));
  }

  it("clears previous workflow prompt, refs, loras and params on confirm", () => {
    const { result } = setup();
    act(() => {
      result.current.setCreative((prev) => ({
        ...prev,
        workflow: "text",
        mode: "t2va",
        prompt: "上一个工作流的提示词",
        negativePrompt: "旧负向",
        seed: 42,
        guidance: "apg",
        steps: 12,
        windowFrames: "90",
        watermarkText: "mymark",
        expertMode: true,
      }));
      result.current.setRefs([{ path: "a.png", name: "a.png", kind: "image", url: "/api/uploads/a.png" }]);
      result.current.setFirstFrame({ path: "f.png", name: "f.png", url: "/api/uploads/f.png" });
      result.current.setLoras(new Map([["l1.safetensors", { checked: true, strength: 1, modifier: "" }]]));
    });

    // 未切换工作流时点下一步：保留当前表单数据。
    let changed = true;
    act(() => { changed = result.current.confirmWorkflowSwitch(); });
    expect(changed).toBe(false);
    expect(result.current.creative.prompt).toBe("上一个工作流的提示词");

    // 选择新工作流后点下一步：清空上一个工作流的提示词/素材/LoRA/参数，套用新工作流默认值。
    act(() => { result.current.applyWorkflow("frames"); });
    act(() => { changed = result.current.confirmWorkflowSwitch(); });
    expect(changed).toBe(true);
    const next = result.current.creative;
    expect(next.workflow).toBe("frames");
    expect(next.mode).toBe("fl2va");
    expect(next.prompt).toBe("");
    expect(next.negativePrompt).toBe("");
    expect(next.seed).toBe(-1);
    expect(next.guidance).toBe("");
    expect(next.windowFrames).toBe("");
    expect(next.steps).toBe("4");
    expect(next.quant).toContain("vae-video-dec=int8");
    expect(next.watermarkText).toBe("mymark");
    expect(next.expertMode).toBe(true);
    expect(result.current.refs).toEqual([]);
    expect(result.current.firstFrame).toBeNull();
    expect([...result.current.loras.values()].some((item) => item.checked)).toBe(false);

    // 同一工作流再次确认不再清空。
    act(() => { changed = result.current.confirmWorkflowSwitch(); });
    expect(changed).toBe(false);
  });

  it("keeps data loaded from examples when confirming the same workflow", () => {
    const { result } = setup();
    act(() => {
      result.current.applyExample({
        id: "ex1", workflow: "frames", title: "示例", promptZh: "示例提示词",
      }, "zh");
    });
    expect(result.current.creative.prompt).toBe("示例提示词");
    let changed = true;
    act(() => { changed = result.current.confirmWorkflowSwitch(); });
    expect(changed).toBe(false);
    expect(result.current.creative.prompt).toBe("示例提示词");
  });
});

