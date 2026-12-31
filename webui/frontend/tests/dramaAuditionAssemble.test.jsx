import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, api: vi.fn(), postJson: vi.fn(), toast: vi.fn() };
});

import { postJson, toast } from "../src/shared/api.js";
import { jobStore } from "../src/shared/jobStore.js";
import { dramaShotFingerprintMap, planDramaRender } from "../src/drama/dramaHelpers.js";
import { useDramaWatchers } from "../src/drama/useDramaWatchers.js";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeProject(shots) {
  return {
    id: "drama-1",
    title: "测试短剧·第一集",
    aspect: "9:16",
    megapixels: "1",
    precision: "int8",
    audio: "generate",
    style: "",
    state_carry: "",
    model: {
      checkpoint: "C:/models/minimax.safetensors",
      text_encoder: "",
      sampler: "euler",
      steps: "4",
      cfg: "1",
      preset: "",
      knots: "",
      shift: "",
      quant: "",
      spark: true,
      loras: [],
    },
    characters: [],
    scenes: [],
    shots,
    extensions: [],
    render_queue: [],
    render_job_ids: {},
    render_job_id: "",
    render_status: "",
    render_output_url: "",
    chained_upscale: { enabled: false },
  };
}

function markRendered(project, shotId, jobId) {
  const fingerprints = dramaShotFingerprintMap(project);
  return {
    ...project,
    shots: project.shots.map((shot) => (
      shot.id === shotId
        ? {
            ...shot,
            status: "rendered",
            job_id: jobId,
            output_url: `/api/uploads/asset-${shotId}.mp4`,
            output_path: `C:/uploads/asset-${shotId}.mp4`,
            output_name: `asset-${shotId}.mp4`,
            source_job_id: jobId,
            output_fingerprint: fingerprints.get(shotId),
          }
        : shot
    )),
  };
}

function mockDramaApi() {
  postJson.mockImplementation(async (path, body) => {
    if (path === "/api/drama/projects/drama-1") return body;
    if (path === "/api/jobs/job-2/adopt") {
      return {
        url: "/api/uploads/asset-s2.mp4",
        path: "C:/uploads/asset-s2.mp4",
        name: "asset-s2.mp4",
      };
    }
    if (path === "/api/jobs/job-1/adopt") {
      return {
        url: "/api/uploads/asset-s1.mp4",
        path: "C:/uploads/asset-s1.mp4",
        name: "asset-s1.mp4",
      };
    }
    return {};
  });
}

function renderWatchers(project, jobs = [], overrides = {}) {
  const projectRef = { current: project };
  const continueQueueRef = { current: vi.fn() };
  const props = {
    jobs,
    projectRef,
    setProject: vi.fn(),
    setProjects: vi.fn(),
    setDirty: vi.fn(),
    handlingRef: { current: new Set() },
    revisionRef: { current: 0 },
    continueQueueRef,
    syncSeriesFromProject: vi.fn(),
    ...overrides,
  };
  const view = renderHook((current) => useDramaWatchers(current), { initialProps: props });
  return { ...view, props, projectRef, continueQueueRef };
}

