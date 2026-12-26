import { describe, expect, it } from "vitest";

import {
  buildSingleShotPayload,
  dramaJobLabel,
  dramaShotFingerprintMap,
  dramaStoryboardInputChanged,
  dramaStoryboardBusy,
  invalidateDramaFilm,
  markStaleDramaShots,
  planDramaJobBatch,
  planDramaRender,
  prepareDramaJobBatch,
  prepareDramaMissingShotRetry,
  recomputeShotChain,
} from "../src/drama/dramaHelpers.js";
import { effectiveRenderStatus, effectiveShotStatus } from "../src/drama/dramaParts.jsx";

const makeProject = (shots = []) => ({
  id: "drama-1",
  aspect: "9:16",
  megapixels: "1",
  precision: "int8",
  audio: "generate",
  style: "统一冷色雨夜风格",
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
  chained_upscale: { enabled: false },
});

const shot = (id, prompt, chain = true, extra = {}) => ({
  id,
  prompt,
  seconds: 5,
  chain,
  ...extra,
});

function rendered(project) {
  const fingerprints = dramaShotFingerprintMap(project);
  return {
    ...project,
    shots: project.shots.map((item) => ({
      ...item,
      status: "rendered",
      output_url: `/api/uploads/asset-${item.id}.mp4`,
      output_path: `C:/uploads/asset-${item.id}.mp4`,
      source_job_id: `job-${item.id}`,
      output_fingerprint: fingerprints.get(item.id),
    })),
  };
}

describe("drama per-shot render planning (B plan)", () => {
  it("queues every shot when none has been rendered", () => {
    const project = makeProject([shot("s1", "第一镜", false), shot("s2", "第二镜")]);
    const plan = planDramaRender(project);
    expect(plan.total).toBe(2);
    expect(plan.reusableCount).toBe(0);
    expect(plan.pending).toEqual(["s1", "s2"]);
  });

  it("reuses shots whose output fingerprint still matches", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜"),
      shot("s3", "第三镜"),
    ]));
    const plan = planDramaRender(project);
    expect(plan.reusableCount).toBe(3);
    expect(plan.pending).toEqual([]);
  });

  it("invalidates an edited chained shot and everything after it", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜"),
      shot("s3", "第三镜"),
      shot("s4", "第四镜", false),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item) => (
        item.id === "s2" ? { ...item, prompt: "第二镜改了" } : item
      )),
    };
    const plan = planDramaRender(edited);
    expect(plan.pending).toEqual(["s2", "s3"]);
    expect(plan.reusableCount).toBe(2);
  });

  it("rerenders chained descendants when an upstream clip has to be generated again", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜"),
      shot("s3", "第三镜"),
    ]));
    const missingUpstream = {
      ...project,
      shots: project.shots.map((item, index) => (
        index === 0 ? { ...item, status: "draft", output_path: "" } : item
      )),
    };
    expect(planDramaRender(missingUpstream).pending).toEqual(["s1", "s2", "s3"]);
  });

  it("does not cascade an upstream rerender through an independent cut", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
      shot("s3", "第三镜", false),
      shot("s4", "第四镜", true),
    ]));
    const missingUpstream = {
      ...project,
      shots: project.shots.map((item, index) => (
        index === 0 ? { ...item, status: "draft", output_path: "" } : item
      )),
    };
    expect(planDramaRender(missingUpstream).pending).toEqual(["s1", "s2"]);
  });

  it("chain=false shots do not depend on the upstream fingerprint", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", false),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item) => (
        item.id === "s1" ? { ...item, prompt: "第一镜改了" } : item
      )),
    };
    expect(planDramaRender(edited).pending).toEqual(["s1"]);
  });

  it("a stale or failed shot is never reused", () => {
    const project = rendered(makeProject([shot("s1", "第一镜", false)]));
    const failed = {
      ...project,
      shots: [{ ...project.shots[0], status: "failed" }],
    };
    expect(planDramaRender(failed).pending).toEqual(["s1"]);
    const stale = {
      ...project,
      shots: [{ ...project.shots[0], status: "stale" }],
    };
    expect(planDramaRender(stale).pending).toEqual(["s1"]);
  });

  it("single-shot payload carries the previous shot's last frame", () => {
    const project = makeProject([shot("s1", "第一镜", false)]);
    const payload = buildSingleShotPayload(project, project.shots[0], {
      firstFramePath: "C:/uploads/asset-frame.png",
    });
    expect(payload.storyboard).toHaveLength(1);
    expect(payload.storyboard[0].first_frame).toBe("C:/uploads/asset-frame.png");
    expect(buildSingleShotPayload(project, project.shots[0]).storyboard[0].first_frame).toBeUndefined();
  });

  it("clamps oversized shot durations before building frames and payloads", () => {
    const project = makeProject([shot("s1", "第一镜", false, { seconds: 999 })]);
    const payload = buildSingleShotPayload(project, project.shots[0]);
    expect(payload.storyboard[0].seconds).toBe(120);
    expect(payload.frames).toBe(2895);
  });

  it("treats the first shot as independent even when legacy data still has chain=true", () => {
    const chained = makeProject([shot("s1", "第一镜", true)]);
    const independent = makeProject([shot("s1", "第一镜", false)]);
    expect(dramaShotFingerprintMap(chained).get("s1"))
      .toBe(dramaShotFingerprintMap(independent).get("s1"));
  });
});

