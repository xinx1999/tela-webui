import React from "react";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { alignedResolution, api, postJson, toast } from "../src/shared/api.js";
import { CanvasPage } from "../src/canvas/CanvasPage.jsx";
import { jobStore } from "../src/shared/jobStore.js";
import { createCanvasNode, createCanvasProject, genPanelPosition } from "../src/canvas/canvasModel.js";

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

  it("浮层控件（步数输入/像素选择）pointerdown 不被画布拦截，改选项会写入参数记忆", async () => {
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    const stepsInput = panel.querySelector("input[aria-label='生成步数']");
    expect(stepsInput.value).toBe("6");
    expect(fireEvent.pointerDown(stepsInput, { button: 0 })).toBe(true);
    fireEvent.change(stepsInput, { target: { value: "7" } });
    const mpSelect = panel.querySelector("select[aria-label='输出像素']");
    expect(Array.from(mpSelect.options).map((item) => item.value)).toEqual(["2", "4", "8", "16"]);
    expect(mpSelect.value).toBe("4");
    fireEvent.change(mpSelect, { target: { value: "8" } });
    await waitFor(() => {
      const remembered = JSON.parse(localStorage.getItem("tela.canvas.lastOptions") || "{}");
      expect(remembered.image?.steps).toBe("7");
      expect(remembered.image?.megapixels).toBe("8");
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
    const createButton = container.querySelector(".canvas-empty-state .canvas-empty-cta");
    fireEvent.click(createButton);
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/canvas/projects", expect.objectContaining({ title: "未命名画布" }));
    });
  });
});

