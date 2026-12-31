import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
    "requestRedrawAllShots", "renderShot", "requestBatchDeleteShots", "rerunNeedsFixShots",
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
    keyframing: false,
    undoDelete: null,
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

  it("成片就绪直接展示成片卡（视频/下载/新建下一集/移除成片），渲染中保留详情入口", () => {
    const clearRenderOutput = vi.fn();
    const openNewEpisodeDialog = vi.fn();
    const finished = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")], {
            render_job_id: "job-9",
            render_output_url: "/api/output/drama/final.mp4",
            render_status: "rendered",
          }),
          renderStatus: { text: "已成片", tone: "ok" },
          clearRenderOutput,
          openNewEpisodeDialog,
        })}
      />
    );
    expect(finished.container.querySelector("details.drama-render-panel")).toBeNull();
    const card = finished.container.querySelector(".drama-film-card");
    expect(card).toBeTruthy();
    expect(card.querySelector("video")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "＋ 新建下一集" }));
    expect(openNewEpisodeDialog).toHaveBeenCalledTimes(1);
    expect(screen.getByText("下载成片")).toBeTruthy();
    expect(screen.getByText("移除成片")).toBeTruthy();

    cleanup();
    const running = render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")], { render_job_id: "job-9", render_status: "running" }),
          renderStatus: { text: "渲染中", tone: "busy" },
        })}
      />
    );
    expect(running.container.querySelector(".drama-film-card")).toBeNull();
    const runningPanel = running.container.querySelector("details.drama-render-panel");
    expect(runningPanel.open).toBe(false);
    expect(runningPanel.textContent).toContain("展开查看详情");
    expect(runningPanel.textContent).toContain("正在逐镜渲染并拼接，完成后会自动收进项目。");
  });

  it("生成中显示整集进度行（已完成 N/M），可点停止整集", () => {
    const requestStopDramaQueue = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { status: "rendered", output_url: "/o.mp4" }), shot("s2")], {
            render_status: "running",
            render_queue: ["s2"],
            render_job_ids: { s2: "job-2" },
          }),
          renderStatus: { text: "生成中", tone: "busy" },
          queueActive: true,
          queueRows: [{ key: "s2", index: 2, jobId: "job-2", tone: "busy", text: "生成中", chained: true }],
          shotStats: { total: 2, done: 1, busy: 1, failed: 0, draft: 0, approved: 1, needsFix: 0, unreviewed: 1, reruns: 0, reasonCounts: {} },
          requestStopDramaQueue,
        })}
      />
    );
    expect(screen.getByText("生成中 1/2 镜")).toBeTruthy();
    // T4.3：live 区域只包住进度文本，不包含每秒刷新的已用/约剩。
    const live = document.querySelector('[aria-live="polite"]');
    expect(live?.textContent).toBe("生成中 1/2 镜");
    fireEvent.click(screen.getByRole("button", { name: "停止整集" }));
    expect(requestStopDramaQueue).toHaveBeenCalledTimes(1);
  });
});

describe("DramaShotsTab QC 门禁提示", () => {
  const stats = { total: 1, done: 0, busy: 0, failed: 0, draft: 1, approved: 0, needsFix: 0, unreviewed: 1, reruns: 0, reasonCounts: {} };

  it("高风险镜头未核验时列出待办镜号，并可直接补拍缺失关键帧", () => {
    const previewMissingKeyframes = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { risk_flags: ["多人同框"] })]),
          shotStats: stats,
          previewMissingKeyframes,
        })}
      />
    );
    expect(screen.getByText("生成前还差这几步")).toBeTruthy();
    expect(screen.getByText("第 1 镜还没试拍关键帧：先试拍关键帧，再在该镜头卡点「通过」。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "补拍缺失关键帧（1）" }));
    expect(previewMissingKeyframes).toHaveBeenCalledTimes(1);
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
    expect(screen.queryByRole("button", { name: /补拍缺失关键帧/ })).toBeNull();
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

describe("DramaShotsTab S1 防误触入口", () => {
  it("没有镜头成片时不显示全部重绘，有成片时点击交给确认入口", () => {
    const requestRedrawAllShots = vi.fn();
    render(
      <DramaShotsTab {...tabProps({ project: makeProject([shot("s1")]), requestRedrawAllShots })} />
    );
    expect(screen.queryByRole("button", { name: "全部重新生成" })).toBeNull();
    cleanup();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { status: "rendered", output_url: "/o1.mp4" })]),
          requestRedrawAllShots,
        })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "全部重新生成" }));
    expect(requestRedrawAllShots).toHaveBeenCalledTimes(1);
  });

  it("默认只补缺失关键帧，已有任何关键帧时提供重拍全部关键帧入口", () => {
    const previewMissingKeyframes = vi.fn();
    const requestPreviewAllKeyframes = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([
            shot("s1", { keyframe_url: "/k1.png" }),
            shot("s2"),
            shot("s3"),
          ]),
          previewMissingKeyframes,
          requestPreviewAllKeyframes,
        })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "补拍缺失关键帧（2）" }));
    expect(previewMissingKeyframes).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "重拍全部关键帧" }));
    expect(requestPreviewAllKeyframes).toHaveBeenCalledTimes(1);
  });

  it("没有关键帧时不出现重拍全部入口", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          previewMissingKeyframes: vi.fn(),
          requestPreviewAllKeyframes: vi.fn(),
        })}
      />
    );
    expect(screen.getByRole("button", { name: "补拍缺失关键帧（1）" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "重拍全部关键帧" })).toBeNull();
  });

  it("删除镜头后的撤销条可以撤销或关闭", () => {
    const onUndoDelete = vi.fn();
    const onDismissUndoDelete = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          undoDelete: { index: 0, shot: { id: "s1" } },
          onUndoDelete,
          onDismissUndoDelete,
        })}
      />
    );
    expect(screen.getByText("已删除镜头 1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    fireEvent.click(screen.getByRole("button", { name: "关闭撤销提示" }));
    expect(onUndoDelete).toHaveBeenCalledTimes(1);
    expect(onDismissUndoDelete).toHaveBeenCalledTimes(1);
  });
});

