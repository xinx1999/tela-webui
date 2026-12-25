import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BriefComposer } from "../src/creator/BriefComposer.jsx";
import { I18nProvider } from "../src/i18n/i18n.jsx";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.removeItem("tela.ui.language");
});

const CATALOG = {
  version: "1.0.0",
  max_story_chars: 3000,
  groups: [
    {
      id: "aspect",
      label_zh: "画幅",
      label_en: "Aspect ratio",
      options: [
        { value: "auto", label_zh: "由导演代选", label_en: "Auto" },
        { value: "9:16", label_zh: "9:16 竖屏", label_en: "9:16 vertical" },
        { value: "16:9", label_zh: "16:9 横屏", label_en: "16:9 widescreen" },
      ],
    },
    {
      id: "duration",
      label_zh: "时长",
      label_en: "Duration",
      options: [
        { value: "auto", label_zh: "由导演代选", label_en: "Auto" },
        { value: "15", label_zh: "15 秒", label_en: "15 seconds long" },
      ],
    },
  ],
  presets: [
    {
      id: "cinematic",
      label_zh: "电影写实",
      label_en: "Cinematic",
      selections: { aspect: "16:9", duration: "15" },
    },
    { id: "random", label_zh: "随机组合", label_en: "Surprise me", random: true, selections: {} },
  ],
};

function stubFetch(briefText = "以下设定已定好\n【原文】雨夜街头\n【画幅】16:9 横屏") {
  const compose = vi.fn(async (_url, options) => ({
    ok: true,
    json: async () => ({ brief: briefText, selections: {}, preset: "cinematic", language: "zh" }),
  }));
  vi.stubGlobal("fetch", vi.fn(async (url, options) => {
    if (url === "/api/prompt/brief-options") {
      return { ok: true, json: async () => CATALOG };
    }
    if (url === "/api/prompt/brief-compose") {
      return compose(url, options);
    }
    return { ok: false, status: 404, json: async () => ({}) };
  }));
  return compose;
}

describe("结构化 Brief 构造器", () => {
  it("原文输入后自动请求组装并触发填入 / 生成回调", async () => {
    const compose = stubFetch();
    const onUse = vi.fn();
    const onGenerate = vi.fn();
    const view = render(<BriefComposer onUse={onUse} onGenerate={onGenerate} />);

    await waitFor(() => expect(view.getByPlaceholderText(/例如：雨夜便利店门口/)).toBeTruthy());
    const story = view.getByPlaceholderText(/例如：雨夜便利店门口/);
    fireEvent.change(story, { target: { value: "雨夜街头" } });
    await waitFor(() => expect(view.container.querySelector(".brief-composer-preview textarea").value).toContain("以下设定已定好"));
    expect(compose).toHaveBeenCalled();
    const payload = JSON.parse(compose.mock.calls[0][1].body);
    expect(payload.story).toBe("雨夜街头");
    expect(payload.preset).toBe("cinematic");
    expect(payload.language).toBe("zh");

    fireEvent.click(view.getByRole("button", { name: "填入一句话描述" }));
    expect(onUse).toHaveBeenCalledWith("以下设定已定好\n【原文】雨夜街头\n【画幅】16:9 横屏");
    fireEvent.click(view.getByRole("button", { name: "直接用它生成提示词" }));
    expect(onGenerate).toHaveBeenCalled();
  });

  it("切换选项组和预设时把覆盖值发往后端", async () => {
    const compose = stubFetch();
    const view = render(<BriefComposer />);
    await waitFor(() => expect(view.getByPlaceholderText(/例如：雨夜便利店门口/)).toBeTruthy());
    fireEvent.change(view.getByPlaceholderText(/例如：雨夜便利店门口/), { target: { value: "清晨厨房" } });
    await waitFor(() => expect(compose).toHaveBeenCalled());

    const aspect = view.container.querySelectorAll(".brief-composer-axis select")[0];
    fireEvent.change(aspect, { target: { value: "9:16" } });
    await waitFor(() => {
      const last = JSON.parse(compose.mock.calls[compose.mock.calls.length - 1][1].body);
      expect(last.selections).toEqual({ aspect: "9:16" });
    });
    expect(view.container.querySelector(".brief-composer-axis small").textContent).toContain("9:16 竖屏");

    fireEvent.click(view.getByRole("button", { name: "随机组合" }));
    await waitFor(() => {
      const last = JSON.parse(compose.mock.calls[compose.mock.calls.length - 1][1].body);
      expect(last.preset).toBe("random");
      expect(typeof last.seed).toBe("number");
    });
  });

  it("英文模式下请求英文 brief 并渲染英文选项", async () => {
    localStorage.setItem("tela.ui.language", "en");
    const compose = stubFetch("The following settings are fixed.\n[Story] Rainy night");
    const view = render(<I18nProvider><BriefComposer language="en" /></I18nProvider>);
    await waitFor(() => expect(view.getByPlaceholderText(/e.g. A girl waits/)).toBeTruthy());
    fireEvent.change(view.getByPlaceholderText(/e.g. A girl waits/), { target: { value: "Rainy night" } });
    await waitFor(() => expect(view.container.querySelector(".brief-composer-preview textarea").value).toContain("The following settings are fixed."));
    expect(JSON.parse(compose.mock.calls[0][1].body).language).toBe("en");
    expect(view.getByRole("button", { name: "Fill in description" })).toBeTruthy();
  });
});