describe("canvas prompt viewer and image lightbox", () => {
  it("提示词「查看全部」弹框显示完整提示词并支持编辑保存", async () => {
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    const viewAll = panel.querySelector(".canvas-gen-prompt-head .prompt-expand-button");
    expect(viewAll).toBeTruthy();
    expect(viewAll.textContent).toContain("查看全部");

    fireEvent.click(viewAll);
    const modal = await waitFor(() => {
      const el = document.body.querySelector(".prompt-viewer-card");
      expect(el).toBeTruthy();
      return el;
    });
    // 弹框必须渲染在 body 下，不能被生成面板的毛玻璃/滚动容器裁切
    expect(modal.closest(".canvas-gen-panel")).toBeNull();
    expect(document.body.querySelector(".prompt-viewer-backdrop").parentNode).toBe(document.body);
    const textarea = modal.querySelector(".prompt-viewer-textarea");
    expect(textarea.value).toBe("旧提示词");

    fireEvent.change(textarea, { target: { value: "雨夜霓虹街道，电影感镜头" } });
    fireEvent.click(modal.querySelector(".prompt-viewer-actions .accent-outline"));
    await waitFor(() => {
      expect(document.body.querySelector(".prompt-viewer-card")).toBeNull();
      expect(panel.querySelector(".canvas-gen-prompt").value).toBe("雨夜霓虹街道，电影感镜头");
    });
  });

  it("已生成图片的卡片可直接查看完整提示词（只读）", async () => {
    const longPrompt = "脸，脸型圆润，圆框眼镜，下巴小巧，湿发梳开，妆容是 70s makeup。\n"
      + "可见细节：perfume dot on wrist, tired eyes, lotion residue between fingers。\n"
      + "整体画面质感为 high-gloss Japanese anime illustration, refined 2D cel shading。";
    const withImage = {
      ...PROJECT_A,
      nodes: PROJECT_A.nodes.map((node) => node.id === "canvas-test-img"
        ? {
          ...node,
          prompt: longPrompt,
          asset: { url: "/api/outputs/test.png", media: "image", name: "测试图片" },
        }
        : node),
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [withImage] };
      return {};
    });
    const { container } = await renderCanvasDetail();
    const viewPromptBtn = container.querySelector(".canvas-node-image button[aria-label='查看提示词']");
    expect(viewPromptBtn).toBeTruthy();

    fireEvent.click(viewPromptBtn);
    const modal = await waitFor(() => {
      const el = document.body.querySelector(".prompt-viewer-card");
      expect(el).toBeTruthy();
      return el;
    });
    expect(modal.querySelector(".prompt-viewer-textarea").value).toBe(longPrompt);
    expect(modal.querySelector(".prompt-viewer-textarea").readOnly).toBe(true);
    expect(modal.querySelector(".prompt-viewer-actions .accent-outline")).toBeNull();
    expect(modal.closest(".canvas-gen-panel")).toBeNull();

    fireEvent.click(modal.querySelector(".prompt-viewer-head .mini-button"));
    expect(document.body.querySelector(".prompt-viewer-card")).toBeNull();
  });

  it("重新进入画布时重新拉取项目数据并保留当前画布", async () => {
    localStorage.setItem("tela.canvas.lastVisit", PROJECT_A.id);
    const view = render(
      <CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} refreshKey={0} />
    );
    await waitFor(() => {
      expect(api).toHaveBeenCalledWith("/api/canvas/projects");
      expect(view.container.querySelector(".canvas-node-image")).toBeTruthy();
    });
    const initialCalls = api.mock.calls.filter(([url]) => url === "/api/canvas/projects").length;

    view.rerender(
      <CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} refreshKey={1} />
    );
    await waitFor(() => {
      expect(api.mock.calls.filter(([url]) => url === "/api/canvas/projects").length)
        .toBe(initialCalls + 1);
      expect(view.container.querySelector(".canvas-node-image")).toBeTruthy();
    });
    expect(postJson).not.toHaveBeenCalled();
  });

  it("提交生成时把自定义步数与输出像素带入任务载荷", async () => {
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    fireEvent.change(panel.querySelector("input[aria-label='生成步数']"), { target: { value: "7" } });
    fireEvent.change(panel.querySelector("select[aria-label='输出像素']"), { target: { value: "8" } });
    fireEvent.click(panel.querySelector(".accent-button"));
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({
        mode: "image",
        steps: 7,
        display_title: "图片 · 雨夜画布",
        ...alignedResolution("1:1", "8"),
      }));
    });
  });

  it("悬停「使用模型」提示可看到完整模型路径", async () => {
    const { container } = await renderCanvasDetail();
    const panel = openImageGeneration(container);
    const strong = panel.querySelector(".canvas-gen-hint strong");
    expect(strong.getAttribute("title")).toBeTruthy();
    expect(strong.getAttribute("title")).toContain("minimax-h3-image_pruned_int8_convrot.safetensors");
    expect(panel.querySelector(".canvas-gen-config")).toBeTruthy();
  });

  it("模型下拉按精度分组、排除换人模型，手选后提示并支持切回自动", async () => {
    const richModels = {
      ...MODELS,
      checkpoints: [
        { ...MODELS.checkpoints[0], size: 9588217306 },
        {
          name: "minimax-h3-image_pruned_int4_convrot.safetensors",
          path: "C:/models/minimax-h3-image_pruned_int4_convrot.safetensors",
          size: 11773627872,
        },
        {
          name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
          path: "C:/models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
          size: 20967647456,
        },
      ],
    };
    localStorage.setItem("tela.canvas.lastVisit", PROJECT_A.id);
    const view = render(<CanvasPage models={richModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-image")).toBeTruthy();
    });
    const panel = openImageGeneration(view.container);
    const select = panel.querySelector("select[aria-label='生成模型']");
    const groups = [...select.querySelectorAll("optgroup")].map((el) => el.label);
    expect(groups).toEqual(["INT4 低显存", "INT8 高画质"]);
    const optionTexts = [...select.querySelectorAll("option")].map((el) => el.textContent);
    expect(optionTexts.some((text) => text.includes("H3-Image · INT4 · 11 GB"))).toBe(true);
    expect(optionTexts.some((text) => text.includes("Singularity"))).toBe(false);

    fireEvent.change(select, { target: { value: richModels.checkpoints[1].path } });
    const note = await waitFor(() => {
      const el = panel.querySelector(".canvas-gen-manual-note");
      expect(el).toBeTruthy();
      return el;
    });
    expect(note.textContent).toContain("不套用自动预设");
    fireEvent.click(note.querySelector(".canvas-gen-reset-model"));
    expect(select.value).toBe("");
  });

  it("视频卡片切换多图参考模式后，模型列表与上游提示随之切换", async () => {
    const ref2vaCheckpoint = {
      name: "minimax-h3-ref2va-int4.safetensors",
      path: "C:/models/minimax-h3-ref2va-int4.safetensors",
      size: 11773628456,
    };
    const richModels = {
      ...MODELS,
      checkpoints: [
        { ...MODELS.checkpoints[0], name: "minimax-h3-fl2va-int4.safetensors", path: "C:/models/minimax-h3-fl2va-int4.safetensors" },
        ref2vaCheckpoint,
      ],
    };
    const videoProject = {
      ...createCanvasProject("多图参考画布"),
      id: "canvas-video-ref",
      updated_at: "2026-12-24T10:00:00+08:00",
      nodes: [
        createCanvasNode("image", 40, 60, {
          id: "vr-img",
          asset: { url: "/api/outputs/a.png", media: "image", name: "a.png", path: "D:/uploads/a.png" },
        }),
        createCanvasNode("video", 400, 60, { id: "vr-video", prompt: "三人同框" }),
      ],
      edges: [{ id: "vr-edge", from: "vr-img", to: "vr-video" }],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [videoProject] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", videoProject.id);
    const view = render(<CanvasPage models={richModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-video")).toBeTruthy();
    });
    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    const panel = view.container.querySelector(".canvas-gen-panel");
    expect(panel).toBeTruthy();

    const modeSelect = panel.querySelector("select[aria-label='视频生成模式']");
    expect(modeSelect).toBeTruthy();
    expect([...modeSelect.querySelectorAll("option")].map((el) => el.value))
      .toEqual(["", "t2va", "fl2va", "ref2va"]);
    const modelSelect = panel.querySelector("select[aria-label='生成模型']");
    expect([...modelSelect.querySelectorAll("option")].some((el) => el.textContent.includes("H3 FL2VA"))).toBe(true);

    fireEvent.change(modeSelect, { target: { value: "ref2va" } });
    await waitFor(() => {
      const hint = panel.querySelector(".canvas-gen-hint");
      expect(hint.textContent).toContain("全部作为多图参考");
    });
    expect([...modelSelect.querySelectorAll("option")].some((el) => el.textContent.includes("H3 Ref2VA"))).toBe(true);
    expect([...modelSelect.querySelectorAll("option")].some((el) => el.textContent.includes("H3 FL2VA"))).toBe(false);
  });

  it("手选视频主模型后仍按步数挂载 LoRA，不再提示失去自动配方", async () => {
    const singularity = {
      name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      path: "C:/models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
      size: 20967647456,
    };
    const videoModels = {
      ...MODELS,
      checkpoints: [...MODELS.checkpoints, singularity],
      loras: [
        { name: "anyflow2_h3_t2va_33b_4step_bf16.safetensors", path: "C:/models/anyflow2_h3_t2va_33b_4step_bf16.safetensors" },
        { name: "pika_h3_flex_fl2va_v1_bf16.safetensors", path: "C:/models/pika_h3_flex_fl2va_v1_bf16.safetensors" },
      ],
    };
    const videoProject = {
      ...createCanvasProject("视频卡片画布"),
      id: "canvas-video-lora",
      updated_at: "2026-12-24T10:00:00+08:00",
      nodes: [createCanvasNode("video", 400, 60, { id: "vl-video", prompt: "夜色街道" })],
      edges: [],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [videoProject] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", videoProject.id);
    const view = render(<CanvasPage models={videoModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => expect(view.container.querySelector(".canvas-node-video")).toBeTruthy());
    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    const panel = view.container.querySelector(".canvas-gen-panel");
    expect(panel).toBeTruthy();

    fireEvent.change(panel.querySelector("select[aria-label='生成模型']"), {
      target: { value: singularity.path },
    });
    fireEvent.change(panel.querySelector("input[aria-label='生成步数']"), {
      target: { value: "4" },
    });
    await waitFor(() => {
      const config = panel.querySelector(".canvas-gen-config");
      expect(config.textContent).toContain("AnyFlow2 4 步");
      expect(config.textContent).toContain("fold");
    });
    expect(panel.querySelector(".canvas-gen-manual-note")).toBeNull();
    const resetButton = panel.querySelector(".canvas-gen-reset-model");
    expect(resetButton).toBeTruthy();
    expect(resetButton.textContent).toBe("切回自动");
    fireEvent.click(resetButton);
    expect(panel.querySelector("select[aria-label='生成模型']").value).toBe("");
  });

  it("参考顺序按连线建立，可设为首帧并影响实际提交", async () => {
    const videoModels = {
      ...MODELS,
      checkpoints: [
        ...MODELS.checkpoints,
        {
          name: "minimax-h3-fl2va-int4.safetensors",
          path: "C:/models/minimax-h3-fl2va-int4.safetensors",
          size: 11773628456,
        },
      ],
    };
    const makeImg = (id, name) => createCanvasNode("image", 40, 60, {
      id,
      title: name,
      asset: {
        kind: "upload",
        media: "image",
        url: `/api/uploads/${name}`,
        path: `D:/uploads/${name}`,
        name,
      },
    });
    const orderProject = {
      ...createCanvasProject("连线顺序画布"),
      id: "canvas-order",
      updated_at: "2026-12-24T10:00:00+08:00",
      nodes: [
        makeImg("ord-a", "a.png"),
        makeImg("ord-b", "b.png"),
        makeImg("ord-c", "c.png"),
        createCanvasNode("video", 400, 60, { id: "ord-video", prompt: "镜头" }),
      ],
      // 连线建立顺序 C → A → B，与 nodes 数组顺序 A、B、C 不同
      edges: [
        { id: "e1", from: "ord-c", to: "ord-video" },
        { id: "e2", from: "ord-a", to: "ord-video" },
        { id: "e3", from: "ord-b", to: "ord-video" },
      ],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [orderProject] };
      return {};
    });
    postJson.mockImplementation(async (url, body) => (
      url === "/api/jobs" ? { id: 42, status: "queued" } : (body || {})
    ));
    localStorage.setItem("tela.canvas.lastVisit", orderProject.id);
    const view = render(<CanvasPage models={videoModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-video")).toBeTruthy();
    });
    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    const names = () => [...view.container.querySelectorAll(".canvas-gen-ref-name")]
      .map((el) => el.textContent);
    expect(names()).toEqual(["c.png", "a.png", "b.png"]);
    expect(view.container.querySelector(".canvas-gen-ref-order-source").textContent)
      .toBe("按连线顺序");
    expect([...view.container.querySelectorAll(".canvas-gen-ref-role")].map((el) => el.textContent))
      .toEqual(["首帧", "尾帧", "忽略"]);

    // 把第 2 张 a.png 设为首帧
    fireEvent.click(view.container.querySelector("button[aria-label='将第 2 张设为首帧']"));
    expect(names()).toEqual(["a.png", "c.png", "b.png"]);
    expect(view.container.querySelector(".canvas-gen-ref-order-source").textContent)
      .toBe("已手动调整");

    // 提交实际生成的首帧 / 尾帧与面板顺序一致
    fireEvent.click(view.container.querySelector(".canvas-gen-panel .accent-button"));
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({
        first_frame: "D:/uploads/a.png",
        last_frame: "D:/uploads/c.png",
      }));
    });

    // 按连线重置恢复初始顺序
    fireEvent.click(view.container.querySelector(".canvas-gen-ref-order-head .canvas-gen-reset-model"));
    expect(names()).toEqual(["c.png", "a.png", "b.png"]);
    expect(view.container.querySelector(".canvas-gen-ref-order-source").textContent)
      .toBe("按连线顺序");
  });

  it("点击卡片图片弹出大图，滚轮可缩放", async () => {
    const withImage = {
      ...PROJECT_A,
      nodes: PROJECT_A.nodes.map((node) => node.id === "canvas-test-img"
        ? { ...node, prompt: "大图对应的完整提示词", asset: { url: "/api/outputs/test.png", media: "image", name: "测试图片" } }
        : node),
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [withImage] };
      return {};
    });
    const { container } = await renderCanvasDetail();
    const img = container.querySelector(".canvas-node-media-previewable");
    expect(img).toBeTruthy();

    fireEvent.click(img);
    const lightbox = await waitFor(() => {
      const el = container.querySelector(".canvas-image-lightbox");
      expect(el).toBeTruthy();
      return el;
    });
    const stage = lightbox.querySelector(".canvas-image-lightbox-stage");
    expect(lightbox.querySelector(".canvas-image-lightbox-scale").textContent).toBe("100%");

    const wheel = new WheelEvent("wheel", { deltaY: -240, clientX: 100, clientY: 100, bubbles: true, cancelable: true });
    stage.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    await waitFor(() => {
      expect(Number.parseInt(lightbox.querySelector(".canvas-image-lightbox-scale").textContent, 10)).toBeGreaterThan(100);
    });

    fireEvent.click(lightbox.querySelector(".canvas-image-lightbox-head .icon-button"));
    expect(container.querySelector(".canvas-image-lightbox")).toBeNull();

    fireEvent.click(img);
    const viewPromptBtn = container.querySelector(".canvas-image-lightbox-head .mini-button");
    expect(viewPromptBtn.textContent).toBe("查看提示词");
    fireEvent.click(viewPromptBtn);
    await waitFor(() => {
      expect(document.body.querySelector(".prompt-viewer-textarea").value).toBe("大图对应的完整提示词");
    });
  });

  it("Ctrl+C/V 复制粘贴带内部连线，粘贴按钮同步可用", async () => {
    const linkedProject = {
      ...createCanvasProject("连线复制画布"),
      id: "canvas-copy-edges",
      updated_at: "2026-12-24T10:00:00+08:00",
      nodes: [
        createCanvasNode("image", 40, 60, {
          id: "cp-img",
          asset: { url: "/api/uploads/a.png", media: "image", name: "a.png" },
        }),
        createCanvasNode("video", 400, 60, { id: "cp-video", prompt: "镜头" }),
      ],
      edges: [{ id: "cp-edge", from: "cp-img", to: "cp-video" }],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [linkedProject] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", linkedProject.id);
    const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelectorAll(".canvas-node").length).toBe(2);
    });
    expect(view.container.querySelectorAll(".canvas-edge").length).toBe(1);

    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    await waitFor(() => {
      expect(view.container.querySelector("button[title='粘贴已复制的卡片与连线 (Ctrl+V)']").disabled)
        .toBe(false);
    });
    fireEvent.keyDown(window, { key: "v", ctrlKey: true });
    await waitFor(() => {
      expect(view.container.querySelectorAll(".canvas-node").length).toBe(4);
      expect(view.container.querySelectorAll(".canvas-edge").length).toBe(2);
    });

    // 粘贴按钮也能再贴一次，且偏移递增
    fireEvent.click(view.container.querySelector("button[title='粘贴已复制的卡片与连线 (Ctrl+V)']"));
    await waitFor(() => {
      expect(view.container.querySelectorAll(".canvas-node").length).toBe(6);
      expect(view.container.querySelectorAll(".canvas-edge").length).toBe(3);
    });
  });

  it("分组连到视频卡片后，参考顺序与上游提示展开组内成员", async () => {
    const videoModels = {
      ...MODELS,
      checkpoints: [
        ...MODELS.checkpoints,
        {
          name: "minimax-h3-fl2va-int4.safetensors",
          path: "C:/models/minimax-h3-fl2va-int4.safetensors",
          size: 11773628456,
        },
      ],
    };
    const makeImg = (id, name) => createCanvasNode("image", 40, 60, {
      id,
      title: name,
      asset: {
        kind: "upload",
        media: "image",
        url: `/api/uploads/${name}`,
        path: `D:/uploads/${name}`,
        name,
      },
    });
    const groupProject = {
      ...createCanvasProject("分组输入画布"),
      id: "canvas-group-input",
      updated_at: "2026-12-24T10:00:00+08:00",
      nodes: [
        makeImg("gi-a", "a.png"),
        makeImg("gi-b", "b.png"),
        createCanvasNode("group", 20, 20, {
          id: "gi-group", title: "镜头素材", group_members: ["gi-b", "gi-a"],
        }),
        createCanvasNode("video", 500, 60, { id: "gi-video", prompt: "镜头" }),
      ],
      edges: [{ id: "gi-edge", from: "gi-group", to: "gi-video" }],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [groupProject] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", groupProject.id);
    const view = render(<CanvasPage models={videoModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-video")).toBeTruthy();
    });
    // 分组输出锚点存在且连线有效（非 inert）
    expect(view.container.querySelector(".canvas-group-handle-out")).toBeTruthy();
    expect(view.container.querySelector(".canvas-edge.inert")).toBeNull();

    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    const names = () => [...view.container.querySelectorAll(".canvas-gen-ref-name")]
      .map((el) => el.textContent);
    expect(names()).toEqual(["b.png", "a.png"]);
    expect(view.container.querySelector(".canvas-gen-upstream").textContent)
      .toContain("上游图片 2 张");
  });
});

