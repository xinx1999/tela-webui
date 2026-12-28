import React, { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import Thumb from "../ui/Thumb.jsx";
import { ASPECTS, alignFramesUp, normalizeMegapixels } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { Pagination, usePagination } from "../ui/Pagination.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import {
  composeExtensionPrompt,
  composeShotPrompt,
  DRAMA_QC_REASONS,
  DRAMA_REF_VIEWS,
  dramaShotSeconds,
  normalizeDramaDraftEpisodes,
  planDramaRender,
  recomputeShotChain,
  shotRequiresKeyframe,
} from "./dramaHelpers.js";
import { ThumbImage } from "../ui/ThumbImage.jsx";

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
};

/** Split "剧名·第一集" into { series, episode }. Falls back to a single episode. */
export function DeleteIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M3.5 4.5h9M6.2 4.5V3.3c0-.4.3-.7.7-.7h2.2c.4 0 .7.3.7.7v1.2M4.8 4.5l.5 8.1c0 .4.4.7.8.7h4c.4 0 .7-.3.8-.7l.5-8.1M6.7 7v4.1M9.3 7v4.1"
        fill="none" stroke="currentColor" strokeWidth="1.25"
        strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
  );
}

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
    return window.sessionStorage.getItem(DRAMA_SETTINGS_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

export function rememberSettingsOpen(open) {
  try {
    window.sessionStorage.setItem(DRAMA_SETTINGS_OPEN_KEY, open ? "1" : "0");
  } catch {
    // 本地存储不可用时仅保留本次会话。
  }
}

export function formatUpdatedAt(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const pad = (number) => String(number).padStart(2, "0");
  const sameYear = date.getFullYear() === now.getFullYear();
  const sameDay = sameYear && date.getMonth() === now.getMonth() && date.getDate() === now.getDate();
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameDay) return `今天 ${clock}`;
  return `${sameYear ? "" : `${date.getFullYear()}-`}${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

export const SHOT_BUSY_STATUSES = ["queued", "running", "generating", "submitting"];
export const SHOT_FAILED_STATUSES = ["failed", "canceled", "interrupted"];

export function shotStage(shot) {
  if (!shot) return "draft";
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

export function assetProgressKey(projectId, assetId) {
  return `${projectId}:${assetId}`;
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

export function IssueList({ title, items, tone, emptyText }) {
  const [expanded, setExpanded] = useState(false);
  if (!items || !items.length) return null;
  const limit = 6;
  const shown = expanded ? items : items.slice(0, limit);
  const hidden = items.length - shown.length;
  return (
    <div className={`drama-issue-panel ${tone}`}>
      <strong>{title}</strong>
      <ul>
        {shown.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}
      </ul>
      {items.length > limit ? (
        <button
          type="button"
          className="drama-issue-more"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? "收起" : `还有 ${hidden} 条，展开全部`}
        </button>
      ) : null}
    </div>
  );
}

export function PreflightPanel({ preflight, renderCheck = null, rerunImpact = null, onRefresh }) {
  if (!preflight) return null;
  const { status, errors = [], warnings = [], counts = {}, qc = null } = preflight;
  const qcReasonLabel = (code) => (
    DRAMA_QC_REASONS.find((item) => item.id === code)?.label || code
  );
  const renderIssues = Array.isArray(renderCheck?.issues) ? renderCheck.issues : [];
  const renderErrors = renderIssues.filter((item) => item.severity === "error");
  const issueCount = errors.length + warnings.length + renderIssues.length;
  return (
    <section className="drama-preflight">
      <details className="drama-preflight-fold">
        <summary>
          <span className="eyebrow">PREFLIGHT</span>
          <strong>提交前检查</strong>
          <span className={`drama-status ${PREFLIGHT_STATUS_TONE[status] || "idle"}`}>
            {PREFLIGHT_STATUS_TEXT[status] || status}
          </span>
          {issueCount ? <span className="drama-preflight-issue-count">{issueCount} 项待处理</span> : null}
          <span className="drama-preflight-hint">点击展开</span>
        </summary>
        <div className="drama-preflight-body">
          <div className="drama-preflight-meta">
            <span>{counts.characters || 0} 角色</span>
            <span>{counts.scenes || 0} 场景</span>
            <span>{counts.shots || 0} 分镜</span>
            <span>{counts.extensions || 0} 续写</span>
            <button type="button" className="mini-button" onClick={onRefresh}>重新检查</button>
          </div>
          {qc ? (
            <div className="drama-qc-summary">
              <strong>QC 关卡 · {qc.gate ? (qc.strict ? "全镜关键帧必检" : "高风险关键帧必检") : "已关闭"}</strong>
              <span>已通过 {qc.approved}</span>
              <span>待关键帧核验 {qc.keyframe_pending}</span>
              <span>需修改 {qc.needs_fix}</span>
              <span>累计重抽 {qc.reruns}</span>
              {qc.reason_counts && Object.keys(qc.reason_counts).length ? (
                <span>原因分布：{Object.entries(qc.reason_counts)
                  .map(([code, count]) => `${qcReasonLabel(code)} ${count}`)
                  .join("、")}</span>
              ) : null}
            </div>
          ) : null}
          <IssueList title="必须修复" items={errors} tone="error" />
          <IssueList title="建议确认" items={warnings} tone="warning" />
          {rerunImpact ? (
            <div className="drama-rerun-panel">
              <strong>
                重跑影响 · 预计重新生成 {rerunImpact.pendingCount}/{rerunImpact.total} 镜
              </strong>
              {rerunImpact.pendingCount ? (
                <ul>
                  <li>
                    将生成第 {rerunImpact.first}~{rerunImpact.last} 镜，可复用 {rerunImpact.reusableCount} 镜。
                  </li>
                  <li>衔接镜头的首帧来自上一镜尾帧，上游改动会连带使下游镜头失效。</li>
                </ul>
              ) : (
                <p className="drama-rerun-ok">全部镜头指纹一致，无需重跑。</p>
              )}
            </div>
          ) : null}
          {renderIssues.length ? (
            <div className={`drama-issue-panel ${renderErrors.length ? "error" : "warning"}`}>
              <strong>
                渲染参数检查 · {renderErrors.length ? `${renderErrors.length} 项阻塞` : `${renderIssues.length} 项提示`}
              </strong>
              <ul>
                {renderIssues.map((item, index) => (
                  <li key={`${item.label}-${index}`}>
                    <em>{item.label}</em>：{item.message}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {renderCheck?.loading ? <p className="drama-preflight-ok">正在检查渲染参数…</p> : null}
          {!issueCount && !renderCheck?.loading ? (
            <p className="drama-preflight-ok">项目已就绪，可以提交生成。</p>
          ) : null}
        </div>
      </details>
    </section>
  );
}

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
    if (!assetActive(asset)) continue;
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

export function ScriptPanel({
  script, onChangeScript, onSplit, onAiSplit, aiSplitting, splitCount, onChangeSplitCount, onRenderAll, busy, locked = false, canRender = true,
  onPreviewKeyframes, keyframing, stateCarry, onChangeStateCarry,
  aiPreview, onApplyAiSplit, onReplaceAiSplit, onCancelAiSplit, onCreateMissingAssets = null, onUpdateAiPreviewShot = null, characters = [], scenes = [],
  onAiExpandEpisode, aiEpisodeExpanding = false, canExpandEpisode = false,
  aiEpisodePreview, onApplyAiEpisode, onCancelAiEpisode,
}) {
  const { t } = useI18n();
  const splitCountId = useId();
  const previewShots = Array.isArray(aiPreview?.shots) ? aiPreview.shots : [];
  const episodePreviewShots = Array.isArray(aiEpisodePreview?.shots) ? aiEpisodePreview.shots : [];
  const characterNames = new Map(
    (Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name])
  );
  const splitMissingAssets = aiPreview?.missingAssets || { characters: [], scenes: [] };
  const splitMissingCount = splitMissingAssets.characters.length + splitMissingAssets.scenes.length;
  const sceneNames = new Map(
    (Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name])
  );
  const previewSeconds = previewShots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const episodePreviewSeconds = episodePreviewShots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const splitOriginalShots = Array.isArray(aiPreview?.originalShots) ? aiPreview.originalShots : [];
  const episodeOriginalShots = Array.isArray(aiEpisodePreview?.originalShots) ? aiEpisodePreview.originalShots : [];

  const renderPreviewShot = (shot, index, mode) => {
    const originals = mode === "split" ? splitOriginalShots : episodeOriginalShots;
    const original = originals[index];
    const promptEdited = original ? original.prompt !== shot.prompt : false;
    const secondsEdited = original ? dramaShotSeconds(original) !== dramaShotSeconds(shot) : false;
    const edited = promptEdited || secondsEdited;
    const originalPrompt = original ? String(original.prompt || "") : "";
    return (
      <li key={shot.id || index}>
        <div className="drama-ai-split-index">{String(index + 1).padStart(2, "0")}</div>
        <div className="drama-ai-split-copy">
          <textarea
            className="drama-ai-shot-prompt"
            value={shot.prompt || ""}
            rows={2}
            onChange={(event) => onUpdateAiPreviewShot?.(mode, index, { prompt: event.target.value })}
          />
          {edited ? (
            <div className="drama-ai-shot-diff">
              <span className="drama-ai-shot-diff-label">已修改</span>
              {promptEdited ? <p title={originalPrompt}>原始提示：{originalPrompt.length > 90 ? `${originalPrompt.slice(0, 90)}…` : originalPrompt}</p> : null}
              {secondsEdited ? <p>原始时长：{dramaShotSeconds(original).toFixed(1)} 秒</p> : null}
            </div>
          ) : null}
          <div className="drama-ai-shot-meta">
            <label className="drama-ai-shot-seconds">
              <span>时长</span>
              <input
                type="number"
                min="0.5"
                max="60"
                step="0.5"
                value={Number(dramaShotSeconds(shot)) || 0}
                onChange={(event) => onUpdateAiPreviewShot?.(mode, index, { seconds: Number(event.target.value) || 0 })}
              />
              <span>秒</span>
            </label>
            {(shot.character_ids || []).map((characterId) => (
              characterNames.get(characterId) ? (
                <span key={characterId}>{characterNames.get(characterId)}</span>
              ) : null
            ))}
            {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
          </div>
        </div>
      </li>
    );
  };
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">SCRIPT</span>
          <h2>剧本</h2>
          <p>粘贴完整剧本，或用分隔符（空行加 --- / ===）划分场次，一键拆成分镜；也可手动维护分镜台。</p>
        </div>
        <div className="drama-section-actions">
          <label
            className={`drama-split-count${locked ? " is-disabled" : ""}`}
            htmlFor={splitCountId}
          >
            <span className="drama-split-count-label">镜头数</span>
            <input
              type="number"
              min="1"
              max="12"
              inputMode="numeric"
              aria-label={t("镜头数")}
              value={splitCount}
              disabled={locked}
              onChange={(event) => onChangeSplitCount(Number(event.target.value) || 1)}
              id={splitCountId} />
            <span className="drama-split-count-unit" aria-hidden="true">镜</span>
          </label>
          <button type="button" className="mini-button accent-outline" onClick={onSplit} disabled={locked || !script.trim()}>
            拆分为分镜
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiSplit}
            disabled={locked || !script.trim() || aiSplitting}
            title="调用已配置的 AI 模型，按角色和场景智能拆解为结构化分镜"
          >
            {aiSplitting ? "AI 拆解中…" : "AI 智能拆解"}
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiExpandEpisode}
            disabled={locked || !canExpandEpisode || aiEpisodeExpanding}
            title={
              canExpandEpisode
                ? "根据系列规划、上一集钩子和剧情状态，先生成本集剧本与分镜预览"
                : "当前短剧没有可用的分集规划，请先使用 AI 帮我起稿"
            }
          >
            {aiEpisodeExpanding ? "AI 扩写中…" : "AI 扩写本集"}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={onPreviewKeyframes}
            disabled={locked || busy || keyframing || !script.trim()}
            title="先为每个分镜出一张静帧，确认角色与风格一致后再渲染视频"
          >
            {keyframing ? "试拍中…" : "批量试拍关键帧"}
          </button>
          <button type="button" className="button model-path-button" onClick={onRenderAll} disabled={locked || busy || !canRender}>
            {busy ? "提交中…" : "生成短剧成片"}
          </button>
        </div>
      </header>
      <div className="drama-script-wrap">
        <textarea
          className="drama-script-input"
          rows="16"
          value={script}
          disabled={locked}
          placeholder={"例如：\n场景一 · 雨夜街道\n林默撑伞走来，镜头从背后跟入，街灯在湿地面上拉出长影……\n\n---\n\n场景二 · 屋内\n林默放下伞，抬头，暖光从窗侧打在脸上。"}
          onChange={(event) => onChangeScript(event.target.value)}
        />
      </div>
      <p className="drama-script-hint">
        已写入 {script.length} 字。手动拆分和确认后的 AI 拆解都会追加到分镜台末尾；AI 结果会先展示预览，不会直接改动现有镜头。
      </p>
      {previewShots.length ? (
        <section className="drama-ai-split-preview" aria-label="AI 分镜拆解预览">
          <header>
            <div>
              <span className="eyebrow">AI STORYBOARD PREVIEW</span>
              <strong>AI 拆解预览 · {previewShots.length} 镜</strong>
              <p>
                约 {previewSeconds.toFixed(1)} 秒，确认前不会修改现有分镜。
                {aiPreview?.model ? ` 模型：${aiPreview.model}` : ""}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => onCancelAiSplit?.()}
              disabled={locked || busy}
              aria-label="放弃 AI 拆解预览"
            >
              ×
            </button>
          </header>
          {splitMissingCount ? (
            <div className="drama-ai-missing-assets">
              <strong>待创建资产</strong>
              <div>
                {splitMissingAssets.characters.map((name) => <span key={name}>角色 · {name}</span>)}
                {splitMissingAssets.scenes.map((name) => <span key={name}>场景 · {name}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("split")}
                disabled={locked || busy}
              >
                创建并绑定缺失资产
              </button>
            </div>
          ) : null}
          <ol className="drama-ai-split-list">
            {previewShots.map((shot, index) => renderPreviewShot(shot, index, "split"))}
          </ol>
          <footer>
            <button
              type="button"
              className="mini-button"
              onClick={() => onCancelAiSplit?.()}
              disabled={locked || busy}
            >
              放弃预览
            </button>
            {onReplaceAiSplit ? (
              <button
                type="button"
                className="mini-button danger-text"
                onClick={() => onReplaceAiSplit?.()}
                disabled={locked || busy}
              >
                替换现有分镜
              </button>
            ) : null}
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiSplit?.()}
              disabled={locked || busy}
            >
              确认追加到分镜
            </button>
          </footer>
        </section>
      ) : null}
      {episodePreviewShots.length ? (
        <section className="drama-ai-episode-preview" aria-label={t("AI 本集扩写预览")}>
          <header>
            <div>
              <span className="eyebrow">AI EPISODE PREVIEW</span>
              <strong>
                第 {aiEpisodePreview.episodeNumber || 1} 集扩写预览
                {aiEpisodePreview.title ? ` · ${aiEpisodePreview.title}` : ""}
              </strong>
              <p>
                {String(aiEpisodePreview.script || "").length} 字剧本，{episodePreviewShots.length} 个分镜，
                约 {episodePreviewSeconds.toFixed(1)} 秒；确认前不会修改本集。
                {aiEpisodePreview.model ? ` 模型：${aiEpisodePreview.model}` : ""}
              </p>
            </div>
            <button
              type="button"
              className="icon-button"
              onClick={() => onCancelAiEpisode?.()}
              disabled={locked || busy}
              aria-label={t("放弃 AI 本集扩写预览")}
            >
              ×
            </button>
          </header>
          {(aiEpisodePreview?.missingAssets?.characters.length
            + aiEpisodePreview?.missingAssets?.scenes.length) ? (
            <div className="drama-ai-missing-assets">
              <strong>待创建资产</strong>
              <div>
                {(aiEpisodePreview?.missingAssets?.characters || []).map((name) => <span key={name}>角色 · {name}</span>)}
                {(aiEpisodePreview?.missingAssets?.scenes || []).map((name) => <span key={name}>场景 · {name}</span>)}
              </div>
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={() => onCreateMissingAssets?.("episode")}
                disabled={locked || busy}
              >
                创建并绑定缺失资产
              </button>
            </div>
          ) : null}
          <div className="drama-ai-episode-script">
            <span>剧本预览</span>
            <pre>{aiEpisodePreview.script}</pre>
          </div>
          <ol className="drama-ai-split-list">
            {episodePreviewShots.map((shot, index) => renderPreviewShot(shot, index, "episode"))}
          </ol>
          <footer>
            <button
              type="button"
              className="mini-button"
              onClick={() => onCancelAiEpisode?.()}
              disabled={locked || busy}
            >
              放弃预览
            </button>
            <button
              type="button"
              className="button model-path-button"
              onClick={() => onApplyAiEpisode?.()}
              disabled={locked || busy}
            >
              确认应用到本集
            </button>
          </footer>
        </section>
      ) : null}
      <div className="drama-state-carry">
        <label className="drama-wide-field" htmlFor="drama-state-carry-input">
          <span>剧情状态承接（全剧共享，自动注入每集每镜）</span>
          <textarea
            id="drama-state-carry-input"
            className="drama-state-carry-input"
            rows="3"
            value={stateCarry || ""}
            disabled={locked}
            placeholder={"例如：从第三集起凌霜左肩受伤、改穿黑色风衣；时间是深夜；苏屿已知道她的真实身份。"}
            onChange={(event) => onChangeStateCarry?.(event.target.value)}
          />
        </label>
        <p className="drama-script-hint">填写跨集要延续的状态（伤势、服装、时间、关系进展），所有分镜和续写会自动带上，避免剧情凭空跳跃。</p>
      </div>
    </section>
  );
}

export const EPISODE_DURATION_OPTIONS = [
  { seconds: 45, label: "45 秒 · 紧凑", shots: 8, minSeconds: 3, maxSeconds: 6 },
  { seconds: 60, label: "60 秒 · 标准", shots: 10, minSeconds: 4, maxSeconds: 8 },
  { seconds: 90, label: "90 秒 · 舒展", shots: 12, minSeconds: 6, maxSeconds: 8 },
];

export function AiDramaDraftDialog({
  open, onClose, onGenerate, onCreate, validateTitle,
}) {
  const { t } = useI18n();
  const stylePresets = [
    ["3D 半写实", "3D 半写实"],
    ["电影写实", "电影写实"],
    ["国漫 3D", "国漫 3D"],
    ["二次元", "二次元"],
    ["暗黑悬疑", "暗黑悬疑"],
    ["custom", "自定义风格"],
  ];
  const [idea, setIdea] = useState("");
  const [episodeCount, setEpisodeCount] = useState(10);
  const [episodeSeconds, setEpisodeSeconds] = useState(60);
  const [stylePreset, setStylePreset] = useState("3D 半写实");
  const [customStyle, setCustomStyle] = useState("");
  const [genre, setGenre] = useState("");
  const [aspect, setAspect] = useState("9:16");
  const [draft, setDraft] = useState(null);
  const [model, setModel] = useState("");
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  const ideaId = useId();
  const styleId = useId();
  const customStyleId = useId();
  const genreId = useId();
  const aspectId = useId();
  const durationId = useId();
  const episodeCountId = useId();
  const titleId = useId();
  const ideaRef = useRef(null);
  const working = busy || creating;
  const trapRef = useFocusTrap(open, () => {
    if (!working) onClose?.();
  });

  useEffect(() => {
    if (!open) return undefined;
    setIdea("");
    setEpisodeCount(10);
    setEpisodeSeconds(60);
    setStylePreset("3D 半写实");
    setCustomStyle("");
    setGenre("");
    setAspect("9:16");
    setDraft(null);
    setModel("");
    setTitle("");
    setBusy(false);
    setCreating(false);
    setError("");
    const timer = window.setTimeout(() => ideaRef.current?.focus(), 40);
    return () => window.clearTimeout(timer);
  }, [open]);

  if (!open) return null;

  const cleanTitle = String(title || "").trim();
  const plannedEpisodeCount = Math.min(30, Math.max(1, Math.trunc(Number(episodeCount) || 1)));
  const durationPreset = EPISODE_DURATION_OPTIONS.find(
    (item) => item.seconds === Number(episodeSeconds)
  ) || EPISODE_DURATION_OPTIONS[1];
  const plannedTotalMinutes = Number(
    ((plannedEpisodeCount * durationPreset.seconds) / 60).toFixed(1)
  );
  const effectiveStyle = stylePreset === "custom"
    ? String(customStyle || "").trim()
    : stylePreset;
  const titleError = !cleanTitle
    ? "请输入短剧名称。"
    : (cleanTitle.length > 60
      ? "名称请控制在 60 字以内。"
      : String(typeof validateTitle === "function" ? validateTitle(cleanTitle) || "" : ""));

  const generateDraft = async () => {
    const cleanIdea = String(idea || "").trim();
    if (!cleanIdea || working) {
      if (!cleanIdea) setError("请先写一句故事创意。");
      return;
    }
    setBusy(true);
    setDraft(null);
    setError("");
    try {
      const result = await onGenerate({
        idea: cleanIdea,
        episode_count: plannedEpisodeCount,
        episode_seconds: durationPreset.seconds,
        shots_per_episode: durationPreset.shots,
        style: effectiveStyle,
        genre: String(genre || "").trim(),
        aspect,
      });
      const nextDraft = result?.draft;
      if (!nextDraft || !Array.isArray(nextDraft.shots) || !nextDraft.shots.length) {
        throw new Error("AI 没有返回可用的短剧草稿，请重试。");
      }
      setDraft(nextDraft);
      setTitle(String(nextDraft.title || "").slice(0, 60));
      setModel(String(result.model || ""));
    } catch (generateError) {
      setError(generateError?.message || "AI 起稿失败，请重试。");
    } finally {
      setBusy(false);
    }
  };

  const createDraft = async () => {
    if (!draft || titleError || working) return;
    setCreating(true);
    setError("");
    try {
      await onCreate({ title: cleanTitle, draft });
    } catch (createError) {
      setError(createError?.message || "创建短剧失败，请重试。");
    } finally {
      setCreating(false);
    }
  };

  const characters = Array.isArray(draft?.characters) ? draft.characters : [];
  const scenes = Array.isArray(draft?.scenes) ? draft.scenes : [];
  const shots = Array.isArray(draft?.shots) ? draft.shots : [];
  const episodes = draft ? normalizeDramaDraftEpisodes(draft) : [];
  const characterNames = new Map(characters.map((item) => [item.id, item.name]));
  const sceneNames = new Map(scenes.map((item) => [item.id, item.name]));
  const totalSeconds = shots.reduce(
    (sum, shot) => sum + dramaShotSeconds(shot),
    0,
  );
  const targetEpisodeSeconds = Number(draft?.episode_seconds) || 0;

  return (
    <div
      className="modal-backdrop drama-prompt-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !working) onClose?.();
      }}
    >
        <section
        ref={trapRef}
        className="modal-card drama-prompt-card drama-ai-draft-card"
        role="dialog"
        aria-modal="true"
          aria-label={t("AI 帮我起稿")}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <div>
            <span className="eyebrow">DRAMA STUDIO · AI DRAFT</span>
            <h2>AI 帮我起稿</h2>
            <p>先规划整部短剧和第一集详细分镜；确认后才会创建系列与分集项目。</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onClose?.()} disabled={working} aria-label={t("关闭")}>
            ×
          </button>
        </header>

        {!draft ? (
          <form
            className="drama-prompt-body drama-ai-draft-form"
            onSubmit={(event) => {
              event.preventDefault();
              generateDraft();
            }}
          >
            <div className="drama-prompt-lead">
              <span className="drama-prompt-mark" aria-hidden="true">✦</span>
              <span>只需写故事想法，不需要写模型提示词。角色名和场景会由 AI 统一整理。</span>
            </div>
            <label className="form-field drama-ai-text-field" htmlFor={ideaId}>
              <span>故事创意</span>
              <textarea
                id={ideaId}
                ref={ideaRef}
                data-autofocus="true"
                rows="6"
                maxLength={2000}
                value={idea}
                disabled={working}
                  placeholder={t("例如：一名被停职的刑警在雨夜收到自己声音打来的电话，对方预告下一场命案……")}
                onChange={(event) => setIdea(event.target.value)}
              />
            </label>
            <div className="drama-ai-draft-options drama-ai-draft-options-plan">
              <label htmlFor={episodeCountId}>
                <span>集数</span>
                <input
                  id={episodeCountId}
                  type="number"
                  min="1"
                  max="30"
                  value={episodeCount}
                  disabled={working}
                  onChange={(event) => setEpisodeCount(Math.min(
                    30,
                    Math.max(1, Math.trunc(Number(event.target.value) || 1))
                  ))}
                />
              </label>
              <label htmlFor={durationId}>
                <span>每集时长</span>
                <Select
                  id={durationId}
                  size="sm"
                  value={String(durationPreset.seconds)}
                  disabled={working}
                  onChange={(event) => setEpisodeSeconds(Number(event.target.value) || 60)}
                >
                  {EPISODE_DURATION_OPTIONS.map((option) => (
                    <option key={option.seconds} value={option.seconds}>{option.label}</option>
                  ))}
                </Select>
              </label>
              <label htmlFor={aspectId}>
                <span>画面比例</span>
                <Select
                  id={aspectId}
                  size="sm"
                  value={aspect}
                  disabled={working}
                  onChange={(event) => setAspect(event.target.value)}
                >
                  {ASPECTS.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
              </label>
              <label htmlFor={styleId}>
                <span>视觉风格</span>
                <Select
                  id={styleId}
                  size="sm"
                  value={stylePreset}
                  disabled={working}
                  onChange={(event) => setStylePreset(event.target.value)}
                >
                  {stylePresets.map(([value, label]) => (
                    <option key={value} value={value}>{label}</option>
                  ))}
                </Select>
              </label>
              <label className="drama-ai-draft-genre-field" htmlFor={genreId}>
                <span>题材与时代（可选）</span>
                <input
                  id={genreId}
                  value={genre}
                  maxLength={400}
                  disabled={working}
                  placeholder={t("例如：古装权谋、现代都市、民国悬疑")}
                  onChange={(event) => setGenre(event.target.value)}
                />
              </label>
              {stylePreset === "custom" ? (
                <label className="drama-ai-draft-custom-style" htmlFor={customStyleId}>
                  <span>自定义风格</span>
                  <input
                    id={customStyleId}
                    value={customStyle}
                    maxLength={600}
                    disabled={working}
                    placeholder={t("例如：冷色雨夜、低饱和胶片质感")}
                    onChange={(event) => setCustomStyle(event.target.value)}
                  />
                </label>
              ) : null}
            </div>
            <p className="drama-ai-draft-scale">
              {plannedEpisodeCount} 集 × 约 {durationPreset.seconds} 秒 ≈ {plannedTotalMinutes} 分钟；每集约 {durationPreset.shots} 镜（单镜 {durationPreset.minSeconds}–{durationPreset.maxSeconds} 秒）；本次先生成第一集详细分镜。
            </p>
            <p className="drama-script-hint">AI 只负责起稿，不会直接生成视频，也不会改动已有短剧。</p>
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </form>
        ) : (
          <div className="drama-prompt-body drama-ai-draft-result">
            <div className="drama-ai-draft-summary">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <strong>{draft.logline || "已生成短剧草稿"}</strong>
                <div className="drama-ai-draft-plan-meta">
                  {draft.genre ? <span>{draft.genre}</span> : null}
                  {draft.style ? <span>{draft.style}</span> : null}
                  {draft.aspect ? <span>{draft.aspect}</span> : null}
                </div>
              </div>
              <div className="drama-ai-draft-stats">
                <span>{episodes.length} 集</span>
                <span>{characters.length} 个角色</span>
                <span>{scenes.length} 个场景</span>
                <span>首集 {shots.length} 个镜头</span>
                <span>首集约 {totalSeconds.toFixed(1)} 秒</span>
                {targetEpisodeSeconds ? <span>目标 {targetEpisodeSeconds} 秒/集</span> : null}
              </div>
            </div>

            <label className="form-field drama-ai-text-field" htmlFor={titleId}>
              <span>短剧名称</span>
              <input
                id={titleId}
                value={title}
                maxLength={60}
                disabled={working}
                aria-invalid={Boolean(titleError)}
                onChange={(event) => setTitle(event.target.value)}
              />
            </label>
            {titleError ? <small className="drama-prompt-error">{titleError}</small> : null}

            <section className="drama-ai-draft-episodes" aria-label={t("分集规划")}>
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>分集规划</strong>
                  <span>共 {episodes.length} 集，后续分集先保留剧情梗概与结尾钩子</span>
                </div>
                <span>本次只生成第一集详细分镜</span>
              </div>
              <div className="drama-ai-draft-episode-list">
                {episodes.map((episode, index) => (
                  <article
                    key={episode.number}
                    className={`drama-ai-draft-episode${index === 0 ? " is-current" : ""}`}
                  >
                    <header>
                      <strong>第 {episode.number} 集</strong>
                      <span>{index === 0 ? `首集 · ${shots.length} 镜` : "已规划梗概"}</span>
                    </header>
                    {episode.title && episode.title !== `第${episode.number}集` ? (
                      <h4>{episode.title}</h4>
                    ) : null}
                    <p>{episode.synopsis || "暂无分集梗概，进入项目后可以继续补全。"}</p>
                    {episode.hook ? (
                      <div className="drama-ai-draft-hook">
                        <span>结尾钩子</span>
                        <p>{episode.hook}</p>
                      </div>
                    ) : null}
                  </article>
                ))}
              </div>
            </section>

            {characters.length || scenes.length ? (
              <div className="drama-ai-draft-assets">
                {characters.length ? (
                  <div>
                    <span>角色</span>
                    <p>{characters.map((item) => item.name).join("、")}</p>
                  </div>
                ) : null}
                {scenes.length ? (
                  <div>
                    <span>场景</span>
                    <p>{scenes.map((item) => item.name).join("、")}</p>
                  </div>
                ) : null}
              </div>
            ) : null}

            <section className="drama-ai-draft-shots">
              <div className="drama-ai-draft-section-head">
                <div>
                  <strong>第一集分镜</strong>
                  <span>进入项目后可直接修改提示词、台词、角色和场景</span>
                </div>
                <span>
                  {shots.length} 镜 · 约 {totalSeconds.toFixed(1)} 秒
                  {targetEpisodeSeconds ? ` / 目标 ${targetEpisodeSeconds} 秒` : ""}
                </span>
              </div>
              <div className="drama-ai-draft-shot-list" aria-label={t("AI 分镜预览")}>
                {shots.map((shot, index) => (
                  <article key={shot.id || index} className="drama-ai-draft-shot">
                    <header>
                      <strong>镜头 {index + 1}</strong>
                      <span>{dramaShotSeconds(shot).toFixed(1)} 秒</span>
                    </header>
                    <p>{shot.prompt}</p>
                    <div>
                      {(shot.character_ids || []).map((characterId) => (
                        characterNames.get(characterId) ? (
                          <span key={characterId}>{characterNames.get(characterId)}</span>
                        ) : null
                      ))}
                      {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
                    </div>
                  </article>
                ))}
              </div>
            </section>
            {model ? <p className="drama-ai-draft-model">生成模型：{model}</p> : null}
            {error ? <div className="drama-ai-draft-error" role="alert">{error}</div> : null}
          </div>
        )}

        <footer className="modal-actions">
          {!draft ? (
            <>
              <button type="button" className="button secondary-button" onClick={() => onClose?.()} disabled={working}>
                取消
              </button>
              <button type="button" className="button model-path-button" onClick={generateDraft} disabled={working || !idea.trim()}>
                {busy ? "AI 正在起稿…" : "生成短剧草稿"}
              </button>
            </>
          ) : (
            <>
              <button type="button" className="button secondary-button" onClick={() => setDraft(null)} disabled={working}>
                返回修改
              </button>
              <button type="button" className="button secondary-button" onClick={generateDraft} disabled={working}>
                {busy ? "重新生成中…" : "重新生成"}
              </button>
              <button type="button" className="button model-path-button" onClick={createDraft} disabled={working || Boolean(titleError)}>
                {creating
                  ? "正在创建…"
                  : (episodes.length > 1 ? `创建 ${episodes.length} 集短剧` : "创建并查看剧本")}
              </button>
            </>
          )}
        </footer>
      </section>
    </div>
  );
}

export function NamePromptDialog({
  open, title, eyebrow, label, placeholder, value, onChange, onConfirm, onCancel, confirmLabel, busy,
  lead = "新建后会进入创作详情，可继续添加角色、场景与分镜。",
  validate,
  inherit = false, onInheritChange, inheritLabel = "",
}) {
  const { t } = useI18n();
  const inputRef = useRef(null);
  const inheritId = useId();
  const trapRef = useFocusTrap(open, () => {
    if (!busy) onCancel?.();
  });
  const trimmed = String(value || "").trim();
  const customError = typeof validate === "function" ? String(validate(trimmed) || "") : "";
  const error = !trimmed
    ? "请输入名称。"
    : (trimmed.length > 60 ? "名称请控制在 60 字以内。" : customError);

  useEffect(() => {
    if (!open) return undefined;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  if (!open) return null;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (busy || error) return;
    onConfirm?.();
  };

  return (
    <div
      className="modal-backdrop drama-prompt-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel?.();
      }}
    >
      <section
        ref={trapRef}
        className="modal-card drama-prompt-card"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <div>
            {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
            <h2>{title}</h2>
            <p>给这部短剧起一个名字，方便在项目列表里识别与切换。</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onCancel?.()} disabled={busy} aria-label={t("关闭")}>
            ×
          </button>
        </header>

        <form className="drama-prompt-body" onSubmit={handleSubmit}>
          <div className="drama-prompt-lead">
            <span className="drama-prompt-mark" aria-hidden="true">▶</span>
            <span>{lead}</span>
          </div>
          <label className="form-field drama-prompt-field" htmlFor="drama-name-input">
            <span>{label}</span>
            <div className={`drama-prompt-input-wrap${error ? " invalid" : ""}`}>
              <span className="drama-prompt-input-icon" aria-hidden="true">✎</span>
              <input
                id="drama-name-input"
                ref={inputRef}
                data-autofocus="true"
                value={value}
                placeholder={placeholder}
                onChange={(event) => onChange(event.target.value)}
                disabled={busy}
                maxLength={60}
                autoComplete="off"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "drama-name-error" : "drama-name-count"}
              />
            </div>
          </label>
          {error ? (
            <small id="drama-name-error" className="drama-prompt-error">{error}</small>
          ) : null}
          <div className="drama-prompt-meta">
            <span id="drama-name-count" className="drama-prompt-count">
              已输入 {trimmed.length} / 60 字
            </span>
            <span className="drama-prompt-hint">名称会作为项目标题，创建后可随时修改。</span>
          </div>
          {inheritLabel ? (
            <label className="drama-inherit-row" htmlFor={inheritId}>
              <input
                type="checkbox"
                checked={inherit}
                onChange={(event) => onInheritChange?.(event.target.checked)}
                disabled={busy}
                id={inheritId} />
              <span>
                <strong>继承上一集资产</strong>
                <small>{inheritLabel}</small>
              </span>
            </label>
          ) : null}
        </form>

        <footer className="modal-actions">
          <button type="button" className="button secondary-button" onClick={() => onCancel?.()} disabled={busy}>
            取消
          </button>
          <button
            type="button"
            className="button model-path-button"
            onClick={handleSubmit}
            disabled={busy || Boolean(error)}
          >
            {busy ? "创建中…" : confirmLabel}
          </button>
        </footer>
      </section>
    </div>
  );
}

export function FilterChips({ options, value, onChange, ariaLabel = "状态筛选" }) {
  return (
    <div className="drama-filter-chips" role="tablist" aria-label={ariaLabel}>
      {options.map(([id, label, count]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          className={`drama-filter-chip${value === id ? " active" : ""}`}
          onClick={() => onChange(id)}
        >
          {label}<span>{count}</span>
        </button>
      ))}
    </div>
  );
}

export function SeriesCard({ series, onOpen, onDelete }) {
  const episodes = series.episodes || [];
  const first = episodes[0] || {};
  const previewUrl = episodes.find((item) => item.render_output_url)?.render_output_url
    || episodes.find((item) => (item.shots || []).some((shot) => shot.output_url))?.shots.find((shot) => shot.output_url)?.output_url
    || "";
  const totalSeconds = episodes.reduce((sum, item) => sum + (item.shots || []).reduce(
    (inner, shot) => inner + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  ), 0) / 24;
  const rendered = episodes.filter((item) => ["rendered", "completed"].includes(item.status)).length;
  const latestUpdated = episodes.reduce((latest, item) => (
    String(item.updated_at || "") > String(latest || "") ? item.updated_at : latest
  ), "");
  const handleKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(series.name);
    }
  };
  return (
    <article
      className="drama-series-card"
      role="button"
      tabIndex={0}
      aria-label={`打开短剧 ${series.name}`}
      onClick={() => onOpen(series.name)}
      onKeyDown={handleKeyDown}
    >
      <div className="drama-series-cover">
        {previewUrl ? (
          <video src={previewUrl} preload="metadata" muted playsInline />
        ) : (
          <div className="drama-series-cover-placeholder">
            <span className="drama-series-cover-mark">▶</span>
            <strong>{series.name}</strong>
          </div>
        )}
        <span className="drama-series-count">{episodes.length} 集</span>
        {onDelete ? (
          <button
            type="button"
            className="drama-card-delete drama-series-delete"
            onClick={(event) => { event.stopPropagation(); onDelete(series); }}
            title="删除整部短剧"
            aria-label={`删除短剧 ${series.name}`}
          ><DeleteIcon /></button>
        ) : null}
      </div>
      <div className="drama-series-body">
        <div className="drama-series-title">
          <h3>{series.name}</h3>
          <span>查看分集 ›</span>
        </div>
        <div className="drama-series-meta">
          <span>{first.aspect || "—"} · {first.megapixels || "—"} MP</span>
          <span>{totalSeconds.toFixed(0)} 秒总时长</span>
          {rendered ? <span className="ok">已成片 {rendered} 集</span> : null}
          {latestUpdated ? <span className="drama-updated-at">更新 {formatUpdatedAt(latestUpdated)}</span> : null}
        </div>
      </div>
    </article>
  );
}

export function DramaSeriesHome({ series, onCreate, onAiCreate, onOpen, onDelete, onRefresh, refreshing }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const totalEpisodes = series.reduce((sum, item) => sum + item.episodes.length, 0);
  const stageCounts = series.reduce((acc, item) => {
    const stage = seriesStage(item);
    acc[stage] = (acc[stage] || 0) + 1;
    return acc;
  }, {});
  const filtered = statusFilter === "all"
    ? series
    : series.filter((item) => seriesStage(item) === statusFilter);
  const pager = usePagination(filtered, { resetKey: statusFilter });
  return (
    <>
      <header className="drama-list-head">
        <div>
          <span className="eyebrow">DRAMA STUDIO</span>
          <h1>我的短剧</h1>
          <p>{series.length} 部短剧 · {totalEpisodes} 集 · 点击剧集查看分集</p>
        </div>
        <div className="drama-list-actions">
          {onAiCreate ? (
            <button type="button" className="button secondary-button drama-ai-entry" onClick={onAiCreate}>
              ✦ AI 帮我起稿
            </button>
          ) : null}
          <button type="button" className="button model-path-button" onClick={onCreate}>＋ 新建短剧</button>
          <button type="button" className="button secondary-button" onClick={onRefresh} disabled={refreshing}>刷新</button>
        </div>
      </header>
      {series.length ? (
        <>
          <FilterChips
            ariaLabel="按短剧状态筛选"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              ["all", "全部", series.length],
              ["done", "已成片", stageCounts.done || 0],
              ["busy", "制作中", stageCounts.busy || 0],
              ["failed", "有失败", stageCounts.failed || 0],
              ["draft", "草稿", stageCounts.draft || 0],
            ]}
          />
          {filtered.length ? (
            <>
              <div className="drama-series-grid">
                {pager.pageItems.map((item) => (
                  <SeriesCard key={item.name} series={item} onOpen={onOpen} onDelete={onDelete} />
                ))}
              </div>
              {pager.total > pager.pageSize ? (
                <Pagination
                  className="drama-pager"
                  page={pager.page}
                  pageSize={pager.pageSize}
                  total={pager.total}
                  unit="部短剧"
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state drama-list-empty">
              <strong>没有符合筛选的短剧</strong>
              <span>当前状态筛选下没有匹配的短剧，试试切换到其他状态。</span>
              <button type="button" className="mini-button" onClick={() => setStatusFilter("all")}>查看全部短剧</button>
            </div>
          )}
        </>
      ) : (
        <div className="drama-empty-state drama-list-empty">
          <strong>还没有短剧</strong>
          <span>让 AI 从一句创意搭出人物、场景和分镜草稿，也可以从空白项目开始。</span>
          <div className="drama-empty-actions">
            {onAiCreate ? (
              <button type="button" className="button model-path-button" onClick={onAiCreate}>
                ✦ AI 帮我起稿
              </button>
            ) : null}
            <button type="button" className="button secondary-button" onClick={onCreate}>＋ 新建空白短剧</button>
          </div>
        </div>
      )}
    </>
  );
}

export function EpisodeCard({ project, onOpen, onDelete }) {
  const { t } = useI18n();
  const shots = project.shots || [];
  const shotCount = shots.length;
  const totalFrames = shots.reduce(
    (sum, shot) => sum + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  );
  const duration = totalFrames / 24;
  // B8：优先该集第一镜成片（按 jobId 请求 2x 缩略图），无成片则回退首个角色参考图。
  const firstRenderedShot = shots.find((shot) => shot.job_id && shot.output_url)
    || shots.find((shot) => shot.output_url);
  const firstCharacter = (project.characters || []).find((item) => item.ref_url);
  const thumbJobId = firstRenderedShot?.job_id || "";
  const thumbSrc = thumbJobId ? "" : (firstRenderedShot?.output_url || firstCharacter?.ref_url || "");
  const doneCount = shots.filter((shot) => shotStage(shot) === "done").length;
  const busyCount = shots.filter((shot) => shotStage(shot) === "busy").length;
  const failedCount = shots.filter((shot) => shotStage(shot) === "failed").length;
  const renderState = busyCount || SHOT_BUSY_STATUSES.includes(project.status)
    ? { key: "running", text: t("生成中") }
    : failedCount || SHOT_FAILED_STATUSES.includes(project.status)
      ? { key: "failed", text: t("有失败") }
      : shotCount > 0 && doneCount === shotCount
        ? { key: "done", text: t("已成片") }
        : doneCount > 0
          ? { key: "ready", text: t("制作中") }
          : { key: "draft", text: t("草稿") };
  const progressPercent = shotCount > 0 ? Math.round((doneCount / shotCount) * 100) : 0;
  const updatedLabel = formatUpdatedAt(project.updated_at);
  const handleKeyDown = (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onOpen(project.id);
    }
  };
  return (
    <article
      className="drama-episode-card"
      role="button"
      tabIndex={0}
      aria-label={`${t("进入")} ${project.episodeLabel}`}
      onClick={() => onOpen(project.id)}
      onKeyDown={handleKeyDown}
    >
      <div className="drama-episode-cover">
        <Thumb
          jobId={thumbJobId}
          src={thumbSrc}
          alt={`${project.episodeLabel} ${t("成片缩略图")}`}
          width={220}
          className="drama-episode-thumb"
          placeholderText={t("尚无成片")}
        />
        <span className={`drama-status ${statusTone(project.status)}`}>
          <span className="drama-status-dot" data-state={renderState.key} aria-hidden="true" />
          {renderState.text}
        </span>
      </div>
      <div className="drama-episode-info">
        <strong>{project.episodeLabel}</strong>
        <small>{shotCount} {t("镜")} · {duration.toFixed(1)} {t("秒")}</small>
        <div
          className="drama-episode-progress"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={shotCount}
          aria-valuenow={doneCount}
          aria-label={t("已生成 {done} / {total} 镜", { done: doneCount, total: shotCount })}
        >
          <span
            className="drama-episode-progress-track"
            aria-hidden="true"
            style={{ flex: 1, height: 4, borderRadius: 999, background: "var(--border)", overflow: "hidden" }}
          >
            <span
              className="drama-episode-progress-fill"
              style={{ display: "block", height: "100%", width: `${progressPercent}%`, background: "var(--accent)" }}
            />
          </span>
          <span>{t("已生成 {done} / {total} 镜", { done: doneCount, total: shotCount })}</span>
        </div>
        {updatedLabel ? <small className="drama-episode-updated">{t("更新")} {updatedLabel}</small> : null}
      </div>
      {onDelete ? (
        <button
          type="button"
          className="drama-card-delete drama-episode-delete"
          onClick={(event) => { event.stopPropagation(); onDelete(project); }}
          title={t("删除本集")}
          aria-label={`${t("删除本集")} ${project.episodeLabel}`}
        ><DeleteIcon /></button>
      ) : null}
    </article>
  );
}

export function DramaEpisodes({ seriesName, episodes, onOpen, onBack, onCreateEpisode, onDelete, onRefresh, refreshing }) {
  const [statusFilter, setStatusFilter] = useState("all");
  const ordered = [...episodes].sort(
    (a, b) => episodeNumber(a.episodeLabel) - episodeNumber(b.episodeLabel)
  );
  const stageCounts = ordered.reduce((acc, item) => {
    const stage = episodeStage(item);
    acc[stage] = (acc[stage] || 0) + 1;
    return acc;
  }, {});
  const filtered = statusFilter === "all"
    ? ordered
    : ordered.filter((item) => episodeStage(item) === statusFilter);
  const pager = usePagination(filtered, {
    resetKey: `${seriesName}|${statusFilter}`,
    sizeResetKey: seriesName,
  });
  const renderedCount = ordered.filter((item) => episodeStage(item) === "done").length;
  return (
    <>
      <header className="drama-list-head drama-episodes-head">
        <div>
          <button type="button" className="mini-button drama-back-link" onClick={onBack}>← 全部短剧</button>
          <span className="eyebrow">EPISODES</span>
          <h1>{seriesName}</h1>
          <p>{episodes.length} 集{renderedCount ? ` · 已成片 ${renderedCount} 集` : ""} · 点击分集进入角色、场景与分镜编辑</p>
        </div>
        <div className="drama-list-actions">
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>＋ 新建一集</button>
          <button type="button" className="button secondary-button" onClick={onRefresh} disabled={refreshing}>刷新</button>
        </div>
      </header>
      {ordered.length ? (
        <>
          <FilterChips
            ariaLabel="按分集状态筛选"
            value={statusFilter}
            onChange={setStatusFilter}
            options={[
              ["all", "全部", ordered.length],
              ["done", "已成片", stageCounts.done || 0],
              ["busy", "制作中", stageCounts.busy || 0],
              ["failed", "失败", stageCounts.failed || 0],
              ["draft", "草稿", stageCounts.draft || 0],
            ]}
          />
          {filtered.length ? (
            <>
              <div className="drama-episode-grid">
                {pager.pageItems.map((item) => (
                  <EpisodeCard key={item.id} project={item} onOpen={onOpen} onDelete={onDelete} />
                ))}
                {pager.page === pager.totalPages && statusFilter === "all" ? (
                  <button type="button" className="drama-episode-add" onClick={onCreateEpisode}>
                    <span className="drama-episode-add-mark" aria-hidden="true">＋</span>
                    <strong>新建下一集</strong>
                    <small>继续写后续剧情</small>
                  </button>
                ) : null}
              </div>
              {pager.total > pager.pageSize ? (
                <Pagination
                  className="drama-pager"
                  page={pager.page}
                  pageSize={pager.pageSize}
                  total={pager.total}
                  unit="集"
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="drama-empty-state drama-list-empty">
              <strong>没有符合筛选的分集</strong>
              <span>当前状态筛选下没有匹配的分集。</span>
              <button type="button" className="mini-button" onClick={() => setStatusFilter("all")}>查看全部分集</button>
            </div>
          )}
        </>
      ) : (
        <div className="drama-empty-state drama-list-empty drama-episodes-empty">
          <span className="drama-empty-mark" aria-hidden="true">＋</span>
          <strong>还没有分集</strong>
          <span>创建第一集后就可以添加角色、场景与分镜，并开始试拍。</span>
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>＋ 新建第一集</button>
        </div>
      )}
    </>
  );
}

export function DramaHeadMoreMenu({ saving, dirty, onSave, onDelete }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const run = (action) => {
    setOpen(false);
    action?.();
  };
  return (
    <div className="drama-more" ref={ref}>
      <button
        type="button"
        className={`mini-button drama-more-button${open ? " open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        ⋯ 更多
      </button>
      {open ? (
        <div className="drama-more-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => run(onSave)} disabled={saving}>
            <strong>{saving ? "保存中…" : dirty ? "保存项目" : "已保存"}</strong>
            <small>{dirty ? "写入当前分集的全部修改" : "当前没有未保存的修改"}</small>
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => run(onDelete)}>
            <strong>删除本集</strong>
            <small>删除这一集的角色、场景、分镜与续写</small>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function AssetCard({
  kind, asset, refmods, busy, progress, onChange, onDelete, onUpload, onGenerate, onPreview,
  onSelectLibrary,
}) {
  const { t } = useI18n();
  const uploadInputId = useId();
  const isCharacter = kind === "character";
  const label = assetName(kind);
  const progressStatus = progress?.status || "";
  const progressPercent = !progress
    ? 0
    : progressStatus === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(progress.progress) || 0)));
  const progressTone = ["failed", "canceled", "interrupted"].includes(progressStatus)
    ? "is-error"
    : progressStatus === "completed"
      ? "is-complete"
      : "is-active";
  const progressLabel = progressStatus === "completed"
    ? "生成完成"
    : progressStatus === "failed"
      ? "生成失败"
      : progressStatus === "canceled"
        ? "已取消"
        : progressStatus === "interrupted"
          ? "已中断"
          : progressStatus === "queued"
            ? "排队中"
            : progressStatus === "submitting"
              ? "提交中"
              : progressPercent >= 96
                ? "正在收尾"
                : "生成中";
  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  return (
    <article className={`drama-asset-card${isCharacter ? " is-character" : ""}`}>
      <div className="drama-asset-preview">
        {asset.ref_url ? (
          <button
            type="button"
            className="drama-asset-image-button"
            onClick={() => onPreview?.({ asset, kind })}
            aria-label={`预览${asset.name}${label}参考图`}
          >
            <img src={asset.ref_url} alt={asset.name} loading="lazy" />
            <span className="drama-asset-preview-hint" aria-hidden="true">点击放大预览</span>
          </button>
        ) : (
          <div className="drama-asset-placeholder">
            <span>{isCharacter ? "◉" : "▧"}</span>
            <strong>{asset.status === "generating" ? "形象生成中" : `尚未设置${label}参考图`}</strong>
            <small>{isCharacter ? "可上传定妆照，也可直接生成形象图" : "可上传场景图，也可直接生成概念图"}</small>
          </div>
        )}
        <div className="drama-asset-badges">
          <span className={`drama-status ${statusTone(asset.status)}`}>{statusText(asset.status)}</span>
          {isCharacter && asset.refmod ? <span className="drama-status refmod">RefMod</span> : null}
          {asset.ref_path ? <span className="drama-status ok">已就绪</span> : <span className="drama-status">缺参考</span>}
        </div>
      </div>

      {isCharacter ? (
        <div className="drama-asset-views" aria-label="角色三视图参考">
          {DRAMA_REF_VIEWS.map((view) => {
            const item = asset.ref_views?.[view.id];
            return (
              <div className={`drama-asset-view${item?.url ? " ready" : ""}`} key={view.id} title={view.label}>
                {item?.url ? <img src={item.url} alt={view.label} loading="lazy" /> : <span>{view.label}</span>}
              </div>
            );
          })}
        </div>
      ) : null}

      {progress ? (
        <div className={`drama-asset-progress ${progressTone}`}>
          <div className="drama-asset-progress-copy">
            <span>{progressLabel}</span>
            <strong>{progressPercent}%</strong>
          </div>
          <div
            className="drama-asset-progress-track"
            role="progressbar"
            aria-label={`${asset.name}${label}参考图生成进度`}
            aria-valuemin="0"
            aria-valuemax="100"
            aria-valuenow={progressPercent}
          >
            <span style={{ width: `${progressPercent}%` }} />
          </div>
        </div>
      ) : null}

      <div className="drama-asset-body">
        <div className="drama-asset-title">
          <input
            value={asset.name}
            aria-label={`${label}名称`}
            onChange={(event) => onChange({ name: event.target.value })}
          />
          <button type="button" className="icon-button danger-text" onClick={onDelete} title={`删除${label}`}>✕</button>
        </div>
        <textarea
          rows="3"
          value={asset.description || ""}
          placeholder={isCharacter ? "身份、性格、年龄、服装与关键道具…" : "空间结构、时间、陈设、天气与氛围…"}
          onChange={(event) => onChange({ description: event.target.value })}
        />
        {isCharacter ? (
          <>
            <textarea
              rows="2"
              value={asset.appearance || ""}
              placeholder="固定外观：脸型、发型、身形、服装颜色与材质…"
              onChange={(event) => onChange({ appearance: event.target.value })}
            />
            <input
              value={asset.wardrobe || ""}
              aria-label="当前造型"
              placeholder="当前造型（如：浅灰风衣；改动即视作换装重起锚）"
              onChange={(event) => onChange({ wardrobe: event.target.value })}
            />
            <textarea
              rows="2"
              value={asset.lock_fields || ""}
              aria-label="禁改项"
              placeholder="禁改项（每镜必须完全一致）：如左耳银耳钉、右膝绷带、黑色长直发…"
              onChange={(event) => onChange({ lock_fields: event.target.value })}
            />
            <textarea
              rows="2"
              value={asset.flex_fields || ""}
              aria-label="可变项"
              placeholder="可变项（允许随剧情变化）：如表情、手势、发丝散落程度…"
              onChange={(event) => onChange({ flex_fields: event.target.value })}
            />
          </>
        ) : null}
        <input
          value={asset.style || ""}
          placeholder={isCharacter ? "造型风格（可选）" : "影像风格（可选）"}
          onChange={(event) => onChange({ style: event.target.value })}
        />
        {isCharacter ? (
          <Select
            className="drama-refmod-select"
            value={currentRefmod}
            onChange={(event) => onChange({ refmod: event.target.value })}
            aria-label={t("已烘焙 RefMod（可选）")}
          >
            <option value="">不使用 RefMod（可选）</option>
            {!refmodKnown && <option value={currentRefmod}>{currentRefmod}（自定义）</option>}
            {validRefmods.map((item) => (
              <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="drama-asset-actions">
          <label className={`mini-button${busy ? " disabled" : ""}`} htmlFor={uploadInputId}>
            上传图片
            <input
              type="file"
              accept="image/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={uploadInputId} />
          </label>
          <button
            type="button"
            className="mini-button"
            onClick={onSelectLibrary}
            title={`从作品库选择${label}参考图`}
          >
            作品库
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            disabled={busy || asset.status === "generating"}
            onClick={onGenerate}
          >
            {asset.status === "generating"
              ? `生成中${progress ? ` ${progressPercent}%` : "…"}`
              : (isCharacter ? "生成三视图定妆" : "生成场景图")}
          </button>
        </div>
      </div>
    </article>
  );
}

export function AssetPreviewModal({ preview, onClose }) {
  const { t } = useI18n();
  const closeRef = useRef(null);
  const hasPreview = Boolean(preview?.asset?.ref_url);
  const trapRef = useFocusTrap(hasPreview, onClose);

  useEffect(() => {
    if (!hasPreview) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [hasPreview]);

  const asset = preview?.asset;
  if (!asset?.ref_url) return null;
  const label = assetName(preview.kind);

  return (
    <div
      className="drama-asset-preview-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={trapRef}
        className="drama-asset-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={`${asset.name}${label}参考图预览`}
        tabIndex={-1}
      >
        <header className="drama-asset-preview-modal-head">
          <div>
            <span className="eyebrow">{label}参考图</span>
            <h3>{asset.name}</h3>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-button"
            data-autofocus="true"
            onClick={onClose}
            aria-label={t("关闭预览")}
          >
            ×
          </button>
        </header>
        <div className="drama-asset-preview-modal-body">
          <img src={asset.ref_url} alt={`${asset.name}${label}参考图`} />
        </div>
      </section>
    </div>
  );
}

export function ShotCard({
  index, total, shot, characters, scenes, onChange, onOptimize, onMove, onDelete, onRender, onClearOutput, busy,
  selectable = false, checked = false, onToggleSelect, locked = false,
  requireKeyframeAll = false, qcGate = true,
}) {
  const shotStatus = effectiveShotStatus(shot);
  const selectId = useId();
  const secondsId = useId();
  const chainId = useId();
  const keyframeFirstId = useId();
  const chipIdBase = useId();
  const [expanded, setExpanded] = useState(() => !String(shot.prompt || "").trim());
  const [aiState, setAiState] = useState({ busy: false, draft: "", error: "" });
  const runAi = async (mode) => {
    if (!onOptimize || aiState.busy) return;
    setAiState({ busy: true, draft: "", error: "" });
    try {
      const result = await onOptimize(shot.id, mode);
      setAiState({ busy: false, draft: String(result || "").trim(), error: "" });
    } catch (error) {
      setAiState({ busy: false, draft: "", error: error?.message || "AI 优化失败" });
    }
  };
  const selectedAssets = [
    ...characters.filter((item) => (shot.character_ids || []).includes(item.id)),
    ...scenes.filter((item) => item.id === shot.scene_id),
  ];
  const promptLine = String(shot.prompt || "").trim().split(/\r?\n/)[0] || "";
  const preview = composeShotPrompt({
    style: "",
    characters,
    scenes,
  }, shot);
  return (
    <article
      id={`drama-shot-${shot.id}`}
      className={`drama-shot-card${expanded ? " expanded" : ""}${checked ? " selected" : ""}`}
    >
      <header className="drama-shot-head">
        {selectable ? (
          <label className="drama-shot-select" title={`选择镜头 ${index + 1}`} htmlFor={selectId}>
            <input
              type="checkbox"
              checked={checked}
              disabled={locked}
              onChange={() => onToggleSelect?.()}
              aria-label={`选择镜头 ${index + 1}`}
              id={selectId} />
          </label>
        ) : null}
        <button
          type="button"
          className="drama-shot-toggle"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
        >
          <span className="drama-shot-caret" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
          {shot.output_url ? (
            shot.job_id ? (
              <ThumbImage
                className="drama-shot-thumb"
                jobId={shot.job_id}
                fallbackUrl={shot.output_url}
                videoFallback
                width={160}
                alt=""
              />
            ) : (
              <video className="drama-shot-thumb" src={shot.output_url} muted playsInline preload="metadata" />
            )
          ) : shot.keyframe_url ? (
            <img className="drama-shot-thumb" src={shot.keyframe_url} alt="关键帧预览" />
          ) : shot.keyframe_status === "generating" ? (
            <span className="drama-shot-thumb drama-keyframe-loading">试拍中…</span>
          ) : null}
          <strong>镜头 {index + 1}</strong>
          <span className="drama-shot-seconds">{Number(shot.seconds || 5).toFixed(1)} 秒</span>
          {shot.anchor ? <span className="drama-status ok" title="断链回锚：以定妆图或关键帧重新起锚">回锚</span> : null}
          {shot.wardrobe ? <span className="drama-status" title={`本镜换装：${shot.wardrobe}`}>换装</span> : null}
          {(shot.risk_flags || []).length ? (
            <span className="drama-status busy" title={(shot.risk_flags || []).join("、")}>风险 {(shot.risk_flags || []).length}</span>
          ) : null}
          {qcGate && shotRequiresKeyframe(shot, requireKeyframeAll)
            && (!shot.keyframe_path || shot.review !== "approved") ? (
            <span className="drama-status busy" title="需先试拍关键帧并点「通过」">待核验</span>
          ) : null}
          {Number(shot.rerun_count) > 0 ? (
            <span className="drama-status" title="累计重抽次数">重抽 {shot.rerun_count}</span>
          ) : null}
          {shotStatus.text !== "草稿" ? (
            <span className={`drama-status ${shotStatus.tone}`}>{shotStatus.text}</span>
          ) : null}
          {!expanded ? (
            <span className="drama-shot-summary" title={shot.prompt || ""}>
              {promptLine || "未填写提示词"}
            </span>
          ) : null}
        </button>
        <div className="drama-shot-head-actions">
          <button type="button" className="icon-button" disabled={locked || index === 0} onClick={() => onMove(-1)} title="上移">↑</button>
          <button type="button" className="icon-button" disabled={locked || index === total - 1} onClick={() => onMove(1)} title="下移">↓</button>
          <button type="button" className="icon-button danger-text" onClick={onDelete} disabled={locked} title="删除镜头">✕</button>
        </div>
      </header>

      {!expanded && selectedAssets.length ? (
        <div className="drama-shot-cast-row">
          {selectedAssets.map((item) => (
            <span key={item.id} className="drama-shot-cast-chip">
              {item.ref_url ? <img src={item.ref_url} alt="" /> : <i aria-hidden="true">◉</i>}
              {item.name}
            </span>
          ))}
        </div>
      ) : null}

      {expanded ? (
      <div className="drama-shot-body">
      <textarea
        rows="4"
        value={shot.prompt || ""}
        disabled={locked}
        placeholder={`镜头 ${index + 1}：主体动作、景别、机位、光线、环境与同步声音…`}
        onChange={(event) => onChange({ prompt: event.target.value })}
      />

      <details
        className="drama-shot-blueprint"
        defaultOpen={Boolean(
          shot.entry_state || shot.exit_state || shot.transition
          || shot.wardrobe || (shot.risk_flags || []).length
        )}
      >
        <summary>施工图：承接状态 · 衔接 · 风险标注</summary>
        <div className="drama-shot-blueprint-grid">
          <input
            value={shot.entry_state || ""}
            disabled={locked}
            aria-label={`镜头 ${index + 1} 进入状态`}
            placeholder="进入状态：人物位置、姿态、服装与道具"
            onChange={(event) => onChange({ entry_state: event.target.value })}
          />
          <input
            value={shot.exit_state || ""}
            disabled={locked}
            aria-label={`镜头 ${index + 1} 结束状态`}
            placeholder="结束状态：将作为下一镜的进入状态"
            onChange={(event) => onChange({ exit_state: event.target.value })}
          />
          <input
            value={shot.transition || ""}
            disabled={locked}
            aria-label={`镜头 ${index + 1} 衔接方式`}
            placeholder="衔接方式：尾帧延续/动作接续/声音桥接/硬切"
            onChange={(event) => onChange({ transition: event.target.value })}
          />
          <input
            value={shot.wardrobe || ""}
            disabled={locked}
            aria-label={`镜头 ${index + 1} 本镜换装`}
            placeholder="本镜换装（改动即断链重起锚）"
            onChange={(event) => onChange({ wardrobe: event.target.value })}
          />
          <input
            value={(shot.risk_flags || []).join("、")}
            disabled={locked}
            aria-label={`镜头 ${index + 1} 风险标注`}
            placeholder="风险标注：多人同框、手部特写、大幅运动…"
            onChange={(event) => onChange({
              risk_flags: event.target.value
                .split(/[、,，/]/)
                .map((item) => item.trim())
                .filter(Boolean)
                .slice(0, 8),
            })}
          />
        </div>
      </details>

      {onOptimize ? (
        <div className="drama-shot-ai-row">
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("optimize")}
            title="结合角色、场景与前后镜优化本镜手写描述"
          >
            {aiState.busy ? "AI 处理中…" : "AI 优化本镜"}
          </button>
          <button
            type="button"
            className="mini-button"
            disabled={locked || aiState.busy || !String(shot.prompt || "").trim()}
            onClick={() => runAi("generate")}
            title="把本镜的一句话扩写成标准单镜描述"
          >
            AI 一句话生成
          </button>
          {aiState.error ? <span className="drama-shot-ai-error">{aiState.error}</span> : null}
        </div>
      ) : null}

      {aiState.draft ? (
        <div className="drama-shot-ai-preview">
          <div className="drama-shot-ai-head">AI 建议（仅替换本镜描述，角色/场景/风格仍自动拼装）</div>
          <pre>{aiState.draft}</pre>
          <div className="drama-shot-ai-actions">
            <button
              type="button"
              className="mini-button accent-button"
              disabled={locked}
              onClick={() => {
                onChange({ prompt: aiState.draft });
                setAiState({ busy: false, draft: "", error: "" });
              }}
            >
              应用建议
            </button>
            <button
              type="button"
              className="mini-button"
              onClick={() => setAiState({ busy: false, draft: "", error: "" })}
            >
              放弃
            </button>
          </div>
        </div>
      ) : null}

      <details className="drama-shot-advanced">
        <summary>本镜提示词预览</summary>
        <pre className="drama-shot-prompt-preview">{preview}</pre>
      </details>

      <div className="drama-shot-actions">
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={locked || busy || !shot.prompt}
          onClick={onRender}
        >
          {busy ? "试拍中…" : "试拍本镜"}
        </button>
        {shot.output_url ? (
          <>
            <a className="mini-button" href={shot.output_url} download target="_blank" rel="noreferrer">
              下载本镜
            </a>
            <button
              type="button"
              className="mini-button danger-text"
              disabled={locked || busy}
              onClick={onClearOutput}
              title="只清除本镜在项目里的成片引用（磁盘文件保留），下次生成短剧成片会重新生成这一镜"
            >
              移除本镜成片
            </button>
          </>
        ) : null}
        <button
          type="button"
          className="mini-button drama-shot-collapse"
          onClick={() => setExpanded(false)}
        >
          收起本镜 ▴
        </button>
      </div>

      {shot.output_url ? (
        <div className="drama-shot-output">
          <video src={shot.output_url} controls preload="metadata" />
          {shot.output_name ? <small>{shot.output_name}</small> : null}
          <div className="drama-shot-review">
            <button
              type="button"
              className={`mini-button${shot.review === "approved" ? " accent-outline" : ""}`}
              disabled={locked}
              onClick={() => onChange({ review: shot.review === "approved" ? "" : "approved" })}
            >
              通过
            </button>
            <button
              type="button"
              className={`mini-button${shot.review === "needs_fix" ? " danger-outline" : ""}`}
              disabled={locked}
              onClick={() => onChange(shot.review === "needs_fix"
                ? { review: "" }
                : { review: "needs_fix", qc_code: shot.qc_code || "other" })}
            >
              需修改
            </button>
          </div>
          {shot.review === "needs_fix" ? (
            <div className="drama-shot-qc">
              <Select
                className="drama-shot-qc-select"
                aria-label={`镜头 ${index + 1} QC 原因码`}
                value={shot.qc_code || "other"}
                disabled={locked}
                onChange={(event) => onChange({ qc_code: event.target.value })}
              >
                {DRAMA_QC_REASONS.map((reason) => (
                  <option key={reason.id} value={reason.id}>{reason.label}</option>
                ))}
              </Select>
              <input
                aria-label={`镜头 ${index + 1} QC 备注`}
                value={shot.qc_note || ""}
                disabled={locked}
                placeholder="QC 备注（可选）"
                onChange={(event) => onChange({ qc_note: event.target.value })}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="drama-shot-meta">
        <label htmlFor={secondsId}>
          <span>时长</span>
          <input
            type="number"
            min="0.2"
            max="120"
            step="0.5"
            value={shot.seconds}
            disabled={locked}
            onChange={(event) => onChange({ seconds: Number(event.target.value) || 0.2 })}
            onBlur={() => {
              const seconds = dramaShotSeconds(shot);
              if (Number(shot.seconds) !== seconds) onChange({ seconds });
            }}
            id={secondsId} />
          <em>秒</em>
        </label>
        <label className="drama-check" htmlFor={chainId}>
          <input
            type="checkbox"
            checked={index > 0 && Boolean(shot.chain)}
            disabled={locked || index === 0}
            onChange={(event) => onChange({ chain: event.target.checked })}
            id={chainId} />
          <span>{index === 0 ? "首镜独立起拍" : "承接上一镜尾帧"}</span>
        </label>
        {shot.keyframe_url ? (
          <label className="drama-check" htmlFor={keyframeFirstId}>
            <input
              type="checkbox"
              checked={Boolean(shot.keyframe_first)}
              disabled={locked}
              onChange={(event) => onChange({ keyframe_first: event.target.checked })}
              id={keyframeFirstId} />
            <span>用本镜关键帧作首帧</span>
          </label>
        ) : null}
      </div>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">出场角色</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (shot.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={locked}
                    onChange={(event) => {
                      const current = shot.character_ids || [];
                      onChange({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                    id={`${chipIdBase}-${character.id}`} />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>先到「角色」页添加角色。</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">所在场景</span>
          <Select size="sm" value={shot.scene_id || ""} disabled={locked} onChange={(event) => onChange({ scene_id: event.target.value })}>
            <option value="">不指定场景</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      {selectedAssets.some((item) => item.ref_url) ? (
        <div className="drama-shot-refs">
          {selectedAssets.filter((item) => item.ref_url).map((item) => (
            <figure key={item.id}>
              <img src={item.ref_url} alt={item.name} />
              <figcaption>{item.name}</figcaption>
            </figure>
          ))}
        </div>
      ) : null}

      <details className="drama-shot-advanced">
        <summary>本镜高级设置</summary>
        <div>
          <input
            type="number"
            placeholder="seed"
            value={shot.seed ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ seed: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="1"
            max="200"
            placeholder="steps"
            value={shot.steps ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ steps: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="0"
            max="20"
            step="0.1"
            placeholder="cfg"
            value={shot.cfg ?? ""}
            disabled={locked}
            onChange={(event) => onChange({ cfg: event.target.value === "" ? null : Number(event.target.value) })}
          />
        </div>
        <textarea
          rows="2"
          value={shot.negative_prompt || ""}
          disabled={locked}
          placeholder="本镜负向提示词（可选）"
          onChange={(event) => onChange({ negative_prompt: event.target.value })}
        />
        <small title={preview}>提交时会自动拼接统一风格、角色外观与场景设定。</small>
      </details>
      </div>
      ) : null}
    </article>
  );
}

export function ExtensionCard({
  extension, characters, scenes, busy, onUpdate, onUpload, onRender, onDelete, onContinue,
}) {
  const sourceInputId = useId();
  const chipIdBase = useId();
  const secondsId = useId();
  const replaceInputId = useId();
  return (
    <article className="drama-extension-card">
      <header>
        <div>
          <strong>{extension.source_name || "未选择前续视频"}</strong>
          <span className={`drama-status ${statusTone(extension.status)}`}>{statusText(extension.status)}</span>
        </div>
        <button type="button" className="icon-button danger-text" onClick={onDelete} title="删除续写段">✕</button>
      </header>

      <div className="drama-extension-media">
        {extension.output_url ? (
          <video src={extension.output_url} controls preload="metadata" />
        ) : extension.source_url ? (
          <video src={extension.source_url} controls preload="metadata" />
        ) : (
          <label className="drama-extension-drop" htmlFor={sourceInputId}>
            <strong>上传前续视频</strong>
            <span>MP4 / MOV / WEBM / MKV</span>
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={sourceInputId} />
          </label>
        )}
      </div>

      <textarea
        rows="4"
        value={extension.prompt || ""}
        placeholder="从上一段结尾继续：人物接下来做什么、镜头如何运动、环境与声音如何变化…"
        onChange={(event) => onUpdate({ prompt: event.target.value })}
      />

      <details className="drama-shot-advanced">
        <summary>续写提示词预览</summary>
        <pre className="drama-shot-prompt-preview">
          {composeExtensionPrompt({ style: "", characters, scenes }, extension)}
        </pre>
      </details>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">出场角色</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (extension.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`} htmlFor={`${chipIdBase}-${character.id}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const current = extension.character_ids || [];
                      onUpdate({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                    id={`${chipIdBase}-${character.id}`} />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>先到「角色」页添加角色。</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">所在场景</span>
          <Select
            size="sm"
            value={extension.scene_id || ""}
            onChange={(event) => onUpdate({ scene_id: event.target.value })}
          >
            <option value="">不指定场景</option>
            {scenes.map((scene) => <option key={scene.id} value={scene.id}>{scene.name}</option>)}
          </Select>
        </label>
      </div>

      <div className="drama-extension-meta">
        <label htmlFor={secondsId}>
          <span>新增时长</span>
          <input
            type="number"
            min="2"
            max="120"
            step="0.5"
            value={extension.seconds}
            onChange={(event) => onUpdate({ seconds: Number(event.target.value) || 2 })}
            id={secondsId} />
          <em>秒</em>
        </label>
        <span>默认锚定前 39 帧，保持人物、空间和声音连续</span>
      </div>
      <div className="drama-extension-actions">
        {extension.source_path ? (
          <label className="mini-button" htmlFor={replaceInputId}>
            更换源视频
            <input
              type="file"
              accept="video/*"
              hidden
              disabled={busy}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) onUpload(file);
              }}
              id={replaceInputId} />
          </label>
        ) : null}
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={busy || !extension.source_path || ["queued", "running", "generating"].includes(extension.status)}
          onClick={onRender}
        >
          {["queued", "running", "generating"].includes(extension.status) ? "续写中…" : "生成续写"}
        </button>
        {extension.output_path ? (
          <button type="button" className="mini-button" onClick={onContinue}>以本段继续</button>
        ) : null}
      </div>
    </article>
  );
}


/**
 * 本集时间线视图：把分镜按镜号排成一条时间轴，一屏看清每镜的时长、角色、
 * 场景、状态、关键帧、衔接关系和预计重跑，方便在提交前核对整集节奏。
 */
export function DramaTimeline({ project, characters = [], scenes = [], jobMap = {}, renderQueue = [], rerunImpact = null, onOpenJob = null, onUpdateShot = null, onJumpToShot = null }) {
  const characterNames = new Map((Array.isArray(characters) ? characters : []).map((item) => [item.id, item.name]));
  const sceneNames = new Map((Array.isArray(scenes) ? scenes : []).map((item) => [item.id, item.name]));
  const plan = planDramaRender({ ...project, characters, scenes });
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const secondsIdPrefix = useId();
  if (!shots.length) {
    return (
      <section>
        <header className="drama-section-head">
          <div>
            <span className="eyebrow">TIMELINE</span>
            <h2>本集时间线</h2>
            <p>还没有分镜。先在「分镜」里添加或用 AI 拆解剧本，时间线会自动排好。</p>
          </div>
        </header>
      </section>
    );
  }
  const totalSeconds = shots.reduce((sum, shot) => sum + dramaShotSeconds(shot), 0);
  let elapsed = 0;
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">TIMELINE</span>
          <h2>本集时间线</h2>
          <p>{shots.length} 镜 · 约 {totalSeconds.toFixed(1)} 秒。每格代表一镜的时长，悬停可看镜头详情。</p>
        </div>
        <div className="drama-section-actions">
          {rerunImpact && rerunImpact.pendingCount ? (
            <span className="drama-upscale-chip" title="按当前衔接与关键帧设置，预计需要重新生成的镜头数">
              预计重跑 {rerunImpact.pendingCount} 镜
            </span>
          ) : null}
        </div>
      </header>
      <div className="drama-timeline-ruler">
        <div className="drama-timeline-total">总时长 {totalSeconds.toFixed(1)} 秒</div>
        <div className="drama-timeline-bar" aria-hidden="true">
          {shots.map((shot, index) => {
            const width = totalSeconds ? (dramaShotSeconds(shot) / totalSeconds) * 100 : 0;
            const status = effectiveShotStatus(shot);
            return (
              <div
                key={shot.id || index}
                className={`drama-timeline-seg drama-status-${status.tone}`}
                style={{ width: `${width}%` }}
                title={`第 ${index + 1} 镜 · ${dramaShotSeconds(shot).toFixed(1)} 秒`}
              />
            );
          })}
        </div>
      </div>
      <ol className="drama-timeline-list">
        {shots.map((shot, index) => {
          const entry = plan.entries[index];
          const status = effectiveShotStatus(shot);
          const start = elapsed;
          const duration = dramaShotSeconds(shot);
          elapsed += duration;
          const jobId = jobMap[shot.id] || String(shot.job_id || "");
          const queued = renderQueue.includes(shot.id);
          const chained = entry?.chain ? "衔接上一镜" : entry?.chain === false ? "独立" : "自动";
          return (
            <li key={shot.id || index} className="drama-timeline-row">
              <div className="drama-timeline-index">
                <span className="drama-timeline-index-num">{String(index + 1).padStart(2, "0")}</span>
                <span className="drama-timeline-time">
                  {start.toFixed(1)}–{elapsed.toFixed(1)} 秒
                </span>
              </div>
              <div className="drama-timeline-bar-cell">
                <div
                  className={`drama-timeline-bar-fill drama-status-${status.tone}`}
                  style={{ width: `${totalSeconds ? (duration / totalSeconds) * 100 : 0}%` }}
                  title={`${duration.toFixed(1)} 秒`}
                />
              </div>
              <div className="drama-timeline-info">
                {(shot.output_url || shot.keyframe_url) ? (
                  <div className="drama-timeline-thumbs">
                    {shot.keyframe_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb"
                        onClick={() => onJumpToShot?.(index)}
                        title="关键帧 · 跳转分镜台"
                      >
                        <img src={shot.keyframe_url} alt="" />
                      </button>
                    ) : null}
                    {shot.output_url ? (
                      <button
                        type="button"
                        className="drama-timeline-thumb drama-timeline-thumb-video"
                        onClick={() => onJumpToShot?.(index)}
                        title="成片 · 跳转分镜台"
                      >
                        <span>成片</span>
                      </button>
                    ) : null}
                  </div>
                ) : null}
                <div className="drama-timeline-info-main">
                  <span className={`drama-status ${status.tone}`}>{status.text}</span>
                  {shot.review === "approved" ? <span className="drama-timeline-review approved">已通过</span> : null}
                  {shot.review === "needs_fix" ? <span className="drama-timeline-review needs-fix">需修改</span> : null}
                  <span className="drama-timeline-chain">{chained}</span>
                  {shot.keyframe_url || shot.keyframe_status ? (
                    <span className="drama-timeline-keyframe">关键帧就绪</span>
                  ) : null}
                  {entry && !entry.reusable ? (
                    <span className="drama-timeline-rerun">待重跑</span>
                  ) : null}
                </div>
                <button
                  type="button"
                  className="drama-timeline-prompt"
                  onClick={() => onJumpToShot?.(index)}
                  title={`${shot.prompt || ""}\n点击跳转分镜台`}
                >
                  {shot.prompt || "（未填写提示词）"}
                </button>
                <div className="drama-timeline-meta">
                  <label className="drama-timeline-seconds" htmlFor={`${secondsIdPrefix}-${index}`}>
                    <span>时长</span>
                    <input
                      type="number"
                      min="0.2"
                      max="120"
                      step="0.5"
                      value={Number(shot.seconds) || 0}
                      disabled={!onUpdateShot}
                      onChange={(event) => onUpdateShot?.(shot.id, { seconds: Number(event.target.value) || 0.2 })}
                      id={`${secondsIdPrefix}-${index}`}
                    />
                    <span>秒</span>
                  </label>
                  {(shot.character_ids || []).map((characterId) => (
                    characterNames.get(characterId) ? (
                      <span key={characterId}>{characterNames.get(characterId)}</span>
                    ) : null
                  ))}
                  {sceneNames.get(shot.scene_id) ? <span>{sceneNames.get(shot.scene_id)}</span> : null}
                  {queued ? <span className="drama-timeline-queued">已入队</span> : null}
                  {jobId ? <span className="drama-timeline-job">{jobId}</span> : null}
                  {jobId && onOpenJob ? (
                    <button type="button" className="mini-button" onClick={() => onOpenJob(jobId)}>查看任务</button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
