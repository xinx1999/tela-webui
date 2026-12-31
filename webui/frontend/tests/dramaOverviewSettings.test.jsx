import React from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DramaOverviewSettings } from "../src/drama/DramaOverviewSettings.jsx";

const BASE_PROJECT = {
  style: "",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  audio: "generate",
  model: { checkpoint: "C:/models/int8.safetensors", steps: "6", sampler: "lcm", cfg: "1" },
  preview_refine: false,
  qc_gate: true,
  require_keyframe_all: false,
};

function renderSettings(projectOverrides = {}, propsOverrides = {}) {
  const props = {
    project: { ...BASE_PROJECT, ...projectOverrides },
    settingsOpen: true,
    setSettingsOpen: vi.fn(),
    storyboardLocked: false,
    modelLabel: "模型 A",
    setCurrentProject: vi.fn(),
    changePrecision: vi.fn(),
    applyVideoPreset: vi.fn(),
    applyRecommendedProfile: vi.fn(),
    models: { checkpoints: [], loras: [], text_encoders: [] },
    videoCheckpoints: [],
    imageCheckpoints: [],
    chainedUpscale: { enabled: false },
    setChainedUpscale: vi.fn(),
    upscaleModels: [],
    upscalerFamily: "",
    ...propsOverrides,
  };
  const view = render(<DramaOverviewSettings {...props} />);
  return { ...view, props };
}

afterEach(cleanup);