describe("canvas JSON backup and restore", () => {
  it("导出当前画布为 JSON 备份，包含连线与生成选项", async () => {
    const blobs = [];
    Object.defineProperty(URL, "createObjectURL", {
      value: vi.fn((blob) => {
        blobs.push(blob);
        return "blob:canvas-export";
      }),
      configurable: true,
    });
    Object.defineProperty(URL, "revokeObjectURL", {
      value: vi.fn(),
      configurable: true,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    const { container } = await renderCanvasDetail();
    const exportBtn = [...container.querySelectorAll(".canvas-tool-btn")]
      .find((btn) => btn.textContent === "导出");
    expect(exportBtn).toBeTruthy();
    fireEvent.click(exportBtn);

    expect(blobs.length).toBe(1);
    const exported = JSON.parse(await blobs[0].text());
    expect(exported.schema).toBe(1);
    expect(exported.id).toBe(PROJECT_A.id);
    expect(exported.title).toBe(PROJECT_A.title);
    expect(exported.nodes.length).toBe(PROJECT_A.nodes.length);
    expect(exported.edges).toEqual(PROJECT_A.edges);
    clickSpy.mockRestore();
  });

  it("导入 JSON 备份时创建新画布并切换过去，不覆盖原画布", async () => {
    const backup = {
      schema: 1,
      id: "canvas-old",
      title: "恢复的画布",
      viewport: { x: 3, y: 4, zoom: 1.1 },
      nodes: [
        { id: "img-1", type: "image", x: 40, y: 60, width: 320, height: 320 },
        { id: "vid-1", type: "video", x: 420, y: 60, width: 320, height: 260, options: { gen_mode: "ref2va", megapixels: "1.5", ref_order: ["img-1"] } },
      ],
      edges: [{ id: "e1", from: "img-1", to: "vid-1" }],
    };
    const created = { ...backup, id: "canvas-new", updated_at: "2026-12-24T12:00:00+08:00" };
    postJson.mockImplementation(async (url, body) => (
      url === "/api/canvas/projects" ? created : body || {}
    ));
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [PROJECT_A, PROJECT_B, created] };
      return {};
    });

    const { container } = await renderCanvasDetail();
    expect([...container.querySelectorAll(".canvas-topbar-actions button")]
      .some((btn) => btn.textContent.includes("导入 JSON"))).toBe(true);
    const input = container.querySelector('input[accept=".json,application/json"]');
    expect(input).toBeTruthy();
    const file = new File([JSON.stringify(backup)], "backup.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/canvas/projects", expect.objectContaining({
        id: "",
        title: "恢复的画布",
      }));
    });
    const sent = postJson.mock.calls.find(([url]) => url === "/api/canvas/projects")[1];
    expect(sent.nodes[1].options).toEqual({ gen_mode: "ref2va", megapixels: "1.5", ref_order: ["img-1"] });
    expect(sent.edges).toEqual([{ id: "e1", from: "img-1", to: "vid-1" }]);
    await waitFor(() => {
      expect(container.querySelector(".canvas-viewport")).toBeTruthy();
    });
  });

  it("导入非法 JSON 时给出报错且不调用创建接口", async () => {
    const { container } = await renderCanvasDetail();
    const input = container.querySelector('input[accept=".json,application/json"]');
    const file = new File(["{broken"], "broken.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(toast).toHaveBeenCalledWith(expect.stringContaining("导入失败"), "error", 6000);
    });
    expect(postJson).not.toHaveBeenCalled();
  });
});

