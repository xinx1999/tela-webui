import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: vi.fn(async () => ({ available: false, warning: "" })),
    postJson: vi.fn(),
    toast: vi.fn(),
  };
});

import { I18nProvider } from "../src/i18n/i18n.jsx";
import {
  LANGUAGE_STORAGE_KEY,
  normalizeLanguage,
  readStoredLanguage,
  translate,
} from "../src/i18n/i18nCore.js";
import { Topbar } from "../src/layout/Topbar.jsx";
import { PreflightPanel, WorkflowGuide } from "../src/creator/creatorParts.jsx";
import { AdvancedPanel } from "../src/creator/AdvancedPanel.jsx";

const ORIGINAL_HTML_LANG = document.documentElement.lang;

afterEach(() => {
  cleanup();
  localStorage.clear();
  document.documentElement.lang = ORIGINAL_HTML_LANG;
  vi.clearAllMocks();
});

beforeEach(() => {
  localStorage.clear();
});

describe("i18n core", () => {
  it("defaults to zh-CN regardless of browser language and reads explicit localStorage choice", () => {
    expect(navigator.language.toLowerCase().startsWith("en")).toBe(true);
    expect(readStoredLanguage()).toBe("zh-CN");
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    expect(readStoredLanguage()).toBe("en");
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "fr");
    expect(readStoredLanguage()).toBe("zh-CN");
    expect(normalizeLanguage("en-US")).toBe("en");
    expect(normalizeLanguage("zh-CN")).toBe("zh-CN");
    expect(normalizeLanguage(undefined)).toBe("zh-CN");
  });

  it("translates known English strings, interpolates variables, and falls back cleanly", () => {
    expect(translate("zh-CN", "创作台")).toBe("创作台");
    expect(translate("en", "创作台")).toBe("Studio");
    expect(translate("en", "完全未知的自定义词条")).toBe("完全未知的自定义词条");
    expect(translate("en", "{n} 项阻塞", { n: 3 })).toBe("3 blocking");
    expect(translate("zh-CN", "{n} 项阻塞", { n: 3 })).toBe("3 项阻塞");
    // Model names, CLI flags, and prompt tags stay verbatim.
    expect(translate("en", "<Subject 1>")).toBe("<Subject 1>");
    expect(translate("en", "minimax_h3_fl2va_int8.safetensors")).toBe("minimax_h3_fl2va_int8.safetensors");
    expect(translate("en", "--window-frames")).toBe("--window-frames");
  });

  it("localizes dynamic backend precheck messages and fix labels", () => {
    expect(translate("en", "关闭组合引导、SLG")).toBe("Disable Guidance and SLG");
    expect(
      translate("en", "--guidance 的引导阶段（zero-star / apg / tcfg / norm）要求 CFG > 1.0（当前 CFG=1.5）。"),
    ).toBe("--guidance stages (zero-star / apg / tcfg / norm) require CFG > 1.0 (current CFG=1.5).");
    expect(
      translate("en", "当前 Tela 不支持 --audio-file，无法应用所选功能；请升级 Tela 或关闭该选项。"),
    ).toBe("Current Tela does not support --audio-file and cannot apply the selected feature. Upgrade Tela or turn off this option.");
    expect(
      translate("en", "潜空间超分 split 需要 8 步（4+4），请把步数设为 8。"),
    ).toBe("Latent upscaler split requires 8 steps (4+4). Set steps to 8.");
    expect(translate("en", "清除早停步数")).toBe("Clear stop-after step");
    expect(
      translate("en", "早停步数应在 0 到 200 之间。"),
    ).toBe("Stop-after step must be between 0 and 200.");
    // Unknown Chinese labels stay intact instead of becoming half-translated.
    expect(translate("en", "神秘字段无效。")).toBe("神秘字段无效。");
  });

  it("localizes memory_guard red/yellow/green summaries", () => {
    expect(
      translate("en", "绿灯：提交内存充足。提交余量 6.00 GiB / 上限 26.36 GiB；可以直接开始生成。"),
    ).toBe("Green light: commit memory is sufficient. commit headroom 6.00 GiB / limit 26.36 GiB; you can start generation now.");

    expect(
      translate("en", "红灯：提交内存不足。直接渲染很可能在 VAE 解码阶段失败。"),
    ).toBe("Red light: insufficient commit memory. Rendering directly will likely fail at VAE decode.");

    const redFull =
      "红灯：提交内存不足。提交余量 1.20 GiB / 上限 25.80 GiB，当前内存余量 0.40 GiB，安全线 1.06 GiB，解码需要 600 MiB。直接渲染很可能在 VAE 解码阶段失败；请先关闭浏览器、本地 LLM 等占内存程序，或把 Windows 虚拟内存调到 45–65 GB（SSD）。";
    const redEn = translate("en", redFull);
    expect(redEn).toContain("Red light: insufficient commit memory.");
    expect(redEn).toContain("commit headroom 1.20 GiB / limit 25.80 GiB");
    expect(redEn).not.toContain("提交余量");

    const yellowFull =
      "黄灯：提交内存偏紧。提交余量 5.00 GiB / 上限 25.00 GiB，当前内存余量 1.50 GiB，安全线 1.20 GiB，解码需要 512 MiB。内存余量仅略高于解码安全线；提交内存余量仅 5.00 GiB（上限 25.00 GiB）。建议把 Windows 虚拟内存（页面文件）调到 45–65 GB 并放到 SSD 上；渲染解码需要一次性留出数百 MB 至 1 GB 以上的主机内存。仍可渲染：启动前若低于安全线会自动等待，并可按设置自动清理；建议先关闭浏览器、本地 LLM 等占内存程序。";
    const yellowEn = translate("en", yellowFull);
    expect(yellowEn).toContain("Yellow light: commit memory is tight.");
    expect(yellowEn).toContain("Memory headroom is only slightly above the decode safety line");
    expect(yellowEn).not.toContain("内存余量");
  });
});

