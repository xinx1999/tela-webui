import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, postJson, toast, basename, alignFramesUp,
  ASPECTS, VIDEO_MEGAPIXELS, SAMPLERS, normalizeMegapixels,
} from "./api.js";
import { ConfirmDialog } from "./ConfirmDialog.jsx";
import { Select } from "./Select.jsx";
import { Pagination, usePagination } from "./Pagination.jsx";
import { useFocusTrap } from "./useFocusTrap.js";
import { LibraryAssetPicker } from "./LibraryAssetPicker.jsx";
import {
  DRAMA_TABS,
  buildAssetImagePayload,
  buildExtensionPayload,
  buildKeyframePayload,
  buildSingleShotPayload,
  buildStoryboardPayload,
  composeExtensionPrompt,
  composeShotPrompt,
  createCharacter,
  createDramaProject,
  createEpisodeFromProject,
  createExtension,
  createScene,
  createShot,
  dramaAssetReadiness,
  patchDramaProjectForJob,
  projectFromExample,
  projectFromJob,
  quickVideoModel,
  recomputeShotChain,
  splitScriptToShots,
} from "./dramaHelpers.js";

const EMPTY_LIST = [];

const STATUS_TEXT = {
  draft: "草稿",
  ready: "可用",
  missing_source: "待上传",
  "missing-source": "待上传",
  submitting: "提交中",
  queued: "排队中",
  running: "生成中",
  generating: "生成中",
  completed: "已完成",
  rendered: "已成片",
  failed: "失败",
  canceled: "已取消",
  interrupted: "已中断",
};

