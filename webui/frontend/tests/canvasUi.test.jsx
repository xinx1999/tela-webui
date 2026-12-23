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

function makeProject(id, title = "测试画布") {
  return {
    ...createCanvasProject(title),
    id,
    title,
    updated_at: "2026-12-23T10:00:00+08:00",
    nodes: [
      createCanvasNode("text", 40, 60, { id: `${id}-txt`, text: "旧文本" }),
      createCanvasNode("image", 100, 120, { id: `${id}-img`, prompt: "旧提示词" }),
    ],
    edges: [],
  };
}

const PROJECT_A = makeProject("canvas-test", "雨夜画布");
const PROJECT_B = makeProject("canvas-b", "街道画布");

async function renderCanvas({ visit } = {}) {
  if (visit !== undefined) {
    if (visit) localStorage.setItem("tela.canvas.lastVisit", visit);
    else localStorage.removeItem("tela.canvas.lastVisit");
  }
  return render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
}

async function renderCanvasDetail() {
  localStorage.setItem("tela.canvas.lastVisit", PROJECT_A.id);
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
  api.mockImplementation(async (url, options = {}) => {
    if (url === "/api/canvas/projects") {
      return { projects: [PROJECT_A, PROJECT_B] };
    }
    if (options.method === "DELETE" && url.includes("/api/canvas/projects/")) return {};
    return {};
  });
  postJson.mockImplementation(async (_url, body) => body || {});
});

afterEach(() => {
  cleanup();
});