describe("DramaShotsTab 提交前检查 chip（T2.5）", () => {
  const gatedPreflight = {
    status: "blocked",
    errors: ["第 1 镜未通过关键帧核验"],
    warnings: [],
    counts: { characters: 1, scenes: 1, shots: 2, extensions: 0 },
    qc: {
      gate: true, strict: false, approved: 1, needs_fix: 0,
      keyframe_pending: 1, reruns: 3, reason_counts: { hand_artifact: 2 },
    },
  };

  it("chip 显示待处理数量，展开后显示 QC 统计、原因分布与问题清单", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { risk_flags: ["多人同框"] })]),
          preflight: gatedPreflight,
        })}
      />
    );
    const pop = document.querySelector(".drama-preflight-pop");
    expect(pop).toBeTruthy();
    expect(pop.open).toBe(false);
    fireEvent.click(screen.getByText("× 1 项待处理"));
    expect(screen.getByText("生成前检查 · 高风险镜头先试拍关键帧")).toBeTruthy();
    expect(screen.getByText("累计重跑 3")).toBeTruthy();
    expect(screen.getByText(/手部畸形 2/)).toBeTruthy();
    expect(screen.getByText("第 1 镜未通过关键帧核验")).toBeTruthy();
    expect(screen.getByRole("button", { name: "重新检查" })).toBeTruthy();
  });

  it("无阻塞显示可生成；有阻塞时点生成按钮会展开检查面板（不拦提交）", () => {
    const submitStoryboard = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          preflight: { status: "ok", errors: [], warnings: [], counts: {}, qc: null },
          submitStoryboard,
        })}
      />
    );
    expect(screen.getByText("✓ 可生成")).toBeTruthy();
    fireEvent.click(screen.getByText("✓ 可生成"));
    expect(screen.getByText("项目已就绪，可以提交生成。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "生成短剧成片" }));
    expect(submitStoryboard).toHaveBeenCalledTimes(1);

    cleanup();
    const submitBlocked = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          preflight: { status: "blocked", errors: ["主模型缺失"], warnings: [], counts: {}, qc: null },
          submitStoryboard: submitBlocked,
        })}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: "生成短剧成片" }));
    expect(submitBlocked).toHaveBeenCalledTimes(1);
    expect(screen.getByText("主模型缺失")).toBeTruthy();
  });

  it("rerunImpact 以小字显示在 CTA 旁", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          rerunImpact: { pendingCount: 3, total: 8, reusableCount: 5, first: 1, last: 8 },
        })}
      />
    );
    expect(screen.getByText("本次重新生成 3/8 镜")).toBeTruthy();
  });

  it("T2.1 审片模式：关闭后焦点回到开始审片按钮", async () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1", { status: "rendered", output_url: "/o.mp4" })]),
        })}
      />
    );
    const startButton = screen.getByRole("button", { name: "开始审片" });
    fireEvent.click(startButton);
    expect(screen.getByRole("dialog", { name: "审片模式" })).toBeTruthy();
    fireEvent.click(screen.getByLabelText("退出审片"));
    await waitFor(() => expect(document.activeElement).toBe(startButton));
  });
});

describe("DramaShotsTab 批量秒数容错（T3.6）", () => {
  it("空值禁用「设为该时长」，合法值可点击", () => {
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          shotSelectMode: true,
          selectedShotIds: ["s1"],
          shotEntries: [{ shot: shot("s1"), index: 0 }],
          shotPager: { pageItems: [{ shot: shot("s1"), index: 0 }], page: 1, pageSize: 20, total: 1, setPage: vi.fn(), setPageSize: vi.fn() },
          batchShotSeconds: "",
          batchShotSecondsValid: false,
        })}
      />
    );
    expect(screen.getByRole("button", { name: "设为该时长" }).disabled).toBe(true);

    cleanup();
    const applyBatchShotSeconds = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([shot("s1")]),
          shotSelectMode: true,
          selectedShotIds: ["s1"],
          shotEntries: [{ shot: shot("s1"), index: 0 }],
          shotPager: { pageItems: [{ shot: shot("s1"), index: 0 }], page: 1, pageSize: 20, total: 1, setPage: vi.fn(), setPageSize: vi.fn() },
          batchShotSeconds: "7",
          batchShotSecondsValid: true,
          applyBatchShotSeconds,
        })}
      />
    );
    const apply = screen.getByRole("button", { name: "设为该时长" });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    expect(applyBatchShotSeconds).toHaveBeenCalledTimes(1);
  });
});