/** Split "剧名·第一集" into { series, episode }. Falls back to a single episode. */
function DeleteIcon() {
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

function parseDramaTitle(title) {
  const raw = String(title || "").trim() || "未命名短剧";
  const match = raw.match(/^(.*?)\s*[·•・]\s*(第.+集|EP.?\d+|第\d+集.*)$/i);
  if (match) return { series: match[1].trim(), episode: match[2].trim() };
  return { series: raw, episode: "" };
}

/** Group flat projects into series → episodes, keeping API order. */
function groupDramaSeries(projects) {
  const groups = new Map();
  projects.forEach((project) => {
    const { series, episode } = parseDramaTitle(project.title);
    const key = series || "未命名短剧";
    if (!groups.has(key)) groups.set(key, { name: key, episodes: [] });
    groups.get(key).episodes.push({ ...project, episodeLabel: episode || "正片" });
  });
  return Array.from(groups.values());
}

/** Overlay shared series assets (characters/scenes/style/model) onto an episode.
 * The episode keeps its own shots/script/status; only reusable assets come from the series. */
function hydrateProjectFromSeries(project, seriesList) {
  if (!project) return project;
  const normalized = {
    ...project,
    megapixels: normalizeMegapixels("t2va", project.megapixels),
  };
  if (!normalized.series_id || !Array.isArray(seriesList)) return normalized;
  const series = seriesList.find((item) => item.id === normalized.series_id);
  if (!series) return normalized;
  return {
    ...normalized,
    characters: Array.isArray(series.characters) ? series.characters : normalized.characters,
    scenes: Array.isArray(series.scenes) ? series.scenes : normalized.scenes,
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

const DRAMA_TAB_KEY = "tela.drama.tab";
const DRAMA_SETTINGS_OPEN_KEY = "tela.drama.settings-open";
const EPISODE_CN_DIGITS = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九"];

function readSettingsOpen() {
  try {
    return window.sessionStorage.getItem(DRAMA_SETTINGS_OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function rememberSettingsOpen(open) {
  try {
    window.sessionStorage.setItem(DRAMA_SETTINGS_OPEN_KEY, open ? "1" : "0");
  } catch {
    // 本地存储不可用时仅保留本次会话。
  }
}

function formatUpdatedAt(value) {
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

const SHOT_BUSY_STATUSES = ["queued", "running", "generating", "submitting"];
const SHOT_FAILED_STATUSES = ["failed", "canceled", "interrupted"];

function shotStage(shot) {
  if (!shot) return "draft";
  if (shot.output_url || shot.status === "completed" || shot.status === "rendered") return "done";
  if (SHOT_BUSY_STATUSES.includes(shot.status)) return "busy";
  if (SHOT_FAILED_STATUSES.includes(shot.status)) return "failed";
  return "draft";
}

function episodeStage(project) {
  if (!project) return "draft";
  if (project.render_output_url || ["rendered", "completed"].includes(project.status)) return "done";
  if (SHOT_BUSY_STATUSES.includes(project.status)) return "busy";
  if (SHOT_FAILED_STATUSES.includes(project.status)) return "failed";
  return "draft";
}

function seriesStage(series) {
  const episodes = series?.episodes || [];
  if (episodes.some((item) => episodeStage(item) === "done")) return "done";
  if (episodes.some((item) => episodeStage(item) === "busy")) return "busy";
  if (episodes.some((item) => episodeStage(item) === "failed")) return "failed";
  return "draft";
}

function parseEpisodeNumberToken(token) {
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

function formatEpisodeNumber(value) {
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
function episodeNumber(label) {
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

function nextEpisodeLabel(episodes = []) {
  const max = episodes.reduce((value, item) => Math.max(value, episodeNumber(item.episodeLabel)), 0);
  const next = max + 1;
  return `第${formatEpisodeNumber(next)}集`;
}

function forgetDramaTabs(ids = []) {
  const drop = new Set(ids);
  if (!drop.size) return;
  try {
    const memory = readDramaTabMemory();
    for (const id of Object.keys(memory)) {
      if (drop.has(id)) delete memory[id];
    }
    window.localStorage.setItem(DRAMA_TAB_KEY, JSON.stringify(memory));
  } catch {
    // 本地存储不可用时忽略。
  }
}

/** 记住每一集上次停留的步骤页，再次进入时直接回到该页。 */
function readDramaTabMemory() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DRAMA_TAB_KEY) || "{}");
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function rememberDramaTab(projectId, tab) {
  if (!projectId || !tab) return;
  try {
    const memory = readDramaTabMemory();
    memory[projectId] = tab;
    window.localStorage.setItem(DRAMA_TAB_KEY, JSON.stringify(memory));
  } catch {
    // 本地存储不可用时仅保留本次会话。
  }
}

function statusText(status) {
  return STATUS_TEXT[status] || status || "草稿";
}

function statusTone(status) {
  if (["ready", "completed", "rendered"].includes(status)) return "ok";
  if (["failed", "canceled", "interrupted"].includes(status)) return "error";
  if (["queued", "running", "generating", "submitting"].includes(status)) return "busy";
  return "idle";
}

function assetName(kind) {
  return kind === "character" ? "角色" : "场景";
}

function assetProgressKey(projectId, assetId) {
  return `${projectId}:${assetId}`;
}

const PREFLIGHT_STATUS_TEXT = {
  blocked: "不可提交",
  attention: "需要关注",
  ready: "可提交",
};

const PREFLIGHT_STATUS_TONE = {
  blocked: "error",
  attention: "busy",
  ready: "ok",
};

function IssueList({ title, items, tone, emptyText }) {
  if (!items || !items.length) return null;
  const [expanded, setExpanded] = useState(false);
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

function PreflightPanel({ preflight, onRefresh }) {
  if (!preflight) return null;
  const { status, errors = [], warnings = [], counts = {} } = preflight;
  const issueCount = errors.length + warnings.length;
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
          <IssueList title="必须修复" items={errors} tone="error" />
          <IssueList title="建议确认" items={warnings} tone="warning" />
          {!issueCount ? (
            <p className="drama-preflight-ok">项目已就绪，可以提交生成。</p>
          ) : null}
        </div>
      </details>
    </section>
  );
}

function mergeWatchers(...groups) {
  const map = new Map();
  for (const group of groups) {
    for (const item of group || []) map.set(item.key, item);
  }
  return [...map.values()];
}

function projectWatchers(project) {
  if (!project) return [];
  const result = [];
  for (const asset of project.characters || []) {
    if (asset.generation_job_id && ["generating", "queued", "running", "submitting"].includes(asset.status)) {
      result.push({
        key: `${asset.generation_job_id}:asset:${asset.id}`,
        jobId: asset.generation_job_id,
        projectId: project.id,
        type: "asset",
        assetKind: "character",
        targetId: asset.id,
      });
    }
  }
  for (const asset of project.scenes || []) {
    if (asset.generation_job_id && ["generating", "queued", "running", "submitting"].includes(asset.status)) {
      result.push({
        key: `${asset.generation_job_id}:asset:${asset.id}`,
        jobId: asset.generation_job_id,
        projectId: project.id,
        type: "asset",
        assetKind: "scene",
        targetId: asset.id,
      });
    }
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
      });
    }
  }
  if (project.render_job_id && ["submitting", "queued", "running"].includes(project.render_status)) {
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

function ScriptPanel({
  script, onChangeScript, onSplit, onAiSplit, aiSplitting, splitCount, onChangeSplitCount, onRenderAll, busy,
  onPreviewKeyframes, keyframing, stateCarry, onChangeStateCarry,
}) {
  return (
    <section>
      <header className="drama-section-head">
        <div>
          <span className="eyebrow">SCRIPT</span>
          <h2>剧本</h2>
          <p>粘贴完整剧本，或用分隔符（空行加 --- / ===）划分场次，一键拆成分镜；也可手动维护分镜台。</p>
        </div>
        <div className="drama-section-actions">
          <label className="drama-wide-field inline-field">
            <span>拆分为镜头数</span>
            <input
              type="number"
              min="1"
              max="12"
              value={splitCount}
              onChange={(event) => onChangeSplitCount(Number(event.target.value) || 1)}
            />
          </label>
          <button type="button" className="mini-button accent-outline" onClick={onSplit} disabled={!script.trim()}>
            拆分为分镜
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            onClick={onAiSplit}
            disabled={!script.trim() || aiSplitting}
            title="调用已配置的 AI 模型，按角色和场景智能拆解为结构化分镜"
          >
            {aiSplitting ? "AI 拆解中…" : "AI 智能拆解"}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={onPreviewKeyframes}
            disabled={busy || keyframing || !script.trim()}
            title="先为每个分镜出一张静帧，确认角色与风格一致后再渲染视频"
          >
            {keyframing ? "试拍中…" : "批量试拍关键帧"}
          </button>
          <button type="button" className="button model-path-button" onClick={onRenderAll} disabled={busy}>
            {busy ? "提交中…" : "生成短剧成片"}
          </button>
        </div>
      </header>
      <div className="drama-script-wrap">
        <textarea
          className="drama-script-input"
          rows="16"
          value={script}
          placeholder={"例如：\n场景一 · 雨夜街道\n林默撑伞走来，镜头从背后跟入，街灯在湿地面上拉出长影……\n\n---\n\n场景二 · 屋内\n林默放下伞，抬头，暖光从窗侧打在脸上。"}
          onChange={(event) => onChangeScript(event.target.value)}
        />
      </div>
      <p className="drama-script-hint">
        已写入 {script.length} 字。拆分后会追加到分镜台末尾，不会覆盖已有镜头；可随时回到「分镜」页调整顺序与承接。
      </p>
      <div className="drama-state-carry">
        <label className="drama-wide-field" htmlFor="drama-state-carry-input">
          <span>剧情状态承接（全剧共享，自动注入每集每镜）</span>
          <textarea
            id="drama-state-carry-input"
            className="drama-state-carry-input"
            rows="3"
            value={stateCarry || ""}
            placeholder={"例如：从第三集起凌霜左肩受伤、改穿黑色风衣；时间是深夜；苏屿已知道她的真实身份。"}
            onChange={(event) => onChangeStateCarry?.(event.target.value)}
          />
        </label>
        <p className="drama-script-hint">填写跨集要延续的状态（伤势、服装、时间、关系进展），所有分镜和续写会自动带上，避免剧情凭空跳跃。</p>
      </div>
    </section>
  );
}

function NamePromptDialog({
  open, title, eyebrow, label, placeholder, value, onChange, onConfirm, onCancel, confirmLabel, busy,
  lead = "新建后会进入创作详情，可继续添加角色、场景与分镜。",
  validate,
  inherit = false, onInheritChange, inheritLabel = "",
}) {
  const inputRef = useRef(null);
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
          <button type="button" className="icon-button" onClick={() => onCancel?.()} disabled={busy} aria-label="关闭">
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
            <label className="drama-inherit-row">
              <input
                type="checkbox"
                checked={inherit}
                onChange={(event) => onInheritChange?.(event.target.checked)}
                disabled={busy}
              />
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

function FilterChips({ options, value, onChange, ariaLabel = "状态筛选" }) {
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

function SeriesCard({ series, onOpen, onDelete }) {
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

function DramaSeriesHome({ series, onCreate, onOpen, onDelete, onRefresh, refreshing }) {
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
          <span>新建一部短剧，再从分集页添加第一集。</span>
          <button type="button" className="button model-path-button" onClick={onCreate}>＋ 新建短剧</button>
        </div>
      )}
    </>
  );
}

function EpisodeCard({ project, onOpen, onDelete }) {
  const shotCount = (project.shots || []).length;
  const totalFrames = (project.shots || []).reduce(
    (sum, shot) => sum + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  );
  const duration = totalFrames / 24;
  const previewUrl = project.render_output_url
    || (project.shots || []).find((shot) => shot.output_url)?.output_url || "";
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
      aria-label={`进入 ${project.episodeLabel}`}
      onClick={() => onOpen(project.id)}
      onKeyDown={handleKeyDown}
    >
      <div className="drama-episode-cover">
        {previewUrl ? (
          <video src={previewUrl} preload="metadata" muted playsInline />
        ) : (
          <div className="drama-episode-cover-placeholder">{project.episodeLabel}</div>
        )}
        <span className={`drama-status ${statusTone(project.status)}`}>{statusText(project.status)}</span>
      </div>
      <div className="drama-episode-info">
        <strong>{project.episodeLabel}</strong>
        <small>{shotCount} 镜 · {duration.toFixed(1)} 秒</small>
        {updatedLabel ? <small className="drama-episode-updated">更新 {updatedLabel}</small> : null}
      </div>
      <button
        type="button"
        className="drama-card-delete drama-episode-delete"
        onClick={(event) => { event.stopPropagation(); onDelete(project); }}
        title="删除本集"
        aria-label="删除本集"
      ><DeleteIcon /></button>
    </article>
  );
}

function DramaEpisodes({ seriesName, episodes, onOpen, onBack, onCreateEpisode, onDelete, onRefresh, refreshing }) {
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

function DramaHeadMoreMenu({ saving, dirty, onSave, onDelete }) {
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

function AssetCard({
  kind, asset, refmods, busy, progress, onChange, onDelete, onUpload, onGenerate, onPreview,
  onSelectLibrary,
}) {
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
    <article className="drama-asset-card">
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
          <textarea
            rows="2"
            value={asset.appearance || ""}
            placeholder="固定外观：脸型、发型、身形、服装颜色与材质…"
            onChange={(event) => onChange({ appearance: event.target.value })}
          />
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
            aria-label="已烘焙 RefMod（可选）"
          >
            <option value="">不使用 RefMod（可选）</option>
            {!refmodKnown && <option value={currentRefmod}>{currentRefmod}（自定义）</option>}
            {validRefmods.map((item) => (
              <option key={item.name} value={item.name} title={item.name}>{item.label || item.name}</option>
            ))}
          </Select>
        ) : null}
        <div className="drama-asset-actions">
          <label className={`mini-button${busy ? " disabled" : ""}`}>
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
            />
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
              : `生成${label}图`}
          </button>
        </div>
      </div>
    </article>
  );
}

function AssetPreviewModal({ preview, onClose }) {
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
            aria-label="关闭预览"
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

function ShotCard({
  index, total, shot, characters, scenes, onChange, onMove, onDelete, onRender, busy,
  selectable = false, checked = false, onToggleSelect,
}) {
  const [expanded, setExpanded] = useState(() => !String(shot.prompt || "").trim());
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
          <label className="drama-shot-select" title={`选择镜头 ${index + 1}`}>
            <input
              type="checkbox"
              checked={checked}
              onChange={() => onToggleSelect?.()}
              aria-label={`选择镜头 ${index + 1}`}
            />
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
            <video className="drama-shot-thumb" src={shot.output_url} muted playsInline preload="metadata" />
          ) : shot.keyframe_url ? (
            <img className="drama-shot-thumb" src={shot.keyframe_url} alt="关键帧预览" />
          ) : shot.keyframe_status === "generating" ? (
            <span className="drama-shot-thumb drama-keyframe-loading">试拍中…</span>
          ) : null}
          <strong>镜头 {index + 1}</strong>
          <span className="drama-shot-seconds">{Number(shot.seconds || 5).toFixed(1)} 秒</span>
          {shot.status !== "draft" ? (
            <span className={`drama-status ${statusTone(shot.status)}`}>{statusText(shot.status)}</span>
          ) : null}
          {!expanded ? (
            <span className="drama-shot-summary" title={shot.prompt || ""}>
              {promptLine || "未填写提示词"}
            </span>
          ) : null}
        </button>
        <div className="drama-shot-head-actions">
          <button type="button" className="icon-button" disabled={index === 0} onClick={() => onMove(-1)} title="上移">↑</button>
          <button type="button" className="icon-button" disabled={index === total - 1} onClick={() => onMove(1)} title="下移">↓</button>
          <button type="button" className="icon-button danger-text" onClick={onDelete} title="删除镜头">✕</button>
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
        placeholder={`镜头 ${index + 1}：主体动作、景别、机位、光线、环境与同步声音…`}
        onChange={(event) => onChange({ prompt: event.target.value })}
      />

      <details className="drama-shot-advanced">
        <summary>本镜提示词预览</summary>
        <pre className="drama-shot-prompt-preview">{preview}</pre>
      </details>

      <div className="drama-shot-actions">
        <button
          type="button"
          className="mini-button accent-outline"
          disabled={busy || !shot.prompt}
          onClick={onRender}
        >
          {busy ? "试拍中…" : "试拍本镜"}
        </button>
        {shot.output_url ? (
          <a className="mini-button" href={shot.output_url} download target="_blank" rel="noreferrer">
            下载本镜
          </a>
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
        </div>
      ) : null}

      <div className="drama-shot-meta">
        <label>
          <span>时长</span>
          <input
            type="number"
            min="0.2"
            max="120"
            step="0.5"
            value={shot.seconds}
            onChange={(event) => onChange({ seconds: Number(event.target.value) || 0.2 })}
          />
          <em>秒</em>
        </label>
        <label className="drama-check">
          <input
            type="checkbox"
            checked={Boolean(shot.chain)}
            disabled={index === 0}
            onChange={(event) => onChange({ chain: event.target.checked })}
          />
          <span>{index === 0 ? "首镜独立起拍" : "承接上一镜尾帧"}</span>
        </label>
      </div>

      <div className="drama-shot-casting">
        <div>
          <span className="drama-mini-label">出场角色</span>
          <div className="drama-chip-grid">
            {characters.length ? characters.map((character) => {
              const checked = (shot.character_ids || []).includes(character.id);
              return (
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`}>
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={(event) => {
                      const current = shot.character_ids || [];
                      onChange({
                        character_ids: event.target.checked
                          ? [...current, character.id]
                          : current.filter((id) => id !== character.id),
                      });
                    }}
                  />
                  {character.ref_url ? <img src={character.ref_url} alt="" /> : <span>◉</span>}
                  {character.name}
                </label>
              );
            }) : <small>先到「角色」页添加角色。</small>}
          </div>
        </div>
        <label>
          <span className="drama-mini-label">所在场景</span>
          <Select size="sm" value={shot.scene_id || ""} onChange={(event) => onChange({ scene_id: event.target.value })}>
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
            onChange={(event) => onChange({ seed: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="1"
            max="200"
            placeholder="steps"
            value={shot.steps ?? ""}
            onChange={(event) => onChange({ steps: event.target.value === "" ? null : Number(event.target.value) })}
          />
          <input
            type="number"
            min="0"
            max="20"
            step="0.1"
            placeholder="cfg"
            value={shot.cfg ?? ""}
            onChange={(event) => onChange({ cfg: event.target.value === "" ? null : Number(event.target.value) })}
          />
        </div>
        <textarea
          rows="2"
          value={shot.negative_prompt || ""}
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

function ExtensionCard({
  extension, characters, scenes, busy, onUpdate, onUpload, onRender, onDelete, onContinue,
}) {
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
          <label className="drama-extension-drop">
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
            />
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
                <label key={character.id} className={`drama-select-chip${checked ? " active" : ""}`}>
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
                  />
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
        <label>
          <span>新增时长</span>
          <input
            type="number"
            min="2"
            max="120"
            step="0.5"
            value={extension.seconds}
            onChange={(event) => onUpdate({ seconds: Number(event.target.value) || 2 })}
          />
          <em>秒</em>
        </label>
        <span>默认锚定前 39 帧，保持人物、空间和声音连续</span>
      </div>
      <div className="drama-extension-actions">
        {extension.source_path ? (
          <label className="mini-button">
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
            />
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

export function DramaStudio({
  models = { checkpoints: [], loras: [], text_encoders: [] },
  refmods = [],
  jobs = [],
  settings = {},
  initialImport = null,
  onImportHandled,
  onOpenJob,
}) {
  const [projects, setProjects] = useState([]);
  const [seriesLibrary, setSeriesLibrary] = useState([]);
  const seriesLibraryRef = useRef([]);
  const [project, setProject] = useState(null);
  const [activeTab, setActiveTab] = useState("characters");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [watchers, setWatchers] = useState([]);
  const [busy, setBusy] = useState({});
  const [preflight, setPreflight] = useState(null);
  const [splitCount, setSplitCount] = useState(4);
  const [aiSplitting, setAiSplitting] = useState(false);
  const [keyframing, setKeyframing] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectBusy, setNewProjectBusy] = useState(false);
  const [inheritAssets, setInheritAssets] = useState(true);
  const [inheritSource, setInheritSource] = useState(null);
  const [assetPreview, setAssetPreview] = useState(null);
  const [assetProgress, setAssetProgress] = useState({});
  const [assetLibraryTarget, setAssetLibraryTarget] = useState(null);
  const [libraryJobs, setLibraryJobs] = useState(jobs);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [view, setView] = useState("list");
  const [activeSeries, setActiveSeries] = useState("");
  const [newDialogMode, setNewDialogMode] = useState("series");
  const [shotFilter, setShotFilter] = useState("all");
  const [shotSelectMode, setShotSelectMode] = useState(false);
  const [selectedShotIds, setSelectedShotIds] = useState([]);
  const [batchShotSeconds, setBatchShotSeconds] = useState(5);
  const [shotJumpValue, setShotJumpValue] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(readSettingsOpen);
  const projectRef = useRef(null);
  const tabMemoryRef = useRef(readDramaTabMemory());
  const watchersRef = useRef([]);
  const busyRef = useRef({});
  const revisionRef = useRef(0);
  const saveCountRef = useRef(0);
  const handlingRef = useRef(new Set());
  const processedImportRef = useRef("");
  const dirtyRef = useRef(false);
  const pageRef = useRef(null);
  const scrollMemoryRef = useRef({});
  const scrollKeyRef = useRef("");
  const pendingShotJumpRef = useRef(0);

  // 角色 / 场景 / 分镜 / 续写列表分页：默认每页 20 条，切换项目自动回到第 1 页并重置为 20 条。
  const projectResetKey = project?.id || "";
  const characterPager = usePagination(project?.characters || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
  });
  const scenePager = usePagination(project?.scenes || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
  });
  const shotList = project?.shots || EMPTY_LIST;
  const shotEntries = useMemo(() => {
    const entries = shotList.map((shot, index) => ({ shot, index }));
    if (shotFilter === "all") return entries;
    return entries.filter((entry) => shotStage(entry.shot) === shotFilter);
  }, [shotList, shotFilter]);
  const shotPager = usePagination(shotEntries, {
    resetKey: `${projectResetKey}|${shotFilter}`,
    sizeResetKey: projectResetKey,
  });
  const extensionPager = usePagination(project?.extensions || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
  });

  const scrollKey = `${view}|${view === "episodes"
    ? activeSeries
    : view === "detail"
      ? `${project?.id || ""}|${activeTab}`
      : ""}`;

  // 记住各内部视图的滚动位置；切项目或首次进入某个视图时回到顶部。
  useEffect(() => {
    scrollKeyRef.current = scrollKey;
    const saved = scrollMemoryRef.current[scrollKey] || 0;
    const restore = () => {
      if (pageRef.current) pageRef.current.scrollTop = saved;
    };
    const frame = window.requestAnimationFrame(() => {
      restore();
      window.requestAnimationFrame(restore);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollKey]);

  // 分镜“跳到第 N 镜”：筛选切换后等列表刷新，再翻页并滚动定位。
  useEffect(() => {
    const target = pendingShotJumpRef.current;
    if (!target) return;
    const position = shotEntries.findIndex((entry) => entry.index === target - 1);
    if (position < 0) return;
    pendingShotJumpRef.current = 0;
    shotPager.setPage(Math.floor(position / shotPager.pageSize) + 1);
    window.requestAnimationFrame(() => {
      document.getElementById(`drama-shot-${shotEntries[position].shot.id}`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  }, [shotEntries, shotPager.pageSize]);

  // 切换项目时清空分镜多选与筛选。
  useEffect(() => {
    setSelectedShotIds([]);
    setShotSelectMode(false);
    setShotFilter("all");
    setShotJumpValue("");
  }, [projectResetKey]);

  // 镜头被删除后，把已选列表里不存在的 id 清理掉。
  useEffect(() => {
    setSelectedShotIds((previous) => {
      if (!previous.length) return previous;
      const ids = new Set(shotList.map((shot) => shot.id));
      const next = previous.filter((id) => ids.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [shotList]);

  const handlePageScroll = (event) => {
    scrollMemoryRef.current[scrollKeyRef.current] = event.currentTarget.scrollTop;
  };

  const closeAssetPreview = useCallback(() => {
    setAssetPreview(null);
  }, []);

  useEffect(() => {
    const currentId = projectRef.current?.id;
    if (!currentId || currentId !== project?.id || !activeTab) return;
    tabMemoryRef.current[currentId] = activeTab;
    rememberDramaTab(currentId, activeTab);
  }, [project?.id, activeTab]);

  useEffect(() => {
    watchersRef.current = watchers;
  }, [watchers]);

  useEffect(() => {
    setLibraryJobs(Array.isArray(jobs) ? jobs : []);
  }, [jobs]);

  useEffect(() => {
    if (!assetLibraryTarget) return undefined;
    let cancelled = false;
    api("/api/jobs")
      .then((payload) => {
        if (!cancelled) setLibraryJobs(Array.isArray(payload.jobs) ? payload.jobs : []);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [assetLibraryTarget]);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => () => {
    const snapshot = projectRef.current;
    if (!dirtyRef.current || !snapshot?.id) return;
    fetch(`/api/drama/projects/${encodeURIComponent(snapshot.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
      keepalive: true,
    }).catch(() => {});
  }, []);

  const setCurrentProject = useCallback((next, { markDirty = true } = {}) => {
    if (!next) return;
    projectRef.current = next;
    setProject(next);
    setProjects((previous) => {
      const found = previous.some((item) => item.id === next.id);
      if (!found) return [next, ...previous];
      return previous.map((item) => (item.id === next.id ? next : item));
    });
    if (markDirty) {
      revisionRef.current += 1;
      setDirty(true);
    }
  }, []);

  const persistNow = useCallback(async (snapshot = projectRef.current, { quiet = true } = {}) => {
    if (!snapshot?.id) return null;
    const revision = revisionRef.current;
    saveCountRef.current += 1;
    setSaving(true);
    try {
      const saved = await postJson(
        `/api/drama/projects/${encodeURIComponent(snapshot.id)}`,
        snapshot
      );
      if (saved.series_id) {
        try {
          const updatedSeries = await postJson(
            `/api/drama/series/${encodeURIComponent(saved.series_id)}`,
            {
              characters: saved.characters,
              scenes: saved.scenes,
              style: saved.style,
              aspect: saved.aspect,
              megapixels: saved.megapixels,
              precision: saved.precision,
              audio: saved.audio,
              state_carry: saved.state_carry,
              model: saved.model,
            }
          );
          const nextLibrary = seriesLibraryRef.current.map((item) => (
            item.id === updatedSeries.id ? updatedSeries : item
          ));
          seriesLibraryRef.current = nextLibrary;
          setSeriesLibrary(nextLibrary);
        } catch {
          // Series sync is best-effort; the episode itself is already saved.
        }
      }
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? saved : item
      )));
      if (projectRef.current?.id === saved.id && revisionRef.current === revision) {
        const merged = { ...projectRef.current, updated_at: saved.updated_at };
        projectRef.current = merged;
        setProject(merged);
        setDirty(false);
      }
      return saved;
    } catch (error) {
      if (!quiet) toast(error.message, "error", 6500);
      throw error;
    } finally {
      saveCountRef.current = Math.max(0, saveCountRef.current - 1);
      if (saveCountRef.current === 0) setSaving(false);
    }
  }, []);

  useEffect(() => {
    if (!dirty || !project) return undefined;
    const timer = window.setTimeout(() => {
      persistNow(projectRef.current, { quiet: true }).catch(() => {});
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dirty, persistNow, project]);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const [projectPayload, seriesPayload] = await Promise.all([
        api("/api/drama/projects"),
        api("/api/drama/series"),
      ]);
      const series = Array.isArray(seriesPayload.series) ? seriesPayload.series : [];
      seriesLibraryRef.current = series;
      setSeriesLibrary(series);
      const items = (Array.isArray(projectPayload.projects) ? projectPayload.projects : [])
        .map((item) => hydrateProjectFromSeries(item, series));
      setProjects(items);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadProjects();
  }, [loadProjects]);

  const runPreflight = useCallback(async (snapshot = projectRef.current) => {
    if (!snapshot?.id) return null;
    try {
      const payload = await postJson(`/api/drama/projects/${encodeURIComponent(snapshot.id)}/preflight`, {});
      setPreflight(payload);
      return payload;
    } catch {
      setPreflight(null);
      return null;
    }
  }, []);

  useEffect(() => {
    if (project?.id) runPreflight(projectRef.current);
  }, [project?.id, runPreflight]);

  const updateScript = useCallback((script) => {
    setCurrentProject({ ...projectRef.current, script });
  }, [setCurrentProject]);

  const updateStateCarry = useCallback((state_carry) => {
    setCurrentProject({ ...projectRef.current, state_carry });
  }, [setCurrentProject]);

  const splitScript = useCallback((count) => {
    const current = projectRef.current;
    if (!current) return;
    const nextShots = splitScriptToShots(current.script, count);
    if (!nextShots.length) {
      toast("剧本还没有可拆分的内容。", "warning", 3600);
      return;
    }
    setCurrentProject({
      ...current,
      shots: recomputeShotChain([...current.shots, ...nextShots]),
    });
    setActiveTab("shots");
    toast(`已从剧本拆分 ${nextShots.length} 个镜头。`, "success", 4200);
  }, [setCurrentProject]);

  const aiSplitScript = useCallback(async () => {
    const current = projectRef.current;
    if (!current || !String(current.script || "").trim() || aiSplitting) return;
    setAiSplitting(true);
    try {
      const payload = await postJson("/api/drama/ai-storyboard", {
        script: current.script,
        shot_count: splitCount,
        characters: current.characters || [],
        scenes: current.scenes || [],
        style: current.style || "",
      });
      const rawShots = Array.isArray(payload.shots) ? payload.shots : [];
      if (!rawShots.length) {
        toast("AI 没有返回可用分镜，请重试。", "warning", 4200);
        return;
      }
      const nextShots = rawShots.map((raw, index) => ({
        ...createShot(index > 0 ? { seconds: raw.seconds } : null),
        prompt: String(raw.prompt || "").slice(0, 4000),
        seconds: Math.max(0.2, Number(raw.seconds) || 5),
        character_ids: Array.isArray(raw.character_ids) ? raw.character_ids : [],
        scene_id: String(raw.scene_id || ""),
      }));
      setCurrentProject({
        ...current,
        shots: recomputeShotChain([...current.shots, ...nextShots]),
      });
      setActiveTab("shots");
      toast(`AI 已拆解 ${nextShots.length} 个镜头（模型 ${payload.model || ""}）。`, "success", 4600);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setAiSplitting(false);
    }
  }, [aiSplitting, setCurrentProject, splitCount]);

  const addWatchers = useCallback((items) => {
    setWatchers((previous) => {
      return mergeWatchers(previous, items.filter(Boolean));
    });
  }, []);

  const previewKeyframes = useCallback(async () => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    const shots = (current.shots || []).filter((shot) => String(shot.prompt || "").trim());
    if (!shots.length) {
      toast("请先拆分或填写分镜提示词。", "warning", 4200);
      return;
    }
    setKeyframing(true);
    try {
      const watchItems = [];
      let updatedShots = [...current.shots];
      for (const shot of shots) {
        const payload = buildKeyframePayload(current, shot, models);
        const job = await postJson("/api/jobs", payload);
        updatedShots = updatedShots.map((item) => (
          item.id === shot.id ? { ...item, keyframe_status: "generating", keyframe_job_id: job.id } : item
        ));
        watchItems.push({
          key: `${job.id}:keyframe:${shot.id}`,
          jobId: job.id,
          projectId: current.id,
          type: "keyframe",
          targetId: shot.id,
        });
      }
      const next = { ...current, shots: updatedShots };
      setCurrentProject(next);
      addWatchers(watchItems);
      await persistNow(next, { quiet: true });
      toast(`${watchItems.length} 个关键帧已加入生成队列，完成后会在分镜卡片显示。`, "success", 4600);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setKeyframing(false);
    }
  }, [addWatchers, keyframing, models, persistNow, setCurrentProject]);

  const updateSplitCount = useCallback((count) => {
    setSplitCount(Math.max(1, Math.min(12, Math.round(count) || 1)));
  }, []);

  const runBusy = useCallback(async (key, task) => {
    if (busyRef.current[key]) return;
    busyRef.current = { ...busyRef.current, [key]: true };
    setBusy(busyRef.current);
    try {
      await task();
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      const next = { ...busyRef.current };
      delete next[key];
      busyRef.current = next;
      setBusy(next);
    }
  }, []);

  const saveProjectNow = useCallback(() => runBusy("save-project", async () => {
    await persistNow(projectRef.current, { quiet: false });
    toast("短剧项目已保存。", "success", 3200);
  }), [persistNow, runBusy]);

  // Ctrl/Cmd+S 保存当前短剧项目（由 App 统一派发事件）。
  useEffect(() => {
    const onSaveShortcut = () => {
      if (view !== "detail" || !projectRef.current) return;
      saveProjectNow();
    };
    window.addEventListener("tela:drama-save", onSaveShortcut);
    return () => window.removeEventListener("tela:drama-save", onSaveShortcut);
  }, [saveProjectNow, view]);

  const finishWatcher = useCallback(async (watch, job) => {
    const finalStatus = ["completed", "failed", "canceled", "interrupted"].includes(job.status);
    if (!finalStatus || handlingRef.current.has(watch.key)) return;
    const progressKey = watch.type === "asset"
      ? assetProgressKey(watch.projectId, watch.targetId)
      : "";
    handlingRef.current.add(watch.key);
    try {
      const adopted = job.status === "completed"
        ? await postJson(`/api/jobs/${encodeURIComponent(job.id)}/adopt`, {})
        : null;
      const base = projectRef.current?.id === watch.projectId
        ? projectRef.current
        : await api(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`);
      if (watch.type === "asset") {
        const key = watch.assetKind === "scene" ? "scenes" : "characters";
        const trackedAsset = base[key].find((item) => item.id === watch.targetId);
        if (!trackedAsset || trackedAsset.generation_job_id !== job.id) {
          setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
          return;
        }
      }
      const next = patchDramaProjectForJob(base, watch, job, adopted);
      const revision = revisionRef.current;
      if (projectRef.current?.id === watch.projectId) {
        projectRef.current = next;
        setProject(next);
        setProjects((previous) => previous.map((item) => (
          item.id === next.id ? next : item
        )));
      }
      const saved = await postJson(
        `/api/drama/projects/${encodeURIComponent(watch.projectId)}`,
        next
      );
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? saved : item
      )));
      if (projectRef.current?.id === watch.projectId && revisionRef.current === revision) {
        setDirty(false);
      }
      if (progressKey) {
        setAssetProgress((previous) => ({
          ...previous,
          [progressKey]: {
            ...previous[progressKey],
            progress: job.status === "completed" ? 100 : Number(job.progress) || 0,
            status: job.status,
          },
        }));
      }
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      if (job.status === "completed") {
        const shotIndex = watch.type === "shot"
          ? projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1
          : 0;
        const label = watch.type === "asset"
          ? `${assetName(watch.assetKind)}参考图已生成。`
          : watch.type === "keyframe" ? `镜头 ${projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1} 关键帧已生成。`
          : watch.type === "extension" ? "续写片段已完成。"
          : watch.type === "shot" ? `镜头 ${shotIndex} 试拍片段已完成。`
          : "短剧成片已生成。";
        toast(label, "success", 5200);
      } else {
        toast(`短剧任务${statusText(job.status)}：${job.error || job.id}`, "error", 7000);
      }
    } catch (error) {
      if (progressKey) {
        setAssetProgress((previous) => ({
          ...previous,
          [progressKey]: {
            ...previous[progressKey],
            progress: Number(job.progress) || 0,
            status: "failed",
          },
        }));
      }
      if (watch.type === "asset") {
        try {
          const base = projectRef.current?.id === watch.projectId
            ? projectRef.current
            : await api(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`);
          const key = watch.assetKind === "scene" ? "scenes" : "characters";
          const next = {
            ...base,
            [key]: base[key].map((item) => (
              item.id === watch.targetId
                ? {
                    ...item,
                    status: item.ref_path ? "ready" : "failed",
                    generation_job_id: "",
                  }
                : item
            )),
            updated_at: new Date().toISOString(),
          };
          if (projectRef.current?.id === watch.projectId) {
            projectRef.current = next;
            setProject(next);
            setProjects((previous) => previous.map((item) => (
              item.id === next.id ? next : item
            )));
          }
          await postJson(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`, next);
        } catch {
          // The watcher still ends so the card cannot remain in a permanent loading state.
        }
      }
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      toast(error.message, "error", 6500);
    } finally {
      handlingRef.current.delete(watch.key);
    }
  }, []);

  useEffect(() => {
    if (!watchers.length) return undefined;
    let stopped = false;
    let ticking = false;
    const tick = async () => {
      if (ticking || stopped) return;
      ticking = true;
      try {
        const payload = await api("/api/jobs");
        const jobs = Array.isArray(payload.jobs) ? payload.jobs : [];
        for (const watch of watchersRef.current) {
          let job = jobs.find((item) => item.id === watch.jobId);
          if (!job) {
            try {
              job = await api(`/api/jobs/${encodeURIComponent(watch.jobId)}`);
            } catch (error) {
              if (error.message !== "任务不存在。") continue;
              job = {
                id: watch.jobId,
                status: "interrupted",
                progress: 0,
                error: "生成任务记录已不存在，请重新生成或从作品库选择图片。",
              };
            }
          }
          if (watch.type === "asset") {
            const key = assetProgressKey(watch.projectId, watch.targetId);
            setAssetProgress((previous) => {
              const finalStatuses = ["completed", "failed", "canceled", "interrupted"];
              if (
                finalStatuses.includes(previous[key]?.status)
                && !finalStatuses.includes(job.status)
              ) {
                return previous;
              }
              return {
                ...previous,
                [key]: {
                  ...previous[key],
                  progress: Math.max(0, Math.min(100, Number(job.progress) || 0)),
                  status: job.status || "running",
                },
              };
            });
          }
          await finishWatcher(watch, job);
        }
      } catch {
        // 网络短暂不可用时下一轮继续轮询
      } finally {
        ticking = false;
      }
    };
    tick();
    const timer = window.setInterval(tick, 1500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [watchers.length, finishWatcher]);

  useEffect(() => {
    const finishedStatuses = ["completed", "failed", "canceled", "interrupted"];
    const finishedKeys = Object.entries(assetProgress)
      .filter(([, item]) => finishedStatuses.includes(item?.status))
      .map(([key]) => key);
    if (!finishedKeys.length) return undefined;
    const timer = window.setTimeout(() => {
      setAssetProgress((previous) => {
        const next = { ...previous };
        let changed = false;
        for (const key of finishedKeys) {
          if (finishedStatuses.includes(next[key]?.status)) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [assetProgress]);

  const openNewSeriesDialog = useCallback(() => {
    setNewDialogMode("series");
    setNewProjectName(`未命名短剧 ${groupDramaSeries(projects).length + 1}`);
    setInheritSource(null);
    setNewProjectOpen(true);
  }, [projects]);

  const openNewEpisodeDialog = useCallback((series) => {
    const name = series || activeSeries;
    const existing = groupDramaSeries(projects).find((item) => item.name === name)?.episodes || [];
    // Prefer the episode with the richest reusable assets (old series may keep
    // characters only in the first episode); break ties by highest episode number.
    const assetScore = (item) => (item.characters?.length || 0) + (item.scenes?.length || 0);
    const source = existing.reduce((best, item) => {
      if (!best) return item;
      const score = assetScore(item);
      const bestScore = assetScore(best);
      if (score > bestScore) return item;
      if (score === bestScore && episodeNumber(item.episodeLabel) > episodeNumber(best.episodeLabel)) return item;
      return best;
    }, null);
    setNewDialogMode("episode");
    setNewProjectName(nextEpisodeLabel(existing));
    setInheritSource(source || null);
    setInheritAssets(Boolean(source));
    setActiveSeries(name);
    setNewProjectOpen(true);
  }, [activeSeries, projects]);

  const submitNewProject = useCallback(async () => {
    const name = newProjectName.trim();
    if (!name || newProjectBusy) return;
    const episodeMode = newDialogMode === "episode" && Boolean(activeSeries);
    const title = episodeMode ? `${activeSeries}·${name}` : `${name}·第一集`;
    const series = parseDramaTitle(title).series;
    if (!episodeMode && projects.some((item) => parseDramaTitle(item.title).series === name)) {
      toast("已存在同名短剧，请换一个名称。", "warning", 4200);
      return;
    }
    if (episodeMode) {
      if (series !== activeSeries) {
        toast("分集名称请写成「第二集」这样的格式。", "warning", 4200);
        return;
      }
      const sameEpisode = projects.some((item) => {
        const parsed = parseDramaTitle(item.title);
        return parsed.series === activeSeries && (parsed.episode || "正片") === name;
      });
      if (sameEpisode) {
        toast(`「${activeSeries}」里已经有「${name}」了。`, "warning", 4200);
        return;
      }
    }
    setNewProjectBusy(true);
    try {
      if (dirty && projectRef.current) {
        await persistNow(projectRef.current, { quiet: false });
      }
      const shouldInherit = episodeMode && inheritAssets && inheritSource;
      const blank = shouldInherit
        ? createEpisodeFromProject(inheritSource, title)
        : createDramaProject({
            title,
            models,
            precision: projectRef.current?.precision || "int4",
          });

      let seriesId = "";
      if (episodeMode) {
        const matched = seriesLibraryRef.current.find((item) => item.title === activeSeries);
        if (matched) seriesId = matched.id;
      } else {
        const createdSeries = await postJson("/api/drama/series", {
          title: series,
          style: blank.style,
          aspect: blank.aspect,
          megapixels: blank.megapixels,
          precision: blank.precision,
          audio: blank.audio,
          model: blank.model,
          characters: [],
          scenes: [],
        });
        seriesId = createdSeries.id;
        const nextLibrary = [createdSeries, ...seriesLibraryRef.current];
        seriesLibraryRef.current = nextLibrary;
        setSeriesLibrary(nextLibrary);
      }
      blank.series_id = seriesId;
      const saved = await postJson("/api/drama/projects", blank);
      setProjects((previous) => [saved, ...previous]);
      setNewProjectOpen(false);
      setActiveSeries(series);
      if (episodeMode) {
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab("characters");
        setView("detail");
        toast(`分集「${name}」已创建。`, "success", 4200);
      } else {
        // 新建短剧后先进入分集页面，由用户决定是否继续新建其他分集。
        setProject(null);
        projectRef.current = null;
        setView("episodes");
        toast(`短剧「${name}」已创建，已自动生成第一集。`, "success", 4600);
      }
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setNewProjectBusy(false);
    }
  }, [activeSeries, dirty, inheritAssets, inheritSource, models, newDialogMode, newProjectBusy, newProjectName, persistNow, projects]);

  useEffect(() => {
    if (!initialImport || loading) return;
    const token = String(initialImport.token || initialImport.kind || "");
    if (!token || processedImportRef.current === token) return;
    processedImportRef.current = token;
    const importProject = async () => {
      try {
        const imported = initialImport.kind === "job"
          ? projectFromJob(initialImport.job, models, projectRef.current?.precision || "int4")
          : projectFromExample(initialImport.example, models, projectRef.current?.precision || "int4");
        const saved = await postJson("/api/drama/projects", imported.project);
        setProjects((previous) => [saved, ...previous]);
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab(imported.tab);
        setView("detail");
        setWatchers((previous) => mergeWatchers(previous, projectWatchers(saved)));
        toast("已导入短剧项目，可继续补充角色、场景与分镜。", "success", 5600);
        onImportHandled?.();
      } catch (error) {
        toast(error.message, "error", 6500);
      }
    };
    importProject();
  }, [initialImport, loading, models, onImportHandled]);

  const openSeries = useCallback((series) => {
    setActiveSeries(series);
    setView("episodes");
  }, []);

  const switchProject = useCallback(async (projectId) => {
    if (!projectId) return;
    if (view === "detail" && projectId === projectRef.current?.id) return;
    try {
      if (dirty && projectRef.current) {
        await persistNow(projectRef.current, { quiet: false });
      }
      const next = hydrateProjectFromSeries(
        await api(`/api/drama/projects/${encodeURIComponent(projectId)}`),
        seriesLibraryRef.current
      );
      projectRef.current = next;
      setProject(next);
      setProjects((previous) => previous.map((item) => (
        item.id === next.id ? next : item
      )));
      setActiveSeries(parseDramaTitle(next.title).series);
      setDirty(false);
      const rememberedTab = tabMemoryRef.current[next.id];
      const nextTab = DRAMA_TABS.some(([id]) => id === rememberedTab)
        ? rememberedTab
        : ((next.shots || []).length ? "shots" : "characters");
      setActiveTab(nextTab);
      setWatchers((previous) => mergeWatchers(previous, projectWatchers(next)));
      setView("detail");
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  }, [dirty, persistNow, view]);

  const backToEpisodes = useCallback(async () => {
    if (dirty && projectRef.current) {
      await persistNow(projectRef.current, { quiet: false });
    }
    setView("episodes");
  }, [dirty, persistNow]);

  const backToList = useCallback(async () => {
    if (dirty && projectRef.current) {
      await persistNow(projectRef.current, { quiet: false });
    }
    setView("list");
  }, [dirty, persistNow]);

  const deleteProject = useCallback(async () => {
    const target = projectRef.current;
    if (!target) return;
    setConfirmDialog({
      title: "删除分集",
      message: `确定要删除「${target.title}」吗？`,
      detail: "这一集的角色、场景、分镜和续写记录会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          const remaining = projects.filter((item) => item.id !== target.id);
          setProjects(remaining);
          setDirty(false);
          forgetDramaTabs([target.id]);
          delete tabMemoryRef.current[target.id];
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => item.projectId !== target.id)
          ));
          projectRef.current = null;
          setProject(null);
          const series = parseDramaTitle(target.title).series;
          const hasMore = remaining.some((item) => parseDramaTitle(item.title).series === series);
          if (hasMore) {
            setActiveSeries(series);
            setView("episodes");
            toast("分集已删除。", "success", 3600);
          } else {
            setView("list");
            toast("分集已删除，该短剧已没有分集。", "success", 4200);
          }
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [projects]);

  const uploadFile = useCallback(async (file) => {
    const response = await fetch(
      `/api/upload?filename=${encodeURIComponent(file.name)}`,
      { method: "POST", body: file }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error || "上传失败");
    return payload;
  }, []);

  const updateAsset = useCallback((kind, id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    const key = kind === "scene" ? "scenes" : "characters";
    const next = {
      ...current,
      [key]: current[key].map((item) => (item.id === id ? { ...item, ...patch } : item)),
    };
    setCurrentProject(next);
  }, [setCurrentProject]);

  const deleteAsset = useCallback((kind, id) => {
    const current = projectRef.current;
    if (!current) return;
    if (kind === "scene") {
      setCurrentProject({
        ...current,
        scenes: current.scenes.filter((item) => item.id !== id),
        shots: current.shots.map((shot) => (
          shot.scene_id === id ? { ...shot, scene_id: "" } : shot
        )),
      });
    } else {
      setCurrentProject({
        ...current,
        characters: current.characters.filter((item) => item.id !== id),
        shots: current.shots.map((shot) => ({
          ...shot,
          character_ids: (shot.character_ids || []).filter((item) => item !== id),
        })),
      });
    }
  }, [setCurrentProject]);

  const uploadAssetImage = useCallback((kind, id, file) => {
    runBusy(`asset-upload-${id}`, async () => {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== "image") throw new Error("角色与场景参考只支持图片。");
      updateAsset(kind, id, {
        ref_path: uploaded.path,
        ref_url: uploaded.url,
        source_job_id: "",
        status: "ready",
      });
      await persistNow(projectRef.current, { quiet: true });
      toast(`${assetName(kind)}参考图已上传。`, "success", 3600);
    });
  }, [persistNow, runBusy, updateAsset, uploadFile]);

  const generateAssetImage = useCallback((kind, id) => {
    runBusy(`asset-generate-${id}`, async () => {
      const current = projectRef.current;
      const key = kind === "scene" ? "scenes" : "characters";
      const asset = current[key].find((item) => item.id === id);
      if (!asset) throw new Error("没有找到要生成的素材。");
      const payload = buildAssetImagePayload(current, asset, kind, models);
      const progressKey = assetProgressKey(current.id, id);
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: { progress: 0, status: "submitting" },
      }));
      let job;
      try {
        job = await postJson("/api/jobs", payload);
      } catch (error) {
        setAssetProgress((previous) => {
          const next = { ...previous };
          delete next[progressKey];
          return next;
        });
        throw error;
      }
      const latest = projectRef.current;
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: {
          progress: 0,
          status: job.status || "queued",
        },
      }));
      const next = {
        ...latest,
        [key]: latest[key].map((item) => (
          item.id === id
            ? { ...item, status: "generating", generation_job_id: job.id }
            : item
        )),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:asset:${id}`,
        jobId: job.id,
        projectId: latest.id,
        type: "asset",
        assetKind: kind,
        targetId: id,
      }]);
      await persistNow(next, { quiet: true });
      toast(`${assetName(kind)}图已加入生成队列。`, "success", 4200);
    });
  }, [addWatchers, models, persistNow, runBusy, setCurrentProject]);

  const adoptLibraryAsset = useCallback(async (items) => {
    const target = assetLibraryTarget;
    const adopted = Array.isArray(items) ? items[0] : null;
    if (!target || !adopted?.path || !adopted?.url) return;

    const activeWatchers = watchersRef.current.filter((watch) => (
      watch.type === "asset"
      && watch.projectId === projectRef.current?.id
      && watch.assetKind === target.kind
      && watch.targetId === target.id
    ));
    if (activeWatchers.length) {
      const activeKeys = new Set(activeWatchers.map((watch) => watch.key));
      const remaining = watchersRef.current.filter((watch) => !activeKeys.has(watch.key));
      watchersRef.current = remaining;
      setWatchers(remaining);
      await Promise.all(activeWatchers.map((watch) => (
        postJson(`/api/jobs/${encodeURIComponent(watch.jobId)}/cancel`, {}).catch(() => null)
      )));
    }

    updateAsset(target.kind, target.id, {
      ref_path: adopted.path,
      ref_url: adopted.url,
      source_job_id: adopted.source_job_id || "",
      generation_job_id: "",
      status: "ready",
    });
    const progressKey = assetProgressKey(projectRef.current?.id, target.id);
    setAssetProgress((previous) => {
      const next = { ...previous };
      delete next[progressKey];
      return next;
    });
    try {
      await persistNow(projectRef.current, { quiet: true });
    } catch (error) {
      toast(`作品图片已采用，但保存失败：${error.message}`, "error", 6500);
    }
  }, [assetLibraryTarget, persistNow, updateAsset]);

  const updateShot = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      shots: current.shots.map((shot) => (
        shot.id === id ? { ...shot, ...patch, status: "draft" } : shot
      )),
    });
  }, [setCurrentProject]);

  const moveShot = useCallback((id, direction) => {
    const current = projectRef.current;
    if (!current) return;
    const index = current.shots.findIndex((shot) => shot.id === id);
    const destination = index + direction;
    if (index < 0 || destination < 0 || destination >= current.shots.length) return;
    const shots = [...current.shots];
    [shots[index], shots[destination]] = [shots[destination], shots[index]];
    setCurrentProject({ ...current, shots });
  }, [setCurrentProject]);

  const deleteShot = useCallback((id) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      shots: current.shots.filter((shot) => shot.id !== id),
    });
  }, [setCurrentProject]);

  const submitStoryboard = useCallback(() => {
    runBusy("storyboard-render", async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const payload = buildStoryboardPayload(current);
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const next = {
        ...latest,
        render_job_id: job.id,
        render_status: "queued",
        render_output_url: "",
        shots: latest.shots.map((shot) => ({ ...shot, status: "queued", job_id: job.id })),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:render:${latest.id}`,
        jobId: job.id,
        projectId: latest.id,
        type: "render",
        targetId: latest.id,
      }]);
      await persistNow(next, { quiet: true });
      toast(`短剧成片任务 ${job.id} 已加入队列。`, "success", 5200);
    });
  }, [addWatchers, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

  const renderShot = useCallback((shotId) => {
    runBusy(`shot-render-${shotId}`, async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const shot = current.shots.find((item) => item.id === shotId);
      if (!shot) throw new Error("没有找到要试拍的镜头。");
      const payload = buildSingleShotPayload(current, shot);
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const next = {
        ...latest,
        shots: latest.shots.map((item) => (
          item.id === shotId ? { ...item, status: "queued", job_id: job.id } : item
        )),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:shot:${shotId}`,
        jobId: job.id,
        projectId: latest.id,
        type: "shot",
        targetId: shotId,
      }]);
      await persistNow(next, { quiet: true });
      toast(`镜头 ${latest.shots.findIndex((item) => item.id === shotId) + 1} 试拍任务 ${job.id} 已加入队列。`, "success", 5200);
    });
  }, [addWatchers, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

  const updateExtension = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      extensions: current.extensions.map((item) => (
        item.id === id ? { ...item, ...patch } : item
      )),
    });
  }, [setCurrentProject]);

  const uploadExtensionSource = useCallback((id, file) => {
    runBusy(`extension-upload-${id}`, async () => {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== "video") throw new Error("续写源素材必须是视频。");
      updateExtension(id, {
        source_path: uploaded.path,
        source_name: file.name,
        source_url: uploaded.url,
        status: "draft",
        output_url: "",
        output_path: "",
        output_name: "",
      });
      await persistNow(projectRef.current, { quiet: true });
      toast("已添加续写源视频。", "success", 3600);
    });
  }, [persistNow, runBusy, updateExtension, uploadFile]);

  const submitExtension = useCallback((id) => {
    runBusy(`extension-render-${id}`, async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const extension = current.extensions.find((item) => item.id === id);
      if (!extension) throw new Error("没有找到续写片段。");
      const payload = buildExtensionPayload(current, extension);
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const next = {
        ...latest,
        extensions: latest.extensions.map((item) => (
          item.id === id
            ? { ...item, status: "queued", job_id: job.id, output_url: "" }
            : item
        )),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:extension:${id}`,
        jobId: job.id,
        projectId: latest.id,
        type: "extension",
        targetId: id,
      }]);
      await persistNow(next, { quiet: true });
      toast(`续写任务 ${job.id} 已加入队列。`, "success", 5200);
    });
  }, [addWatchers, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

  const continueExtension = useCallback((extension) => {
    const current = projectRef.current;
    if (!current || !extension.output_path) return;
    const next = createExtension({
      path: extension.output_path,
      name: extension.output_name || basename(extension.output_path),
      url: extension.output_url,
    });
    next.seconds = extension.seconds;
    setCurrentProject({
      ...current,
      extensions: [...current.extensions, next],
    });
    toast("已新建续写段，源视频使用上一段成片。", "success", 3600);
  }, [setCurrentProject]);

  const applyVideoPreset = useCallback((steps) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      model: {
        ...current.model,
        ...quickVideoModel(models, current.precision, steps),
      },
    });
  }, [models, setCurrentProject]);

  const changePrecision = useCallback((precision) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      precision,
      model: {
        ...current.model,
        ...quickVideoModel(models, precision, Number(current.model.steps) || 6),
      },
    });
  }, [models, setCurrentProject]);

  if (loading) {
    return (
      <div className="drama-page drama-loading-page" aria-busy="true" aria-label="正在加载短剧项目">
        <div className="drama-skeleton-head">
          <span className="drama-skeleton-line shimmer w-20" />
          <span className="drama-skeleton-line shimmer w-45 tall" />
          <span className="drama-skeleton-line shimmer w-35" />
        </div>
        <div className="drama-skeleton-grid">
          {Array.from({ length: 6 }).map((_, index) => (
            <div className="drama-skeleton-card" key={index}>
              <div className="drama-skeleton-cover shimmer" />
              <div className="drama-skeleton-body">
                <span className="drama-skeleton-line shimmer w-70" />
                <span className="drama-skeleton-line shimmer w-45" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const confirmDeleteProject = (target, totalEpisodes = 1) => {
    setConfirmDialog({
      title: "删除分集",
      message: `确定要删除「${target.title}」吗？`,
      detail: totalEpisodes <= 1
        ? "这一集的角色、场景、分镜和续写记录会一并删除；它是这部短剧的最后一集，删除后整部短剧会从「我的短剧」里移除。此操作不可恢复。"
        : "这一集的角色、场景、分镜和续写记录会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          setProjects((previous) => previous.filter((item) => item.id !== target.id));
          forgetDramaTabs([target.id]);
          delete tabMemoryRef.current[target.id];
          if (projectRef.current?.id === target.id) {
            projectRef.current = null;
            setProject(null);
          }
          toast("分集已删除。", "success", 3600);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  };

  const confirmDeleteSeries = (series) => {
    const episodes = series?.episodes || [];
    if (!episodes.length) return;
    const names = episodes.map((item) => item.episodeLabel).join("、");
    setConfirmDialog({
      title: "删除短剧",
      message: `确定要删除短剧「${series.name}」吗？`,
      detail: `会一并删除这部短剧的全部 ${episodes.length} 集（${names}），包含各集的角色、场景、分镜和续写记录，此操作不可恢复。`,
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          const ids = [];
          for (const episode of episodes) {
            await api(`/api/drama/projects/${encodeURIComponent(episode.id)}`, { method: "DELETE" });
            ids.push(episode.id);
          }
          const seriesId = episodes.find((item) => item.series_id)?.series_id;
          if (seriesId) {
            try {
              await api(`/api/drama/series/${encodeURIComponent(seriesId)}`, { method: "DELETE" });
              const nextLibrary = seriesLibraryRef.current.filter((item) => item.id !== seriesId);
              seriesLibraryRef.current = nextLibrary;
              setSeriesLibrary(nextLibrary);
            } catch {
              // Orphan series cleanup is best-effort.
            }
          }
          const idSet = new Set(ids);
          setProjects((previous) => previous.filter((item) => !idSet.has(item.id)));
          forgetDramaTabs(ids);
          ids.forEach((id) => { delete tabMemoryRef.current[id]; });
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => !idSet.has(item.projectId))
          ));
          if (projectRef.current && idSet.has(projectRef.current.id)) {
            projectRef.current = null;
            setProject(null);
          }
          toast(`短剧「${series.name}」已删除。`, "success", 3600);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  };

  if (view === "list" || (!project && view !== "episodes")) {
    const seriesList = groupDramaSeries(projects);
    return (
      <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
        <DramaSeriesHome
          series={seriesList}
          onCreate={openNewSeriesDialog}
          onOpen={openSeries}
          onDelete={confirmDeleteSeries}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title="新建短剧"
          eyebrow="DRAMA STUDIO"
          label="短剧名称"
          placeholder="例如：雨夜追凶"
          lead="新建后会进入分集页面，并自动生成第一集，可继续添加其他分集。"
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => (
            value && seriesList.some((item) => item.name === value) ? "已存在同名短剧，请换一个名称。" : ""
          )}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel="创建短剧"
          busy={newProjectBusy}
        />
        <ConfirmDialog
          open={Boolean(confirmDialog)}
          title={confirmDialog?.title}
          message={confirmDialog?.message}
          detail={confirmDialog?.detail}
          confirmLabel={confirmDialog?.confirmLabel}
          cancelLabel={confirmDialog?.cancelLabel}
          tone={confirmDialog?.tone}
          onConfirm={confirmDialog?.onConfirm}
          onCancel={() => setConfirmDialog(null)}
        />
      </div>
    );
  }

  if (view === "episodes") {
    const group = groupDramaSeries(projects).find((item) => item.name === activeSeries);
    const episodes = group ? group.episodes : [];
    return (
      <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
        <DramaEpisodes
          seriesName={activeSeries}
          episodes={episodes}
          onOpen={switchProject}
          onBack={backToList}
          onCreateEpisode={() => openNewEpisodeDialog(activeSeries)}
          onDelete={(target) => confirmDeleteProject(target, episodes.length)}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title={`新建分集 · ${activeSeries}`}
          eyebrow="EPISODES"
          label="分集名称"
          placeholder="例如：第二集"
          lead="新建后会直接进入这一集的创作详情，可继续添加角色、场景与分镜。"
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => {
            if (!value) return "";
            if (parseDramaTitle(`${activeSeries}·${value}`).series !== activeSeries) {
              return "分集名称请写成「第二集」这样的格式。";
            }
            const taken = episodes.some((item) => item.episodeLabel === value);
            return taken ? "已存在同名分集，请换一个名称。" : "";
          }}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel="创建分集"
          busy={newProjectBusy}
          inherit={inheritAssets}
          onInheritChange={setInheritAssets}
          inheritLabel={newDialogMode === "episode" && inheritSource
            ? `将复制「${inheritSource.title}」的角色、场景、风格与模型配置，分镜从空开始。`
            : ""}
        />
        <ConfirmDialog
          open={Boolean(confirmDialog)}
          title={confirmDialog?.title}
          message={confirmDialog?.message}
          detail={confirmDialog?.detail}
          confirmLabel={confirmDialog?.confirmLabel}
          cancelLabel={confirmDialog?.cancelLabel}
          tone={confirmDialog?.tone}
          onConfirm={confirmDialog?.onConfirm}
          onCancel={() => setConfirmDialog(null)}
        />
      </div>
    );
  }

  const totalFrames = (project.shots || []).reduce(
    (sum, shot) => sum + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)),
    0
  );
  const readiness = dramaAssetReadiness(project);
  const modelName = project.model?.checkpoint
    ? basename(project.model.checkpoint).replace(/\.[^.]+$/, "")
    : "";
  const modelLabel = [
    modelName,
    project.precision?.toUpperCase(),
    `${project.model?.steps || 6} 步`,
    String(project.model?.sampler || "lcm").toUpperCase(),
    (project.model?.loras || []).length ? `${project.model.loras.length} LoRA` : "",
  ].filter(Boolean).join(" · ");
  const shotStats = (project.shots || []).reduce((acc, shot) => {
    acc.total += 1;
    acc[shotStage(shot)] += 1;
    return acc;
  }, { total: 0, done: 0, busy: 0, failed: 0, draft: 0 });

  const toggleSelectShot = (shotId) => {
    setSelectedShotIds((previous) => (
      previous.includes(shotId)
        ? previous.filter((id) => id !== shotId)
        : [...previous, shotId]
    ));
  };

  const toggleSelectCurrentPage = () => {
    const pageIds = shotPager.pageItems.map((entry) => entry.shot.id);
    if (!pageIds.length) return;
    const allSelected = pageIds.every((id) => selectedShotIds.includes(id));
    setSelectedShotIds((previous) => (
      allSelected
        ? previous.filter((id) => !pageIds.includes(id))
        : [...new Set([...previous, ...pageIds])]
    ));
  };

  const addShot = () => {
    const last = project.shots[project.shots.length - 1];
    setCurrentProject({ ...project, shots: [...project.shots, createShot(last)] });
    setShotFilter("all");
    pendingShotJumpRef.current = project.shots.length + 1;
  };

  const jumpToShot = () => {
    const total = project.shots.length;
    const target = Math.round(Number(shotJumpValue));
    if (!total || !Number.isFinite(target)) return;
    const clamped = Math.max(1, Math.min(total, target));
    setShotJumpValue("");
    const position = shotEntries.findIndex((entry) => entry.index === clamped - 1);
    if (position < 0) {
      pendingShotJumpRef.current = clamped;
      setShotFilter("all");
      return;
    }
    shotPager.setPage(Math.floor(position / shotPager.pageSize) + 1);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.getElementById(`drama-shot-${shotEntries[position].shot.id}`)?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
      });
    });
  };

  const applyBatchShotSeconds = () => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    const seconds = Math.max(0.2, Math.min(120, Number(batchShotSeconds) || 5));
    const selectedSet = new Set(selectedShotIds);
    setCurrentProject({
      ...current,
      shots: current.shots.map((shot) => (
        selectedSet.has(shot.id) ? { ...shot, seconds, status: "draft" } : shot
      )),
    });
    toast(`已把选中的 ${selectedSet.size} 个镜头时长设为 ${seconds} 秒。`, "success", 3600);
  };

  const requestBatchDeleteShots = () => {
    if (!selectedShotIds.length) return;
    const selectedSet = new Set(selectedShotIds);
    setConfirmDialog({
      title: "批量删除镜头",
      message: `确定要删除选中的 ${selectedSet.size} 个镜头吗？`,
      detail: "删除后无法恢复，剩余镜头会重新排列并刷新承接关系。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: () => {
        const current = projectRef.current;
        if (current) {
          setCurrentProject({
            ...current,
            shots: recomputeShotChain(current.shots.filter((shot) => !selectedSet.has(shot.id))),
          });
        }
        setSelectedShotIds([]);
        setConfirmDialog(null);
      },
    });
  };

  return (
    <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
      <section className="drama-head">
        <div className="drama-head-title">
          <span className="eyebrow">{activeSeries ? activeSeries : "DRAMA STUDIO"}</span>
          <div className="drama-title-row">
            <input
              className="drama-title-input"
              value={parseDramaTitle(project.title).episode || project.title}
              aria-label="分集名称"
              onChange={(event) => {
                const series = parseDramaTitle(project.title).series;
                setCurrentProject({
                  ...project,
                  title: series ? `${series}·${event.target.value}` : event.target.value,
                });
              }}
            />
            <button
              type="button"
              className={`drama-save-chip${dirty ? " dirty" : ""}`}
              onClick={saveProjectNow}
              disabled={saving}
              title={dirty ? "点击保存项目" : "所有修改已保存"}
            >
              <span className="dot" aria-hidden="true" />
              {saving ? "保存中…" : dirty ? "未保存 · 点击保存" : "已保存"}
            </button>
          </div>
          <div className="drama-head-meta">
            <span>{project.characters.length} 个角色</span>
            <span>{project.scenes.length} 个场景</span>
            <span>{project.shots.length} 个分镜</span>
            <span>
              参考就绪 {readiness.charactersReady}/{readiness.characters} 角色 · {readiness.scenesReady}/{readiness.scenes} 场景
            </span>
          </div>
        </div>
        <div className="drama-head-actions">
          <button type="button" className="mini-button" onClick={backToEpisodes}>← 返回分集</button>
          <Select className="drama-head-select" value={project.id} onChange={(event) => switchProject(event.target.value)} aria-label="切换分集">
            {projects
              .filter((item) => parseDramaTitle(item.title).series === parseDramaTitle(project.title).series)
              .sort((a, b) => (
                episodeNumber(parseDramaTitle(a.title).episode)
                - episodeNumber(parseDramaTitle(b.title).episode)
              ))
              .map((item) => <option key={item.id} value={item.id}>{parseDramaTitle(item.title).episode || item.title}</option>)}
          </Select>
          <button type="button" className="mini-button" onClick={() => openNewEpisodeDialog(parseDramaTitle(project.title).series)}>＋ 新建一集</button>
          <DramaHeadMoreMenu
            saving={saving}
            dirty={dirty}
            onSave={saveProjectNow}
            onDelete={() => runBusy("delete-project", deleteProject)}
          />
        </div>
      </section>

      <PreflightPanel preflight={preflight} onRefresh={() => runPreflight(projectRef.current)} />

      <section className="drama-overview">
        <details
          className="drama-settings"
          open={settingsOpen}
          onToggle={(event) => {
            const nextOpen = event.currentTarget.open;
            setSettingsOpen(nextOpen);
            rememberSettingsOpen(nextOpen);
          }}
        >
          <summary>
            <span>项目设定</span>
            <em>{project.aspect} · {project.megapixels} MP · {modelLabel} · {settingsOpen ? "点击收起" : "点击展开"}</em>
          </summary>
          <div className="drama-settings-body">
            <label className="drama-wide-field">
              <span>统一影像风格</span>
              <textarea
                rows="3"
                value={project.style || ""}
                placeholder="会写入每个分镜与续写提示词，例如：实拍电影短剧、冷色雨夜、暖色实用光、克制的镜头运动…"
                onChange={(event) => setCurrentProject({ ...project, style: event.target.value })}
              />
            </label>
            <div className="drama-config-grid">
              <label><span>画幅</span>
                <Select size="sm" value={project.aspect} onChange={(event) => setCurrentProject({ ...project, aspect: event.target.value })}>
                  {ASPECTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label><span>像素</span>
                <Select size="sm" value={project.megapixels} onChange={(event) => setCurrentProject({ ...project, megapixels: event.target.value })}>
                  {VIDEO_MEGAPIXELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label><span>精度</span>
                <Select size="sm" value={project.precision} onChange={(event) => changePrecision(event.target.value)}>
                  <option value="int4">INT4 · 低显存</option>
                  <option value="int8">INT8 · 高画质</option>
                </Select>
              </label>
              <label><span>声音</span>
                <Select size="sm" value={project.audio} onChange={(event) => setCurrentProject({ ...project, audio: event.target.value })}>
                  <option value="generate">自动生成</option>
                  <option value="forced">强制生成对白/声音</option>
                  <option value="none">静音</option>
                </Select>
              </label>
            </div>
            <div className="drama-preset-row">
              <span>快速预设</span>
              {[4, 6, 8].map((steps) => (
                <button
                  type="button"
                  key={steps}
                  className={`mini-button${String(project.model?.steps) === String(steps) ? " accent-outline" : ""}`}
                  onClick={() => applyVideoPreset(steps)}
                >
                  {steps} 步 · {steps === 6 ? "LCM" : steps === 8 ? "画质" : "极速"}
                </button>
              ))}
              <small>会同步匹配主模型、文本编码器、采样器和 LoRA。</small>
            </div>
            <div className="drama-config-grid model-grid">
              <label className="drama-model-field"><span>视频主模型</span>
                <Select
                  value={project.model?.checkpoint || ""}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, checkpoint: event.target.value },
                  })}
                >
                  <option value="">请选择主模型</option>
                  {models.checkpoints.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                </Select>
              </label>
              <label><span>采样器</span>
                <Select
                  size="sm"
                  value={project.model?.sampler || "lcm"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, sampler: event.target.value },
                  })}
                >
                  {SAMPLERS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </Select>
              </label>
              <label><span>采样步数</span>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={project.model?.steps || "6"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, steps: event.target.value },
                  })}
                />
              </label>
              <label><span>CFG</span>
                <input
                  type="number"
                  min="0"
                  max="20"
                  step="0.1"
                  value={project.model?.cfg || "1"}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, cfg: event.target.value },
                  })}
                />
              </label>
              <label className="drama-model-field"><span>文本编码器</span>
                <Select
                  value={project.model?.text_encoder || ""}
                  onChange={(event) => setCurrentProject({
                    ...project,
                    model: { ...project.model, text_encoder: event.target.value },
                  })}
                >
                  <option value="">自动 / 不使用</option>
                  {models.text_encoders.map((item) => <option key={item.path} value={item.path}>{item.name}</option>)}
                </Select>
              </label>
              <div className="drama-model-hint">
                <span>{project.model?.checkpoint ? basename(project.model.checkpoint) : "尚未选择主模型"}</span>
                <small>图片生成会独立选择 H3-Image 模型，不受这里影响。</small>
              </div>
            </div>
          </div>
        </details>
      </section>

      <nav className="drama-tabs" aria-label="短剧创作步骤">
        {DRAMA_TABS.map(([id, label]) => (
          <button
            type="button"
            key={id}
            className={activeTab === id ? "active" : ""}
            onClick={() => setActiveTab(id)}
          >
            {label}
            <span>{id === "script" ? (project.script ? project.script.length : 0) : id === "characters" ? project.characters.length : id === "scenes" ? project.scenes.length : id === "shots" ? project.shots.length : project.extensions.length}</span>
          </button>
        ))}
      </nav>

      <main className="drama-workspace">
        {activeTab === "script" ? (
          <ScriptPanel
            script={project.script || ""}
            onChangeScript={updateScript}
            onSplit={(count) => splitScript(count)}
            onAiSplit={aiSplitScript}
            aiSplitting={aiSplitting}
            splitCount={splitCount}
            onChangeSplitCount={updateSplitCount}
            onRenderAll={submitStoryboard}
            busy={Boolean(busy["storyboard-render"])}
            onPreviewKeyframes={previewKeyframes}
            keyframing={keyframing}
            stateCarry={project.state_carry || ""}
            onChangeStateCarry={updateStateCarry}
          />
        ) : null}

        {activeTab === "characters" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">CAST</span>
                <h2>角色库</h2>
                <p>每个角色只维护一次外观与 RefMod，分镜里勾选即可复用，并自动作为该镜的人物参考。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  const next = createCharacter(`角色 ${project.characters.length + 1}`);
                  setCurrentProject({ ...project, characters: [...project.characters, next] });
                  characterPager.setPage(Math.max(1, Math.ceil((project.characters.length + 1) / characterPager.pageSize)));
                }}
              >
                ＋ 添加角色
              </button>
            </header>
            {project.characters.length ? (
              <>
                <div className="drama-asset-grid">
                  {characterPager.pageItems.map((character) => (
                    <AssetCard
                      key={character.id}
                      kind="character"
                      asset={character}
                      refmods={refmods}
                      busy={Boolean(busy[`asset-upload-${character.id}`] || busy[`asset-generate-${character.id}`])}
                      progress={assetProgress[assetProgressKey(project.id, character.id)]}
                      onChange={(patch) => updateAsset("character", character.id, patch)}
                      onDelete={() => deleteAsset("character", character.id)}
                      onUpload={(file) => uploadAssetImage("character", character.id, file)}
                      onGenerate={() => generateAssetImage("character", character.id)}
                      onPreview={setAssetPreview}
                      onSelectLibrary={() => setAssetLibraryTarget({ kind: "character", id: character.id })}
                    />
                  ))}
                </div>
                {characterPager.total > characterPager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={characterPager.page}
                    pageSize={characterPager.pageSize}
                    total={characterPager.total}
                    unit="个角色"
                    onPageChange={characterPager.setPage}
                    onPageSizeChange={characterPager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有角色</strong>
                <span>先添加主角和配角，后续每个分镜都能沿用同一套人物参考。</span>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "scenes" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">LOCATIONS</span>
                <h2>场景库</h2>
                <p>一个项目可反复使用同一场景图，保持空间布局、时间、天气和光线方向一致。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  const next = createScene(`场景 ${project.scenes.length + 1}`);
                  setCurrentProject({ ...project, scenes: [...project.scenes, next] });
                  scenePager.setPage(Math.max(1, Math.ceil((project.scenes.length + 1) / scenePager.pageSize)));
                }}
              >
                ＋ 添加场景
              </button>
            </header>
            {project.scenes.length ? (
              <>
                <div className="drama-asset-grid">
                  {scenePager.pageItems.map((scene) => (
                    <AssetCard
                      key={scene.id}
                      kind="scene"
                      asset={scene}
                      refmods={refmods}
                      busy={Boolean(busy[`asset-upload-${scene.id}`] || busy[`asset-generate-${scene.id}`])}
                      progress={assetProgress[assetProgressKey(project.id, scene.id)]}
                      onChange={(patch) => updateAsset("scene", scene.id, patch)}
                      onDelete={() => deleteAsset("scene", scene.id)}
                      onUpload={(file) => uploadAssetImage("scene", scene.id, file)}
                      onGenerate={() => generateAssetImage("scene", scene.id)}
                      onPreview={setAssetPreview}
                      onSelectLibrary={() => setAssetLibraryTarget({ kind: "scene", id: scene.id })}
                    />
                  ))}
                </div>
                {scenePager.total > scenePager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={scenePager.page}
                    pageSize={scenePager.pageSize}
                    total={scenePager.total}
                    unit="个场景"
                    onPageChange={scenePager.setPage}
                    onPageSizeChange={scenePager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有场景</strong>
                <span>先建立主场景和常用空间，续写与新镜头都能继续沿用相同视觉。</span>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "shots" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">STORYBOARD</span>
                <h2>分镜台</h2>
                <p>{project.shots.length} 镜 · 约 {(totalFrames / 24).toFixed(1)} 秒 · {totalFrames} 帧。勾选角色和场景后，每镜会自动带上对应参考图。</p>
              </div>
              <div className="drama-section-actions">
                <button type="button" className="mini-button" onClick={addShot}>＋ 添加镜头</button>
                <button
                  type="button"
                  className="button model-path-button"
                  disabled={Boolean(busy["storyboard-render"])}
                  onClick={submitStoryboard}
                >
                  {busy["storyboard-render"] ? "提交中…" : "生成短剧成片"}
                </button>
              </div>
            </header>

            {project.shots.length ? (
              <div className="drama-shot-overview">
                <div
                  className="drama-shot-progress"
                  role="img"
                  aria-label={`成片进度 ${shotStats.done}/${shotStats.total}`}
                >
                  <span
                    style={{
                      width: `${shotStats.total ? Math.round((shotStats.done / shotStats.total) * 100) : 0}%`,
                    }}
                  />
                </div>
                <div className="drama-shot-progress-meta">
                  <span className="ok">已成片 {shotStats.done}/{shotStats.total}</span>
                  {shotStats.busy ? <span className="busy">生成中 {shotStats.busy}</span> : null}
                  {shotStats.failed ? <span className="error">失败 {shotStats.failed}</span> : null}
                  <span>草稿 {shotStats.draft}</span>
                </div>
              </div>
            ) : null}

            {project.render_job_id || project.render_output_url ? (
              <div className="drama-render-panel">
                <div>
                  <span className={`drama-status ${statusTone(project.render_status)}`}>{statusText(project.render_status)}</span>
                  <strong>项目成片</strong>
                  <small>{project.render_job_id ? `任务 ${project.render_job_id}` : "已生成稳定成片"}</small>
                </div>
                {project.render_output_url ? (
                  <video src={project.render_output_url} controls preload="metadata" />
                ) : (
                  <div className="drama-render-wait">
                    <span className="drama-spinner small" />
                    <p>正在逐镜渲染并拼接，完成后会自动收进项目。</p>
                  </div>
                )}
                <div className="drama-render-actions">
                  {project.render_job_id && onOpenJob ? (
                    <button type="button" className="mini-button" onClick={() => onOpenJob(project.render_job_id)}>查看任务与日志</button>
                  ) : null}
                  {project.render_output_url ? <a className="mini-button" href={project.render_output_url} download>下载成片</a> : null}
                </div>
              </div>
            ) : null}

            {project.shots.length ? (
              <>
                <div className="drama-shot-toolbar">
                  <FilterChips
                    ariaLabel="按分镜状态筛选"
                    value={shotFilter}
                    onChange={setShotFilter}
                    options={[
                      ["all", "全部", shotStats.total],
                      ["draft", "草稿", shotStats.draft],
                      ["busy", "生成中", shotStats.busy],
                      ["failed", "失败", shotStats.failed],
                      ["done", "已成片", shotStats.done],
                    ]}
                  />
                  <div className="drama-shot-toolbar-right">
                    <div className="drama-shot-jump">
                      <input
                        type="number"
                        min="1"
                        max={project.shots.length}
                        value={shotJumpValue}
                        placeholder="镜号"
                        aria-label="跳到第几镜"
                        onChange={(event) => setShotJumpValue(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter") {
                            event.preventDefault();
                            jumpToShot();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="mini-button"
                        onClick={jumpToShot}
                        disabled={!String(shotJumpValue).trim()}
                      >
                        跳到
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`mini-button${shotSelectMode ? " accent-outline" : ""}`}
                      onClick={() => {
                        setShotSelectMode((value) => !value);
                        setSelectedShotIds([]);
                      }}
                    >
                      {shotSelectMode ? "退出批量" : "批量选择"}
                    </button>
                  </div>
                </div>

                {shotSelectMode ? (
                  <div className="drama-shot-batch">
                    <span className="drama-batch-count">已选 {selectedShotIds.length} 镜</span>
                    <button type="button" className="mini-button" onClick={toggleSelectCurrentPage}>
                      本页全选/取消
                    </button>
                    <label className="drama-batch-seconds">
                      <span>时长</span>
                      <input
                        type="number"
                        min="0.2"
                        max="120"
                        step="0.5"
                        value={batchShotSeconds}
                        onChange={(event) => setBatchShotSeconds(Number(event.target.value) || 0.2)}
                      />
                      <em>秒</em>
                    </label>
                    <button
                      type="button"
                      className="mini-button"
                      disabled={!selectedShotIds.length}
                      onClick={applyBatchShotSeconds}
                    >
                      设为该时长
                    </button>
                    <button
                      type="button"
                      className="mini-button danger-outline"
                      disabled={!selectedShotIds.length}
                      onClick={requestBatchDeleteShots}
                    >
                      删除所选
                    </button>
                    {selectedShotIds.length ? (
                      <button type="button" className="mini-button" onClick={() => setSelectedShotIds([])}>
                        清空选择
                      </button>
                    ) : null}
                  </div>
                ) : null}

                {shotEntries.length ? (
                  <>
                    <div className="drama-shot-list">
                      {shotPager.pageItems.map((entry) => {
                        const { shot, index } = entry;
                        return (
                          <ShotCard
                            key={shot.id}
                            index={index}
                            total={project.shots.length}
                            shot={shot}
                            characters={project.characters}
                            scenes={project.scenes}
                            onChange={(patch) => updateShot(shot.id, patch)}
                            onMove={(direction) => {
                              const destination = index + direction;
                              moveShot(shot.id, direction);
                              // 跨页移动时跟随镜头切换页码，避免它从当前页“消失”。
                              if (shotFilter === "all" && destination >= 0 && destination < project.shots.length) {
                                shotPager.setPage(Math.floor(destination / shotPager.pageSize) + 1);
                              }
                            }}
                            onDelete={() => deleteShot(shot.id)}
                            onRender={() => renderShot(shot.id)}
                            busy={Boolean(busy[`shot-render-${shot.id}`])}
                            selectable={shotSelectMode}
                            checked={selectedShotIds.includes(shot.id)}
                            onToggleSelect={() => toggleSelectShot(shot.id)}
                          />
                        );
                      })}
                    </div>
                    {shotPager.total > shotPager.pageSize ? (
                      <Pagination
                        className="drama-pager"
                        page={shotPager.page}
                        pageSize={shotPager.pageSize}
                        total={shotPager.total}
                        unit="个分镜"
                        onPageChange={shotPager.setPage}
                        onPageSizeChange={shotPager.setPageSize}
                      />
                    ) : null}
                  </>
                ) : (
                  <div className="drama-empty-state">
                    <strong>没有符合筛选的镜头</strong>
                    <span>当前状态筛选下没有匹配的分镜。</span>
                    <button type="button" className="mini-button" onClick={() => setShotFilter("all")}>
                      查看全部分镜
                    </button>
                  </div>
                )}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>分镜台还是空的</strong>
                <span>添加第一镜，写清主体动作、景别、镜头运动、光线与声音。</span>
                <button type="button" className="mini-button accent-outline" onClick={addShot}>
                  添加第一镜
                </button>
              </div>
            )}
          </section>
        ) : null}

        {activeTab === "extensions" ? (
          <section>
            <header className="drama-section-head">
              <div>
                <span className="eyebrow">CONTINUATION</span>
                <h2>视频续写</h2>
                <p>从已有片段结尾继续动作；完成后可直接“以本段继续”，逐段延长同一场戏。</p>
              </div>
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  setCurrentProject({
                    ...project,
                    extensions: [...project.extensions, createExtension()],
                  });
                  extensionPager.setPage(Math.max(1, Math.ceil((project.extensions.length + 1) / extensionPager.pageSize)));
                }}
              >
                ＋ 新建续写段
              </button>
            </header>
            {project.extensions.length ? (
              <>
                <div className="drama-extension-list">
                  {extensionPager.pageItems.map((extension) => (
                    <ExtensionCard
                      key={extension.id}
                      extension={extension}
                      characters={project.characters}
                      scenes={project.scenes}
                      busy={Boolean(busy[`extension-upload-${extension.id}`] || busy[`extension-render-${extension.id}`])}
                      onUpdate={(patch) => updateExtension(extension.id, patch)}
                      onUpload={(file) => uploadExtensionSource(extension.id, file)}
                      onRender={() => submitExtension(extension.id)}
                      onDelete={() => setCurrentProject({
                        ...project,
                        extensions: project.extensions.filter((item) => item.id !== extension.id),
                      })}
                      onContinue={() => continueExtension(extension)}
                    />
                  ))}
                </div>
                {extensionPager.total > extensionPager.pageSize ? (
                  <Pagination
                    className="drama-pager"
                    page={extensionPager.page}
                    pageSize={extensionPager.pageSize}
                    total={extensionPager.total}
                    unit="段续写"
                    onPageChange={extensionPager.setPage}
                    onPageSizeChange={extensionPager.setPageSize}
                  />
                ) : null}
              </>
            ) : (
              <div className="drama-empty-state">
                <strong>还没有续写片段</strong>
                <span>上传已有视频，写清结尾之后发生什么，再生成下一段。</span>
              </div>
            )}
          </section>
        ) : null}
      </main>
      {assetPreview ? (
        <AssetPreviewModal preview={assetPreview} onClose={closeAssetPreview} />
      ) : null}
      <LibraryAssetPicker
        open={Boolean(assetLibraryTarget)}
        jobs={libraryJobs}
        kinds={["image"]}
        multiple={false}
        title={`从作品库选择${assetLibraryTarget ? assetName(assetLibraryTarget.kind) : "角色"}参考图`}
        eyebrow="DRAMA ASSET LIBRARY"
        description="选择已完成的图片作品，采用后会保存为当前角色或场景的参考图。"
        emptyTitle="作品库里还没有可用图片"
        emptyHint="先完成一次图片生成，再回来选择。"
        footHint="选中的图片将用作当前参考图，不会从作品库移除。"
        confirmLabel="用作参考图"
        successMessage="作品图片已设置为参考图。"
        onClose={() => setAssetLibraryTarget(null)}
        onAdopted={adoptLibraryAsset}
      />
      <NamePromptDialog
        open={newProjectOpen}
        title={newDialogMode === "episode" ? `新建分集 · ${activeSeries}` : "新建短剧"}
        eyebrow={newDialogMode === "episode" ? "EPISODES" : "DRAMA STUDIO"}
        label={newDialogMode === "episode" ? "分集名称" : "短剧名称"}
        placeholder={newDialogMode === "episode" ? "例如：第二集" : "例如：雨夜追凶"}
        value={newProjectName}
        onChange={setNewProjectName}
        onConfirm={submitNewProject}
        onCancel={() => setNewProjectOpen(false)}
        confirmLabel={newDialogMode === "episode" ? "创建分集" : "创建短剧"}
        busy={newProjectBusy}
        inherit={inheritAssets}
        onInheritChange={setInheritAssets}
        inheritLabel={newDialogMode === "episode" && inheritSource
          ? `将复制「${inheritSource.title}」的角色、场景、风格与模型配置，分镜从空开始。`
          : ""}
      />
      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        message={confirmDialog?.message}
        detail={confirmDialog?.detail}
        confirmLabel={confirmDialog?.confirmLabel}
        cancelLabel={confirmDialog?.cancelLabel}
        tone={confirmDialog?.tone}
        onConfirm={confirmDialog?.onConfirm}
        onCancel={() => setConfirmDialog(null)}
      />
    </div>
  );
}