describe("DramaOverviewSettings", () => {
  it("项目设定分「视频生成 / 图片生成」两个页签：默认视频页签直接展示视频全部设置，图片设置切到图片页签才出现", () => {
    const { container } = renderSettings();
    expect(screen.getByLabelText("统一影像风格").tagName).toBe("TEXTAREA");
    const videoTab = screen.getByRole("tab", { name: "视频生成" });
    const imageTab = screen.getByRole("tab", { name: "图片生成" });
    expect(videoTab.getAttribute("aria-selected")).toBe("true");
    expect(imageTab.getAttribute("aria-selected")).toBe("false");

    const videoPanel = container.querySelector("#drama-settings-panel-video");
    expect(videoPanel).toBeTruthy();
    for (const label of ["画幅", "生成质量", "像素", "精度", "声音", "视频主模型", "文本编码器", "采样器", "采样步数", "两阶段超分（生成后自动超分）", "先预览再精修"]) {
      expect(within(videoPanel).getByText(label)).toBeTruthy();
    }
    expect(within(videoPanel).getByRole("group", { name: "生成质量" })).toBeTruthy();
    expect(within(videoPanel).getByRole("checkbox", { name: /生成前检查/ })).toBeTruthy();
    expect(screen.queryByText("图片主模型")).toBeNull();

    fireEvent.click(imageTab);
    expect(imageTab.getAttribute("aria-selected")).toBe("true");
    expect(videoTab.getAttribute("aria-selected")).toBe("false");
    const imagePanel = container.querySelector("#drama-settings-panel-image");
    expect(imagePanel).toBeTruthy();
    expect(screen.queryByText("视频主模型")).toBeNull();
    for (const label of ["图片主模型", "采样器", "采样步数", "设定图画质"]) {
      expect(within(imagePanel).getByText(label)).toBeTruthy();
    }
    // 未保存图片设置时直接显示默认值（H3-Image 推荐 · euler · 6 步 · CFG 1）
    expect(within(imagePanel).getByRole("combobox", { name: "图片主模型" }).textContent).toContain("自动（推荐 H3-Image）");
    expect(within(imagePanel).getByLabelText("采样步数").value).toBe("6");
    expect(within(imagePanel).getByLabelText("CFG").value).toBe("1");
    expect(within(imagePanel).getByRole("combobox", { name: "采样器" }).textContent).toContain("Euler");

    fireEvent.click(videoTab);
    expect(container.querySelector("#drama-settings-panel-video")).toBeTruthy();
    expect(container.querySelector("#drama-settings-panel-image")).toBeNull();
  });

  it("生成质量三档分别调用推荐档与 4/8 步预设，并按当前步数高亮", () => {
    const { props } = renderSettings();
    fireEvent.click(screen.getByRole("button", { name: "极速 · 4 步" }));
    expect(props.applyVideoPreset).toHaveBeenCalledWith(4);
    fireEvent.click(screen.getByRole("button", { name: "画质 · 8 步" }));
    expect(props.applyVideoPreset).toHaveBeenCalledWith(8);
    fireEvent.click(screen.getByRole("button", { name: "均衡 · 6 步" }));
    expect(props.applyRecommendedProfile).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "均衡 · 6 步" }).className).toContain("accent-outline");

    cleanup();
    renderSettings({ model: { ...BASE_PROJECT.model, steps: "4" } });
    expect(screen.getByRole("button", { name: "极速 · 4 步" }).className).toContain("accent-outline");
    expect(screen.getByRole("button", { name: "均衡 · 6 步" }).className).not.toContain("accent-outline");
  });

  it("图片页签可选图片模型、步数、采样器、CFG 与设定图画质，并写回项目", () => {
    const imageCheckpoint = { name: "h3-image-int8.safetensors", path: "C:/models/h3-image-int8.safetensors" };
    const { container, props } = renderSettings(
      { sheet_quality: "standard" },
      {
        imageCheckpoints: [imageCheckpoint],
        models: { checkpoints: [imageCheckpoint], loras: [], text_encoders: [] },
      }
    );
    fireEvent.click(screen.getByRole("tab", { name: "图片生成" }));
    const imagePanel = container.querySelector("#drama-settings-panel-image");
    expect(within(imagePanel).getByRole("combobox", { name: "图片主模型" }).textContent).toContain("h3-image-int8.safetensors");
    expect(within(imagePanel).getByLabelText("采样步数").value).toBe("6");

    fireEvent.change(within(imagePanel).getByLabelText("采样步数"), { target: { value: "10" } });
    expect(props.setCurrentProject).toHaveBeenLastCalledWith(expect.objectContaining({
      image_model: expect.objectContaining({ steps: "10" }),
    }));
    fireEvent.change(within(imagePanel).getByLabelText("CFG"), { target: { value: "2.5" } });
    expect(props.setCurrentProject).toHaveBeenLastCalledWith(expect.objectContaining({
      image_model: expect.objectContaining({ cfg: "2.5" }),
    }));

    fireEvent.click(within(imagePanel).getByRole("combobox", { name: "图片主模型" }));
    fireEvent.click(screen.getByRole("option", { name: "h3-image-int8.safetensors" }));
    expect(props.setCurrentProject).toHaveBeenLastCalledWith(expect.objectContaining({
      image_model: expect.objectContaining({ checkpoint: "C:/models/h3-image-int8.safetensors" }),
    }));

    fireEvent.click(within(imagePanel).getByRole("combobox", { name: "采样器" }));
    fireEvent.click(screen.getByRole("option", { name: "LCM · 快速" }));
    expect(props.setCurrentProject).toHaveBeenLastCalledWith(expect.objectContaining({
      image_model: expect.objectContaining({ sampler: "lcm" }),
    }));

    fireEvent.click(within(imagePanel).getByRole("combobox", { name: "设定图画质" }));
    fireEvent.click(screen.getByRole("option", { name: "高清画质" }));
    expect(props.setCurrentProject).toHaveBeenLastCalledWith(expect.objectContaining({ sheet_quality: "hd" }));
  });

  it("T1.4 项目设定默认关闭：抽屉关闭时不渲染内容，打开时才有抽屉", () => {
    const closed = renderSettings({}, { settingsOpen: false });
    expect(closed.container.querySelector(".drama-settings-drawer")).toBeNull();
    cleanup();
    const opened = renderSettings();
    expect(opened.container.querySelector(".drama-settings-drawer")).toBeTruthy();
  });
});
