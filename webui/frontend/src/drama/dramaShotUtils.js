import { DEFAULT_CHAINED_UPSCALE } from "../creator/UpscalePanel.jsx";

import { alignFramesUp, basename } from "../shared/api.js";

import { characterLooks, resolveCharacterLook } from "./dramaLooks.js";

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

/** 还没有关键帧（也非生成中）且有提示词的分镜：批量试拍默认只补这些镜头。 */
export function keyframeMissingShots(shots) {
  return (Array.isArray(shots) ? shots : []).filter((shot) => (
    String(shot?.prompt || "").trim()
    && !shot?.keyframe_url
    && shot?.keyframe_status !== "generating"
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
    // 主动跳过的镜头不补跑；它也没有尾帧可承接，下游按独立镜处理。
    if (shot.skipped) { upstreamNeedsRetry = false; continue; }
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

/**
 * T3.4：把 from 位置的镜头移动到 to 位置（其余顺序保持）。
 * 边界自动收敛；from === to 时返回原数组引用（便于调用方做廉价短路）。
 */
export function reorderShot(shots, from, to) {
  const list = Array.isArray(shots) ? [...shots] : [];
  const count = list.length;
  if (from < 0 || from >= count) return list;
  const dest = Math.max(0, Math.min(count - 1, to));
  if (dest === from) return Array.isArray(shots) ? shots : list;
  const [moved] = list.splice(from, 1);
  list.splice(dest, 0, moved);
  return list;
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

/** 结构化 QC 失败原因码，用于审片归因与重抽闭环。 */
export const DRAMA_QC_REASONS = [
  { id: "identity_drift", label: "人物身份漂移" },
  { id: "costume_change", label: "服装/道具不一致" },
  { id: "hand_artifact", label: "手部畸形" },
  { id: "extra_subject", label: "多余人物/主体" },
  { id: "lighting_mismatch", label: "光线/色温跳变" },
  { id: "motion_blur", label: "动作模糊/失真" },
  { id: "continuity_break", label: "动作/轴线不接" },
  { id: "text_watermark", label: "文字/水印" },
  { id: "other", label: "其他" },
];

export const DRAMA_HIGH_RISK_FLAGS = ["多人同框", "手部特写", "大幅运动", "换装"];

/** 统计分镜的审片进度（已通过 / 需修改 / 未审）与重抽归因。 */
export function dramaReviewStats(shots = []) {
  return (shots || []).reduce((acc, shot) => {
    acc.total += 1;
    if (shot.review === "approved") acc.approved += 1;
    if (shot.review === "needs_fix") acc.needsFix += 1;
    if (!shot.review) acc.unreviewed += 1;
    const reruns = Number(shot.rerun_count) || 0;
    acc.reruns += reruns;
    if (shot.qc_code) {
      acc.reasonCounts[shot.qc_code] = (acc.reasonCounts[shot.qc_code] || 0) + 1;
    }
    return acc;
  }, { total: 0, approved: 0, needsFix: 0, unreviewed: 0, reruns: 0, reasonCounts: {} });
}

/** 镜头需要关键帧核验的判定（高风险镜或严格模式下全部镜头）。 */
export function shotRequiresKeyframe(shot, requireKeyframeAll = false) {
  if (!shot) return false;
  if (requireKeyframeAll) return true;
  return (shot.risk_flags || []).some((flag) => DRAMA_HIGH_RISK_FLAGS.includes(flag));
}

/** 关键帧关卡与审片关卡：返回尚未通过的分镜序号与说明。 */
export function dramaQcGate(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const gate = project?.qc_gate !== false;
  const strict = Boolean(project?.require_keyframe_all);
  const needsFix = [];
  const keyframePending = [];
  shots.forEach((shot, index) => {
    if (shot.review === "needs_fix" && shot.output_url) needsFix.push(index + 1);
    if (gate && shotRequiresKeyframe(shot, strict)
      && (!shot.keyframe_path || shot.review !== "approved")) {
      keyframePending.push(index + 1);
    }
  });
  const errors = [];
  if (needsFix.length) {
    errors.push(`第 ${needsFix.join("、")} 镜标记为「需修改」尚未修复，请先重跑并通过审片。`);
  }
  if (keyframePending.length) {
    errors.push(`第 ${keyframePending.join("、")} 镜需先试拍关键帧并点「通过」，才能生成整集。`);
  }
  return { ok: errors.length === 0, errors, needsFix, keyframePending, gate, strict };
}

/** 批量设置选中镜头的审片状态（approved / needs_fix / 空=未审）。 */
export function batchSetShotReview(shots = [], selectedIds = [], review = "") {
  const selectedSet = new Set(selectedIds);
  return (shots || []).map((shot) => (
    selectedSet.has(shot.id)
      ? {
          ...shot,
          review: review || "",
          ...(review === "needs_fix" ? { qc_code: shot.qc_code || "other" } : {}),
        }
      : shot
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

/** 连续尾帧链最多 4 镜，第 5 镜强制回锚定妆参考，避免身份与色温逐镜漂移。 */
export const DRAMA_ANCHOR_INTERVAL = 4;
const MAX_SHOT_REFS = 8;

/**
 * A stable continuity signature for automatic chaining. Shots are chained by
 * default only when they share the same scene, cast and wardrobe; scene, cast
 * or costume changes are natural cut boundaries that re-anchor the shot.
 */
export function dramaShotContinuityKey(shot) {
  const scene = String(shot?.scene_id || "").trim();
  const characters = [...(shot?.character_ids || [])]
    .map((id) => String(id).trim())
    .filter(Boolean)
    .sort();
  const wardrobe = String(shot?.wardrobe || "").trim();
  // 每个镜头可给角色绑定不同造型（look）：造型变化与换装一样是自然断点，需要回锚。
  const looks = (shot?.looks && typeof shot.looks === "object" ? Object.entries(shot.looks) : [])
    .map(([characterId, lookId]) => `${String(characterId).trim()}=${String(lookId || "").trim()}`)
    .filter((entry) => !entry.endsWith("="))
    .sort()
    .join(",");
  return `${scene}|${characters.join(",")}|${wardrobe}|${looks}`;
}

/** 按镜头姿态与锚点状态挑选参考图：锚镜带正面 + 对应视角，普通链镜只带正面。 */
export function dramaShotRefPaths(project, shot) {
  const characters = (shot?.character_ids || [])
    .map((id) => (project?.characters || []).find((item) => item.id === id))
    .filter(Boolean);
  const scene = (project?.scenes || []).find((item) => item.id === shot?.scene_id);
  const anchor = shot?.anchor === true || shot?.chain === false;
  const prompt = String(shot?.prompt || "");
  const poseViews = /背对|背面|回头|后脑|背影/.test(prompt)
    ? ["front", "back"]
    : ["front", "three_quarter"];
  const paths = [];
  for (const character of characters) {
    const boundLookId = String((shot?.looks || {})[character.id] || "").trim();
    const look = resolveCharacterLook(character, boundLookId);
    if (boundLookId) {
      // 额外造型各有一张单图设定图；还没生成时退回默认造型，至少保住人物身份参考。
      const lookPath = look.ref_path || characterLooks(character)[0]?.ref_path || "";
      if (lookPath && !paths.includes(lookPath)) paths.push(lookPath);
      continue;
    }
    // 默认造型兼容历史三视图（ref_views）与单张设定图。
    const views = anchor ? poseViews : ["front"];
    for (const view of views) {
      const path = view === "front"
        ? (character.ref_path || character.ref_views?.front?.path || "")
        : (character.ref_views?.[view]?.path || "");
      if (path && !paths.includes(path)) paths.push(path);
    }
  }
  const scenePath = scene?.ref_path || "";
  if (scenePath && !paths.includes(scenePath)) paths.push(scenePath);
  return paths.slice(0, MAX_SHOT_REFS);
}

export function recomputeShotChain(shots) {
  const list = Array.isArray(shots) ? shots : [];
  let previousKey = "";
  let chainRun = 0;
  return list.map((shot, index) => {
    const key = dramaShotContinuityKey(shot);
    const explicitChain = shot?.chain === true || shot?.chain === false;
    let chain = index === 0
      ? false
      : explicitChain
        ? Boolean(shot.chain)
        : previousKey !== "" && previousKey === key;
    // 连续尾帧链达到上限后强制断链回锚，下一镜由定妆图或新关键帧重新起锚。
    if (chain && chainRun >= DRAMA_ANCHOR_INTERVAL) chain = false;
    chainRun = chain ? chainRun + 1 : 0;
    previousKey = key;
    return { ...shot, chain, anchor: !chain };
  });
}