describe("episode-wide ordered enqueue", () => {
  const titled = (shots, title = "长夜未关·第一集") => ({ ...makeProject(shots), title });

  it("splits the project title into series and episode for job labels", () => {
    expect(dramaJobLabel(titled([]))).toEqual({
      series: "长夜未关", episode: "第一集", label: "长夜未关·第一集",
    });
    expect(dramaJobLabel({ title: "没有分集" }).label).toBe("没有分集·正片");
  });

  it("keeps shot order and resolves chain dependencies to the previous pending shot", () => {
    const project = titled([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜"),
      shot("s3", "第三镜"),
    ]);
    const batch = planDramaJobBatch(project);
    expect(batch.map((item) => item.shotId)).toEqual(["s1", "s2", "s3"]);
    expect(batch.map((item) => [item.shotIndex, item.shotTotal]))
      .toEqual([[1, 3], [2, 3], [3, 3]]);
    expect(batch.every((item) => item.label === "长夜未关·第一集")).toBe(true);
    expect(batch[0].chainFrom).toBe(null);
    expect(batch[1].chainFrom).toEqual({ pendingShotId: "s1" });
    expect(batch[2].chainFrom).toEqual({ pendingShotId: "s2" });
  });

  it("chains a pending shot to an already-rendered upstream job", () => {
    const project = rendered(titled([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜"),
      shot("s3", "第三镜"),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item) => (
        item.id === "s2" ? { ...item, prompt: "第二镜改了" } : item
      )),
    };
    const batch = planDramaJobBatch(edited);
    expect(batch.map((item) => item.shotId)).toEqual(["s2", "s3"]);
    expect(batch[0].chainFrom).toEqual({ jobId: "job-s1" });
    expect(batch[1].chainFrom).toEqual({ pendingShotId: "s2" });
  });

  it("puts the episode label, shot index and upstream job on every payload", () => {
    const project = titled([shot("s1", "第一镜", false), shot("s2", "第二镜")]);
    const payload = buildSingleShotPayload(project, project.shots[1], {
      dramaLabel: "长夜未关·第一集",
      shotIndex: 2,
      shotTotal: 2,
      firstFrameFromJob: "20261223-220000-aaaaaa",
    });
    expect(payload.drama_label).toBe("长夜未关·第一集");
    expect(payload.drama_shot_index).toBe(2);
    expect(payload.drama_shot_total).toBe(2);
    expect(payload.first_frame_from_job).toBe("20261223-220000-aaaaaa");
    // The frame itself is resolved by the server right before the shot runs.
    expect(payload.storyboard[0].first_frame).toBeUndefined();
    expect(buildSingleShotPayload(project, project.shots[0]).drama_label).toBeUndefined();
  });

  it("validates every pending shot before any job can be submitted", () => {
    const project = titled([
      shot("s1", "第一镜", false),
      shot("s2", "", true),
    ]);
    expect(() => prepareDramaJobBatch(project)).toThrow("还有分镜没有填写提示词。");
  });

  it("prepares payloads and expected fingerprints for the complete batch", () => {
    const project = titled([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
    ]);
    const batch = prepareDramaJobBatch(project);
    expect(batch).toHaveLength(2);
    expect(batch.every((entry) => entry.payload.storyboard?.length === 1)).toBe(true);
    expect(batch.map((entry) => entry.expectedFingerprint))
      .toEqual([...dramaShotFingerprintMap(project).values()]);
  });
});