describe("canvas help dialog (shortcuts and node manual)", () => {
  it("工具栏与 ? 键可打开帮助浮层，默认显示快捷键，可切换节点手册并关闭", async () => {
    const { container } = await renderCanvasDetail();
    const helpBtn = [...container.querySelectorAll(".canvas-tool-btn")]
      .find((btn) => btn.textContent.includes("帮助"));
    expect(helpBtn).toBeTruthy();
    fireEvent.click(helpBtn);

    const dialog = document.querySelector(".canvas-help-dialog");
    expect(dialog).toBeTruthy();
    expect(dialog.getAttribute("aria-label")).toBe("画布快捷键与节点手册");
    expect(dialog.textContent).toContain("快捷键");
    expect(dialog.textContent).toContain("Ctrl/⌘");
    expect(dialog.querySelectorAll("kbd").length).toBeGreaterThan(10);
    expect(dialog.textContent).toContain("复制选中卡片（含内部连线与参考顺序）");

    // 切到节点手册：四类节点与连线规则都可见
    const manualTab = [...dialog.querySelectorAll('[role="tab"]')]
      .find((tab) => tab.textContent === "节点手册");
    fireEvent.click(manualTab);
    expect(manualTab.getAttribute("aria-selected")).toBe("true");
    expect(dialog.textContent).toContain("有效连线：文本 / 图片 / 分组 → 图片 / 视频");
    expect(dialog.textContent).toContain("文本卡片");
    expect(dialog.textContent).toContain("图片卡片");
    expect(dialog.textContent).toContain("视频卡片");
    expect(dialog.textContent).toContain("分组框");

    // Esc 关闭浮层
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.querySelector(".canvas-help-dialog")).toBeNull();
  });

  it("按 ? 打开帮助，且帮助打开时不触发画布快捷键", async () => {
    const { container } = await renderCanvasDetail();
    expect(document.querySelector(".canvas-help-dialog")).toBeNull();
    fireEvent.keyDown(window, { key: "?" });
    expect(document.querySelector(".canvas-help-dialog")).toBeTruthy();

    // 帮助打开时按 Ctrl+A 不应全选画布卡片
    fireEvent.keyDown(window, { key: "a", ctrlKey: true });
    expect(container.querySelectorAll(".canvas-node.selected").length).toBe(0);

    // 点击关闭按钮关闭
    const closeBtn = [...document.querySelectorAll(".canvas-help-dialog button")]
      .find((btn) => btn.textContent === "关闭");
    fireEvent.click(closeBtn);
    expect(document.querySelector(".canvas-help-dialog")).toBeNull();
  });
});