describe("canvas input interactions (regression: pointerdown must not block typing)", () => {
  it("生成面板输入框：pointerdown 不被画布取消，可以正常改写 prompt", async () => {
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    const prompt = panel.querySelector(".canvas-gen-prompt");
    expect(prompt).toBeTruthy();

    expect(fireEvent.pointerDown(prompt, { button: 0 })).toBe(true);
    fireEvent.change(prompt, { target: { value: "雨夜咖啡馆，霓虹灯倒映在街道上" } });
    await waitFor(() => {
      expect(prompt.value).toBe("雨夜咖啡馆，霓虹灯倒映在街道上");
    });
    expect(container.querySelector(".canvas-viewport").classList.contains("panning")).toBe(false);
  });

  it("卡片里的文本输入框：pointerdown 不被取消，可以正常改写文本", async () => {
    const { container } = await renderCanvasDetail();
    const textarea = container.querySelector("textarea.canvas-node-textarea");
    expect(textarea).toBeTruthy();
    expect(fireEvent.pointerDown(textarea, { button: 0 })).toBe(true);
    fireEvent.change(textarea, { target: { value: "第一镜：雨夜街道" } });
    await waitFor(() => {
      expect(textarea.value).toBe("第一镜：雨夜街道");
    });
  });

  it("空白画布单击仍会阻止默认行为并进入平移，不受放行规则影响", async () => {
    const { container } = await renderCanvasDetail();
    const viewport = container.querySelector(".canvas-viewport");
    expect(fireEvent.pointerDown(viewport, { button: 0, clientX: 40, clientY: 40 })).toBe(false);
    fireEvent.pointerUp(window);
    await waitFor(() => {
      expect(viewport.classList.contains("panning")).toBe(false);
    });
  });

  it("浮层控件（选择框/按钮）pointerdown 不被画布拦截，改选项会写入参数记忆", async () => {
    const { container } = await renderCanvasDetail();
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
    const { container } = await renderCanvasDetail();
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
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    const node = createCanvasNode("image", 100, 120, { id: "img1" });
    const expected = genPanelPosition(node, { x: 0, y: 0, zoom: 1 }, { width: 900, height: 600 }, { height: 330 });
    expect(panel.style.left).toBe(`${expected.left}px`);
    expect(panel.style.top).toBe(`${expected.top}px`);
    expect(panel.style.width).toBe(`${expected.width}px`);
    expect(panel.style.bottom).toBe("");
    expect(Number.parseFloat(panel.style.left) + Number.parseFloat(panel.style.width)).toBeLessThanOrEqual(900 - 12);
  });

  it("双击标题重命名：输入框不拦截指针，失焦保存新标题", async () => {
    const { container } = await renderCanvasDetail();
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

describe("canvas entry: project list with last-visit memory", () => {
  it("没有最近使用记录时进入画布先显示列表，不自动选中第一个项目", async () => {
    const { container } = await renderCanvas();
    await waitFor(() => {
      expect(container.querySelector(".canvas-project-list")).toBeTruthy();
    });
    expect(container.querySelectorAll(".canvas-project-item")).toHaveLength(2);
    expect(container.querySelector(".canvas-viewport")).toBeNull();
    expect(container.querySelector(".canvas-title-input")).toBeNull();
    const meta = container.querySelector(".canvas-project-item .canvas-project-item-meta");
    expect(meta.textContent).toContain("2 张卡片");
    expect(meta.textContent).toContain("更新");
  });

  it("点击列表项进入详情，并记录最近使用", async () => {
    const { container } = await renderCanvas();
    await waitFor(() => expect(container.querySelector(".canvas-project-item")).toBeTruthy());
    const items = container.querySelectorAll(".canvas-project-item");
    fireEvent.click(items[1]);
    await waitFor(() => {
      expect(container.querySelector(".canvas-viewport")).toBeTruthy();
      expect(container.querySelector(".canvas-node-image")).toBeTruthy();
    });
    expect(container.querySelector(".canvas-title-input").value).toBe("街道画布");
    expect(localStorage.getItem("tela.canvas.lastVisit")).toBe("canvas-b");
  });

  it("有最近使用记录时直接进入详情，不经过列表", async () => {
    const { container } = await renderCanvas({ visit: PROJECT_B.id });
    await waitFor(() => {
      expect(container.querySelector(".canvas-viewport")).toBeTruthy();
    });
    expect(container.querySelector(".canvas-project-list")).toBeNull();
    expect(container.querySelector(".canvas-title-input").value).toBe("街道画布");
  });

  it("详情页「← 画布列表」回到列表，并保留最近使用记录", async () => {
    const { container } = await renderCanvasDetail();
    const listButton = [...container.querySelectorAll(".canvas-topbar-actions button")]
      .find((button) => button.textContent.includes("画布列表"));
    expect(listButton).toBeTruthy();
    fireEvent.click(listButton);
    await waitFor(() => {
      expect(container.querySelector(".canvas-project-list")).toBeTruthy();
    });
    expect(container.querySelector(".canvas-viewport")).toBeNull();
    expect(localStorage.getItem("tela.canvas.lastVisit")).toBe(PROJECT_A.id);
  });

  it("列表项双击标题重命名：失焦后列表与 API 都更新", async () => {
    const { container } = await renderCanvas();
    await waitFor(() => expect(container.querySelector(".canvas-project-item")).toBeTruthy());
    const title = container.querySelector(".canvas-project-item-title");
    // 真实双击前会先触发一次 click：点标题不能误进详情
    fireEvent.click(title);
    expect(container.querySelector(".canvas-project-list")).toBeTruthy();
    expect(container.querySelector(".canvas-viewport")).toBeNull();
    fireEvent.doubleClick(title);
    const input = await waitFor(() => {
      const el = container.querySelector(".canvas-project-item-title-input");
      expect(el).toBeTruthy();
      return el;
    });
    fireEvent.change(input, { target: { value: "改后的画布名" } });
    fireEvent.blur(input);
    await waitFor(() => {
      expect(container.querySelector(".canvas-project-item-title").textContent).toBe("改后的画布名");
    });
    expect(postJson).toHaveBeenCalledWith(
      "/api/canvas/projects/canvas-test",
      expect.objectContaining({ title: "改后的画布名" }),
    );
  });

  it("列表项删除：确认后调用删除接口并移除该项", async () => {
    const { container } = await renderCanvas();
    await waitFor(() => expect(container.querySelector(".canvas-project-item")).toBeTruthy());
    const deleteButton = container.querySelector(".canvas-project-item .mini-button.danger-outline");
    fireEvent.click(deleteButton);
    const confirm = await waitFor(() => {
      const dialog = container.querySelector(".confirm-card");
      expect(dialog).toBeTruthy();
      return dialog;
    });
    fireEvent.click(confirm.querySelector(".confirm-danger-button"));
    await waitFor(() => {
      expect(container.querySelectorAll(".canvas-project-item")).toHaveLength(1);
      expect(api).toHaveBeenCalledWith("/api/canvas/projects/canvas-test", { method: "DELETE" });
    });
  });

  it("列表为空时展示空状态与新建入口", async () => {
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [] };
      return {};
    });
    const { container } = await renderCanvas();
    await waitFor(() => {
      expect(container.querySelector(".canvas-project-list")).toBeTruthy();
    });
    expect(container.querySelector(".canvas-project-item")).toBeNull();
    expect(container.querySelector(".canvas-empty-state")).toBeTruthy();
    const createButton = container.querySelector(".canvas-empty-state .accent-button");
    fireEvent.click(createButton);
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/canvas/projects", expect.objectContaining({ title: "未命名画布" }));
    });
  });
});