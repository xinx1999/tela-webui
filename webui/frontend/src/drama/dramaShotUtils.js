import { DEFAULT_CHAINED_UPSCALE } from "../creator/UpscalePanel.jsx";

import { alignFramesUp, basename } from "../shared/api.js";

// Shot state, batch editing, continuity and chain recomputation

export const DRAMA_TABS = [
  ["script", "剧本"],
  ["shots", "分镜"],
  ["timeline", "时间线"],
  ["extensions", "续写"],
];

export const ACTIVE_DRAMA_STATUSES = ["submitting", "queued", "running", "generating"];

export function dramaRenderInProgress(project) {
  return Boolean(
    (project?.render_queue || []).length
    || ["submitting", "queued", "running", "assembling"].includes(project?.render_status || "")
  );
}

export function dramaStoryboardBusy(project) {
  if (dramaRenderInProgress(project)) return true;
  return (project?.shots || []).some((shot) => (
    ACTIVE_DRAMA_STATUSES.includes(shot?.status || "")
    || ACTIVE_DRAMA_STATUSES.includes(shot?.keyframe_status || "")
  ));
}

export function invalidateDramaFilm(project) {
  return {
    ...project,
    render_output_url: "",
    render_job_id: "",
    render_status: "",
    render_queue: [],
    render_job_ids: {},
    render_fingerprints: {},
  };
}

export function prepareDramaMissingShotRetry(project, missingIds = []) {
  const missing = new Set((missingIds || []).map((item) => String(item || "")).filter(Boolean));
  const retryIds = new Set();
  let upstreamNeedsRetry = false;
  for (const [index, shot] of (project?.shots || []).entries()) {
    const chained = index > 0 && shot.chain !== false && !shot.keyframe_first;
    const retry = missing.has(shot.id) || (chained && upstreamNeedsRetry);
    if (retry) retryIds.add(shot.id);
    upstreamNeedsRetry = retry;
  }
  return {
    ...invalidateDramaFilm({
      ...project,
      shots: (project?.shots || []).map((shot) => (
        retryIds.has(shot.id)
          ? {
              ...shot,
              status: "draft",
              job_id: "",
              output_url: "",
              output_path: "",
              output_name: "",
              output_fingerprint: "",
              source_job_id: "",
            }
          : shot
      )),
    }),
    render_status: "queued",
    render_queue: (project?.shots || []).filter((shot) => retryIds.has(shot.id)).map((shot) => shot.id),
  };
}

export function dramaId(prefix) {
  const suffix = globalThis.crypto?.randomUUID?.().replaceAll("-", "").slice(0, 12)
    || `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `${prefix}-${suffix}`;
}

export function dramaShotSeconds(shot) {
  const seconds = Number(shot?.seconds);
  if (!Number.isFinite(seconds) || seconds === 0) return 5;
  return Math.max(0.2, Math.min(120, seconds));
}

export function dramaTotalFrames(shots = []) {
  return (shots || []).reduce(
    (sum, shot) => sum + alignFramesUp(Math.round(dramaShotSeconds(shot) * 24)),
    0
  );
}

export function dramaChainedUpscale(project) {
  return { ...DEFAULT_CHAINED_UPSCALE, ...(project?.chained_upscale || {}) };
}

export function dramaUpscaleLabel(project) {
  const chained = dramaChainedUpscale(project);
  if (!chained.enabled) return "";
  const name = basename(String(chained.upscaler || "")).replace(/\.[^.]+$/, "") || "超分";
  return `${name} x${chained.scale || "2"}`;
}

export function dramaModelLabel(project) {
  const modelName = project?.model?.checkpoint
    ? basename(project.model.checkpoint).replace(/\.[^.]+$/, "")
    : "";
  const upscaleLabel = dramaUpscaleLabel(project);
  return [
    modelName,
    project?.precision?.toUpperCase(),
    `${project?.model?.steps || 6} 步`,
    String(project?.model?.sampler || "lcm").toUpperCase(),
    (project?.model?.loras || []).length ? `${project.model.loras.length} LoRA` : "",
    upscaleLabel ? `两阶段超分 ${upscaleLabel}` : "",
  ].filter(Boolean).join(" · ");
}

export function batchSetShotSeconds(shots = [], selectedIds = [], seconds = 5) {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, seconds, status: "draft" } : shot
  ));
}

/** 批量为选中镜头添加或替换出场角色，并按新的场/角色重算衔接。 */
export function batchSetShotCharacters(shots = [], selectedIds = [], characterIds = [], mode = "add") {
  const selectedSet = new Set(selectedIds);
  const incoming = (characterIds || []).filter(Boolean);
  return recomputeShotChain((shots || []).map((shot) => {
    if (!selectedSet.has(shot.id)) return shot;
    const current = shot.character_ids || [];
    const next = mode === "replace" ? incoming : [...new Set([...current, ...incoming])];
    return { ...shot, character_ids: next, status: "draft" };
  }));
}

/** 批量设置选中镜头的所在场景，并重算衔接。 */
export function batchSetShotScene(shots = [], selectedIds = [], sceneId = "") {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, scene_id: sceneId || "", status: "draft" } : shot
  )));
}

/** 批量开关选中镜头的「用本镜关键帧作首帧」。 */
export function batchSetShotKeyframeFirst(shots = [], selectedIds = [], enabled = false) {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, keyframe_first: Boolean(enabled), status: "draft" } : shot
  ));
}

/** 批量设置选中镜头是否承接上一镜尾帧（显式覆盖自动衔接）。 */
export function batchSetShotChain(shots = [], selectedIds = [], enabled = false) {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, chain: Boolean(enabled) } : shot
  )));
}

/** 统计分镜的审片进度（已通过 / 需修改 / 未审）。 */
export function dramaReviewStats(shots = []) {
  return (shots || []).reduce((acc, shot) => {
    acc.total += 1;
    if (shot.review === "approved") acc.approved += 1;
    if (shot.review === "needs_fix") acc.needsFix += 1;
    if (!shot.review) acc.unreviewed += 1;
    return acc;
  }, { total: 0, approved: 0, needsFix: 0, unreviewed: 0 });
}

/** 批量设置选中镜头的审片状态（approved / needs_fix / 空=未审）。 */
export function batchSetShotReview(shots = [], selectedIds = [], review = "") {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id) ? { ...shot, review: review || "" } : shot
  ));
}

/** 收集需要重跑的镜头（审片标记为需修改且已有成片）。 */
export function collectNeedsFixShots(shots = []) {
  return (shots || []).filter((shot) => shot.review === "needs_fix" && shot.output_url);
}

export function removeShotsById(shots = [], selectedIds = []) {
  const selectedSet = new Set(selectedIds);
  return recomputeShotChain((shots || []).filter((shot) => !selectedSet.has(shot.id)));
}

export function dramaShotContinuityKey(shot) {
  const scene = String(shot?.scene_id || "").trim();
  const characters = [...(shot?.character_ids || [])]
    .map((id) => String(id).trim())
    .filter(Boolean)
    .sort();
  return `${scene}|${characters.join(",")}`;
}

export function recomputeShotChain(shots) {
  const list = Array.isArray(shots) ? shots : [];
  let previousKey = "";
  return list.map((shot, index) => {
    const key = dramaShotContinuityKey(shot);
    const explicitChain = shot?.chain === true || shot?.chain === false;
    const chain = index === 0
      ? false
      : explicitChain
        ? Boolean(shot.chain)
        : previousKey !== "" && previousKey === key;
    previousKey = key;
    return { ...shot, chain };
  });
}
