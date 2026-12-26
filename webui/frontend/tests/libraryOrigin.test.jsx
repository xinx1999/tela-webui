import React from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { LibraryPage } from "../src/library/LibraryPage.jsx";

const VIEW_STATE_KEY = "tela.library.view-state";

const ALL_JOBS = [
  {
    id: "job-studio",
    title: "创作台作品",
    origin: "studio",
    status: "completed",
    params: { mode: "image" },
    output_url: "/api/jobs/job-studio/output",
    output_available: true,
  },
  {
    id: "job-canvas",
    title: "画布作品",
    origin: "canvas",
    status: "completed",
    params: { mode: "image", origin: "canvas" },
    output_url: "/api/jobs/job-canvas/output",
    output_available: true,
  },
  {
    id: "job-drama",
    title: "短剧作品",
    origin: "drama",
    status: "completed",
    params: {
      mode: "t2va",
      origin: "drama",
      drama_project_id: "drama-project-1",
      storyboard: [{ prompt: "她推门而入。", seconds: 5 }],
    },
    output_url: "/api/jobs/job-drama/output",
    output_available: true,
  },
];

const ORIGIN_COUNTS = { all: 3, studio: 1, canvas: 1, drama: 1 };

function pageResponse(jobs) {
  return {
    jobs,
    total: jobs.length,
    total_all: 3,
    counts: { all: jobs.length, video: 0, image: jobs.length },
    origin_counts: ORIGIN_COUNTS,
    facets: { workflows: [], checkpoints: [], loras: [] },
  };
}

function mockApiByOrigin() {
  api.mockImplementation((url) => {
    const parsed = new URL(url, "http://localhost");
    if (!parsed.pathname.startsWith("/api/jobs")) return Promise.resolve({});
    const origin = parsed.searchParams.get("origin") || "all";
    const jobs = origin === "all" ? ALL_JOBS : ALL_JOBS.filter((job) => job.origin === origin);
    return Promise.resolve(pageResponse(jobs));
  });
}

function renderLibrary(overrides = {}) {
  return render(
    <LibraryPage
      jobs={[]}
      selectedJobId=""
      onOpen={() => {}}
      onReuse={() => {}}
      onOpenDrama={() => {}}
      onDelete={() => {}}
      onCancel={() => {}}
      onRetry={() => {}}
      onRefresh={() => {}}
      {...overrides}
    />,
  );
}

describe("LibraryPage canvas origin filter", () => {
  beforeEach(() => {
    api.mockReset();
    window.sessionStorage.clear();
    window.localStorage.clear();
    mockApiByOrigin();
  });

  afterEach(() => {
    cleanup();
  });

  it("shows canvas as its own category tab with count and origin badge", async () => {
    renderLibrary();
    const tablist = screen.getByRole("tablist", { name: "作品分类" });
    await waitFor(() => {
      const tabs = within(tablist).getAllByRole("tab");
      expect(tabs.map((tab) => tab.textContent)).toEqual(["全部作品3", "创作台1", "画布1", "短剧1"]);
    });

    await waitFor(() => {
      expect(document.querySelectorAll(".library-origin-badge").length).toBe(3);
    });
    const canvasBadge = document.querySelector('.library-origin-badge[data-origin="canvas"]');
    expect(canvasBadge?.textContent).toBe("画布");
    expect(canvasBadge?.getAttribute("title")).toBe("来源：无限画布");

    fireEvent.click(within(tablist).getByRole("tab", { name: /^画布/ }));
    await waitFor(() => {
      const lastUrl = api.mock.calls[api.mock.calls.length - 1][0];
      expect(lastUrl).toContain("origin=canvas");
    });
    await waitFor(() => {
      expect(screen.getByText("画布作品")).toBeTruthy();
      expect(screen.queryByText("创作台作品")).toBeNull();
      expect(screen.queryByText("短剧作品")).toBeNull();
    });
    expect(within(tablist).getByRole("tab", { name: /^画布/ }).getAttribute("aria-selected")).toBe("true");

    // 切到「创作台」不再包含画布作品。
    fireEvent.click(within(tablist).getByRole("tab", { name: /^创作台/ }));
    await waitFor(() => {
      expect(screen.getByText("创作台作品")).toBeTruthy();
      expect(screen.queryByText("画布作品")).toBeNull();
    });
  });

  it("restores a saved canvas origin filter and falls back for unknown origins", async () => {
    window.sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify({ originFilter: "canvas" }));
    const first = renderLibrary();
    await waitFor(() => {
      expect(api.mock.calls[0][0]).toContain("origin=canvas");
    });
    const tablist = screen.getByRole("tablist", { name: "作品分类" });
    await waitFor(() => {
      expect(within(tablist).getByRole("tab", { name: /^画布/ }).getAttribute("aria-selected")).toBe("true");
    });
    first.unmount();

    window.sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify({ originFilter: "unknown-source" }));
    api.mockClear();
    renderLibrary();
    await waitFor(() => {
      expect(api.mock.calls.length).toBeGreaterThan(0);
    });
    expect(api.mock.calls[0][0]).not.toContain("origin=");
  });

  it("tolerates legacy backends without canvas in origin_counts", async () => {
    api.mockImplementation(() => Promise.resolve({
      ...pageResponse(ALL_JOBS),
      origin_counts: { all: 3, studio: 2, drama: 1 },
    }));
    renderLibrary();
    const tablist = screen.getByRole("tablist", { name: "作品分类" });
    await waitFor(() => {
      expect(within(tablist).getByRole("tab", { name: "画布0" })).toBeTruthy();
    });
  });

  it("短剧分镜隐藏「复用参数」，但提供「回到短剧」", async () => {
    renderLibrary();
    await waitFor(() => {
      expect(document.querySelectorAll(".library-card").length).toBe(3);
    });
    const cardFor = (title) => [...document.querySelectorAll(".library-card")]
      .find((card) => card.querySelector(".library-title")?.textContent === title);
    expect(cardFor("创作台作品").querySelector('[aria-label="复用参数"]')).toBeTruthy();
    expect(cardFor("画布作品").querySelector('[aria-label="复用参数"]')).toBeTruthy();
    expect(cardFor("短剧作品").querySelector('[aria-label="复用参数"]')).toBeNull();
    expect(cardFor("短剧作品").querySelector('[aria-label="回到短剧"]')).toBeTruthy();
  });

  it("短剧素材图保留「复用参数」，并可回到原分集", async () => {
    const assetJob = {
      id: "job-drama-asset",
      title: "短剧素材图",
      origin: "drama",
      status: "completed",
      params: {
        mode: "image",
        origin: "drama",
        drama_project_id: "drama-project-1",
      },
      output_url: "/api/jobs/job-drama-asset/output",
      output_available: true,
    };
    api.mockImplementation(() => Promise.resolve(pageResponse([assetJob])));
    const onOpenDrama = vi.fn();
    renderLibrary({ onOpenDrama });

    await waitFor(() => {
      expect(document.querySelectorAll(".library-card").length).toBe(1);
    });
    const card = document.querySelector(".library-card");
    expect(card.querySelector('[aria-label="复用参数"]')).toBeTruthy();
    fireEvent.click(card.querySelector('[aria-label="回到短剧"]'));
    expect(onOpenDrama).toHaveBeenCalledWith(assetJob);
  });
});
