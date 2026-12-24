import { describe, expect, it } from "vitest";

import {
  buildSingleShotPayload,
  dramaJobLabel,
  dramaShotFingerprintMap,
  planDramaJobBatch,
  planDramaRender,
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

  it("project-level film status also prefers the existing video", () => {
    expect(effectiveRenderStatus({
      render_status: "interrupted",
      render_output_url: "/api/uploads/drama-final.mp4",
    })).toEqual({ text: "已成片", tone: "ok" });
    expect(effectiveRenderStatus({ render_status: "interrupted" }))
      .toEqual({ text: "已中断", tone: "error" });
  });
});
