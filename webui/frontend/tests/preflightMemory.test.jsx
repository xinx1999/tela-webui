import React from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn() };
});

import { api } from "../src/shared/api.js";
import { PreflightMemory } from "../src/creator/PreflightMemory.jsx";

const MEMORY_GREEN = {
  available: true,
  commit_available_gib: 6.0,
  commit_limit_gib: 26.0,
  traffic_light: {
    level: "ok",
    label: "绿灯",
    applicable: true,
    summary: "绿灯：提交内存充足。提交余量 6.00 GiB / 上限 26.36 GiB；可以直接开始生成。",
    reasons: [],
    need_gib: 0.5,
    required_gib: 1.0,
    headroom_gib: 3.0,
    commit_available_gib: 6.0,
    commit_limit_gib: 26.0,
    commit_required_gib: 3.0,
  },
};

const MEMORY_RED = {
  available: true,
  traffic_light: {
    level: "error",
    label: "红灯",
    applicable: true,
    summary: "红灯：提交内存不足。直接渲染很可能在 VAE 解码阶段失败。",
    reasons: ["当前内存余量低于本次解码安全线"],
    need_gib: 0.56,
    required_gib: 1.06,
    headroom_gib: 0.4,
    commit_available_gib: 1.2,
    commit_limit_gib: 25.8,
    commit_required_gib: 3.1,
  },
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PreflightMemory", () => {
  it("polls the memory endpoint with the current render parameters and reports a green light", async () => {
    api.mockResolvedValue(MEMORY_GREEN);
    const onVerdict = vi.fn();
    render(
      <PreflightMemory
        mode="t2va"
        frames={209}
        width={1312}
        height={736}
        preloadCodecs="off"
        qkvChunk="auto"
        quant="dit=w4a8 vae-video-dec=int8"
        onVerdict={onVerdict}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("绿灯")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("ok");
    });
    expect(screen.getByText(/提交内存充足/)).toBeTruthy();
    expect(screen.getByText("0.50 GB")).toBeTruthy();
    const url = api.mock.calls[0][0];
    expect(url).toContain("/api/system/memory?");
    expect(url).toContain("mode=t2va");
    expect(url).toContain("frames=209");
    expect(url).toContain("width=1312");
    expect(url).toContain("height=736");
    expect(url).toContain("preload_codecs=off");
    expect(url).toContain("vae-video-dec%3Dint8");
  });

  it("shows a red light with settings shortcut when commit memory is insufficient", async () => {
    api.mockResolvedValue(MEMORY_RED);
    const onVerdict = vi.fn();
    const onOpenSettings = vi.fn();
    render(
      <PreflightMemory
        mode="fl2va"
        frames={209}
        width={1312}
        height={736}
        onOpenSettings={onOpenSettings}
        onVerdict={onVerdict}
      />,
    );
    await waitFor(() => {
      expect(screen.getByText("红灯")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("error");
    });
    expect(screen.getByText(/提交内存不足/)).toBeTruthy();
    expect(screen.getByText("1.20 GB / 25.8 GB")).toBeTruthy();
    fireEvent.click(screen.getByText("内存设置"));
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  it("degrades to an unavailable state instead of throwing", async () => {
    api.mockRejectedValue(new Error("boom"));
    const onVerdict = vi.fn();
    render(
      <PreflightMemory mode="t2va" frames={73} width={736} height={1312} onVerdict={onVerdict} />,
    );
    await waitFor(() => {
      expect(screen.getByText("暂不可用")).toBeTruthy();
      expect(onVerdict).toHaveBeenCalledWith("");
    });
    expect(screen.getByText(/读取内存状态失败：boom/)).toBeTruthy();
  });
});
