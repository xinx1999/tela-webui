import { describe, expect, it } from "vitest";

import {
  batchSetShotCharacters,
  batchSetShotChain,
  batchSetShotReview,
  batchSetShotKeyframeFirst,
  batchSetShotScene,
  batchSetShotSeconds,
  createShot,
  buildSingleShotPayload,
  buildStoryboardPayload,
  DRAMA_ANCHOR_INTERVAL,
  dramaJobLabel,
  dramaRerunImpact,
  dramaShotContinuityKey,
  dramaShotFingerprintMap,
  dramaShotRefPaths,
  dramaStoryboardInputChanged,
  dramaStoryboardBusy,
  dramaReviewStats,
  invalidateDramaFilm,
  markStaleDramaShots,
  planDramaJobBatch,
  collectNeedsFixShots,
  planDramaRender,
  prepareDramaJobBatch,
  prepareDramaMissingShotRetry,
  recomputeShotChain,
} from "../src/drama/dramaHelpers.js";
import { assetProgressKey, effectiveRenderStatus, effectiveShotStatus, projectWatchers } from "../src/drama/dramaParts.jsx";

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

describe("drama automatic continuity boundaries", () => {
  it("treats createShot as an auto-chain shot until recompute resolves it", () => {
    const first = createShot(null);
    const next = createShot(first);
    expect(first.chain).toBe(false);
    expect(next.chain).toBeNull();
    expect(next.keyframe_first).toBe(false);
  });

  it("chains shots that share scene and cast, and cuts when either changes", () => {
    const autoShots = recomputeShotChain([
      { id: "s1", scene_id: "scene-a", character_ids: ["c1"] },
      { id: "s2", scene_id: "scene-a", character_ids: ["c1"] },
      { id: "s3", scene_id: "scene-b", character_ids: ["c1"] },
      { id: "s4", scene_id: "scene-b", character_ids: ["c1", "c2"] },
      { id: "s5", scene_id: "scene-b", character_ids: ["c1", "c2"] },
    ]);
    expect(autoShots.map((shot) => shot.chain)).toEqual([false, true, false, false, true]);
    expect(dramaShotContinuityKey({ scene_id: "scene-a", character_ids: ["c2", "c1"] }))
      .toBe(dramaShotContinuityKey({ scene_id: "scene-a", character_ids: ["c1", "c2"] }));
  });

  it("preserves explicit chain choices over automatic boundaries", () => {
    const shots = recomputeShotChain([
      { id: "s1", scene_id: "scene-a", character_ids: ["c1"] },
      { id: "s2", scene_id: "scene-b", character_ids: ["c1"], chain: true },
      { id: "s3", scene_id: "scene-b", character_ids: ["c1"], chain: false },
    ]);
    expect(shots.map((shot) => shot.chain)).toEqual([false, true, false]);
  });

  it("换装或造型变化自动断链并标记回锚镜", () => {
    const base = { scene_id: "scene-a", character_ids: ["c1"] };
    expect(dramaShotContinuityKey({ ...base, wardrobe: "浅灰风衣" }))
      .not.toBe(dramaShotContinuityKey({ ...base, wardrobe: "黑色雨衣" }));
    const shots = recomputeShotChain([
      { ...base, wardrobe: "浅灰风衣" },
      { ...base, wardrobe: "浅灰风衣" },
      { ...base, wardrobe: "黑色雨衣" },
      { ...base, wardrobe: "黑色雨衣" },
    ]);
    expect(shots.map((shot) => shot.chain)).toEqual([false, true, false, true]);
    expect(shots.map((shot) => shot.anchor)).toEqual([true, false, true, false]);
  });

  it("连续尾帧链到达上限时强制回锚，不让漂移无限累积", () => {
    const base = { scene_id: "scene-a", character_ids: ["c1"] };
    const shots = recomputeShotChain(Array.from({ length: DRAMA_ANCHOR_INTERVAL + 2 }, () => ({ ...base })));
    expect(shots.map((shot) => shot.chain))
      .toEqual([false, true, true, true, true, false]);
    expect(shots[DRAMA_ANCHOR_INTERVAL + 1].anchor).toBe(true);
  });

  it("锚镜按姿态携带多视角参考，普通链镜只带正面参考", () => {
    const character = {
      id: "c1",
      name: "苏晚",
      ref_path: "C:/uploads/front.png",
      ref_views: {
        front: { path: "C:/uploads/front.png", url: "/api/front.png", job_id: "j1" },
        three_quarter: { path: "C:/uploads/side.png", url: "/api/side.png", job_id: "j2" },
        back: { path: "C:/uploads/back.png", url: "/api/back.png", job_id: "j3" },
      },
    };
    const project = makeProject([
      { id: "s1", prompt: "她回头看", seconds: 5, character_ids: ["c1"], scene_id: "sc1", anchor: true },
      { id: "s2", prompt: "她继续往前走", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: true },
    ]);
    project.characters = [character];
    project.scenes = [{ id: "sc1", name: "走廊", ref_path: "C:/uploads/scene.png" }];
    expect(dramaShotRefPaths(project, project.shots[0]))
      .toEqual(["C:/uploads/front.png", "C:/uploads/back.png", "C:/uploads/scene.png"]);
    expect(dramaShotRefPaths(project, project.shots[1]))
      .toEqual(["C:/uploads/front.png", "C:/uploads/scene.png"]);
    const payload = buildStoryboardPayload(project);
    expect(payload.storyboard[0].ref).toEqual([
      "C:/uploads/front.png", "C:/uploads/back.png", "C:/uploads/scene.png",
    ]);
    expect(payload.storyboard[1].ref).toEqual(["C:/uploads/front.png", "C:/uploads/scene.png"]);
    expect(dramaShotFingerprintMap(project).get("s1"))
      .not.toBe(dramaShotFingerprintMap({ ...project, shots: [{ ...project.shots[0], anchor: false }] }).get("s1"));
  });

  it("单张设定图角色在锚镜与链镜里都只带这一张参考图", () => {
    const character = {
      id: "c1",
      name: "苏晚",
      ref_path: "C:/output/sheet.png",
      ref_views: {},
    };
    const project = makeProject([
      { id: "s1", prompt: "她回头看", seconds: 5, character_ids: ["c1"], scene_id: "sc1", anchor: true },
      { id: "s2", prompt: "她继续往前走", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: true },
    ]);
    project.characters = [character];
    project.scenes = [{ id: "sc1", name: "走廊", ref_path: "C:/uploads/scene.png" }];
    expect(dramaShotRefPaths(project, project.shots[0]))
      .toEqual(["C:/output/sheet.png", "C:/uploads/scene.png"]);
    expect(dramaShotRefPaths(project, project.shots[1]))
      .toEqual(["C:/output/sheet.png", "C:/uploads/scene.png"]);
  });
});

