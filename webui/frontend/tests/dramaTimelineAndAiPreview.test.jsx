import React from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DramaTimeline, ShotCard, ScriptPanel } from "../src/drama/dramaParts.jsx";
import { reorderShot } from "../src/drama/dramaShotUtils.js";

afterEach(() => cleanup());

const characters = [{ id: "character-1", name: "林夏" }];
const scenes = [{ id: "scene-1", name: "咖啡馆" }];

describe("短剧本集时间线视图", () => {
  it("无分镜时给出引导提示", () => {
    const view = render(<DramaTimeline project={{ shots: [] }} characters={characters} scenes={scenes} />);
    expect(view.getByText("本集时间线")).toBeTruthy();
    expect(view.getByText(/还没有分镜/)).toBeTruthy();
  });

  it("按镜号展示时长、状态、角色场景与衔接", () => {
    const project = {
      shots: [
        { id: "shot-1", prompt: "林夏推门进入咖啡馆。", seconds: 5, status: "completed", output_url: "out1.mp4", character_ids: ["character-1"], scene_id: "scene-1", chain: false },
        { id: "shot-2", prompt: "林夏在吧台坐下。", seconds: 4, status: "draft", character_ids: ["character-1"], scene_id: "scene-1", chain: true },
      ],
      render_job_ids: { "shot-1": "job-1" },
      render_queue: ["shot-2"],
    };
    const view = render(<DramaTimeline project={project} characters={characters} scenes={scenes} jobMap={project.render_job_ids} renderQueue={project.render_queue} />);
    const rows = view.container.querySelectorAll(".drama-timeline-row");
    expect(rows.length).toBe(2);
    expect(view.getByText(/总时长 9\.0 秒/)).toBeTruthy();
    expect(view.getByText("已成片")).toBeTruthy();
    expect(view.getByText("草稿")).toBeTruthy();
    expect(view.getByText("独立")).toBeTruthy();
    expect(view.getByText("衔接上一镜")).toBeTruthy();
    expect(view.getAllByText("林夏").length).toBeGreaterThan(0);
    expect(view.getAllByText("咖啡馆").length).toBeGreaterThan(0);
    expect(view.getByText("已入队")).toBeTruthy();
    expect(view.getByText("job-1")).toBeTruthy();
  });

  it("预计重跑会展示提示标记", () => {
    const project = {
      shots: [
        { id: "shot-1", prompt: "镜头一", seconds: 5, status: "draft", output_url: "out1.mp4", output_fingerprint: "fp1", character_ids: [], scene_id: "", chain: false },
      ],
    };
    const view = render(
      <DramaTimeline project={project} characters={characters} scenes={scenes} rerunImpact={{ total: 1, reusableCount: 0, pendingCount: 1, first: 1, last: 1 }} />
    );
    expect(view.getByText(/预计重新生成 1 镜/)).toBeTruthy();
    expect(view.getByText("待重跑")).toBeTruthy();
  });
});

