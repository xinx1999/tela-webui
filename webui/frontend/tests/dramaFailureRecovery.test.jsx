import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  planDramaRender,
  prepareDramaMissingShotRetry,
  recommendedDramaProfile,
} from "../src/drama/dramaHelpers.js";
import { DramaShotsTab } from "../src/drama/DramaShotsTab.jsx";
import { effectiveShotStatus } from "../src/drama/dramaParts.jsx";

const MODELS = {
  checkpoints: [
    {
      name: "minimax_h3_ref2va_pruned_int8.safetensors",
      path: "C:/models/ref2va-int8.safetensors",
      role: "ref2va",
      precision: "int8",
    },
  ],
  loras: [],
  text_encoders: [{ name: "qwen3vl_int8.safetensors", path: "C:/models/te-int8.safetensors" }],
  upscalers: [],
};

const makeProject = (shots = [], extra = {}) => ({
  id: "drama-1",
  title: "测试剧·第一集",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  audio: "generate",
  style: "统一冷色雨夜风格",
  state_carry: "",
  model: {
    checkpoint: "C:/models/wrong.safetensors",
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
  shots,
  chained_upscale: { enabled: true },
  preview_refine: true,
  ...extra,
});

const shot = (id, extra = {}) => ({
  id,
  prompt: `prompt-${id}`,
  seconds: 5,
  chain: true,
  status: "draft",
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
    ...overrides,
  };
};

afterEach(cleanup);

describe("recommendedDramaProfile", () => {
  it("套用 6 步均衡模型与精度，关闭逐镜预览，保留创作与画幅设定", () => {
    const project = makeProject([shot("s1")]);
    const next = recommendedDramaProfile(project, MODELS);
    expect(next).not.toBe(project);
    expect(next.precision).toBe("int8");
    expect(next.model.checkpoint).toBe("C:/models/ref2va-int8.safetensors");
    expect(next.model.steps).toBe("6");
    expect(next.preview_refine).toBe(false);
    // 创作内容与画幅、像素、风格不动
    expect(next.aspect).toBe(project.aspect);
    expect(next.megapixels).toBe(project.megapixels);
    expect(next.style).toBe(project.style);
    expect(next.chained_upscale).toEqual(project.chained_upscale);
  });

  it("没有可用视频模型时原样返回，避免清空用户已选主模型", () => {
    const project = makeProject([shot("s1")]);
    expect(recommendedDramaProfile(project, { checkpoints: [], loras: [], text_encoders: [] })).toBe(project);
  });
});

describe("planDramaRender 跳过镜", () => {
  it("跳过镜不进入待生成，且其后衔接镜改为独立生成", () => {
    const project = makeProject([
      shot("s1"),
      shot("s2", { skipped: true, status: "skipped" }),
      shot("s3"),
    ]);
    const plan = planDramaRender(project);
    expect(plan.pending).toEqual(["s1", "s3"]);
    const s3 = plan.entries.find((entry) => entry.shot.id === "s3");
    expect(s3.chain).toBe(false);
  });

  it("跳过镜不被 missing 补跑逻辑重新入队", () => {
    const project = makeProject([
      shot("s1", { status: "rendered", output_path: "C:/o/s1.mp4", output_fingerprint: "x" }),
      shot("s2", { skipped: true, status: "skipped" }),
      shot("s3"),
    ]);
    const retried = prepareDramaMissingShotRetry(project, ["s2"]);
    expect(retried.render_queue).not.toContain("s2");
  });

  it("effectiveShotStatus 对跳过镜显示「已跳过」", () => {
    expect(effectiveShotStatus({ id: "s2", skipped: true, status: "skipped" })).toEqual({
      text: "已跳过",
      tone: "idle",
    });
  });
});

describe("DramaShotsTab 失败恢复条", () => {
  it("存在失败镜时显示重试与跳过按钮，并转发回调", () => {
    const retryFailedShots = vi.fn();
    const skipFailedShots = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([
            shot("s1", { status: "failed" }),
            shot("s2", { status: "canceled" }),
          ]),
          retryFailedShots,
          skipFailedShots,
        })}
      />
    );
    expect(screen.getByText("2 个镜头未完成")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重试失败镜" }));
    expect(retryFailedShots).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "跳过并继续" }));
    expect(skipFailedShots).toHaveBeenCalledTimes(1);
  });

  it("存在跳过镜时显示恢复按钮并回传该镜 id", () => {
    const unskipShot = vi.fn();
    render(
      <DramaShotsTab
        {...tabProps({
          project: makeProject([
            shot("s1", { skipped: true, status: "skipped" }),
            shot("s2"),
          ]),
          unskipShot,
        })}
      />
    );
    expect(screen.getByText("已跳过 1 个镜头")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "恢复第 1 镜" }));
    expect(unskipShot).toHaveBeenCalledWith("s1");
  });
});
