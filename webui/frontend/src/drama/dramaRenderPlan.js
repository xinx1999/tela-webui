import { alignFramesUp, alignedResolution, basename } from "../shared/api.js";

import { resolveDramaImageSettings } from "./dramaModelUtils.js";

import { buildSingleShotPayload, dramaJobLabel } from "./dramaPayloads.js";

import { composeExtensionPrompt, composeShotPrompt, videoBasePayload } from "./dramaPromptUtils.js";

import { ACTIVE_DRAMA_STATUSES, dramaChainedUpscale, dramaShotRefPaths, dramaShotSeconds } from "./dramaShotUtils.js";

// Render planning, fingerprints, staleness and job watch updates

/**
 * Describe the whole batch in shot order, before any job id exists.
 * ``chainFrom`` points at either a shot in this batch (resolved after its job
 * is submitted) or an already-rendered upstream job; the server-side FIFO
 * worker guarantees the upstream clip exists when the dependent shot runs.
 */
export function planDramaJobBatch(project, plan = planDramaRender(project)) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const { label } = dramaJobLabel(project);
  const pendingSet = new Set(plan.pending);
  return plan.pending.map((shotId) => {
    const index = shots.findIndex((item) => item.id === shotId);
    const shot = index >= 0 ? shots[index] : null;
    const previous = index > 0 ? shots[index - 1] : null;
    let chainFrom = null;
    // 上游被跳过（没有成片可抽尾帧）时，本镜必须独立生成，不能指向它的任务。
    if (shot?.chain !== false && previous && !previous.skipped && !shot?.keyframe_first) {
      chainFrom = pendingSet.has(previous.id)
        ? { pendingShotId: previous.id }
        : { jobId: String(previous.source_job_id || "") };
    }
    return {
      shotId,
      shot,
      index,
      shotIndex: index + 1,
      shotTotal: shots.length,
      label,
      keyframeFirst: Boolean(shot?.keyframe_first && shot?.keyframe_path),
      chainFrom,
    };
  });
}

/**
 * Build and validate every pending payload before the first job is submitted.
 * A later invalid shot must not leave earlier jobs orphaned on the server.
 */
export function prepareDramaJobBatch(project, plan = planDramaRender(project)) {
  const entries = planDramaJobBatch(project, plan);
  const fingerprints = new Map(plan.entries.map((entry) => [entry.shot.id, entry.fingerprint]));
  return entries.map((entry) => ({
    ...entry,
    expectedFingerprint: fingerprints.get(entry.shotId) || "",
    payload: buildSingleShotPayload(project, entry.shot, {
      dramaLabel: entry.label,
      shotIndex: entry.shotIndex,
      shotTotal: entry.shotTotal,
      firstFrameFromJob: entry.keyframeFirst ? "" : entry.chainFrom?.jobId || "",
      firstFramePath: entry.keyframeFirst ? entry.shot?.keyframe_path || "" : "",
    }),
  }));
}

/** Small stable hash so shot fingerprints can be stored without bloating project JSON. */
function dramaHash(value) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

/**
 * A shot's fingerprint covers everything that changes its pixels.  When the
 * shot chains from the previous one, the upstream fingerprint is folded in, so
 * re-rendering an earlier shot automatically invalidates every chained shot
 * after it without any extra bookkeeping.
 */
export function dramaShotFingerprint(project, shot, upstreamFingerprint = "", isChained = shot?.chain !== false) {
  const model = project?.model || {};
  const keyframeFirst = Boolean(shot?.keyframe_first && shot?.keyframe_path);
  const { width, height } = alignedResolution(project?.aspect, project?.megapixels);
  const characters = (shot.character_ids || [])
    .map((id) => (project?.characters || []).find((item) => item.id === id))
    .filter(Boolean);
  const refs = dramaShotRefPaths(project, shot);
  const refmods = characters
    .map((item) => String(item.refmod || "").trim())
    .filter(Boolean);
  const upscale = dramaChainedUpscale(project);
  const parts = [
    "drama-shot-v1",
    composeShotPrompt(project, shot),
    String(shot.negative_prompt || "").trim(),
    String(alignFramesUp(Math.round(dramaShotSeconds(shot) * 24))),
    shot.seed ?? "", shot.steps ?? "", shot.cfg ?? "",
    String(width), String(height),
    project?.precision || "", project?.audio || "",
    model.checkpoint || "", model.preset || "", model.text_encoder || "",
    JSON.stringify(model.loras || []), model.knots || "", model.shift || "",
    model.sampler || "", model.steps ?? "", model.cfg ?? "", model.spark !== false,
    JSON.stringify(String(model.quant || "").split(/\s+/).filter(Boolean)),
    JSON.stringify(refs), JSON.stringify(refmods),
    upscale.enabled ? JSON.stringify(upscale) : "",
    isChained && !keyframeFirst ? "chain-on" : "chain-off",
    keyframeFirst ? String(shot?.keyframe_path || "") : "",
    upstreamFingerprint,
  ];
  return dramaHash(parts.join("\u0001"));
}

