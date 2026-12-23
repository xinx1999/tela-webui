import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { api, postJson } from "../src/api.js";
import { CanvasPage } from "../src/CanvasPage.jsx";
import { createCanvasNode, createCanvasProject, genPanelPosition } from "../src/canvasModel.js";

const MODELS = {
  checkpoints: [
    {
      name: "minimax-h3-image_pruned_int8_convrot.safetensors",
      path: "C:/models/minimax-h3-image_pruned_int8_convrot.safetensors",
    },
  ],
  text_encoders: [
    {
      name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
      path: "C:/models/qwen3vl_32b_minimax_h3_int8_convrot.safetensors",
    },
  ],
  loras: [],
  vaes: [],
  upscalers: [],
};

function makeProject() {
  return {
    ...createCanvasProject("测试画布"),
    id: "canvas-test",
    title: "测试画布",
    nodes: [
      createCanvasNode("text", 40, 60, { id: "txt1", text: "旧文本" }),
      createCanvasNode("image", 100, 120, { id: "img1", prompt: "旧提示词" }),
    ],
    edges: [],
  };
}

async function renderCanvas() {
  const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
  await waitFor(() => {
    expect(view.container.querySelector(".canvas-node-image")).toBeTruthy();
    expect(view.container.querySelector(".canvas-node-text")).toBeTruthy();
  });
  return view;
}

function openImageGeneration(container) {
  const trigger = container.querySelector(".canvas-node-image .canvas-node-btn");
  fireEvent.click(trigger);
  const panel = container.querySelector(".canvas-gen-panel");
  expect(panel).toBeTruthy();
  return panel;
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  api.mockImplementation(async (url) => {
    if (url === "/api/canvas/projects") return { projects: [makeProject()] };
    return {};
  });
  postJson.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
});

describe("canvas input interactions (regression: pointerdown must not block typing)", () => {
  it("生成面板输入框：pointerdown 不被画布取消，可以正常改写 prompt", async () => {
    const { container } = await renderCanvas();
    const panel = openImageGeneration(container);
    const prompt = panel.querySelector(".canvas-gen-prompt");
    expect(prompt).toBeTruthy();

    // 画布视口不会对输入控件 preventDefault（之前导致点击后无法聚焦、打不了字）
    expect(fireEvent.pointerDown(prompt, { button: 0 })).toBe(true);
    fireEvent.change(prompt, { target: { value: "雨夜咖啡馆，霓虹灯倒映在街道上" } });
    await waitFor(() => {
      expect(prompt.value).toBe("雨夜咖啡馆，霓虹灯倒映在街道上");
    });
    // 点输入框不应清掉选中或触发平移
    expect(container.querySelector(".canvas-viewport").classList.contains("panning")).toBe(false);
  });

  it("卡片里的文本输入框：pointerdown 不被取消，可以正常改写文本", async () => {
    const { container } = await renderCanvas();
    const textarea = container.querySelector("textarea.canvas-node-textarea");
    expect(textarea).toBeTruthy();
    expect(fireEvent.pointerDown(textarea, { button: 0 })).toBe(true);
    fireEvent.change(textarea, { target: { value: "第一镜：雨夜街道" } });
    await waitFor(() => {
      expect(textarea.value).toBe("第一镜：雨夜街道");
    });
  });

  it("空白画布单击仍会阻止默认行为并进入平移，不受放行规则影响", async () => {
    const { container } = await renderCanvas();
    const viewport = container.querySelector(".canvas-viewport");
    // 画布空白处 pointerdown 仍由画布接管（preventDefault → dispatchEvent 返回 false）
    expect(fireEvent.pointerDown(viewport, { button: 0, clientX: 40, clientY: 40 })).toBe(false);
    fireEvent.pointerUp(window);
    await waitFor(() => {
      expect(viewport.classList.contains("panning")).toBe(false);
    });
  });

  it("浮层控件（选择框/按钮）pointerdown 不被画布拦截，改选项会写入参数记忆", async () => {
    const { container } = await renderCanvas();
    const panel = openImageGeneration(container);
    const selects = panel.querySelectorAll("select");
    expect(selects.length).toBeGreaterThanOrEqual(3);
    const stepsSelect = selects[1];
    expect(fireEvent.pointerDown(stepsSelect, { button: 0 })).toBe(true);
    fireEvent.change(stepsSelect, { target: { value: "8" } });
    await waitFor(() => {
      const remembered = JSON.parse(localStorage.getItem("tela.canvas.lastOptions") || "{}");
      expect(remembered.image?.steps).toBe("8");
    });
  });

  it("滚轮在输入框/浮层上不缩放画布，在画布卡片区才缩放", async () => {
    const { container } = await renderCanvas();
    const panel = openImageGeneration(container);
    const prompt = panel.querySelector(".canvas-gen-prompt");
    const overPrompt = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    prompt.dispatchEvent(overPrompt);
    expect(overPrompt.defaultPrevented).toBe(false);

    const textarea = container.querySelector("textarea.canvas-node-textarea");
    const overTextarea = new WheelEvent("wheel", { deltaY: 120, bubbles: true, cancelable: true });
    textarea.dispatchEvent(overTextarea);
    expect(overTextarea.defaultPrevented).toBe(false);

    const card = container.querySelector(".canvas-node-image");
    const overCard = new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
    card.dispatchEvent(overCard);
    expect(overCard.defaultPrevented).toBe(true);
  });

  it("生成面板锚定选中卡片（inline left/top，不再是底部居中固定定位）", async () => {
    const { container } = await renderCanvas();
    const panel = openImageGeneration(container);
    const node = createCanvasNode("image", 100, 120, { id: "img1" });
    const expected = genPanelPosition(node, { x: 0, y: 0, zoom: 1 }, { width: 900, height: 600 }, { height: 330 });
    expect(panel.style.left).toBe(`${expected.left}px`);
    expect(panel.style.top).toBe(`${expected.top}px`);
    expect(panel.style.width).toBe(`${expected.width}px`);
    expect(panel.style.bottom).toBe("");
    // 面板在视口内：不超出右边界
    expect(Number.parseFloat(panel.style.left) + Number.parseFloat(panel.style.width)).toBeLessThanOrEqual(900 - 12);
  });

  it("双击标题重命名：输入框不拦截指针，失焦保存新标题", async () => {
    const { container } = await renderCanvas();
    const card = container.querySelector(".canvas-node-image");
    const title = card.querySelector(".canvas-node-title");
    fireEvent.doubleClick(title);
    const input = await waitFor(() => {
      const el = card.querySelector(".canvas-node-title-input");
      expect(el).toBeTruthy();
      return el;
    });
    expect(fireEvent.pointerDown(input, { button: 0 })).toBe(true);
    fireEvent.change(input, { target: { value: "雨夜咖啡馆" } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(card.querySelector(".canvas-node-title").textContent).toBe("雨夜咖啡馆");
    });
    expect(card.querySelector(".canvas-node-title-input")).toBeNull();
  });
});