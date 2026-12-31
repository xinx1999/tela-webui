import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DramaShotsTab } from "../src/drama/DramaShotsTab.jsx";

const shot = (id, extra = {}) => ({ id, prompt: `prompt-${id}`, seconds: 5, chain: true, status: "draft", ...extra });

const makeProject = (shots = [], extra = {}) => ({
  id: "drama-1",
  title: "测试剧·第一集",
  characters: [],
  scenes: [],
  shots,
  qc_gate: true,
  require_keyframe_all: false,
  render_job_id: "",
  render_output_url: "",
  render_status: "",
  ...extra,
});

const tabProps = (overrides = {}) => {
  const fns = [
    "addShot", "applyBatchShotChain", "applyBatchShotCharacters", "applyBatchShotKeyframeFirst",
    "applyBatchShotReview", "applyBatchShotScene", "applyBatchShotSeconds", "clearRenderOutput",
    "clearShotOutput", "deleteShot", "jumpToShot", "moveShot", "onOpenJob", "optimizeShotPrompt",
    "redrawAllShots", "renderShot", "requestBatchDeleteShots", "rerunNeedsFixShots",
    "retryFailedShots", "skipFailedShots", "unskipShot", "setBatchShotChain",
    "setBatchShotCharacterIds", "setBatchShotCharacterMode", "setBatchShotKeyframeFirst",
    "setBatchShotSceneId", "setBatchShotSeconds", "setSelectedShotIds", "setShotFilter",
    "setShotJumpValue", "setShotSelectMode", "submitStoryboard", "toggleSelectCurrentPage",
    "toggleSelectShot", "updateShot",
  ];
  const base = Object.fromEntries(fns.map((name) => [name, vi.fn()]));
  return {
    ...base,
    project: makeProject([]),
    queueActive: false,
    queueLabel: "测试剧·第一集",
    queueRows: [],
    renderStatus: { text: "渲然", tone: "idle" },
    busy: {},
    batchShotChain: false,
    batchShotCharacterIds: [],
    batchShotCharacterMode: "add",
    batchShotKeyframeFirst: false,
    batchShotSceneId: "",
    batchShotSeconds: 5,
    selectedShotIds: [],
    shotEntries: [],
    shotFilter: "all",
    shotFilterCounts: { all: 0, needs_fix: 0, approved: 0, unreviewed: 0, draft: 0, busy: 0, failed: 0, done: 0 },
    shotJumpValue: "",
    shotPager: { pageItems: [], page: 1, pageSize: 20, total: 0, setPage: vi.fn(), setPageSize: vi.fn() },
    shotSelectMode: false,
    shotStats: { total: 0, approved: 0, needsFix: 0, unreviewed: 0, reruns: 0, reasonCounts: {} },
    storyboardBusy: false,
    storyboardLocked: false,
    totalFrames: 0,
    upscaleLabel: "",
    ...overrides,
  };
};

afterEach(cleanup);