describe("AI 拆解预览逐镜编辑", () => {
  const baseProps = {
    script: "林夏走进咖啡馆。",
    onChangeScript: () => {},
    onSplit: () => {},
    onAiSplit: () => {},
    aiSplitting: false,
    splitCount: 4,
    onChangeSplitCount: () => {},
    onRenderAll: () => {},
    busy: false,
    onPreviewKeyframes: () => {},
    keyframing: false,
    stateCarry: "",
    onChangeStateCarry: () => {},
    characters,
    scenes,
    onApplyAiSplit: () => {},
    onCancelAiSplit: () => {},
  };

  it("编辑提示词与时长会回调 onUpdateAiPreviewShot", () => {
    const onUpdate = vi.fn();
    const view = render(
      <ScriptPanel
        {...baseProps}
        aiPreview={{
          shots: [{ id: "shot-ai-1", prompt: "林夏推门进入咖啡馆。", seconds: 5, character_ids: ["character-1"], scene_id: "scene-1" }],
          originalShots: [{ id: "shot-ai-1", prompt: "林夏推门进入咖啡馆。", seconds: 5 }],
        }}
        onUpdateAiPreviewShot={onUpdate}
      />
    );
    const textarea = view.container.querySelector(".drama-ai-shot-prompt");
    expect(textarea.value).toBe("林夏推门进入咖啡馆。");
    fireEvent.change(textarea, { target: { value: "林夏缓缓推门进入咖啡馆。" } });
    expect(onUpdate).toHaveBeenCalledWith("split", 0, { prompt: "林夏缓缓推门进入咖啡馆。" });

    const seconds = view.container.querySelector(".drama-ai-shot-seconds input");
    fireEvent.change(seconds, { target: { value: "8" } });
    expect(onUpdate).toHaveBeenCalledWith("split", 0, { seconds: 8 });
  });

  it("修改后的镜头会显示已修改与原始值差异", () => {
    const view = render(
      <ScriptPanel
        {...baseProps}
        aiPreview={{
          shots: [{ id: "shot-ai-1", prompt: "林夏缓缓推门进入咖啡馆。", seconds: 8, character_ids: ["character-1"], scene_id: "scene-1" }],
          originalShots: [{ id: "shot-ai-1", prompt: "林夏推门进入咖啡馆。", seconds: 5 }],
        }}
      />
    );
    expect(view.getByText("已修改")).toBeTruthy();
    expect(view.getByText(/原始提示：林夏推门进入咖啡馆。/)).toBeTruthy();
    expect(view.getByText(/原始时长：5\.0 秒/)).toBeTruthy();
  });

  it("缺失资产展示待创建列表并触发创建", () => {
    const onCreate = vi.fn();
    const view = render(
      <ScriptPanel
        {...baseProps}
        aiPreview={{
          shots: [{ id: "shot-ai-1", prompt: "林夏与苏屿对峙。", seconds: 5, character_ids: ["character-1"], scene_id: "scene-1" }],
          missingAssets: { characters: ["苏屿"], scenes: ["雨夜街道"] },
        }}
        onCreateMissingAssets={onCreate}
      />
    );
    expect(view.getByText("待创建资产")).toBeTruthy();
    expect(view.getByText("角色 · 苏屿")).toBeTruthy();
    expect(view.getByText("场景 · 雨夜街道")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "创建并绑定缺失资产" }));
    expect(onCreate).toHaveBeenCalledWith("split");
  });
});

describe("时间线交互", () => {
  const project = {
    shots: [
      { id: "s1", prompt: "镜头一", seconds: 5, status: "completed", output_url: "out1.mp4", keyframe_url: "kf1.png", character_ids: [], scene_id: "", chain: false },
      { id: "s2", prompt: "镜头二", seconds: 4, status: "draft", character_ids: [], scene_id: "", chain: true },
    ],
  };

  it("时长可编辑并回调 onUpdateShot", () => {
    const onUpdate = vi.fn();
    const view = render(<DramaTimeline project={project} characters={[]} scenes={[]} onUpdateShot={onUpdate} />);
    const inputs = view.container.querySelectorAll(".drama-timeline-seconds input");
    expect(inputs.length).toBe(2);
    fireEvent.change(inputs[0], { target: { value: "8" } });
    expect(onUpdate).toHaveBeenCalledWith("s1", { seconds: 8 });
  });

  it("展示关键帧与成片缩略图", () => {
    const view = render(<DramaTimeline project={project} characters={[]} scenes={[]} />);
    expect(view.container.querySelector(".drama-timeline-thumb img")).toBeTruthy();
    expect(view.getByText("成片")).toBeTruthy();
  });

  it("点击提示词与缩略图跳转分镜台", () => {
    const onJump = vi.fn();
    const view = render(<DramaTimeline project={project} characters={[]} scenes={[]} onJumpToShot={onJump} />);
    fireEvent.click(view.getByText("镜头一"));
    expect(onJump).toHaveBeenCalledWith(0);
    fireEvent.click(view.container.querySelector(".drama-timeline-thumb"));
    expect(onJump).toHaveBeenCalledWith(0);
  });

  it("未提供 onUpdateShot 时时长输入禁用", () => {
    const view = render(<DramaTimeline project={project} characters={[]} scenes={[]} />);
    const input = view.container.querySelector(".drama-timeline-seconds input");
    expect(input.disabled).toBe(true);
  });
});

