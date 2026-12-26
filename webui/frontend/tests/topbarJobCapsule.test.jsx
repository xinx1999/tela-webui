import React from "react";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(() => Promise.resolve({})) };
});

import { api } from "../src/shared/api.js";
import App from "../src/App.jsx";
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

  it("clicking the capsule navigates to the workbench with the active job id", () => {
    const onNavigate = vi.fn();
    render(
      <Topbar
        system={{ gpu: {} }}
        models={{ checkpoints: [] }}
        settings={{}}
        onNavigate={onNavigate}
        activeJobProgress={{ id: "job-active", title: "白夜微醺·第01集 · 第 4/6 镜", percent: 95, etaSeconds: 120 }}
      />,
    );
    fireEvent.click(document.querySelector(".topbar-job-progress"));
    expect(onNavigate).toHaveBeenCalledWith("create", "job-active");
  });

  it("workbench selects the active job when opening it from the capsule", async () => {
    localStorage.clear();
    localStorage.setItem("tela.selectedJobId", "job-old");
    const now = Date.now() / 1000;
    const jobs = [
      {
        id: "job-active", title: "白夜微醺·第01集 · 第 4/6 镜", status: "running",
        progress: 95, started_epoch: now, params: { mode: "t2va" },
      },
      {
        id: "job-old", title: "旧任务", status: "completed",
        progress: 100, started_epoch: now - 600, params: { mode: "t2va" },
      },
    ];
    vi.mocked(api).mockImplementation(async (path) => {
      if (path === "/api/jobs") return { jobs, total: jobs.length };
      if (path === "/api/system/power") return { shutdown: null };
      if (String(path).includes("/logs")) return { text: "", hud_lines: [], hud_status: "" };
      return {};
    });
    const { container } = render(<App />);
    await waitFor(() => expect(container.querySelector(".log-job-id")?.textContent).toBe("job-old"));
    fireEvent.click(container.querySelector(".topbar-job-progress"));
    await waitFor(() => expect(container.querySelector(".log-job-id")?.textContent).toBe("job-active"));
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

  it("picks the FIFO head among queued jobs when nothing is running", () => {
    const result = computeActiveJobProgress(
      [
        { id: "q3", status: "queued", created_at: "2026-01-01T00:00:03Z" },
        { id: "q2", status: "queued", created_at: "2026-01-01T00:00:02Z" },
        { id: "q1", status: "queued", created_at: "2026-01-01T00:00:01Z" },
      ],
      new Map(),
    );
    expect(result.id).toBe("q1");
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