describe("DramaShotsTab 状态摘要", () => {
  it("把成片进度与审片进度合并为一行摘要，不再各占一块面板", () => {
    const { container } = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { status: "rendered", output_url: "/a.mp4" }), shot("s2")]),
          shotStats: { total: 2, done: 1, busy: 0, failed: 0, draft: 1, approved: 1, needsFix: 0, unreviewed: 1, reruns: 0, reasonCounts: {} },
        })}
      />
    );
    const summary = container.querySelector(".drama-shot-summary");
    expect(summary).toBeTruthy();
    expect(summary.textContent).toContain("已成片 1/2");
    expect(summary.textContent).toContain("草稿 1");
    expect(summary.textContent).toContain("已通过 1/2 · 需修改 0 · 未审 1");
    expect(summary.querySelector('[aria-label="审片进度概览"]')).toBeTruthy();
    expect(container.querySelector(".drama-shot-overview")).toBeNull();
    expect(container.querySelector(".drama-review-progress")).toBeNull();
  });

  it("生成队列与项目成片默认折叠为一行入口，展开后才显示明细", () => {
    const queueRows = [
      { key: "s1", index: 1, jobId: "job-1", tone: "busy", text: "生成中", chained: false },
      { key: "s2", index: 2, jobId: "", tone: "idle", text: "等待中", chained: true },
    ];
    const { container } = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1"), shot("s2")]),
          queueActive: true,
          queueRows,
          renderStatus: { text: "生成中", tone: "busy" },
        })}
      />
    );
    const queue = container.querySelector("details.drama-render-queue");
    expect(queue).toBeTruthy();
    expect(queue.open).toBe(false);
    expect(queue.textContent).toContain("生成队列 · 测试剧·第一集");
    expect(queue.textContent).toContain("共 2 镜，已按镜头顺序一次性排好，服务端逐个执行");
    expect(queue.textContent).toContain("第 1/2 镜");
    expect(queue.querySelectorAll(".drama-render-queue-row")).toHaveLength(2);
  });

  it("项目成片折叠为摘要行：成片可展开观看，渲染中显示详情入口", () => {
    const finished = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")], {
            render_job_id: "job-9",
            render_output_url: "/api/output/drama/final.mp4",
            render_status: "rendered",
          }),
          renderStatus: { text: "已成片", tone: "ok" },
        })}
      />
    );
    const panel = finished.container.querySelector("details.drama-render-panel");
    expect(panel).toBeTruthy();
    expect(panel.open).toBe(false);
    expect(panel.textContent).toContain("项目成片");
    expect(panel.textContent).toContain("展开查看成片");
    expect(panel.textContent).toContain("下载成片");
    expect(panel.querySelector("video")).toBeTruthy();

    cleanup();
    const running = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")], { render_job_id: "job-9", render_status: "running" }),
          renderStatus: { text: "渲染中", tone: "busy" },
        })}
      />
    );
    const runningPanel = running.container.querySelector("details.drama-render-panel");
    expect(runningPanel.open).toBe(false);
    expect(runningPanel.textContent).toContain("展开查看详情");
    expect(runningPanel.textContent).toContain("正在逐镜渲染并拼接，完成后会自动收进项目。");
  });
});

describe("DramaShotsTab QC 门禁提示", () => {
  const stats = { total: 1, done: 0, busy: 0, failed: 0, draft: 1, approved: 0, needsFix: 0, unreviewed: 1, reruns: 0, reasonCounts: {} };

  it("高风险镜头未核验时列出待办镜号，并可直接批量试拍关键帧", () => {
    const previewKeyframes = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { risk_flags: ["多人同框"] })]),
          shotStats: stats,
          previewKeyframes,
        })}
      />
    );
    expect(screen.getByText("生成前还差这几步")).toBeTruthy();
    expect(screen.getByText("第 1 镜还没试拍关键帧：先试拍关键帧，再在该镜头卡点「通过」。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "批量试拍关键帧" }));
    expect(previewKeyframes).toHaveBeenCalledTimes(1);
  });

  it("标记需修改且已有成片的镜头会提示先重跑，不显示试拍按钮", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { status: "rendered", output_url: "/a.mp4", review: "needs_fix" })]),
          shotStats: { ...stats, done: 1, draft: 0, needsFix: 1, unreviewed: 0 },
        })}
      />
    );
    expect(screen.getByText("第 1 镜标记为「需修改」且已有成片：请先重跑并通过审片。")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "批量试拍关键帧" })).toBeNull();
  });

  it("核验通过或关闭关卡后不再显示门禁提示", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { risk_flags: ["多人同框"], keyframe_path: "C:/kf.png", review: "approved" })]),
          shotStats: { ...stats, approved: 1, unreviewed: 0 },
        })}
      />
    );
    expect(screen.queryByText("生成前还差这几步")).toBeNull();

    cleanup();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { risk_flags: ["多人同框"] })], { qc_gate: false }),
          shotStats: stats,
        })}
      />
    );
    expect(screen.queryByText("生成前还差这几步")).toBeNull();
  });
});
