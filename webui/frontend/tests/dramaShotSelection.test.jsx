import React from "react";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useDramaShotSelection } from "../src/drama/useDramaShotSelection.js";

afterEach(() => vi.restoreAllMocks());

const makeProject = () => ({
  id: "project-1",
  shots: [
    { id: "s1", prompt: "a", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: false, status: "draft" },
    { id: "s2", prompt: "b", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: true, status: "draft" },
  ],
});

const setup = () => {
  const project = makeProject();
  const projectRef = { current: project };
  const setCurrentProject = vi.fn();
  const setConfirmDialog = vi.fn();
  const { result } = renderHook(() => useDramaShotSelection({
    project, projectRef, setCurrentProject, setConfirmDialog, projectResetKey: "project-1",
  }));
  return { result, project, projectRef, setCurrentProject };
};

const selectAll = (result) => {
  act(() => { result.current.toggleSelectShot("s1"); });
  act(() => { result.current.toggleSelectShot("s2"); });
};

describe("分镜批量选择与操作", () => {
  it("批量添加角色会更新选中镜头并标记草稿", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.setBatchShotCharacterIds(["c2"]); });
    act(() => { result.current.applyBatchShotCharacters(); });
    expect(setCurrentProject).toHaveBeenCalledTimes(1);
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].character_ids).toEqual(["c1", "c2"]);
    expect(next.shots[1].character_ids).toEqual(["c1", "c2"]);
    expect(next.shots[0].status).toBe("draft");
  });

  it("批量替换角色只保留新选角色", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.setBatchShotCharacterIds(["c2"]); });
    act(() => { result.current.setBatchShotCharacterMode("replace"); });
    act(() => { result.current.applyBatchShotCharacters(); });
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].character_ids).toEqual(["c2"]);
  });

  it("批量应用场景更新选中镜头场景", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.setBatchShotSceneId("sc2"); });
    act(() => { result.current.applyBatchShotScene(); });
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].scene_id).toBe("sc2");
    expect(next.shots[1].scene_id).toBe("sc2");
  });

  it("批量关键帧首帧开关生效", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.setBatchShotKeyframeFirst(true); });
    act(() => { result.current.applyBatchShotKeyframeFirst(); });
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].keyframe_first).toBe(true);
    expect(next.shots[1].keyframe_first).toBe(true);
  });

  it("批量衔接开关生效", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.setBatchShotChain(false); });
    act(() => { result.current.applyBatchShotChain(); });
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].chain).toBe(false);
    expect(next.shots[1].chain).toBe(false);
  });

  it("未选择镜头时批量操作不写回", () => {
    const { result, setCurrentProject } = setup();
    act(() => { result.current.applyBatchShotScene(); });
    expect(setCurrentProject).not.toHaveBeenCalled();
  });

  it("批量审片设置选中镜头审片状态", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    act(() => { result.current.applyBatchShotReview("approved"); });
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.shots[0].review).toBe("approved");
    expect(next.shots[1].review).toBe("approved");
    act(() => { result.current.applyBatchShotReview("needs_fix"); });
    const next2 = setCurrentProject.mock.calls[1][0];
    expect(next2.shots[0].review).toBe("needs_fix");
  });

  it("按审片状态筛选镜头", () => {
    const project = {
      id: "project-1",
      shots: [
        { id: "s1", prompt: "a", seconds: 5, status: "completed", output_url: "o1", review: "approved" },
        { id: "s2", prompt: "b", seconds: 5, status: "completed", output_url: "o2", review: "needs_fix" },
        { id: "s3", prompt: "c", seconds: 5, status: "draft", review: "" },
      ],
    };
    const projectRef = { current: project };
    const { result } = renderHook(() => useDramaShotSelection({
      project, projectRef, setCurrentProject: vi.fn(), setConfirmDialog: vi.fn(), projectResetKey: "project-1",
    }));
    expect(result.current.shotFilterCounts.all).toBe(3);
    expect(result.current.shotFilterCounts.approved).toBe(1);
    expect(result.current.shotFilterCounts.needs_fix).toBe(1);
    expect(result.current.shotFilterCounts.unreviewed).toBe(1);
    act(() => { result.current.setShotFilter("needs_fix"); });
    expect(result.current.shotEntries.map((entry) => entry.shot.id)).toEqual(["s2"]);
    act(() => { result.current.setShotFilter("approved"); });
    expect(result.current.shotEntries.map((entry) => entry.shot.id)).toEqual(["s1"]);
    act(() => { result.current.setShotFilter("unreviewed"); });
    expect(result.current.shotEntries.map((entry) => entry.shot.id)).toEqual(["s3"]);
  });
});