const TOPBAR_PROPS = {
  system: {
    version: "0.5.26",
    ok: true,
    gpu: { ok: true, support: "supported", name: "RTX 4070", vram_total_mb: 12288 },
  },
  models: { checkpoints: [{ path: "model.safetensors", name: "model.safetensors" }] },
  settings: {},
  view: "create",
  onNavigate: vi.fn(),
  onRefresh: vi.fn(),
  onOpenSettings: vi.fn(),
  onFreeVram: vi.fn(),
};

describe("language switch UI and preflight integration", () => {
  it("switches Topbar between Chinese and English, updates <html lang>, and remembers the choice", () => {
    const first = render(
      <I18nProvider>
        <Topbar {...TOPBAR_PROPS} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "创作台" })).toBeTruthy();
    expect(screen.getByText("环境就绪")).toBeTruthy();
    expect(document.documentElement.lang).toBe("zh-CN");

    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    expect(screen.getByRole("button", { name: "Studio" })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Library/ })).toBeTruthy();
    expect(screen.getByText("Ready")).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");

    fireEvent.click(screen.getByRole("button", { name: "Settings" }));
    expect(screen.getByText("Paths · VRAM · Notifications · Resident Service")).toBeTruthy();

    first.unmount();
    render(
      <I18nProvider>
        <Topbar {...TOPBAR_PROPS} />
      </I18nProvider>,
    );
    expect(screen.getByRole("button", { name: "Studio" })).toBeTruthy();
    expect(document.documentElement.lang).toBe("en");

    fireEvent.click(screen.getByRole("button", { name: "中" }));
    expect(screen.getByRole("button", { name: "创作台" })).toBeTruthy();
    expect(localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh-CN");
    expect(document.documentElement.lang).toBe("zh-CN");
  });

  it("renders precheck conflicts and fix buttons in English while deduplicating on Chinese text", () => {
    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    const onApplyFix = vi.fn();
    const creative = {
      mode: "image",
      checkpoint: "model.safetensors",
      prompt: "a cat",
      negativePrompt: "",
      steps: 30,
      cfg: 25,
      denoise: "",
      canvas: "",
      mask: "",
      pins: "",
      storyboardEnabled: false,
      extendClip: "",
      extendFrames: "",
      extendAt: "",
      extendNoAudio: false,
      extendSoft: false,
      dub: "",
      workflow: "image",
    };
    const { container } = render(
      <I18nProvider>
        <PreflightPanel
          creative={creative}
          refs={[]}
          firstFrame={null}
          lastFrame={null}
          settings={{ tela_exists: true, ram_auto_clean: true }}
          system={{
            version: "0.5.26",
            ok: true,
            tela_exists: true,
            gpu: { ok: true, support: "supported" },
            media: { ffmpeg: true, ffprobe: true },
            capabilities: { probed: true },
          }}
          models={{ checkpoints: [{ path: "model.safetensors", name: "model.safetensors", compatible_modes: ["image"] }] }}
          resolution={{ width: 1024, height: 1024 }}
          alignedFrames={1}
          precheck={{
            conflicts: [{
              severity: "error",
              code: "cfg_range",
              message: "CFG 应在 0 到 20 之间。",
              fix_label: "将 CFG 设为 1.0",
              fix_patch: { cfg: 1 },
            }],
          }}
          onApplyFix={onApplyFix}
        />
      </I18nProvider>,
    );

    // Client-side and backend copies of the same Chinese message merge into one row.
    expect(screen.getAllByText("CFG must be between 0 and 20.")).toHaveLength(1);
    expect(screen.queryByText("CFG 应在 0 到 20 之间。")).toBeNull();
    expect(screen.getByText("1 blocking")).toBeTruthy();

    const button = screen.getByRole("button", { name: "Set CFG to 1.0" });
    fireEvent.click(button);
    expect(onApplyFix).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll(".preflight-item")).toHaveLength(1);
  });

  it("localizes AdvancedPanel and WorkflowGuide in English while keeping Chinese by default", () => {
    const workflow = { id: "text", title: "文生视频", icon: "✦" };
    const renderBoth = () => (
      <I18nProvider>
        <AdvancedPanel
          creative={{ mode: "t2va", workflow: "text", cfg: 1 }}
          set={vi.fn()}
          system={{ capabilities: { probed: true, version: "0.5.26", flags: ["--lora"] }, fieldMeta: {} }}
          workflow={workflow}
          models={{}}
        />
        <WorkflowGuide workflow={workflow} />
      </I18nProvider>
    );

    const zhView = render(renderBoth());
    expect(screen.getByText("先确定镜头目标")).toBeTruthy();
    expect(screen.getByText("准备素材")).toBeTruthy();
    zhView.unmount();

    localStorage.setItem(LANGUAGE_STORAGE_KEY, "en");
    render(renderBoth());
    expect(screen.getByText("Text-to-Video · Advanced Options")).toBeTruthy();
    expect(screen.getByText("Batch Generation")).toBeTruthy();
    expect(screen.getByText("Two-stage Upscale")).toBeTruthy();
    expect(screen.getByText("Expert debug parameters")).toBeTruthy();
    expect(screen.getByText("Define the shot goal first")).toBeTruthy();
    expect(screen.getByText("Materials to Prepare")).toBeTruthy();
    expect(screen.queryByText("准备素材")).toBeNull();
    expect(screen.queryByText("先确定镜头目标")).toBeNull();
    cleanup();

    // Expert mode still renders the full original group titles in English.
    render(
      <I18nProvider>
        <AdvancedPanel
          creative={{ mode: "t2va", workflow: "text", cfg: 1, expertMode: true }}
          set={vi.fn()}
          system={{ capabilities: { probed: true, version: "0.5.26", flags: ["--lora"] }, fieldMeta: {} }}
          workflow={workflow}
          models={{}}
        />
      </I18nProvider>
    );
    expect(screen.getByText("Two-stage upscale (auto upscale after generation)")).toBeTruthy();
  });
});