describe("分镜审片", () => {
  const SHOT = {
    id: "shot-1",
    prompt: "镜头一",
    seconds: 5,
    status: "completed",
    output_url: "out1.mp4",
    character_ids: [],
    scene_id: "",
    chain: false,
  };

  it("成片镜头可标记通过或需修改", () => {
    const onChange = vi.fn();
    const view = render(
      <ShotCard
        index={0}
        total={1}
        shot={SHOT}
        characters={[]}
        scenes={[]}
        onChange={onChange}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-shot-toggle"));
    const buttons = view.container.querySelectorAll(".drama-shot-review .mini-button");
    expect(buttons.length).toBe(2);
    fireEvent.click(buttons[0]);
    expect(onChange).toHaveBeenCalledWith({ review: "approved" });
    fireEvent.click(buttons[1]);
    expect(onChange).toHaveBeenCalledWith({ review: "needs_fix", qc_code: "other" });
  });

  it("时间线显示审片状态标记", () => {
    const project = {
      shots: [
        { ...SHOT, id: "s1", review: "approved" },
        { ...SHOT, id: "s2", prompt: "镜头二", review: "needs_fix" },
      ],
    };
    const view = render(<DramaTimeline project={project} characters={[]} scenes={[]} />);
    expect(view.getByText("已通过")).toBeTruthy();
    expect(view.getByText("需修改")).toBeTruthy();
  });
});

describe("T3.4 时间线拖拽", () => {
  const timelineShots = [
    { id: "s1", prompt: "镜头一", seconds: 5, status: "draft", character_ids: [], scene_id: "", chain: false },
    { id: "s2", prompt: "镜头二", seconds: 3, status: "draft", character_ids: [], scene_id: "", chain: true },
    { id: "s3", prompt: "镜头三", seconds: 2, status: "draft", character_ids: [], scene_id: "", chain: true },
  ];

  it("reorderShot 纯函数：移动、边界收敛、原地返回原引用", () => {
    expect(reorderShot(timelineShots, 2, 0).map((item) => item.id)).toEqual(["s3", "s1", "s2"]);
    expect(reorderShot(timelineShots, 1, 1)).toBe(timelineShots);
    expect(reorderShot(timelineShots, 0, -5).map((item) => item.id)).toEqual(["s1", "s2", "s3"]);
    expect(reorderShot(timelineShots, 0, 99).map((item) => item.id)).toEqual(["s2", "s3", "s1"]);
    expect(reorderShot([], 0, 1)).toEqual([]);
  });

  it("把手支持 Alt+↑/↓ 键盘调序", () => {
    const onReorderShot = vi.fn();
    const view = render(<DramaTimeline project={{ shots: timelineShots }} onReorderShot={onReorderShot} />);
    const handles = view.getAllByRole("button", { name: /调整镜头顺序/ });
    fireEvent.keyDown(handles[2], { key: "ArrowUp", altKey: true });
    expect(onReorderShot).toHaveBeenLastCalledWith(2, 1);
    fireEvent.keyDown(handles[0], { key: "ArrowDown", altKey: true });
    expect(onReorderShot).toHaveBeenLastCalledWith(0, 1);
    // 非 Alt 按键与越界目标不触发
    fireEvent.keyDown(handles[0], { key: "ArrowUp" });
    fireEvent.keyDown(handles[0], { key: "ArrowUp", altKey: true });
    expect(onReorderShot).toHaveBeenCalledTimes(2);
  });

  it("指针拖拽：跨行移动后回调 from/to，不足 6px 不触发", () => {
    const onReorderShot = vi.fn();
    const view = render(<DramaTimeline project={{ shots: timelineShots }} onReorderShot={onReorderShot} />);
    const rows = view.container.querySelectorAll(".drama-timeline-row");
    rows.forEach((row, index) => {
      row.getBoundingClientRect = () => ({
        top: index * 40, bottom: index * 40 + 40, left: 0, right: 100, width: 100, height: 40,
      });
    });
    const handles = view.getAllByRole("button", { name: /调整镜头顺序/ });
    fireEvent.pointerDown(handles[2], { button: 0, pointerId: 1, clientY: 105 });
    fireEvent.pointerMove(handles[2], { pointerId: 1, clientY: 102 });
    fireEvent.pointerUp(handles[2], { pointerId: 1, clientY: 102 });
    expect(onReorderShot).not.toHaveBeenCalled();

    fireEvent.pointerDown(handles[2], { button: 0, pointerId: 2, clientY: 105 });
    fireEvent.pointerMove(handles[2], { pointerId: 2, clientY: 30 });
    expect(view.container.querySelectorAll(".drama-timeline-row")[0].className).toContain("drop-target");
    fireEvent.pointerUp(handles[2], { pointerId: 2, clientY: 30 });
    expect(onReorderShot).toHaveBeenCalledWith(2, 0);
  });

  it("拖时长仅本地预览，松手提交一次并 clamp", () => {
    const onUpdateShot = vi.fn();
    const view = render(<DramaTimeline project={{ shots: timelineShots }} onUpdateShot={onUpdateShot} />);
    const cell = view.container.querySelector(".drama-timeline-bar-cell");
    cell.getBoundingClientRect = () => ({ width: 100, top: 0, bottom: 40, left: 0, right: 100 });
    const handle = view.container.querySelector(".drama-timeline-duration-handle");
    expect(handle).toBeTruthy();
    // 总时长 10s，cell 100px → 10px/秒；+20px → +2s
    fireEvent.pointerDown(handle, { button: 0, pointerId: 3, clientX: 50 });
    fireEvent.pointerMove(handle, { pointerId: 3, clientX: 70 });
    expect(onUpdateShot).not.toHaveBeenCalled();
    expect(view.container.querySelector(".drama-timeline-bar-fill").style.width).toBe("70%");
    fireEvent.pointerUp(handle, { pointerId: 3, clientX: 70 });
    expect(onUpdateShot).toHaveBeenCalledTimes(1);
    expect(onUpdateShot).toHaveBeenCalledWith("s1", { seconds: 7 });
    // 回到原时长不提交
    fireEvent.pointerDown(handle, { button: 0, pointerId: 4, clientX: 50 });
    fireEvent.pointerUp(handle, { pointerId: 4, clientX: 50 });
    expect(onUpdateShot).toHaveBeenCalledTimes(1);
  });


  it("T3.6 同口径：时间线秒数输入清空/越界不写回，失焦回显", () => {
    const onUpdateShot = vi.fn();
    const view = render(<DramaTimeline project={{ shots: timelineShots }} onUpdateShot={onUpdateShot} />);
    const input = view.getAllByLabelText(/时长/)[0];
    fireEvent.change(input, { target: { value: "" } });
    expect(onUpdateShot).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "7" } });
    expect(onUpdateShot).toHaveBeenLastCalledWith("s1", { seconds: 7 });
    fireEvent.change(input, { target: { value: "0" } });
    expect(onUpdateShot).toHaveBeenCalledTimes(1);
    fireEvent.blur(input);
    expect(input.value).toBe("5");
  });

  it("locked 或无回调时不出现拖拽把手与时长手柄", () => {
    const view = render(<DramaTimeline project={{ shots: timelineShots }} locked />);
    expect(view.container.querySelector(".drama-timeline-handle").disabled).toBe(true);
    expect(view.container.querySelector(".drama-timeline-duration-handle")).toBeNull();
  });
});
