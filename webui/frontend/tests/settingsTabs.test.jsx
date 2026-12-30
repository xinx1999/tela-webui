import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: vi.fn(() => Promise.resolve({ available: false })),
    postJson: vi.fn(() => Promise.resolve({})),
    toast: vi.fn(),
  };
});

import { SettingsModal } from "../src/settings/SettingsModal.jsx";

const SETTINGS = {
  models_dir: "D:/models",
  tela_path: "D:/tela.exe",
  output_dir: "D:/outputs",
  device: "0",
  vram_budget: "",
  ram_budget: "",
  spill_dir: "",
  auto_shutdown: "",
  shutdown_delay_s: "60",
  desktop_notify: true,
  notify_sound: true,
  offline: true,
  serve_listen: "127.0.0.1:8765",
  serve_start_free: true,
  serve_idle_unload_seconds: 300,
  serve_allow_local_paths: false,
  serve_use_local_models: true,
};

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("SettingsModal tabs", () => {
  it("splits the long settings form into four focused tabs", () => {
    render(
      <SettingsModal
        settings={SETTINGS}
        system={{ gpus: [], version: "1.0.0" }}
        models={{ checkpoints: [], loras: [] }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onOpenModels={vi.fn()}
      />,
    );
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      "模型与路径",
      "显存与内存",
      "通知与自动化",
      "常驻服务",
    ]);

    const visiblePanel = () => document.querySelector(".settings-tab-panel:not([hidden])");
    expect(visiblePanel().textContent).toContain("模型根目录");
    expect(visiblePanel().textContent).not.toContain("显存预算");

    fireEvent.click(screen.getByRole("tab", { name: "显存与内存" }));
    expect(visiblePanel().textContent).toContain("显存预算");
    expect(visiblePanel().textContent).toContain("内存预算");
    expect(visiblePanel().textContent).toContain("显存溢出目录");
    expect(visiblePanel().textContent).not.toContain("模型根目录");

    fireEvent.click(screen.getByRole("tab", { name: "通知与自动化" }));
    expect(visiblePanel().textContent).toContain("任务完成后自动关机");
    expect(visiblePanel().textContent).toContain("离线模式");

    fireEvent.click(screen.getByRole("tab", { name: "常驻服务" }));
    expect(visiblePanel().textContent).toContain("常驻引擎");
    expect(visiblePanel().textContent).toContain("工作目录（--work-dir）");
    expect(visiblePanel().textContent).toContain("日志格式（--log-format）");
    expect(visiblePanel().textContent).toContain("任务保留（秒，--job-ttl-s）");
    expect(visiblePanel().textContent).toContain("队列上限（--max-queue）");
  });

  it("keeps the save action available from every tab", () => {
    render(
      <SettingsModal
        settings={SETTINGS}
        system={{ gpus: [], version: "1.0.0" }}
        models={{ checkpoints: [], loras: [] }}
        onClose={vi.fn()}
        onSaved={vi.fn()}
        onOpenModels={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole("tab", { name: "常驻服务" }));
    expect(screen.getByRole("button", { name: "保存" })).toBeTruthy();
  });
});