/**
 * Plan a whole-episode render: shots with a valid, matching output are reused,
 * the rest are queued as individual shot jobs.  This is the B-plan entry point.
 */
export function planDramaRender(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const entries = [];
  let upstream = "";
  let upstreamPending = false;
  let upstreamSkipped = false;
  for (const shot of shots) {
    const skipped = Boolean(shot?.skipped);
    // 上一镜被跳过时没有可用尾帧，本镜只能独立生成（不再承接链）。
    const chain = !skipped && entries.length > 0 && shot.chain !== false
      && !shot.keyframe_first && !upstreamSkipped;
    const fingerprint = dramaShotFingerprint(project, shot, chain ? upstream : "", chain);
    const reusable = skipped || Boolean(
      !(chain && upstreamPending)
      && shot.output_path
      && shot.output_fingerprint
      && shot.output_fingerprint === fingerprint
      && !["failed", "canceled", "interrupted", "stale"].includes(shot.status)
    );
    entries.push({ shot, index: entries.length, fingerprint, reusable, chain, skipped });
    upstream = fingerprint;
    upstreamPending = !reusable;
    upstreamSkipped = skipped;
  }
  return {
    entries,
    pending: entries.filter((entry) => !entry.reusable).map((entry) => entry.shot.id),
    reusableCount: entries.filter((entry) => entry.reusable).length,
    total: entries.length,
  };
}

/**
 * Summarize how many shots would be generated (or regenerated) for the current
 * project state. This makes the hidden cascade cost of chained shots visible
 * before the user submits a whole-episode render.
 */
export function dramaRerunImpact(project) {
  const plan = planDramaRender(project);
  const pending = plan.pending;
  const first = pending.length
    ? plan.entries.find((entry) => entry.shot.id === pending[0])?.index + 1
    : 0;
  const last = pending.length
    ? plan.entries.find((entry) => entry.shot.id === pending[pending.length - 1])?.index + 1
    : 0;
  return {
    total: plan.total,
    reusableCount: plan.reusableCount,
    pendingCount: pending.length,
    first,
    last,
  };
}

export function markStaleDramaShots(project) {
  const staleIds = new Set(
    planDramaRender(project).entries
      .filter((entry) => (
        !entry.reusable
        && entry.shot.output_url
        && !ACTIVE_DRAMA_STATUSES.includes(entry.shot.status || "")
      ))
      .map((entry) => entry.shot.id)
  );
  if (!staleIds.size) return project;
  return {
    ...project,
    shots: (project.shots || []).map((shot) => (
      staleIds.has(shot.id) ? { ...shot, status: "draft" } : shot
    )),
  };
}

export function dramaShotFingerprintMap(project) {
  const map = new Map();
  for (const entry of planDramaRender(project).entries) {
    map.set(entry.shot.id, entry.fingerprint);
  }
  return map;
}

export function dramaStoryboardInputChanged(previous, next) {
  const before = planDramaRender(previous).entries;
  const after = planDramaRender(next).entries;
  if (before.length !== after.length) return true;
  return after.some((entry, index) => (
    entry.shot.id !== before[index].shot.id
    || entry.fingerprint !== before[index].fingerprint
  ));
}

/** Build a low-cost still-frame job for a shot, used as a pre-render consistency check. */
export function buildKeyframePayload(project, shot, models) {
  const image = resolveDramaImageSettings(project, models);
  const checkpoint = image?.checkpoint || "";
  if (!checkpoint) {
    throw new Error("没有找到可用的 H3-Image 主模型，无法试拍关键帧。");
  }
  const { width, height } = alignedResolution(project.aspect, project.megapixels);
  const refs = dramaShotRefPaths({ ...project, shots: [shot] }, { ...shot, anchor: true })
    .map((path) => ({ path, name: basename(path), kind: "image" }));
  return {
    mode: "image",
    origin: "drama",
    drama_project_id: project?.id || "",
    precision: image.precision,
    prompt: composeShotPrompt(project, shot),
    negative_prompt: "低清晰度，畸形，多余肢体，错误手指，文字，字幕，标志，水印，模糊",
    checkpoint,
    preset: "",
    text_encoder: image.textEncoder,
    image_vae: "",
    width,
    height,
    frames: 1,
    sampler: image.sampler,
    steps: image.steps,
    cfg: image.cfg,
    seed: shot.seed ?? -1,
    spark: true,
    audio: "none",
    refs,
    loras: [],
    quant: String(image.quant || "").split(/\s+/).filter(Boolean),
  };
}

export function buildExtensionPayload(project, extension) {
  if (!extension?.source_path) throw new Error("请先上传前续视频。");
  if (Number(extension.seconds) < 2) throw new Error("续写时长建议至少 2 秒，以容纳 39 帧连续性锚点。");
  const base = videoBasePayload(project);
  if (!base.checkpoint) throw new Error("请先选择视频主模型。");
  return {
    ...base,
    prompt: composeExtensionPrompt(project, extension),
    frames: alignFramesUp(Math.round(Math.max(2, Number(extension.seconds) || 5) * 24)),
    extend_clip: extension.source_path,
    extend_frames: "39",
    extend_at: null,
    extend_no_audio: false,
    extend_soft: false,
    refs: [
      ...(project.characters || []).filter((item) => (extension.character_ids || []).includes(item.id)),
      (project.scenes || []).find((item) => item.id === extension.scene_id),
    ]
      .filter((item) => item?.ref_path)
      .map((item) => ({ path: item.ref_path, name: basename(item.ref_path), kind: "image" })),
    refmods: (project.characters || [])
      .filter((item) => (extension.character_ids || []).includes(item.id))
      .map((item) => String(item.refmod || "").trim())
      .filter(Boolean),
  };
}