describe("drama per-shot audition auto assemble", () => {
  it("assemble is triggered when the last auditioned shot makes every shot reusable", async () => {
    mockDramaApi();
    const base = makeProject([
      { id: "s1", prompt: "第一镜", seconds: 5, chain: false, status: "rendered", job_id: "job-1" },
      { id: "s2", prompt: "第二镜", seconds: 5, chain: true, status: "queued", job_id: "job-2" },
    ]);
    const project = markRendered(base, "s1", "job-1");
    const { result, rerender, props, continueQueueRef } = renderWatchers(project);

    act(() => {
      result.current.addWatchers([{
        key: "job-2:shot:s2",
        jobId: "job-2",
        projectId: "drama-1",
        type: "shot",
        targetId: "s2",
      }]);
    });
    rerender({ ...props, jobs: [{ id: "job-2", status: "completed", progress: 100 }] });

    await waitFor(() => expect(continueQueueRef.current).toHaveBeenCalledTimes(1));
    const next = continueQueueRef.current.mock.calls[0][0];
    expect(next.shots.map((shot) => shot.status)).toEqual(["rendered", "rendered"]);
    expect(next.shots[1].output_url).toBe("/api/uploads/asset-s2.mp4");
    expect(next.render_queue).toEqual([]);
    expect(next.render_output_url).toBe("");
  });

  it("does not assemble while another shot is still missing", async () => {
    mockDramaApi();
    const project = makeProject([
      { id: "s1", prompt: "第一镜", seconds: 5, chain: false, status: "draft" },
      { id: "s2", prompt: "第二镜", seconds: 5, chain: false, status: "queued", job_id: "job-2" },
    ]);
    const { result, rerender, props, continueQueueRef } = renderWatchers(project);

    act(() => {
      result.current.addWatchers([{
        key: "job-2:shot:s2",
        jobId: "job-2",
        projectId: "drama-1",
        type: "shot",
        targetId: "s2",
      }]);
    });
    rerender({ ...props, jobs: [{ id: "job-2", status: "completed", progress: 100 }] });

    await waitFor(() => expect(result.current.watchers).toHaveLength(0));
    expect(continueQueueRef.current).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith("镜头 2 已生成。", "success", 5200);
  });
  it("T3.5 整集队列中的镜头完成不逐镜弹 toast", async () => {
    mockDramaApi();
    const project = makeProject([
      { id: "s1", prompt: "第一镜", seconds: 5, chain: false, status: "rendered", job_id: "job-1" },
      { id: "s2", prompt: "第二镜", seconds: 5, chain: true, status: "queued", job_id: "job-2" },
    ]);
    const queued = {
      ...markRendered(project, "s1", "job-1"),
      render_queue: ["s2"],
      render_status: "running",
    };
    const { result, rerender, props } = renderWatchers(queued);

    act(() => {
      result.current.addWatchers([{
        key: "job-2:shot:s2",
        jobId: "job-2",
        projectId: "drama-1",
        type: "shot",
        targetId: "s2",
      }]);
    });
    rerender({ ...props, jobs: [{ id: "job-2", status: "completed", progress: 100 }] });

    await waitFor(() => expect(result.current.watchers).toHaveLength(0));
    expect(toast).not.toHaveBeenCalledWith("镜头 2 已生成。", "success", 5200);
  });


  it("keeps a result non-reusable when the shot changes while its job is running", async () => {
    mockDramaApi();
    const base = makeProject([
      { id: "s1", prompt: "第一镜", seconds: 5, chain: false, status: "rendered", job_id: "job-1" },
      { id: "s2", prompt: "第二镜原稿", seconds: 5, chain: true, status: "queued", job_id: "job-2" },
    ]);
    const project = markRendered(base, "s1", "job-1");
    const expectedFingerprint = dramaShotFingerprintMap(project).get("s2");
    project.render_fingerprints = { s2: expectedFingerprint };
    const { result, rerender, props, projectRef, continueQueueRef } = renderWatchers(project);

    act(() => {
      result.current.addWatchers([{
        key: "job-2:shot:s2",
        jobId: "job-2",
        projectId: "drama-1",
        type: "shot",
        targetId: "s2",
        expectedFingerprint,
      }]);
    });
    projectRef.current = {
      ...project,
      shots: project.shots.map((shot) => (
        shot.id === "s2" ? { ...shot, prompt: "第二镜改稿" } : shot
      )),
    };
    rerender({ ...props, jobs: [{ id: "job-2", status: "completed", progress: 100 }] });

    await waitFor(() => expect(result.current.watchers).toHaveLength(0));
    const next = props.setProject.mock.calls.at(-1)[0];
    expect(next.shots[1].status).toBe("draft");
    expect(next.shots[1].output_fingerprint).toBe(expectedFingerprint);
    expect(dramaShotFingerprintMap(next).get("s2")).not.toBe(expectedFingerprint);
    expect(planDramaRender(next).pending).toContain("s2");
    expect(continueQueueRef.current).not.toHaveBeenCalled();
  });

  it("asset watcher syncs a completed reference image back to the shared series", async () => {
    postJson.mockImplementation(async (path, body) => {
      if (path === "/api/jobs/job-asset/adopt") {
        return {
          url: "/api/output/drama/asset-job-asset.png",
          path: "C:/output/asset-job-asset.png",
          name: "asset-job-asset.png",
        };
      }
      if (path === "/api/drama/projects/drama-1") return body;
      if (path === "/api/drama/series/s1") return { ...body, id: "s1", rev: 2 };
      return {};
    });
    const project = {
      ...makeProject([]),
      series_id: "s1",
      characters: [{
        id: "c1",
        name: "林小凡",
        status: "generating",
        generation_job_id: "job-asset",
        ref_path: "",
        ref_url: "",
      }],
    };
    const { result, rerender, props } = renderWatchers(project);

    act(() => {
      result.current.addWatchers([{
        key: "job-asset:asset:c1",
        jobId: "job-asset",
        projectId: "drama-1",
        type: "asset",
        assetKind: "character",
        targetId: "c1",
      }]);
    });
    rerender({ ...props, jobs: [{ id: "job-asset", status: "completed", progress: 100 }] });

    await waitFor(() => expect(props.syncSeriesFromProject).toHaveBeenCalledTimes(1));
    const [saved, options] = props.syncSeriesFromProject.mock.calls[0];
    expect(saved.series_id).toBe("s1");
    expect(saved.characters[0]).toMatchObject({
      status: "ready",
      ref_path: "C:/output/asset-job-asset.png",
      ref_url: "/api/output/drama/asset-job-asset.png",
    });
    expect(options).toEqual({ quiet: true });
  });


  it("asset watcher percent follows SSE progress frames without a jobs snapshot", async () => {
    const project = {
      ...makeProject([]),
      series_id: "s1",
      characters: [{
        id: "c1",
        name: "黑风寨主",
        status: "generating",
        generation_job_id: "job-asset-progress",
        ref_path: "",
        ref_url: "",
      }],
    };
    const { result } = renderWatchers(project, [
      { id: "job-asset-progress", status: "running", progress: 1 },
    ]);

    act(() => {
      result.current.addWatchers([{
        key: "job-asset-progress:asset:c1",
        jobId: "job-asset-progress",
        projectId: "drama-1",
        type: "asset",
        assetKind: "character",
        targetId: "c1",
      }]);
    });
    await waitFor(() => expect(result.current.assetProgress["drama-1:c1"]?.progress).toBe(1));

    act(() => {
      jobStore.patchProgress({ id: "job-asset-progress", status: "running", progress: 48 });
    });
    await waitFor(() => expect(result.current.assetProgress["drama-1:c1"]?.progress).toBe(48));
    expect(result.current.assetProgress["drama-1:c1"]?.status).toBe("running");
  });

  it("queue advance keeps a single continuation call", async () => {
    mockDramaApi();
    const project = makeProject([
      { id: "s1", prompt: "第一镜", seconds: 5, chain: false, status: "queued", job_id: "job-1" },
    ]);
    project.render_queue = ["s1"];
    project.render_status = "running";
    const { result, rerender, props, continueQueueRef } = renderWatchers(project);

    act(() => {
      result.current.addWatchers([{
        key: "job-1:shot:s1",
        jobId: "job-1",
        projectId: "drama-1",
        type: "shot",
        targetId: "s1",
      }]);
    });
    rerender({ ...props, jobs: [{ id: "job-1", status: "completed", progress: 100 }] });

    await waitFor(() => expect(continueQueueRef.current).toHaveBeenCalledTimes(1));
    const next = continueQueueRef.current.mock.calls[0][0];
    expect(next.render_queue).toEqual([]);
    expect(next.render_status).toBe("running");
  });
});
