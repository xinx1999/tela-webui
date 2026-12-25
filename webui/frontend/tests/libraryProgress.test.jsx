import React from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { jobStore } from "../src/shared/jobStore.js";
import { LibraryPage } from "../src/library/LibraryPage.jsx";

let seq = 0;
function nextJobId() {
  seq += 1;
  return `job-live-${seq}`;
}

function pageResponse(jobs) {
  return {
    jobs,
    total: jobs.length,
    total_all: jobs.length,
    counts: { all: jobs.length, video: jobs.length, image: 0 },
    origin_counts: { all: jobs.length, studio: jobs.length, canvas: 0, drama: 0 },
    facets: { workflows: [], checkpoints: [], loras: [] },
  };
}

function activeJob(id, overrides = {}) {
  return {
    id,
    title: "生成中的作品",
    origin: "studio",
    status: "running",
    progress: 12,
    started_epoch: Date.now() / 1000 - 10,
    params: { mode: "t2va", frames: 121 },
    output_available: false,
    output_url: "",
    ...overrides,
  };
}

function renderLibrary() {
  return render(
    <LibraryPage
      jobs={[]}
      selectedJobId=""
      onOpen={() => {}}
      onReuse={() => {}}
      onDelete={() => {}}
      onCancel={() => {}}
      onRetry={() => {}}
      onRefresh={() => {}}
    />,
  );
}

describe("LibraryPage live progress", () => {
  beforeEach(() => {
    api.mockReset();
    window.sessionStorage.clear();
    window.localStorage.clear();
  });

  afterEach(() => {
    cleanup();
  });

  it("updates a running card from live progress frames instead of the stale page snapshot", async () => {
    const id = nextJobId();
    api.mockResolvedValue(pageResponse([activeJob(id, { progress: 12 })]));
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText("12%")).toBeTruthy();
    });

    act(() => {
      jobStore.patchProgress({ id, status: "running", progress: 47.6 });
    });
    expect(await screen.findByText("48%")).toBeTruthy();

    // 排队状态展示占位符与对应文案，不再残留上一次的百分比。
    act(() => {
      jobStore.patchProgress({ id, status: "queued", progress: 0 });
    });
    expect(await screen.findByText("排队中")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText("48%")).toBeNull();
    });
  });

  it("keeps each card bound to its own progress entry", async () => {
    const firstId = nextJobId();
    const secondId = nextJobId();
    api.mockResolvedValue(pageResponse([
      activeJob(firstId, { title: "作品甲", progress: 10 }),
      activeJob(secondId, { title: "作品乙", progress: 20 }),
    ]));
    renderLibrary();
    await waitFor(() => {
      expect(screen.getByText("10%")).toBeTruthy();
      expect(screen.getByText("20%")).toBeTruthy();
    });

    act(() => {
      jobStore.patchProgress({ id: secondId, status: "running", progress: 60 });
    });
    expect(await screen.findByText("60%")).toBeTruthy();
    expect(screen.getByText("10%")).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText("20%")).toBeNull();
    });
  });
});
