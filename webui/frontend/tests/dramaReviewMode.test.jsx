import React, { useState } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { postJson } from "../src/shared/api.js";
import { DramaReviewMode } from "../src/drama/DramaReviewMode.jsx";
import { useDramaRenderQueue } from "../src/drama/useDramaRenderQueue.js";

afterEach(cleanup);

const mkShot = (id, extra = {}) => ({
  id, prompt: `p ${id}`, seconds: 5, chain: false, status: "rendered",
  output_url: `/o-${id}.mp4`, character_ids: [], scene_id: "", ...extra,
});

describe("DramaReviewMode（T2.1 审片模式）", () => {
  it("只收有成片的镜头；通过写回 approved 并自动进入下一镜", () => {
    const onUpdateShot = vi.fn();
    const shots = [mkShot("s1"), mkShot("s2"), mkShot("s3", { output_url: "" })];
    render(<DramaReviewMode shots={shots} onClose={vi.fn()} onUpdateShot={onUpdateShot} />);
    expect(screen.getByText("镜头 1/2")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "通过 (A)" }));
    expect(onUpdateShot).toHaveBeenCalledWith("s1", { review: "approved" });
    expect(screen.getByText("镜头 2/2")).toBeTruthy();
  });

  it("需修改写入原因与备注（默认 other），全部处理完显示汇总", () => {
    // 用带状态的宿主模拟真实项目写回：onUpdateShot 会更新 shots，汇总才随之变化。
    const Host = () => {
      const [rows, setRows] = useState([mkShot("s1"), mkShot("s2")]);
      const onUpdateShot = (id, patch) => setRows((previous) => (
        previous.map((item) => (item.id === id ? { ...item, ...patch } : item))
      ));
      return <DramaReviewMode shots={rows} onClose={vi.fn()} onUpdateShot={onUpdateShot} />;
    };
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "需修改 (D)" }));

    fireEvent.click(screen.getByLabelText("需修改原因"));
    fireEvent.click(screen.getByRole("option", { name: "人物身份漂移" }));
    fireEvent.change(screen.getByLabelText("审片备注"), { target: { value: "脸变了" } });

    fireEvent.click(screen.getByRole("button", { name: "需修改 (D)" }));
    expect(screen.getByText("本轮审片完成")).toBeTruthy();
    expect(screen.getByText("通过 0 · 需修改 2 · 未审 0")).toBeTruthy();
    expect(screen.getByRole("button", { name: "回看需修改镜头" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "退出审片" })).toBeTruthy();
  });

  it("快捷键：A 通过 / K 下一镜 / J 上一镜 / Esc 关闭；输入框内按键不触发审片动作", () => {
    const onUpdateShot = vi.fn();
    const onClose = vi.fn();
    render(<DramaReviewMode shots={[mkShot("s1"), mkShot("s2")]} onClose={onClose} onUpdateShot={onUpdateShot} />);

    fireEvent.keyDown(window, { key: "k" });
    expect(screen.getByText("镜头 2/2")).toBeTruthy();
    fireEvent.keyDown(window, { key: "j" });
    expect(screen.getByText("镜头 1/2")).toBeTruthy();

    const note = screen.getByLabelText("审片备注");
    fireEvent.keyDown(note, { key: "a" });
    expect(onUpdateShot).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "a" });
    expect(onUpdateShot).toHaveBeenCalledWith("s1", { review: "approved" });

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });

  it("重新生成本镜需二次确认，确认后回调当前镜头", () => {
    const onRenderShot = vi.fn();
    render(<DramaReviewMode shots={[mkShot("s1")]} onClose={vi.fn()} onUpdateShot={vi.fn()} onRenderShot={onRenderShot} />);
    fireEvent.click(screen.getByRole("button", { name: "重新生成本镜" }));
    expect(onRenderShot).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认重新生成" }));
    expect(onRenderShot).toHaveBeenCalledWith("s1");
  });
});

