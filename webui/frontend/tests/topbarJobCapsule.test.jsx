import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(() => Promise.resolve({})) };
});

import { Topbar } from "../src/layout/Topbar.jsx";
import { OutputPanel } from "../src/creator/OutputPanel.jsx";
import { computeActiveJobProgress } from "../src/shared/jobStore.js";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("Topbar running job capsule", () => {
  it("keeps long prompt title in an ellipsized span and progress in a non-shrinking meta span", () => {
    const longTitle = "参考<Picture 1>中的女性形象，<Subject 1>置身于一间暖色调的卧室内，侧身斜倚在深酒红色丝绒沙发上，肩颈线条在柔光中若隐若现…";
    render(
      <Topbar
        system={{ gpu: {} }}
        models={{ checkpoints: [] }}
        settings={{}}
        activeJobProgress={{ id: "job-1", title: longTitle, percent: 26, etaSeconds: 360 }}
      />,
    );
    const button = document.querySelector(".topbar-job-progress");
    expect(button).toBeTruthy();
    const titleSpan = button.querySelector(".topbar-job-text");
    const metaSpan = button.querySelector(".topbar-job-meta");
    expect(titleSpan.textContent).toBe(longTitle);
    expect(metaSpan.textContent).toBe("26% · 约 6 分");
    expect(button.getAttribute("aria-label")).toContain("26% · 约 6 分");
    expect(button.getAttribute("title")).toContain(longTitle);
    // 右侧按钮仍在同一顶栏内渲染，不被挤出 DOM
    expect(document.querySelector(".topbar-gear")).toBeTruthy();
  });

  it("renders capsule without undefined when title or eta is missing", () => {
    render(
      <Topbar
        system={{ gpu: {} }}
        models={{ checkpoints: [] }}
        settings={{}}
        activeJobProgress={{ id: "job-1", percent: 0, etaSeconds: null }}
      />,
    );
    const button = document.querySelector(".topbar-job-progress");
    expect(button.textContent).not.toContain("undefined");
    expect(button.querySelector(".topbar-job-meta").textContent).toBe("0%");
  });

  it("capsule CSS shrinks and ellipsizes instead of using flex:none", () => {
    const css = readFileSync(resolve(__dirname, "../src/styles/styles.css"), "utf8");
    const block = css.match(/\.topbar-job-progress\s*\{[^}]*\}/)?.[0] || "";
    expect(block).toContain("min-width: 0");
    expect(block).not.toContain("flex: none");
    expect(css).toMatch(/\.topbar-job-text\s*\{[^}]*text-overflow:\s*ellipsis[^}]*\}/);
  });
});

describe("Active job progress scoping", () => {
  it("computeActiveJobProgress includes job id so consumers can match selected job", () => {
    const result = computeActiveJobProgress(
      [{ id: "job-a", status: "running", title: "提示词", progress: 20, started_epoch: 0 }],
      new Map(),
    );
    expect(result.id).toBe("job-a");
    expect(result.percent).toBe(20);
  });

  it("OutputPanel ignores ETA and steps of another running job when viewing a different job", () => {
    const selectedJob = {
      id: "job-old", status: "running", progress: 10,
      started_epoch: Date.now() / 1000 - 60,
      estimate: { estimated_seconds: 600 },
      params: { steps: 4 },
    };
    render(
      <OutputPanel
        selectedJobId="job-old"
        selectedJob={selectedJob}
        logs={{ text: "", hudLines: [], hudStatus: "" }}
        sseConnected
        activeJobProgress={{
          id: "job-other", title: "3/4 侧身像", etaSeconds: 120, totalSteps: 4, completedSteps: 3,
        }}
        onCancel={vi.fn()}
      />,
    );
    // 不应显示其他任务的 2 分剩余，也不应从提示词 "3/4" 解析出步数
    expect(screen.queryByText(/预计剩余 ≈ 2 分/)).toBeNull();
    expect(screen.queryByText(/已完成 3 \/ 4 步/)).toBeNull();
  });
});
