import { normalizeMegapixels } from "../shared/api.js";

import { DRAMA_REF_VIEWS } from "./dramaPayloads.js";
import { readSession, writeSession } from "../shared/storage.js";
import { recomputeShotChain } from "./dramaHelpers.js";

export const EMPTY_LIST = [];

export const STATUS_TEXT = {
  draft: "草稿",
  ready: "可用",
  missing_source: "待上传",
  "missing-source": "待上传",
  submitting: "提交中",
  queued: "排队中",
  running: "生成中",
  generating: "生成中",
  assembling: "拼接中",
  stale: "待重跑",
  completed: "已完成",
  rendered: "已成片",
  failed: "失败",
  canceled: "已取消",
  interrupted: "已中断",
  skipped: "已跳过",
};

export function parseDramaTitle(title) {
  const raw = String(title || "").trim() || "未命名短剧";
  const match = raw.match(/^(.*?)\s*[·•・]\s*(第.+集|EP.?\d+|第\d+集.*)$/i);
  if (match) return { series: match[1].trim(), episode: match[2].trim() };
  return { series: raw, episode: "" };
}

/** Group flat projects into series → episodes, keeping API order. */
export function groupDramaSeries(projects) {
  const groups = new Map();
  projects.forEach((project) => {
    const { series, episode } = parseDramaTitle(project.title);
    const key = series || "未命名短剧";
    if (!groups.has(key)) groups.set(key, { name: key, episodes: [] });
    groups.get(key).episodes.push({ ...project, episodeLabel: episode || "正片" });
  });
  return Array.from(groups.values());
}

/** Keep a locally ready asset when the shared series copy is still generating
 * or has lost its reference (e.g. a job finished before the series sync ran). */
export function mergeSharedAssets(localAssets, sharedAssets) {
  if (!Array.isArray(sharedAssets)) {
    return Array.isArray(localAssets) ? localAssets : [];
  }
  if (!Array.isArray(localAssets) || !localAssets.length) return sharedAssets;
  const localById = new Map(localAssets.map((item) => [item.id, item]));
  return sharedAssets.map((shared) => {
    const local = localById.get(shared.id);
    if (local?.ref_path && !shared.ref_path) return local;
    return shared;
  });
}

/** Overlay shared series assets (characters/scenes/style/model) onto an episode.
 * The episode keeps its own shots/script/status; only reusable assets come from the series. */
export function hydrateProjectFromSeries(project, seriesList) {
  if (!project) return project;
  const normalized = {
    ...project,
    megapixels: normalizeMegapixels("t2va", project.megapixels),
    shots: recomputeShotChain(Array.isArray(project.shots) ? project.shots : []),
  };
  if (!normalized.series_id || !Array.isArray(seriesList)) return normalized;
  const series = seriesList.find((item) => item.id === normalized.series_id);
  if (!series) return normalized;
  return {
    ...normalized,
    characters: Array.isArray(series.characters)
      ? mergeSharedAssets(normalized.characters, series.characters)
      : normalized.characters,
    scenes: Array.isArray(series.scenes)
      ? mergeSharedAssets(normalized.scenes, series.scenes)
      : normalized.scenes,
    style: series.style ?? normalized.style,
    aspect: series.aspect ?? normalized.aspect,
    megapixels: normalizeMegapixels(
      "t2va",
      series.megapixels ?? normalized.megapixels
    ),
    precision: series.precision ?? normalized.precision,
    audio: series.audio ?? normalized.audio,
    state_carry: series.state_carry ?? normalized.state_carry ?? "",
    model: series.model ?? normalized.model,
  };
}

export const DRAMA_SETTINGS_OPEN_KEY = "tela.drama.settings-open";
export const EPISODE_CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

