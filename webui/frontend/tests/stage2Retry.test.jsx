import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: vi.fn(() => Promise.resolve({ text: "", hud_lines: [], hud_status: "" })),
    postJson: vi.fn(() => Promise.resolve({})),
    toast: vi.fn(),
  };
});

import { OutputPanel } from "../src/creator/OutputPanel.jsx";

const makeJob = (overrides = {}) => ({
  id: "job-1",
  title: "两阶段超分测试",
  status: "failed",
  progress: 50,
  error: "阶段 2/2 · 超分失败",
  output_available: false,
  output_url: "",
  output_extension: ".mp4",
  stage_label: "阶段 2/2 · 超分",
  stage1_output_available: true,
  stage1_output_url: "/api/jobs/job-1/output?stage=1",
  stage2_retry_available: true,
  params: { mode: "t2va" },
  ...overrides,
});

const baseProps = {
  selectedJobId: "job-1",
  setSelectedJobId: vi.fn(),
  logs: { text: "", hudLines: [], hudStatus: "" },
  logRef: { current: null },
  onCancel: vi.fn(),
  onReuse: vi.fn(),
  onDelete: vi.fn(),
  onRetry: vi.fn(),
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("OutputPanel stage-2 retry", () => {
  it("shows a stage-2-only retry button when stage 1 is preserved", () => {
    const onRetryStage2 = vi.fn();
    render(
      <OutputPanel
        {...baseProps}
        selectedJob={makeJob()}
        onRetryStage2={onRetryStage2}
      />,
    );
    const button = screen.getByRole("button", { name: "只重跑阶段 2" });
    fireEvent.click(button);
    expect(onRetryStage2).toHaveBeenCalledTimes(1);
    expect(onRetryStage2.mock.calls[0][0].id).toBe("job-1");
    expect(screen.getByRole("link", { name: "查看第一阶段成片" })).toBeTruthy();
  });

  it("hides the button after completion or when stage 1 is unavailable", () => {
    const { rerender } = render(
      <OutputPanel
        {...baseProps}
        selectedJob={makeJob({ stage2_retry_available: false })}
        onRetryStage2={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "只重跑阶段 2" })).toBeNull();

    rerender(
      <OutputPanel
        {...baseProps}
        selectedJob={makeJob({ status: "running", stage2_retry_available: true })}
        onRetryStage2={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "只重跑阶段 2" })).toBeNull();
  });
});