describe("drama keyframe anchoring and rerun impact", () => {
  it("uses a confirmed keyframe as the first frame and breaks chain dependency", () => {
    const project = makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true, {
        keyframe_first: true,
        keyframe_path: "C:/uploads/shot-2.png",
        keyframe_url: "/api/uploads/shot-2.png",
      }),
    ]);
    const batch = prepareDramaJobBatch(project);
    expect(batch[1].keyframeFirst).toBe(true);
    expect(batch[1].chainFrom).toBeNull();
    expect(batch[1].payload.storyboard[0].first_frame).toBe("C:/uploads/shot-2.png");
    expect(batch[1].payload.first_frame_from_job).toBeUndefined();
  });

  it("does not cascade upstream changes through a keyframe-anchored shot", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true, {
        keyframe_first: true,
        keyframe_path: "C:/uploads/shot-2.png",
        keyframe_url: "/api/uploads/shot-2.png",
        output_fingerprint: dramaShotFingerprintMap(makeProject([
          shot("s1", "第一镜", false),
          shot("s2", "第二镜", true, {
            keyframe_first: true,
            keyframe_path: "C:/uploads/shot-2.png",
          }),
        ])).get("s2"),
      }),
      shot("s3", "第三镜", true),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item) => (
        item.id === "s1" ? { ...item, prompt: "第一镜改了" } : item
      )),
    };
    const plan = planDramaRender(edited);
    expect(plan.pending).toEqual(["s1"]);
    expect(plan.reusableCount).toBe(2);
  });

  it("summarizes pending shots for the preflight rerun panel", () => {
    const project = rendered(makeProject([
      shot("s1", "第一镜", false),
      shot("s2", "第二镜", true),
      shot("s3", "第三镜", true),
      shot("s4", "第四镜", false),
    ]));
    const edited = {
      ...project,
      shots: project.shots.map((item) => (
        item.id === "s2" ? { ...item, prompt: "第二镜改了" } : item
      )),
    };
    expect(dramaRerunImpact(edited)).toMatchObject({
      total: 4,
      reusableCount: 2,
      pendingCount: 2,
      first: 2,
      last: 3,
    });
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

describe("drama batch shot operations", () => {
  const shots = [
    { id: "s1", prompt: "a", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: false, status: "completed", output_url: "o1" },
    { id: "s2", prompt: "b", seconds: 5, character_ids: ["c1"], scene_id: "sc1", chain: true, status: "completed", output_url: "o2" },
    { id: "s3", prompt: "c", seconds: 5, character_ids: [], scene_id: "sc2", chain: false, status: "draft" },
  ];

  it("batchSetShotSeconds updates only selected shots and marks draft", () => {
    const next = batchSetShotSeconds(shots, ["s1", "s3"], 8);
    expect(next[0].seconds).toBe(8);
    expect(next[0].status).toBe("draft");
    expect(next[1].seconds).toBe(5);
    expect(next[2].seconds).toBe(8);
  });

  it("batchSetShotCharacters adds or replaces cast and recomputes chain", () => {
    const add = batchSetShotCharacters(shots, ["s3"], ["c2"], "add");
    expect(add[2].character_ids).toEqual(["c2"]);
    const replace = batchSetShotCharacters(shots, ["s1"], ["c2"], "replace");
    expect(replace[0].character_ids).toEqual(["c2"]);
    expect(replace[0].status).toBe("draft");
  });

  it("batchSetShotScene sets scene on selected shots", () => {
    const next = batchSetShotScene(shots, ["s1", "s2"], "sc2");
    expect(next[0].scene_id).toBe("sc2");
    expect(next[1].scene_id).toBe("sc2");
    expect(next[2].scene_id).toBe("sc2");
  });

  it("batchSetShotKeyframeFirst toggles keyframe_first", () => {
    const on = batchSetShotKeyframeFirst(shots, ["s1"], true);
    expect(on[0].keyframe_first).toBe(true);
    const off = batchSetShotKeyframeFirst(shots, ["s1"], false);
    expect(off[0].keyframe_first).toBe(false);
  });

  it("batchSetShotChain sets explicit chain on selected shots", () => {
    const chained = batchSetShotChain(shots, ["s3"], true);
    expect(chained[2].chain).toBe(true);
    const independent = batchSetShotChain(shots, ["s2"], false);
    expect(independent[1].chain).toBe(false);
  });

  it("batchSetShotReview sets review status on selected shots", () => {
    const next = batchSetShotReview(shots, ["s1"], "approved");
    expect(next[0].review).toBe("approved");
    expect(next[1].review).toBeFalsy();
  });

  it("collectNeedsFixShots returns shots marked needs_fix with output", () => {
    const marked = [
      { id: "s1", review: "needs_fix", output_url: "o1" },
      { id: "s2", review: "approved", output_url: "o2" },
      { id: "s3", review: "needs_fix", output_url: "" },
    ];
    const needsFix = collectNeedsFixShots(marked);
    expect(needsFix.map((shot) => shot.id)).toEqual(["s1"]);
  });

  it("dramaReviewStats counts review statuses", () => {
    const stats = dramaReviewStats([
      { review: "approved" },
      { review: "approved" },
      { review: "needs_fix" },
      { review: "" },
      { review: null },
    ]);
    expect(stats).toEqual({
      total: 5, approved: 2, needsFix: 1, unreviewed: 2, reruns: 0, reasonCounts: {},
    });
  });
});

describe("角色多造型：分镜参考图、断链与监听恢复", () => {
  const character = {
    id: "c1",
    name: "苏晚",
    ref_path: "C:/output/default-sheet.png",
    hairstyle: "黑色长直发",
    wardrobe: "常服",
    looks: [{
      id: "look-gown",
      name: "礼服",
      hairstyle: "黑色大波浪",
      wardrobe: "香槟色礼服",
      ref_path: "C:/output/gown-sheet.png",
      ref_url: "/api/output/gown-sheet.png",
      status: "ready",
      generation_job_id: "",
      source_job_id: "",
    }],
  };

  it("绑定额外造型时参考图取该造型设定图，未绑定用默认造型", () => {
    const project = makeProject([
      { id: "s1", prompt: "她转身", seconds: 5, character_ids: ["c1"], scene_id: "", looks: { c1: "look-gown" } },
      { id: "s2", prompt: "她微笑", seconds: 5, character_ids: ["c1"], scene_id: "" },
    ]);
    project.characters = [character];
    project.scenes = [];
    expect(dramaShotRefPaths(project, project.shots[0])).toEqual(["C:/output/gown-sheet.png"]);
    expect(dramaShotRefPaths(project, project.shots[1])).toEqual(["C:/output/default-sheet.png"]);
  });

  it("切换造型会改变连续性并断开尾帧链、重新回锚", () => {
    const chain = recomputeShotChain([
      { id: "s1", scene_id: "sc1", character_ids: ["c1"], looks: { c1: "look-gown" } },
      { id: "s2", scene_id: "sc1", character_ids: ["c1"], looks: { c1: "look-gown" } },
      { id: "s3", scene_id: "sc1", character_ids: ["c1"], looks: {} },
    ]);
    expect(chain.map((item) => item.chain)).toEqual([false, true, false]);
    expect(chain.map((item) => item.anchor)).toEqual([true, false, true]);
  });

  it("刷新后按造型任务恢复 watcher，进度 key 按造型区分", () => {
    const project = {
      id: "drama-1",
      characters: [{
        ...character,
        looks: [{
          ...character.looks[0],
          status: "generating",
          generation_job_id: "job-gown",
        }],
      }],
      scenes: [],
      shots: [],
      extensions: [],
    };
    const watchers = projectWatchers(project);
    expect(watchers).toHaveLength(1);
    expect(watchers[0]).toMatchObject({
      jobId: "job-gown",
      type: "asset",
      assetKind: "character",
      lookId: "look-gown",
      targetId: "c1",
    });
    expect(assetProgressKey("drama-1", "c1", "look-gown"))
      .not.toBe(assetProgressKey("drama-1", "c1"));
  });
});
