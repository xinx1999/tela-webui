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
  return { result, project, projectRef, setCurrentProject, setConfirmDialog };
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

  it("切换筛选清空已选镜头，批量操作不会波及筛选外的镜头", () => {
    const { result, setCurrentProject } = setup();
    selectAll(result);
    expect(result.current.selectedShotIds).toEqual(["s1", "s2"]);
    act(() => { result.current.setShotFilter("needs_fix"); });
    expect(result.current.selectedShotIds).toEqual([]);
    act(() => { result.current.applyBatchShotReview("approved"); });
    expect(setCurrentProject).not.toHaveBeenCalled();
  });

  it("批量删除确认文案列出将删除的镜号", () => {
    const { result, setConfirmDialog } = setup();
    act(() => { result.current.toggleSelectShot("s1"); });
    act(() => { result.current.toggleSelectShot("s2"); });
    act(() => { result.current.requestBatchDeleteShots(); });
    expect(setConfirmDialog).toHaveBeenCalledTimes(1);
    const dialog = setConfirmDialog.mock.calls[0][0];
    expect(dialog.message).toBe("确定要删除选中的 2 个镜头吗？");
    expect(dialog.detail).toBe("将删除第 1、2 镜；删除后无法恢复，剩余镜头会重新排列并刷新承接关系。");
  });

  it("批量删除超过 10 镜时只列出前 10 个镜号并说明总数", () => {
    const shots = Array.from({ length: 12 }, (_, index) => ({
      id: `s${index + 1}`, prompt: "p", seconds: 5, status: "draft", chain: true,
    }));
    const project = { id: "project-12", shots };
    const projectRef = { current: project };
    const setConfirmDialog = vi.fn();
    const { result } = renderHook(() => useDramaShotSelection({
      project, projectRef, setCurrentProject: vi.fn(), setConfirmDialog, projectResetKey: "project-12",
    }));
    act(() => { shots.forEach((shot) => result.current.toggleSelectShot(shot.id)); });
    act(() => { result.current.requestBatchDeleteShots(); });
    const dialog = setConfirmDialog.mock.calls[0][0];
    expect(dialog.message).toBe("确定要删除选中的 12 个镜头吗？");
    expect(dialog.detail).toBe("将删除选中的 12 个镜头（第 1、2、3、4、5、6、7、8、9、10 镜等）；删除后无法恢复，剩余镜头会重新排列并刷新承接关系。");
  });
});
