import React from "react";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn() };
});

import { OutputPanel } from "../src/creator/OutputPanel.jsx";
import { jobStore } from "../src/shared/jobStore.js";

let seq = 0;

function nextJobId() {
  seq += 1;
  return `job-completion-${seq}`;
}

function makeJob(id, overrides = {}) {
  return {
    id,
    title: "生成任务",
    status: "running",
    progress: 40,
    started_epoch: Date.now() / 1000 - 10,
    params: { mode: "t2va", steps: 6 },
    output_available: false,
    output_url: "",
    ...overrides,
  };
}

function finishJob(id) {
  return makeJob(id, {
    status: "completed",
    progress: 100,
    stage_label: "生成",
    elapsed_s: 8,
    output_available: true,
    output_url: `/api/jobs/${id}/output`,
  });
}

describe("job completion status", () => {
  beforeEach(() => {
    jobStore.setJobs([]);
    jobStore.setJobTotal(0);
    jobStore.setLogs({ text: "", hudLines: [], hudStatus: "", jobId: "" });
  });

  afterEach(() => {
    cleanup();
  });

  it("reconciles the finished job snapshot over the last progress frame", () => {
    const id = nextJobId();
    act(() => {
      jobStore.setJobs([makeJob(id)]);
      jobStore.patchProgress({ id, status: "running", progress: 100, stage_label: "生成" });
      jobStore.setJobs([finishJob(id)]);
    });

    expect(jobStore.getJobs().find((job) => job.id === id).status).toBe("completed");
    expect(jobStore.getProgressMap().get(id).status).toBe("completed");
  });

  it("shows the completed state instead of the stop button once the job finishes", () => {
    const id = nextJobId();
    act(() => {
      jobStore.setJobs([makeJob(id)]);
      jobStore.patchProgress({
        id,
        status: "running",
        progress: 100,
        stage_label: "生成",
        peak_vram_mb: 7680,
      });
      jobStore.setJobs([finishJob(id)]);
    });
    const selectedJob = jobStore.getJobs().find((job) => job.id === id);

    render(
      <OutputPanel
        selectedJobId={id}
        selectedJob={selectedJob}
        logs={{ text: "", hudLines: [], hudStatus: "" }}
        onCancel={vi.fn()}
        onReuse={vi.fn()}
      />,
    );

    expect(screen.getByText("完成")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "停止任务" })).toBeNull();
  });

  it("ignores a late progress frame that tries to revive a finished job", () => {
    const id = nextJobId();
    act(() => {
      jobStore.setJobs([finishJob(id)]);
      jobStore.patchProgress({ id, status: "running", progress: 99, stage_label: "生成" });
    });

    expect(jobStore.getJobs().find((job) => job.id === id).status).toBe("completed");
    expect(jobStore.getProgressMap().get(id).status).toBe("completed");
  });

  it("does not let a stale running snapshot downgrade a finished job", () => {
    const id = nextJobId();
    act(() => {
      jobStore.setJobs([finishJob(id)]);
      jobStore.setJobs([makeJob(id)]);
    });

    expect(jobStore.getJobs().find((job) => job.id === id).status).toBe("completed");
  });
});
