import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCreatorForm } from "../src/creator/useCreatorForm.js";
import { CREATOR_DRAFT_KEY, CREATOR_DRAFT_DELAY_MS } from "../src/creator/creatorDraft.js";

const MODELS = {
  checkpoints: [],
  text_encoders: [],
  loras: [{ path: "loras/style.safetensors", name: "style" }],
};

function renderCreator(models = MODELS) {
  return renderHook(
    ({ currentModels }) => useCreatorForm({
      settings: null,
      models: currentModels,
      navigate: vi.fn(),
      setDramaImport: vi.fn(),
      onToast: vi.fn(),
    }),
    { initialProps: { currentModels: models } },
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  localStorage.removeItem(CREATOR_DRAFT_KEY);
});

describe("creator draft persistence", () => {
  it("restores v2 form, LoRA, uploads and wizard step", () => {
    localStorage.setItem(CREATOR_DRAFT_KEY, JSON.stringify({
      version: 2,
      creative: { prompt: "雨夜长镜头", checkpoint: "models/video.safetensors", workflow: "text" },
      loras: [["loras/style.safetensors", { checked: true, strength: 0.8, modifier: "slow" }]],
      refs: [{ path: "uploads/a.png", url: "/api/uploads/a.png", name: "a.png", kind: "image" }],
      firstFrame: { path: "uploads/first.png", name: "first.png" },
      lastFrame: { path: "uploads/last.png", name: "last.png" },
      step: 4,
    }));

    const { result } = renderCreator();
    expect(result.current.creative.prompt).toBe("雨夜长镜头");
    expect(result.current.loras.get("loras/style.safetensors")).toEqual({
      checked: true, strength: 0.8, modifier: "slow", sigma: "", blocks: "",
    });
    expect(result.current.refs[0].path).toBe("uploads/a.png");
    expect(result.current.firstFrame.path).toBe("uploads/first.png");
    expect(result.current.lastFrame.path).toBe("uploads/last.png");
    expect(result.current.step).toBe(4);
  });

  it("debounces saves and writes the latest form before a page hide", () => {
    vi.useFakeTimers();
    const { result } = renderCreator();
    act(() => result.current.set({ prompt: "第一版", steps: "8" }));
    act(() => result.current.set({ prompt: "第二版" }));
    act(() => vi.advanceTimersByTime(CREATOR_DRAFT_DELAY_MS - 1));
    expect(localStorage.getItem(CREATOR_DRAFT_KEY)).toBeNull();
    act(() => vi.advanceTimersByTime(1));

    const saved = JSON.parse(localStorage.getItem(CREATOR_DRAFT_KEY));
    expect(saved.version).toBe(2);
    expect(saved.creative.prompt).toBe("第二版");
    expect(saved.creative.steps).toBe("8");
  });

  it("does not overwrite restored mode settings when model defaults arrive later", () => {
    localStorage.setItem(CREATOR_DRAFT_KEY, JSON.stringify({
      version: 2,
      creative: { prompt: "保留自定义参数", steps: "13", workflow: "text" },
    }));
    const { result, rerender } = renderCreator();

    act(() => rerender({
      currentModels: {
        ...MODELS,
        checkpoints: [{ path: "models/current.safetensors", name: "current.safetensors" }],
      },
    }));

    expect(result.current.creative.prompt).toBe("保留自定义参数");
    expect(result.current.creative.steps).toBe("13");
  });

  it("ignores corrupt data and removes the draft after successful submission", () => {
    vi.useFakeTimers();
    localStorage.setItem(CREATOR_DRAFT_KEY, "{bad json");
    const { result } = renderCreator();
    expect(result.current.creative.prompt).toBe("");
    act(() => result.current.set({ prompt: "待提交" }));
    act(() => vi.advanceTimersByTime(CREATOR_DRAFT_DELAY_MS));
    expect(localStorage.getItem(CREATOR_DRAFT_KEY)).not.toBeNull();
    act(() => result.current.clearDraft());
    expect(localStorage.getItem(CREATOR_DRAFT_KEY)).toBeNull();
  });
});
