import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { HardwareDock } from "../src/layout/HardwareDock.jsx";

const PAYLOAD = {
  mode: "t2va",
  frames: 209,
  width: 1312,
  height: 736,
  preload_codecs: "off",
  qkv_chunk: "auto",
  quant: ["dit=w4a8", "text=w4a8", "vae-video-dec=int8"],
};

const MEMORY = {
  available: true,
  safe: true,
  headroom_gib: 3.21,
  decode_need_gib: 0.56,
  required_headroom_gib: 1.12,
  physical_total_gib: 15.8,
  physical_available_gib: 2.4,
  commit_limit_gib: 25.8,
  commit_available_gib: 6.7,
  budget_gib: null,
  budget: "",
  budget_source: "auto",
  warning: "",
  pagefiles: [{ path: "D:\\pagefile.sys", initial_mb: 2920, max_mb: 65536 }],
  effective: {
    vram_budget: "auto",
    ram_budget: "auto",
    ram_budget_source: "auto",
    preload_codecs: "off",
    qkv_chunk: "auto",
    quant: ["dit=w4a8", "text=w4a8", "vae-video-dec=int8"],
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("HardwareDock", () => {
  it("polls memory with the current render parameters and shows effective flags", async () => {
    api.mockResolvedValue(MEMORY);
    const { rerender } = render(
      <HardwareDock payload={PAYLOAD} open={false} onToggle={() => {}} onOpenSettings={() => {}} />,
    );
    await waitFor(() => {
      expect(screen.getByText("内存余量 3.21 GB")).toBeTruthy();
    });
    expect(screen.getByText("需 0.56 GB")).toBeTruthy();
    const url = api.mock.calls[0][0];
    expect(url).toContain("/api/system/memory?");
    expect(url).toContain("mode=t2va");
    expect(url).toContain("frames=209");
    expect(url).toContain("width=1312");
    expect(url).toContain("height=736");
    expect(url).toContain("preload_codecs=off");
    expect(url).toContain("vae-video-dec%3Dint8");

    rerender(
      <HardwareDock payload={PAYLOAD} open onToggle={() => {}} onOpenSettings={() => {}} />,
    );
    expect(screen.getByText("物理内存")).toBeTruthy();
    expect(screen.getByText(/自动（余量充足时不设上限）/)).toBeTruthy();
    expect(screen.getByText("vae-video-dec=int8")).toBeTruthy();
    expect(screen.getByText("pagefile.sys 上限 64 GB")).toBeTruthy();
  });

  it("marks a tight headroom as low memory", async () => {
    api.mockResolvedValue({
      ...MEMORY,
      safe: false,
      headroom_gib: 0.31,
      budget_source: "auto_tight",
      budget: "8gb",
      budget_gib: 8,
      effective: { ...MEMORY.effective, ram_budget: "8gb", ram_budget_source: "auto_tight" },
    });
    render(
      <HardwareDock payload={PAYLOAD} open onToggle={() => {}} onOpenSettings={() => {}} />,
    );
    await waitFor(() => {
      expect(screen.getByText("内存偏紧 · 余 0.31 GB")).toBeTruthy();
    });
    expect(screen.getAllByText(/自动护航 8 GB/).length).toBeGreaterThan(0);
    expect(screen.getByText(/余量不足，启动前会等待释放/)).toBeTruthy();
  });
});