describe("canvas @ mentions and generation snapshot retry", () => {
  const makeUploadImg = (id, name) => createCanvasNode("image", 40, 60, {
    id,
    title: name,
    asset: { kind: "upload", media: "image", url: `/api/uploads/${name}`, path: `D:/uploads/${name}`, name },
  });

  function makeRichProject() {
    return {
      ...createCanvasProject("@ 引用画布"),
      id: "canvas-mention",
      title: "@ 引用画布",
      nodes: [
        makeUploadImg("m-a", "a.png"),
        makeUploadImg("m-b", "b.png"),
        createCanvasNode("text", 40, 420, { id: "m-t", text: "暖色霓虹" }),
        createCanvasNode("video", 520, 60, {
          id: "m-v", prompt: "", options: { gen_mode: "fl2va", megapixels: "1", aspect: "16:9" },
        }),
      ],
      edges: [
        { id: "me-1", from: "m-a", to: "m-v" },
        { id: "me-2", from: "m-b", to: "m-v" },
        { id: "me-3", from: "m-t", to: "m-v" },
      ],
    };
  }

  const videoModels = {
    ...MODELS,
    checkpoints: [
      ...MODELS.checkpoints,
      { name: "minimax-h3-fl2va-int4.safetensors", path: "C:/models/minimax-h3-fl2va-int4.safetensors" },
    ],
  };

  async function renderMentionPanel() {
    const rich = makeRichProject();
    api.mockImplementation(async (url) => (url === "/api/canvas/projects" ? { projects: [rich] } : {}));
    localStorage.setItem("tela.canvas.lastVisit", rich.id);
    const view = render(<CanvasPage models={videoModels} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => expect(view.container.querySelector(".canvas-node-video")).toBeTruthy());
    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    return view;
  }

  it("在提示词输入 @ 选择上游图片与文本后，只按引用顺序发送被 @ 的资源并写入 gen_meta", async () => {
    postJson.mockImplementation(async (url, body) => {
      if (url === "/api/jobs") return { id: "job-mention-1", status: "queued" };
      return body || {};
    });
    const { container } = await renderMentionPanel();
    const textarea = container.querySelector(".canvas-gen-prompt");
    fireEvent.change(textarea, { target: { value: "@b", selectionStart: 2, selectionEnd: 2 } });

    let menu = container.querySelector(".canvas-at-menu");
    expect(menu).toBeTruthy();
    const optionB = [...menu.querySelectorAll(".canvas-at-option")].find((el) => el.textContent.includes("b.png"));
    fireEvent.click(optionB);

    await waitFor(() => expect(container.querySelector(".canvas-at-chip")).toBeTruthy());
    const afterB = container.querySelector(".canvas-gen-prompt");
    expect(afterB.value.trim()).toBe("@图1");

    fireEvent.change(afterB, {
      target: { value: `${afterB.value}风格@暖色`, selectionStart: afterB.value.length + 4, selectionEnd: afterB.value.length + 4 },
    });
    menu = container.querySelector(".canvas-at-menu");
    expect(menu).toBeTruthy();
    const textOption = [...menu.querySelectorAll(".canvas-at-option")].find((el) => el.textContent.includes("暖色霓虹"));
    fireEvent.click(textOption);

    await waitFor(() => {
      expect(container.querySelectorAll(".canvas-at-chip").length).toBe(2);
    });
    expect(container.querySelector(".canvas-gen-prompt").value).toContain("@文1");

    const submitBtn = [...container.querySelectorAll(".canvas-gen-panel button")]
      .find((btn) => btn.textContent === "生成");
    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({ mode: "fl2va" }));
    });
    const sent = postJson.mock.calls.find(([url]) => url === "/api/jobs")[1];
    expect(sent.first_frame).toBe("D:/uploads/b.png");
    expect(sent.prompt).toContain("首帧");
    expect(sent.prompt).toContain("暖色霓虹");
    expect(sent.prompt).not.toContain("@图");
    expect(sent.prompt).not.toContain("@文");

    await waitFor(() => {
      const saved = postJson.mock.calls.filter(([url]) => url.includes("/api/canvas/projects/"));
      const latest = saved[saved.length - 1]?.[1];
      const vnode = latest?.nodes?.find((n) => n.id === "m-v");
      expect(vnode?.gen_meta?.job_id).toBe("job-mention-1");
      expect(vnode?.options?.mentions?.length).toBe(2);
    }, { timeout: 3000 });
  });

  function makeSnapshotProject() {
    const metaProject = makeRichProject();
    const vnode = metaProject.nodes.find((n) => n.id === "m-v");
    vnode.job_id = "job-old";
    vnode.job_status = "failed";
    vnode.prompt = "上次提示词";
    vnode.gen_meta = {
      schema: 1,
      job_id: "job-old",
      submitted_at: "2026-12-24T09:00:00Z",
      prompt: "上次提示词（快照）",
      mode: "fl2va",
      checkpoint: "C:/m/old.safetensors",
      width: 1024,
      height: 576,
      steps: 4,
      payload: { mode: "fl2va", prompt: "上次提示词（快照）", first_frame: "D:/u/old-a.png", steps: 4, seed: -1 },
      inputs: [
        { node_id: "m-a", name: "old-a.png", url: "/api/uploads/old-a.png", path: "D:/u/old-a.png", role: "首帧" },
      ],
    };
    metaProject.edges = [];
    return metaProject;
  }

  async function renderSnapshotPanel(metaProject) {
    api.mockImplementation(async (url) => (url === "/api/canvas/projects" ? { projects: [metaProject] } : {}));
    localStorage.setItem("tela.canvas.lastVisit", metaProject.id);
    const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => expect(view.container.querySelector(".canvas-node-video")).toBeTruthy());
    fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
    const retryBtn = [...view.container.querySelectorAll(".canvas-gen-meta button")]
      .find((btn) => btn.textContent === "按上次重试");
    return { ...view, retryBtn };
  }

  it("重试严格按上次快照提交，不受当前连线变化影响", async () => {
    postJson.mockImplementation(async (url, body) => {
      if (url === "/api/jobs") return { id: "job-retry-new", status: "queued" };
      return body || {};
    });
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container, retryBtn } = await renderSnapshotPanel(makeSnapshotProject());
      expect(container.querySelector(".canvas-gen-meta").textContent).toContain("上次提交");
      expect(container.querySelector(".canvas-gen-meta-stale")).toBeTruthy();
      fireEvent.click(retryBtn);
      await waitFor(() => {
        expect(postJson).toHaveBeenCalledWith("/api/jobs", expect.objectContaining({
          prompt: "上次提示词（快照）",
          first_frame: "D:/u/old-a.png",
        }));
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("重试时快照参考素材丢失则拒绝提交并明确提示，不降级生成", async () => {
    postJson.mockImplementation(async (_url, body) => body || {});
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, status: 404 })));
    try {
      const { retryBtn } = await renderSnapshotPanel(makeSnapshotProject());
      expect(retryBtn.disabled).toBe(false);
      fireEvent.click(retryBtn);
      await waitFor(() => {
        expect(toast).toHaveBeenCalledWith(expect.stringContaining("参考素材已丢失或不可用"), "error", 7000);
      });
      expect(postJson.mock.calls.filter(([url]) => url === "/api/jobs")).toHaveLength(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("生成面板 AI 扩写：发送画布上下文，剥离改写过的 @ 引用再应用建议", async () => {
    const fetchMock = vi.fn(async (_url, options = {}) => {
      const body = JSON.parse(options.body || "{}");
      expect(options.method).toBe("POST");
      expect(body.context.canvas_prompt).toBe(true);
      expect(body.context.canvas_mentions).toEqual(["@图1"]);
      expect(body.instruction).toContain("@图1");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          prompt: "@图1 女孩撑伞缓缓回头，@图2 霓虹映在积水里，雨夜写实摄影。",
          skills: ["task.canvas"],
          skill_version: "skills-test",
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await renderCanvasDetail();
      const panel = openImageGeneration(container);
      const prompt = panel.querySelector(".canvas-gen-prompt");
      fireEvent.change(prompt, { target: { value: "@图1 女孩撑伞回头" } });
      await waitFor(() => expect(prompt.value).toBe("@图1 女孩撑伞回头"));
      const aiButton = panel.querySelector(".canvas-gen-ai-button");
      expect(aiButton).toBeTruthy();
      fireEvent.click(aiButton);
      fireEvent.click([...panel.querySelectorAll(".canvas-gen-ai-menu-pop button")]
        .find((button) => button.textContent.includes("结合素材扩写")));
      await waitFor(() => expect(container.querySelector(".canvas-gen-ai-suggestion")).toBeTruthy());
      const suggestion = container.querySelector(".canvas-gen-ai-suggestion pre").textContent;
      expect(suggestion).toContain("@图1");
      expect(suggestion).not.toContain("@图2");
      const applyBtn = [...container.querySelectorAll(".canvas-gen-ai-actions button")]
        .find((button) => button.textContent === "应用建议");
      fireEvent.click(applyBtn);
      await waitFor(() => expect(prompt.value).toBe(suggestion));
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("AI 结果生成后若提示词已变化，会提示旧版本并改为明确的覆盖操作", async () => {
    const fetchMock = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ prompt: "雨夜咖啡馆，霓虹倒映在积水中，镜头缓慢推进。" }),
    }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const { container } = await renderCanvasDetail();
      const panel = openImageGeneration(container);
      fireEvent.click(panel.querySelector(".canvas-gen-ai-button"));
      fireEvent.click([...panel.querySelectorAll(".canvas-gen-ai-menu-pop button")]
        .find((button) => button.textContent.includes("优化当前提示词")));
      await waitFor(() => expect(container.querySelector(".canvas-gen-ai-suggestion")).toBeTruthy());
      fireEvent.change(panel.querySelector(".canvas-gen-prompt"), {
        target: { value: "新的镜头描述，不要覆盖它。" },
      });
      await waitFor(() => expect(container.querySelector(".canvas-gen-ai-stale")).toBeTruthy());
      expect(container.querySelector(".canvas-gen-ai-actions .accent-button").textContent)
        .toBe("覆盖当前内容");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("提示词为空但连接上游文本时，可根据素材生成并写入提示词", async () => {
    const textNode = createCanvasNode("text", 40, 60, {
      id: "canvas-ai-text-node",
      text: "雨夜霓虹下，女孩撑伞缓缓回头",
    });
    const imageNode = createCanvasNode("image", 220, 60, {
      id: "canvas-ai-image-node",
      prompt: "",
    });
    const project = {
      ...createCanvasProject("上游文本画布"),
      id: "canvas-ai-text",
      nodes: [textNode, imageNode],
      edges: [{ id: "canvas-ai-edge", from: textNode.id, to: imageNode.id }],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [project] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const fetchMock = vi.fn(async (_url, options = {}) => {
      const body = JSON.parse(options.body || "{}");
      expect(body.mode).toBe("generate");
      expect(body.instruction).toContain("雨夜霓虹下，女孩撑伞缓缓回头");
      expect(body.context.upstream_text).toContain("雨夜霓虹下，女孩撑伞缓缓回头");
      expect(body.context.target_type).toBe("image");
      return {
        ok: true,
        status: 200,
        json: async () => ({
          prompt: "雨夜霓虹下，女孩撑伞缓缓回头，镜头近景，雨滴落入积水。",
        }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
      await waitFor(() => expect(view.container.querySelector(".canvas-node-image")).toBeTruthy());
      const panel = openImageGeneration(view.container);
      fireEvent.change(panel.querySelector(".canvas-gen-prompt"), {
        target: { value: "", selectionStart: 0 },
      });
      await waitFor(() => expect(panel.querySelector(".canvas-gen-prompt").value).toBe(""));
      const aiButton = panel.querySelector(".canvas-gen-ai-button");
      expect(aiButton.disabled).toBe(false);
      fireEvent.click(aiButton);
      fireEvent.click([...panel.querySelectorAll(".canvas-gen-ai-menu-pop button")]
        .find((button) => button.textContent.includes("根据上游文本生成")));
      await waitFor(() => expect(view.container.querySelector(".canvas-gen-ai-suggestion")).toBeTruthy());
      expect(view.container.querySelector(".canvas-gen-ai-head").textContent).toContain("根据素材生成");
      fireEvent.click(view.container.querySelector(".canvas-gen-ai-actions .accent-button"));
      await waitFor(() => {
        expect(panel.querySelector(".canvas-gen-prompt").value)
          .toContain("雨夜霓虹下，女孩撑伞缓缓回头");
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("视频卡片 AI 优化会携带首尾帧角色、视频模式和时长", async () => {
    const firstImage = createCanvasNode("image", 40, 40, {
      id: "canvas-ai-first",
      title: "角色首帧",
      asset: {
        kind: "upload",
        media: "image",
        name: "first.png",
        path: "C:/uploads/first.png",
        url: "/api/uploads/first.png",
      },
    });
    const lastImage = createCanvasNode("image", 40, 180, {
      id: "canvas-ai-last",
      title: "动作尾帧",
      asset: {
        kind: "upload",
        media: "image",
        name: "last.png",
        path: "C:/uploads/last.png",
        url: "/api/uploads/last.png",
      },
    });
    const videoNode = createCanvasNode("video", 280, 90, {
      id: "canvas-ai-video",
      prompt: "女孩缓缓转身，雨水从伞沿落下。",
    });
    videoNode.options = { ...videoNode.options, aspect: "9:16", seconds: 6, gen_mode: "" };
    const project = {
      ...createCanvasProject("视频上下文画布"),
      id: "canvas-ai-video-project",
      nodes: [firstImage, lastImage, videoNode],
      edges: [
        { id: "canvas-ai-first-edge", from: firstImage.id, to: videoNode.id },
        { id: "canvas-ai-last-edge", from: lastImage.id, to: videoNode.id },
      ],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [project] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const fetchMock = vi.fn(async () => {
      return {
        ok: true,
        status: 200,
        json: async () => ({ prompt: "镜头缓慢推近，女孩缓缓转身，雨声清晰。" }),
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
      await waitFor(() => expect(view.container.querySelector(".canvas-node-video")).toBeTruthy());
      fireEvent.click(view.container.querySelector(".canvas-node-video .canvas-node-btn"));
      const panel = view.container.querySelector(".canvas-gen-panel");
      fireEvent.click(panel.querySelector(".canvas-gen-ai-button"));
      fireEvent.click([...panel.querySelectorAll(".canvas-gen-ai-menu-pop button")]
        .find((button) => button.textContent.includes("补镜头运动与环境声")));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const body = JSON.parse(fetchMock.mock.calls[0][1]?.body || "{}");
      expect(body.mode).toBe("optimize");
      expect(body.prompt).toContain("女孩缓缓转身");
      expect(body.instruction).toContain("镜头运动");
      expect(body.context.target_type).toBe("video");
      expect(body.context.video_mode).toBe("fl2va");
      expect(body.context.seconds).toBe(6);
      expect(body.context.image_roles).toEqual([
        { role: "首帧", name: "角色首帧" },
        { role: "尾帧", name: "动作尾帧" },
      ]);
      await waitFor(() => expect(view.container.querySelector(".canvas-gen-ai-suggestion")).toBeTruthy());
      expect(view.container.querySelector(".canvas-gen-ai-head").textContent).toContain("补全镜头运动");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
describe("canvas drag performance (A2)", () => {
  it("节点拖动期间直接改 DOM transform，pointerup 才一次性提交坐标", async () => {
    const { container } = await renderCanvasDetail();
    const node = container.querySelector(".canvas-node-text");
    const initialLeft = parseFloat(node.style.left);
    fireEvent.pointerDown(node, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(window, { clientX: 130, clientY: 110 });
    expect(node.style.transform).toContain("translate(30px, 10px)");
    expect(parseFloat(node.style.left)).toBe(initialLeft);
    fireEvent.pointerMove(window, { clientX: 160, clientY: 120 });
    expect(node.style.transform).toContain("translate(60px, 20px)");
    expect(postJson).not.toHaveBeenCalled();
    fireEvent.pointerUp(window, { clientX: 160, clientY: 120 });
    expect(node.style.transform).toBe("");
    expect(parseFloat(node.style.left)).toBe(initialLeft + 60);
    expect(parseFloat(node.style.top)).toBe(Number(PROJECT_A.nodes[0].y) + 20);
  });

describe("canvas live job progress", () => {
  it("画布卡片百分比跟随实时进度帧刷新，不再停留在旧的快照值", async () => {
    const jobId = "job-canvas-live-progress";
    const project = {
      ...PROJECT_A,
      id: "canvas-live-progress",
      nodes: [
        createCanvasNode("image", 100, 120, {
          id: "live-img",
          prompt: "雨夜街道",
          job_id: jobId,
          job_status: "running",
        }),
      ],
      edges: [],
    };
    api.mockImplementation(async (url) => {
      if (url === "/api/canvas/projects") return { projects: [project] };
      return {};
    });
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-image .canvas-node-status strong")).toBeTruthy();
    });
    expect(view.container.querySelector(".canvas-node-status strong").textContent).toContain("生成中");

    act(() => {
      jobStore.patchProgress({ id: jobId, status: "running", progress: 47.6 });
    });
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-status strong").textContent).toContain("48%");
    });

    act(() => {
      jobStore.patchProgress({ id: jobId, status: "running", progress: 99 });
    });
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-status strong").textContent).toContain("99%");
    });
  });
});



describe("canvas drag-to-empty connect", () => {
  it("从文本卡片拖线到空白处，可就地选择新建图片卡片并自动连线", async () => {
    const originalElementFromPoint = document.elementFromPoint;
    document.elementFromPoint = () => null;
    try {
      const { container } = await renderCanvasDetail();
      const handle = container.querySelector(".canvas-node-text .canvas-handle-out");
      expect(handle).toBeTruthy();
      fireEvent.pointerDown(handle, { button: 0, clientX: 340, clientY: 160 });
      fireEvent.pointerUp(window, { clientX: 720, clientY: 420 });

      const menu = await waitFor(() => {
        const el = container.querySelector(".canvas-connect-menu");
        expect(el).toBeTruthy();
        return el;
      });
      fireEvent.click(menu.querySelector("button"));
      await waitFor(() => {
        expect(container.querySelectorAll(".canvas-node-image").length).toBe(2);
        expect(container.querySelectorAll(".canvas-edge-line").length).toBe(1);
      });
      expect(container.querySelector(".canvas-connect-menu")).toBeNull();
      // 新卡片直接进入生成面板，不用再点底部「＋ 图片」再连线
      expect(container.querySelector(".canvas-gen-panel")).toBeTruthy();
    } finally {
      if (originalElementFromPoint) document.elementFromPoint = originalElementFromPoint;
      else delete document.elementFromPoint;
    }
  });
});
});

describe("canvas auto-upscale after generation", () => {
  it("视频节点开启生成后自动超分，成片完成时自动派生超分卡片并连线一次", async () => {
    const jobId = "auto-up-vid";
    const project = {
      ...createCanvasProject("自动超分画布"),
      id: "canvas-auto-upscale",
      updated_at: "2026-12-31T10:00:00+08:00",
      nodes: [
        createCanvasNode("video", 100, 120, {
          id: "auto-up-node",
          prompt: "雨夜街道",
          job_id: jobId,
          job_status: "queued",
          options: { auto_upscale: true },
        }),
      ],
      edges: [],
    };
    const completed = {
      id: jobId,
      status: "completed",
      title: "雨夜街道.mp4",
      output_url: "/api/jobs/auto-up-vid/output",
      output_extension: ".mp4",
    };
    api.mockImplementation(async (url) => (
      url === "/api/canvas/projects" ? { projects: [project] } : {}
    ));
    postJson.mockImplementation(async (url) => {
      if (url === "/api/jobs/auto-up-vid/adopt") {
        return {
          path: "C:/uploads/adopted.mp4",
          url: "/api/uploads/adopted.mp4",
          name: "adopted.mp4",
        };
      }
      return { id: "auto-upscale-job", status: "queued" };
    });
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const view = render(<CanvasPage models={MODELS} jobs={[]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-video")).toBeTruthy();
    });
    view.rerender(<CanvasPage models={MODELS} jobs={[completed]} active onReuseJob={() => {}} />);
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith(
        "/api/jobs",
        expect.objectContaining({ kind: "upscale", origin: "canvas", upscaler: "relayvsr" }),
      );
    });
    await waitFor(() => {
      expect(view.container.querySelectorAll(".canvas-node-video").length).toBe(2);
      expect(view.container.querySelectorAll(".canvas-edge-line").length).toBe(1);
    });
    expect(postJson.mock.calls.filter(([url]) => url === "/api/jobs").length).toBe(1);
  });
});

describe("canvas preview refine flow", () => {
  const previewProject = (options = {}) => ({
    ...createCanvasProject("预览精修画布"),
    id: "canvas-preview-refine",
    updated_at: "2026-12-31T10:00:00+08:00",
    nodes: [
      createCanvasNode("video", 100, 120, {
        id: "preview-node",
        prompt: "雨夜街道",
        job_id: "preview-job",
        job_status: "completed",
        asset: {
          kind: "job",
          media: "video",
          path: "",
          url: "/api/jobs/preview-job/output",
          name: "preview.mp4",
          source_job_id: "preview-job",
        },
        options,
      }),
    ],
    edges: [],
  });
  const previewJob = {
    id: "preview-job",
    status: "completed",
    title: "雨夜街道.mp4",
    output_url: "/api/jobs/preview-job/output",
    output_extension: ".mp4",
    preview_state: "pending",
    preview_refine_available: true,
    refined_job_id: "",
  };

  it("一采预览待精修时卡片出现精修/丢弃入口，精修提交二采并切换任务，且不会对预览触发自动超分", async () => {
    const project = previewProject({ preview_refine: true, auto_upscale: true });
    api.mockImplementation(async (url) => (
      url === "/api/canvas/projects" ? { projects: [project] } : {}
    ));
    postJson.mockImplementation(async (url) => (
      url === "/api/jobs/preview-job/refine"
        ? { id: "refined-job", status: "queued" }
        : { id: "unexpected-job", status: "queued" }
    ));
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const view = render(
      <CanvasPage models={MODELS} jobs={[previewJob]} active onReuseJob={() => {}} />,
    );
    const bar = await waitFor(() => {
      const el = view.container.querySelector(".canvas-node-preview-status");
      expect(el).toBeTruthy();
      return el;
    });
    expect(bar.textContent).toContain("精修此条");
    expect(bar.textContent).toContain("丢弃预览");
    // 自动超分不应把 GPU 花在低步数预览上。
    expect(postJson.mock.calls.filter(([url]) => url === "/api/jobs")).toHaveLength(0);

    const refineButton = [...bar.querySelectorAll("button")].find((btn) => btn.textContent.includes("精修此条"));
    fireEvent.click(refineButton);
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith("/api/jobs/preview-job/refine", { action: "refine" });
    });
    await waitFor(() => {
      expect(view.container.querySelector(".canvas-node-preview-status")).toBeNull();
    });
    expect(postJson.mock.calls.filter(([url]) => url === "/api/jobs")).toHaveLength(0);
  });

  it("预览在其它入口被精修后，卡片自动跟随二采任务并切到精修成片", async () => {
    const project = previewProject({ preview_refine: true });
    api.mockImplementation(async (url) => (
      url === "/api/canvas/projects" ? { projects: [project] } : {}
    ));
    localStorage.setItem("tela.canvas.lastVisit", project.id);
    const refinedJob = {
      id: "refined-job",
      status: "completed",
      title: "雨夜街道·精修.mp4",
      output_url: "/api/jobs/refined-job/output",
      output_extension: ".mp4",
      preview_state: "",
    };
    const jobs = [
      { ...previewJob, preview_state: "refined", refined_job_id: "refined-job" },
      refinedJob,
    ];
    const view = render(
      <CanvasPage models={MODELS} jobs={jobs} active onReuseJob={() => {}} />,
    );
    await waitFor(() => {
      const video = view.container.querySelector(".canvas-node-video video");
      expect(video?.getAttribute("src")).toBe("/api/jobs/refined-job/output");
    });
    expect(view.container.querySelector(".canvas-node-preview-status")).toBeNull();
  });
});