function jobTargetStatus(job) {
  if (job?.status === "completed") return "ready";
  if (job?.status === "failed") return "failed";
  if (["canceled", "interrupted"].includes(job?.status)) return job.status;
  return "generating";
}

export function patchDramaProjectForJob(project, watch, job, adopted = null) {
  const status = jobTargetStatus(job);
  if (watch.type === "shot") {
    // 每个镜头只保存自己的单镜片段与生成指纹，整集 URL 永远不写进镜头。
    const currentFingerprint = dramaShotFingerprintMap(project).get(watch.targetId) || "";
    const expectedFingerprint = String(watch.expectedFingerprint || currentFingerprint);
    const fingerprint = status === "ready" && adopted
      ? expectedFingerprint
      : "";
    const staleOutput = Boolean(
      status === "ready"
      && adopted
      && watch.expectedFingerprint
      && currentFingerprint !== expectedFingerprint
    );
    const renderFingerprints = { ...(project.render_fingerprints || {}) };
    delete renderFingerprints[watch.targetId];
    return {
      ...project,
      render_fingerprints: renderFingerprints,
      shots: project.shots.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              status: status === "ready" ? (staleOutput ? "draft" : "rendered") : status,
              job_id: job.id,
              ...(adopted ? {
                output_url: adopted.url,
                output_path: adopted.path,
                output_name: adopted.name,
                source_job_id: job.id,
                review: "",
                ...(fingerprint ? { output_fingerprint: fingerprint } : {}),
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "keyframe") {
    return {
      ...project,
      shots: project.shots.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              keyframe_status: status,
              keyframe_job_id: job.id,
              ...(adopted ? {
                keyframe_url: adopted.url,
                keyframe_path: adopted.path,
                review: "",
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "asset") {
    const key = watch.assetKind === "scene" ? "scenes" : "characters";
    return {
      ...project,
      [key]: project[key].map((item) => {
        if (item.id !== watch.targetId) return item;
        // 角色额外造型：任务结果只回写到对应的 look 条目，不动默认造型与其它造型。
        if (watch.assetKind === "character" && watch.lookId) {
          const lookId = String(watch.lookId);
          const looks = (Array.isArray(item.looks) ? item.looks : []).map((look) => (
            look && String(look.id || "") === lookId
              ? {
                  ...look,
                  status: status === "ready" ? "ready" : status,
                  generation_job_id: job.id,
                  ...(adopted ? {
                    ref_path: adopted.path,
                    ref_url: adopted.url,
                    source_job_id: job.id,
                  } : {}),
                }
              : look
          ));
          return { ...item, looks };
        }
        const existingViews = item.ref_views && typeof item.ref_views === "object" ? item.ref_views : {};
        // 新角色定妆是单张设定图（没有 ref_views）：任务回写只覆盖主参考图，不再写多视图；
        // 历史三视图项目仍保留逐视图回写（front / three_quarter / back）。
        const sheetMode = watch.assetKind === "character" && !Object.keys(existingViews).length;
        const view = watch.assetKind === "character" && !sheetMode ? (watch.assetView || "front") : "";
        const isFront = !view || view === "front";
        const next = {
          ...item,
          status: status === "ready" ? "ready" : status,
          generation_job_id: isFront ? job.id : item.generation_job_id,
          ...(adopted && isFront ? {
            ref_path: adopted.path,
            ref_url: adopted.url,
            source_job_id: job.id,
          } : {}),
        };
        if (view) {
          next.ref_views = {
            ...existingViews,
            [view]: {
              path: adopted?.path || existingViews[view]?.path || "",
              url: adopted?.url || existingViews[view]?.url || "",
              job_id: job.id,
            },
          };
        }
        return next;
      }),
      updated_at: new Date().toISOString(),
    };
  }
  if (watch.type === "extension") {
    return {
      ...project,
      extensions: project.extensions.map((item) => (
        item.id === watch.targetId
          ? {
              ...item,
              status: status === "ready" ? "completed" : status,
              job_id: job.id,
              ...(adopted ? {
                output_url: adopted.url,
                output_path: adopted.path,
                output_name: adopted.name,
              } : {}),
            }
          : item
      )),
      updated_at: new Date().toISOString(),
    };
  }
  // 历史整集 --shots 任务的 watcher 恢复路径：只更新项目级字段，不覆盖单镜片段。
  return {
    ...project,
    render_job_id: job.id,
    render_status: status === "ready" ? "completed" : status,
    ...(adopted ? { render_output_url: adopted.url } : {}),
    updated_at: new Date().toISOString(),
  };
}