export function readSettingsOpen() {
  try {
    return readSession(DRAMA_SETTINGS_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberSettingsOpen(open) {
  try {
    writeSession(DRAMA_SETTINGS_OPEN_KEY, open ? "1" : "0");
  } catch {
    // 本地存储不可用时仅保留本次会话。
  }
}

export function formatUpdatedAt(value, t) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const pad = (number) => String(number).padStart(2, "0");
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameDay) return `${t ? t("今天") : "今天"} ${clock}`;
  return `${sameYear ? "" : `${date.getFullYear()}-`}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

export const SHOT_BUSY_STATUSES = ["queued", "running", "generating", "submitting"];
export const SHOT_FAILED_STATUSES = ["failed", "canceled", "interrupted"];

export function shotStage(shot) {
  if (!shot) return "draft";
  if (shot.skipped) return "draft";
  if (SHOT_BUSY_STATUSES.includes(shot.status)) return "busy";
  if (["draft", "stale"].includes(shot.status)) return "draft";
  if (shot.output_url || shot.status === "completed" || shot.status === "rendered") return "done";
  if (SHOT_FAILED_STATUSES.includes(shot.status)) return "failed";
  return "draft";
}

export function episodeStage(project) {
  if (!project) return "draft";
  if (project.render_output_url || ["rendered", "completed"].includes(project.status)) return "done";
  if (SHOT_BUSY_STATUSES.includes(project.status)) return "busy";
  if (SHOT_FAILED_STATUSES.includes(project.status)) return "failed";
  return "draft";
}

export function seriesStage(series) {
  const episodes = series?.episodes || [];
  if (episodes.some((item) => episodeStage(item) === "done")) return "done";
  if (episodes.some((item) => episodeStage(item) === "busy")) return "busy";
  if (episodes.some((item) => episodeStage(item) === "failed")) return "failed";
  return "draft";
}

export function parseEpisodeNumberToken(token) {
  const raw = String(token || "").trim();
  if (/^\d+$/.test(raw)) return Number(raw) || 0;
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  const units = { 十: 10, 百: 100, 千: 1000 };
  let total = 0;
  let section = 0;
  let digit = 0;
  for (const char of raw) {
    if (char in digits) {
      digit = digits[char];
      continue;
    }
    if (char in units) {
      section += (digit || 1) * units[char];
      digit = 0;
      continue;
    }
    return 0;
  }
  total += section + digit;
  return total || 0;
}

export function formatEpisodeNumber(value) {
  const number = Math.max(0, Math.round(Number(value) || 0));
  if (number < 10) return EPISODE_CN_DIGITS[number];
  if (number === 10) return "十";
  if (number < 20) return `十${EPISODE_CN_DIGITS[number % 10]}`;
  if (number < 100) {
    const ones = number % 10;
    return `${EPISODE_CN_DIGITS[Math.floor(number / 10)]}十${ones ? EPISODE_CN_DIGITS[ones] : ""}`;
  }
  return String(number);
}

/** 解析“第一集 / 第12集 / EP.3 / 正片”里的集数序号，用于生成不重复的下一集名称。 */
export function episodeNumber(label) {
  const raw = String(label || "").trim();
  if (!raw) return 1;
  if (raw === "正片") return 1;
  const match = raw.match(/第([零〇一二三四五六七八九十百千\d]+)集/);
  if (match) {
    return parseEpisodeNumberToken(match[1]);
  }
  const ep = raw.match(/^EP\.?(\d+)$/i);
  return ep ? Number(ep[1]) || 0 : 0;
}

export function nextEpisodeLabel(episodes = []) {
  const max = episodes.reduce((value, item) => Math.max(value, episodeNumber(item.episodeLabel)), 0);
  const next = max + 1;
  return `第${formatEpisodeNumber(next)}集`;
}

export function statusText(status) {
  return STATUS_TEXT[status] || status || "草稿";
}

export function statusTone(status) {
  if (["ready", "completed", "rendered"].includes(status)) return "ok";
  if (["failed", "canceled", "interrupted"].includes(status)) return "error";
  if (["queued", "running", "generating", "submitting", "assembling"].includes(status)) return "busy";
  return "idle";
}

/**
 * 展示用的状态以「是否已有可用视频」为准：统计与筛选早已按 shotStage 计算，
 * 卡片标签若继续用原始 status，就会出现已有片段却仍标「已中断/失败」的矛盾。
 */
export function effectiveShotStatus(shot) {
  if (shot?.skipped) return { text: "已跳过", tone: "idle" };
  if (shotStage(shot) === "done") return { text: "已成片", tone: "ok" };
  const status = shot?.status || "";
  return { text: statusText(status), tone: statusTone(status) };
}

/** 项目级成片同理：有稳定成片 URL 时不再显示历史任务的失败/中断状态。 */
export function effectiveRenderStatus(project) {
  if (project?.render_output_url) return { text: "已成片", tone: "ok" };
  const status = project?.render_status || "";
  return { text: statusText(status), tone: statusTone(status) };
}

export function assetName(kind) {
  return kind === "character" ? "角色" : "场景";
}

export function assetProgressKey(projectId, assetId, lookId = "") {
  return lookId ? `${projectId}:${assetId}:${lookId}` : `${projectId}:${assetId}`;
}

export const PREFLIGHT_STATUS_TEXT = {
  blocked: "不可提交",
  attention: "需要关注",
  ready: "可提交",
};

export const PREFLIGHT_STATUS_TONE = {
  blocked: "error",
  attention: "busy",
  ready: "ok",
};

export function mergeWatchers(...groups) {
  const map = new Map();
  for (const group of groups) {
    for (const item of group || []) map.set(item.key, item);
  }
  return [...map.values()];
}

export function projectWatchers(project) {
  if (!project) return [];
  const result = [];
  const assetActive = (asset) => ["generating", "queued", "running", "submitting"].includes(asset.status);
  for (const asset of project.characters || []) {
    if (assetActive(asset)) {
      const views = asset.ref_views || {};
      for (const { id: view } of DRAMA_REF_VIEWS) {
        const jobId = views[view]?.job_id
          || (view === "front" && !Object.keys(views).length ? asset.generation_job_id : "");
        if (!jobId) continue;
        result.push({
          key: `${jobId}:asset:${asset.id}:${view}`,
          jobId,
          projectId: project.id,
          type: "asset",
          assetKind: "character",
          assetView: view,
          targetId: asset.id,
        });
      }
    }
    // 额外造型各自一个生成任务，独立恢复监听。
    for (const look of Array.isArray(asset.looks) ? asset.looks : []) {
      if (!look?.id || !look.generation_job_id) continue;
      if (!["generating", "queued", "running", "submitting"].includes(look.status || "")) continue;
      result.push({
        key: `${look.generation_job_id}:asset:${asset.id}:look:${look.id}`,
        jobId: look.generation_job_id,
        projectId: project.id,
        type: "asset",
        assetKind: "character",
        assetView: "",
        lookId: look.id,
        targetId: asset.id,
      });
    }
  }
  for (const asset of project.scenes || []) {
    if (!assetActive(asset) || !asset.generation_job_id) continue;
    result.push({
      key: `${asset.generation_job_id}:asset:${asset.id}:front`,
      jobId: asset.generation_job_id,
      projectId: project.id,
      type: "asset",
      assetKind: "scene",
      assetView: "front",
      targetId: asset.id,
    });
  }
  for (const extension of project.extensions || []) {
    if (extension.job_id && ["generating", "queued", "running", "submitting"].includes(extension.status)) {
      result.push({
        key: `${extension.job_id}:extension:${extension.id}`,
        jobId: extension.job_id,
        projectId: project.id,
        type: "extension",
        targetId: extension.id,
      });
    }
  }
  for (const shot of project.shots || []) {
    if (shot.job_id && ["generating", "queued", "running", "submitting"].includes(shot.status)) {
      result.push({
        key: `${shot.job_id}:shot:${shot.id}`,
        jobId: shot.job_id,
        projectId: project.id,
        type: "shot",
        targetId: shot.id,
        expectedFingerprint: project.render_fingerprints?.[shot.id] || "",
      });
    }
  }
  // 逐镜渲染（B 方案）由 render_queue 驱动，历史整集 --shots 任务才恢复 render watcher。
  if (
    !(project.render_queue || []).length
    && project.render_job_id
    && ["submitting", "queued", "running"].includes(project.render_status)
  ) {
    result.push({
      key: `${project.render_job_id}:render:${project.id}`,
      jobId: project.render_job_id,
      projectId: project.id,
      type: "render",
      targetId: project.id,
    });
  }
  return result;
}

export const EPISODE_DURATION_OPTIONS = [
  { seconds: 45, label: "45 秒 · 紧凑", shots: 8, minSeconds: 3, maxSeconds: 6 },
  { seconds: 60, label: "60 秒 · 标准", shots: 10, minSeconds: 4, maxSeconds: 8 },
  { seconds: 90, label: "90 秒 · 舒展", shots: 12, minSeconds: 6, maxSeconds: 8 },
];