describe("停止整集（T2.4）", () => {
  const makeQueueProject = () => ({
    id: "p1",
    title: "系列A·第一集",
    render_status: "running",
    render_queue: ["s2", "s3"],
    render_job_ids: { s1: "job-1", s2: "job-2", s3: "job-3" },
    render_fingerprints: {},
    render_output_url: "",
    render_job_id: "job-2",
    characters: [],
    scenes: [],
    extensions: [],
    shots: [
      { id: "s1", prompt: "p1", seconds: 5, chain: false, status: "rendered", output_url: "/o1.mp4", output_path: "C:/o1.mp4", character_ids: [], scene_id: "" },
      { id: "s2", prompt: "p2", seconds: 5, chain: true, status: "queued", job_id: "job-2", character_ids: [], scene_id: "" },
      { id: "s3", prompt: "p3", seconds: 5, chain: true, status: "queued", job_id: "job-3", character_ids: [], scene_id: "" },
    ],
  });

  const setupHook = (project) => {
    const setConfirmDialog = vi.fn();
    const commit = vi.fn();
    const persist = vi.fn().mockResolvedValue({});
    const refs = {
      assembleResumeRef: { current: "p1:assembling" },
      queueResumeRef: { current: "queued" },
      continueQueueRef: { current: null },
      watchersRef: { current: [] },
    };
    const { result } = renderHook(() => useDramaRenderQueue({
      projectRef: { current: project },
      project,
      settings: { tela_exists: true },
      commitDramaSnapshot: commit,
      persistNow: persist,
      addWatchers: vi.fn(),
      runBusy: (key, task) => task(),
      checkProject: vi.fn().mockResolvedValue({ ok: true }),
      setConfirmDialog,
      assembleResumeRef: refs.assembleResumeRef,
      queueResumeRef: refs.queueResumeRef,
      continueQueueRef: refs.continueQueueRef,
      watchersRef: refs.watchersRef,
    }));
    return { result, setConfirmDialog, commit, persist, refs };
  };

  beforeEach(() => {
    postJson.mockImplementation((path) => {
      if (String(path).endsWith("/cancel")) return Promise.resolve({ ok: true });
      return Promise.resolve({});
    });
  });

  it("确认后取消队列全部任务、清空队列与续跑标记（刷新不会重提）", async () => {
    const project = makeQueueProject();
    const { result, setConfirmDialog, commit, persist, refs } = setupHook(project);

    act(() => { result.current.requestStopDramaQueue(); });
    expect(setConfirmDialog).toHaveBeenCalledTimes(1);
    const dialog = setConfirmDialog.mock.calls[0][0];
    expect(dialog.title).toBe("停止整集生成");
    expect(dialog.message).toBe("已完成的 1 镜会保留，将取消剩余 2 个排队/运行中的任务。");

    await act(async () => { await dialog.onConfirm(); });
    const cancelPaths = postJson.mock.calls
      .filter(([path]) => String(path).endsWith("/cancel"))
      .map(([path]) => path)
      .sort();
    expect(cancelPaths).toEqual(["/api/jobs/job-2/cancel", "/api/jobs/job-3/cancel"]);

    const stopped = commit.mock.calls[0][0];
    expect(stopped.render_queue).toEqual([]);
    expect(stopped.render_status).toBe("");
    expect(stopped.render_job_ids).toEqual({});
    expect(stopped.shots.find((item) => item.id === "s1").status).toBe("rendered");
    expect(stopped.shots.find((item) => item.id === "s2").status).toBe("canceled");
    expect(refs.queueResumeRef.current).toBe("");
    expect(refs.assembleResumeRef.current).toBe("");
    expect(persist).toHaveBeenCalled();
  });

  it("队列已空且不在生成中时，停止入口不弹确认", () => {
    const project = makeQueueProject();
    project.render_status = "";
    project.render_queue = [];
    const { result, setConfirmDialog } = setupHook(project);
    act(() => { result.current.requestStopDramaQueue(); });
    expect(setConfirmDialog).not.toHaveBeenCalled();
  });
});