describe("storyboard state invalidation", () => {
  it("preserves explicit independent cuts while normalizing only the first shot", () => {
    const shots = recomputeShotChain([
      shot("s1", "第一镜", true),
      shot("s2", "第二镜", false),
      shot("s3", "第三镜", true),
    ]);
    expect(shots.map((item) => item.chain)).toEqual([false, false, true]);
  });

  it("clears the old film whenever the storyboard changes", () => {
    const project = {
      ...makeProject([]),
      render_output_url: "/api/uploads/old.mp4",
      render_job_id: "old-job",
      render_status: "completed",
      render_queue: ["s1"],
      render_job_ids: { s1: "job-1" },
      render_fingerprints: { s1: "fp-1" },
    };
    expect(invalidateDramaFilm(project)).toMatchObject({
      render_output_url: "",
      render_job_id: "",
      render_status: "",
      render_queue: [],
      render_job_ids: {},
      render_fingerprints: {},
    });
  });

  it("detects storyboard input changes without treating title edits as visual changes", () => {
    const project = makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
    ]);
    expect(dramaStoryboardInputChanged(project, { ...project, title: "只改标题" })).toBe(false);
    expect(dramaStoryboardInputChanged(project, { ...project, style: "改成暖色风格" })).toBe(true);
    expect(dramaStoryboardInputChanged(project, {
      ...project,
      shots: [...project.shots].reverse(),
    })).toBe(true);
  });

  it("marks an edited shot and its chained descendants as drafts while preserving independent cuts", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
      shot("s3", "第三镜", true),
      shot("s4", "第四镜", false),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item, index) => (
        index === 0 ? { ...item, prompt: "第一镜改稿" } : item
      )),
    };
    const marked = markStaleDramaShots(edited);
    expect(marked.shots.map((item) => item.status))
      .toEqual(["draft", "draft", "draft", "rendered"]);
  });

  it("marks render, shot, and keyframe activity as storyboard-busy", () => {
    expect(dramaStoryboardBusy({ render_status: "running", shots: [] })).toBe(true);
    expect(dramaStoryboardBusy({ shots: [{ status: "queued" }] })).toBe(true);
    expect(dramaStoryboardBusy({ shots: [{ status: "draft", keyframe_status: "generating" }] })).toBe(true);
    expect(dramaStoryboardBusy({ render_status: "completed", shots: [{ status: "rendered" }] })).toBe(false);
  });

  it("missing-file retry clears stale job ids and output refs before requeueing", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
    ]));
    const retryProject = {
      ...project,
      render_job_ids: { s1: "job-s1", s2: "job-s2" },
      render_fingerprints: { s1: "fp-s1", s2: "fp-s2" },
      render_status: "assembling",
    };
    const retry = prepareDramaMissingShotRetry(retryProject, ["s2"]);
    expect(retry.render_queue).toEqual(["s2"]);
    expect(retry.render_status).toBe("queued");
    expect(retry.render_job_ids).toEqual({});
    expect(retry.render_fingerprints).toEqual({});
    expect(retry.shots[0].output_url).toBe(project.shots[0].output_url);
    expect(retry.shots[1]).toMatchObject({
      status: "draft",
      job_id: "",
      output_url: "",
      output_path: "",
      output_fingerprint: "",
      source_job_id: "",
    });
  });

  it("missing-file retry also rerenders chained descendants until an independent cut", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
      shot("s3", "第三镜", true),
      shot("s4", "第四镜", false),
      shot("s5", "第五镜", true),
    ]));
    const retry = prepareDramaMissingShotRetry(project, ["s1"]);
    expect(retry.render_queue).toEqual(["s1", "s2", "s3"]);
    expect(retry.shots.map((item) => item.status))
      .toEqual(["draft", "draft", "draft", "rendered", "rendered"]);
    expect(retry.shots[3].output_url).toBe(project.shots[3].output_url);
    expect(retry.shots[4].output_url).toBe(project.shots[4].output_url);
  });
});

describe("drama effective status display", () => {
  it("shows 已成片 whenever a shot already has a video, even with a stale failure status", () => {
    for (const status of ["interrupted", "canceled", "failed"]) {
      expect(effectiveShotStatus({
        status,
        output_url: "/api/uploads/asset-job-1.mp4",
        output_path: "C:/uploads/asset-job-1.mp4",
      })).toEqual({ text: "已成片", tone: "ok" });
    }
  });

  it("keeps failure/busy/draft labels when there is no video", () => {
    expect(effectiveShotStatus({ status: "interrupted" })).toEqual({ text: "已中断", tone: "error" });
    expect(effectiveShotStatus({ status: "queued" })).toEqual({ text: "排队中", tone: "busy" });
    expect(effectiveShotStatus({ status: "draft" })).toEqual({ text: "草稿", tone: "idle" });
  });

  it("shows rerender progress and edited drafts ahead of an old video", () => {
    expect(effectiveShotStatus({
      status: "queued",
      output_url: "/api/uploads/old.mp4",
    })).toEqual({ text: "排队中", tone: "busy" });
    expect(effectiveShotStatus({
      status: "draft",
      output_url: "/api/uploads/old.mp4",
    })).toEqual({ text: "草稿", tone: "idle" });
  });

  it("project-level film status also prefers the existing video", () => {
    expect(effectiveRenderStatus({
      render_status: "interrupted",
      render_output_url: "/api/uploads/drama-final.mp4",
    })).toEqual({ text: "已成片", tone: "ok" });
    expect(effectiveRenderStatus({ render_status: "interrupted" }))
      .toEqual({ text: "已中断", tone: "error" });
  });
});
