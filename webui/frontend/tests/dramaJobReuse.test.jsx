import React from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useCreatorForm } from "../src/creator/useCreatorForm.js";
import { OutputPanel } from "../src/creator/OutputPanel.jsx";

const MODELS = { checkpoints: [], loras: [], text_encoders: [] };

function dramaJob() {
  return {
    id: "job-drama-shot",
    origin: "drama",
    title: "白夜微醒·第01集 · 第 1/6 镜",
    status: "completed",
    params: {
      origin: "drama",
      drama_project_id: "drama-project-1",
      mode: "t2va",
      precision: "int4",
      width: 736,
      height: 1312,
      prompt: "统一风格：雨夜公馆\n本镜：她推门而入。",
      storyboard: [{ prompt: "统一风格：雨夜公馆\n本镜：她推门而入。", seconds: 5, chain: false }],
      refs: [],
      loras: [],
    },
  };
}

function dramaAssetJob() {
  return {
    id: "job-drama-asset",
    origin: "drama",
    title: "白夜微醒 · 林晚",
    status: "completed",
    params: {
      origin: "drama",
      drama_project_id: "drama-project-1",
      mode: "image",
      precision: "int8",
      width: 1024,
      height: 1024,
      prompt: "电影短剧角色定妆参考图",
      negative_prompt: "模糊",
      checkpoint: "image-model.safetensors",
      steps: 6,
      cfg: 1,
      sampler: "euler",
      refs: [],
      loras: [],
    },
  };
}

function canvasJob() {
  return {
    id: "job-canvas",
    origin: "canvas",
    title: "画布作品",
    status: "completed",
    params: {
      origin: "canvas",
      mode: "t2va",
      precision: "int4",
      width: 1280,
      height: 736,
      frames: 120,
      prompt: "雨夜街道，镜头缓慢推进。",
      checkpoint: "model.safetensors",
      steps: 4,
      cfg: 1,
      sampler: "euler",
      refs: [],
      loras: [],
    },
  };
}

function renderCreator() {
  const navigate = vi.fn();
  const setDramaImport = vi.fn();
  const onToast = vi.fn();
  const hook = renderHook(() => useCreatorForm({
    settings: null,
    models: MODELS,
    navigate,
    setDramaImport,
    onToast,
  }));
  return { ...hook, navigate, setDramaImport, onToast };
}

afterEach(() => cleanup());

describe("短剧任务按类型复用参数", () => {
  it("reuseJob 拒绝短剧分镜任务，不跳转也不改创作台表单", () => {
    const { result, navigate, setDramaImport, onToast } = renderCreator();
    act(() => { result.current.reuseJob(dramaJob()); });
    expect(navigate).not.toHaveBeenCalled();
    expect(setDramaImport).not.toHaveBeenCalled();
    expect(onToast).toHaveBeenCalledWith(expect.stringContaining("短剧创作"), "warning", 4800);
    expect(result.current.creative.workflow).toBe("text");
    expect(result.current.creative.storyboardEnabled).toBe(false);
  });

  it("短剧素材图任务仍可在创作台复用", () => {
    const { result, navigate, setDramaImport, onToast } = renderCreator();
    act(() => { result.current.reuseJob(dramaAssetJob()); });
    expect(navigate).toHaveBeenCalledWith("create");
    expect(setDramaImport).not.toHaveBeenCalled();
    expect(onToast).not.toHaveBeenCalledWith(expect.stringContaining("不支持复用"), "warning", 4800);
    expect(result.current.creative.mode).toBe("image");
    expect(result.current.creative.prompt).toBe("电影短剧角色定妆参考图");
  });

  it("画布任务仍统一在创作台复用参数", () => {
    const { result, navigate, setDramaImport } = renderCreator();
    act(() => { result.current.reuseJob(canvasJob()); });
    expect(navigate).toHaveBeenCalledWith("create");
    expect(setDramaImport).not.toHaveBeenCalled();
    expect(result.current.creative.prompt).toBe("雨夜街道，镜头缓慢推进。");
    expect(result.current.creative.storyboardEnabled).toBe(false);
  });
});

describe("OutputPanel 复用入口", () => {
  const baseProps = {
    selectedJobId: "job-1",
    logs: { text: "", hudLines: [], hudStatus: "" },
    onReuse: vi.fn(),
    onOpenDrama: vi.fn(),
    onCancel: vi.fn(),
  };

  it("短剧分镜隐藏复用并保留回到短剧，素材图与画布任务可复用", () => {
    const onOpenDrama = vi.fn();
    const { rerender } = render(<OutputPanel {...baseProps} onOpenDrama={onOpenDrama} selectedJob={dramaJob()} />);
    expect(screen.queryByRole("button", { name: "复用此任务参数" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "回到短剧" }));
    expect(onOpenDrama).toHaveBeenCalledWith(dramaJob());

    rerender(<OutputPanel {...baseProps} onOpenDrama={onOpenDrama} selectedJob={dramaAssetJob()} />);
    expect(screen.getByRole("button", { name: "复用此任务参数" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "回到短剧" })).toBeTruthy();

    rerender(<OutputPanel {...baseProps} selectedJob={canvasJob()} />);
    expect(screen.getByRole("button", { name: "复用此任务参数" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "回到短剧" })).toBeNull();
  });

  it("短剧分镜隐藏通用重试，避免绕过当前镜头链", () => {
    const { rerender } = render(
      <OutputPanel {...baseProps} selectedJob={dramaJob()} onRetry={vi.fn()} />,
    );
    expect(screen.queryByRole("button", { name: "一键重试" })).toBeNull();

    rerender(
      <OutputPanel {...baseProps} selectedJob={dramaAssetJob()} onRetry={vi.fn()} />,
    );
    expect(screen.getByRole("button", { name: "一键重试" })).toBeTruthy();
  });
});
