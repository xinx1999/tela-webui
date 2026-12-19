import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  api, postJson, toast, basename, alignFramesUp,
  ASPECTS, MEGAPIXELS, SAMPLERS,
} from "./api.js";
import { ConfirmDialog } from "./ConfirmDialog.jsx";
import { Select } from "./Select.jsx";
import {
  DRAMA_TABS,
  buildAssetImagePayload,
  buildExtensionPayload,
  buildSingleShotPayload,
  buildStoryboardPayload,
  composeExtensionPrompt,
  composeShotPrompt,
  createCharacter,
  createDramaProject,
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

function issueList({ title, items, tone, emptyText }) {
  if (!items || !items.length) return null;
  return (
    <div className={`drama-issue-panel ${tone}`}>
      <strong>{title}</strong>
      <ul>
        {items.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}
      </ul>
    </div>
  );
}

function PreflightPanel({ preflight, onRefresh }) {
  if (!preflight) return null;
  const { status, errors = [], warnings = [], counts = {} } = preflight;
  return (
    <section className="drama-preflight">
      <header className="drama-preflight-head">
        <div>
          <span className="eyebrow">PREFLIGHT</span>
          <strong>提交前检查</strong>
        </div>
        <div className="drama-preflight-meta">
          <span className={`drama-status ${PREFLIGHT_STATUS_TONE[status] || "idle"}`}>
            {PREFLIGHT_STATUS_TEXT[status] || status}
          </span>
          <span>{counts.characters || 0} 角色</span>
          <span>{counts.scenes || 0} 场景</span>
          <span>{counts.shots || 0} 分镜</span>
          <span>{counts.extensions || 0} 续写</span>
          <button type="button" className="mini-button" onClick={onRefresh}>重新检查</button>
        </div>
      </header>
      {issueList({ title: "必须修复", items: errors, tone: "error" })}
      {issueList({ title: "建议确认", items: warnings, tone: "warning" })}
      {!errors.length && !warnings.length ? (
        <p className="drama-preflight-ok">项目已就绪，可以提交生成。</p>
      ) : null}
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
  script, onChangeScript, onSplit, splitCount, onChangeSplitCount, onRenderAll, busy,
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
    </section>
  );
}

function NamePromptDialog({
  open, title, eyebrow, label, placeholder, value, onChange, onConfirm, onCancel, confirmLabel, busy,
}) {
  const inputRef = useRef(null);
  const trimmed = String(value || "").trim();
  const error = !trimmed ? "请输入短剧名称。" : (trimmed.length > 60 ? "名称请控制在 60 字以内。" : "");

  useEffect(() => {
    if (!open) return undefined;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) onCancel?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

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
        className="modal-card drama-prompt-card"
        role="dialog"
        aria-modal="true"
        aria-label={title}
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
            <span>新建后会进入创作详情，可继续添加角色、场景与分镜。</span>
          </div>
          <label className="form-field drama-prompt-field" htmlFor="drama-name-input">
            <span>{label}</span>
            <div className={`drama-prompt-input-wrap${error ? " invalid" : ""}`}>
              <span className="drama-prompt-input-icon" aria-hidden="true">✎</span>
              <input
                id="drama-name-input"
                ref={inputRef}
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

function SeriesCard({ series, onOpen }) {
  const episodes = series.episodes || [];
  const first = episodes[0] || {};
  const previewUrl = episodes.find((item) => item.render_output_url)?.render_output_url
    || episodes.find((item) => (item.shots || []).some((shot) => shot.output_url))?.shots.find((shot) => shot.output_url)?.output_url
    || "";
  const totalSeconds = episodes.reduce((sum, item) => sum + (item.shots || []).reduce(
    (inner, shot) => inner + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)), 0
  ), 0) / 24;
  const rendered = episodes.filter((item) => ["rendered", "completed"].includes(item.status)).length;
  const handleKeyDown = (event) => {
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
        </div>
      </div>
    </article>
  );
}

function DramaSeriesHome({ series, onCreate, onOpen, onRefresh, refreshing }) {
  const totalEpisodes = series.reduce((sum, item) => sum + item.episodes.length, 0);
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
        <div className="drama-series-grid">
          {series.map((item) => <SeriesCard key={item.name} series={item} onOpen={onOpen} />)}
        </div>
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
  const handleKeyDown = (event) => {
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
      </div>
      <button
        type="button"
        className="icon-button danger-text drama-episode-delete"
        onClick={(event) => { event.stopPropagation(); onDelete(project); }}
        title="删除本集"
        aria-label="删除本集"
      >✕</button>
    </article>
  );
}

function DramaEpisodes({ seriesName, episodes, onOpen, onBack, onCreateEpisode, onDelete, onRefresh, refreshing }) {
  const ordered = [...episodes].sort((a, b) => {
    const num = (label) => {
      const cn = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10 };
      const m = String(label).match(/第([一二三四五六七八九十\d]+)集/);
      if (!m) return 999;
      const raw = m[1];
      return cn[raw] || Number(raw) || 999;
    };
    return num(a.episodeLabel) - num(b.episodeLabel);
  });
  return (
    <>
      <header className="drama-list-head drama-episodes-head">
        <div>
          <button type="button" className="mini-button drama-back-link" onClick={onBack}>← 全部短剧</button>
          <span className="eyebrow">EPISODES</span>
          <h1>{seriesName}</h1>
          <p>{episodes.length} 集 · 点击分集进入角色、场景与分镜编辑</p>
        </div>
        <div className="drama-list-actions">
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>＋ 新建一集</button>
          <button type="button" className="button secondary-button" onClick={onRefresh} disabled={refreshing}>刷新</button>
        </div>
      </header>
      {ordered.length ? (
        <div className="drama-episode-grid">
          {ordered.map((item) => (
            <EpisodeCard key={item.id} project={item} onOpen={onOpen} onDelete={onDelete} />
          ))}
        </div>
      ) : (
        <div className="drama-empty-state drama-list-empty">
          <strong>还没有分集</strong>
          <button type="button" className="button model-path-button" onClick={onCreateEpisode}>＋ 新建第一集</button>
        </div>
      )}
    </>
  );
}

function AssetCard({
  kind, asset, refmods, busy, onChange, onDelete, onUpload, onGenerate,
}) {
  const isCharacter = kind === "character";
  const label = assetName(kind);
  const validRefmods = (Array.isArray(refmods) ? refmods : []).filter((item) => item.valid);
  const currentRefmod = String(asset.refmod || "").trim();
  const refmodKnown = !currentRefmod || validRefmods.some((item) => item.name === currentRefmod);
  return (
    <article className="drama-asset-card">
      <div className="drama-asset-preview">
        {asset.ref_url ? (
          <img src={asset.ref_url} alt={asset.name} loading="lazy" />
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
            className="mini-button accent-outline"
            disabled={busy || asset.status === "generating"}
            onClick={onGenerate}
          >
            {asset.status === "generating" ? "生成中…" : `生成${label}图`}
          </button>
        </div>
      </div>
    </article>
  );
}

function ShotCard({
  index, total, shot, characters, scenes, onChange, onMove, onDelete, onRender, busy,
}) {
  const selectedAssets = [
    ...characters.filter((item) => (shot.character_ids || []).includes(item.id)),
    ...scenes.filter((item) => item.id === shot.scene_id),
  ];
  const preview = composeShotPrompt({
    style: "",
    characters,
    scenes,
  }, shot);
  return (
    <article className="drama-shot-card">
      <header className="drama-shot-head">
        <div>
          <strong>镜头 {index + 1}</strong>
          <span>{Number(shot.seconds || 5).toFixed(1)} 秒</span>
          {shot.status !== "draft" ? (
            <span className={`drama-status ${statusTone(shot.status)}`}>{statusText(shot.status)}</span>
          ) : null}
        </div>
        <div>
          <button type="button" className="icon-button" disabled={index === 0} onClick={() => onMove(-1)} title="上移">↑</button>
          <button type="button" className="icon-button" disabled={index === total - 1} onClick={() => onMove(1)} title="下移">↓</button>
          <button type="button" className="icon-button danger-text" onClick={onDelete} title="删除镜头">✕</button>
        </div>
      </header>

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
  settings = {},
  initialImport = null,
  onImportHandled,
  onOpenJob,
}) {
  const [projects, setProjects] = useState([]);
  const [project, setProject] = useState(null);
  const [activeTab, setActiveTab] = useState("characters");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [watchers, setWatchers] = useState([]);
  const [busy, setBusy] = useState({});
  const [preflight, setPreflight] = useState(null);
  const [splitCount, setSplitCount] = useState(4);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectBusy, setNewProjectBusy] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [view, setView] = useState("list");
  const [activeSeries, setActiveSeries] = useState("");
  const [newDialogMode, setNewDialogMode] = useState("series");
  const projectRef = useRef(null);
  const watchersRef = useRef([]);
  const busyRef = useRef({});
  const revisionRef = useRef(0);
  const saveCountRef = useRef(0);
  const handlingRef = useRef(new Set());
  const processedImportRef = useRef("");
  const dirtyRef = useRef(false);

  useEffect(() => {
    watchersRef.current = watchers;
  }, [watchers]);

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
      const payload = await api("/api/drama/projects");
      const items = Array.isArray(payload.projects) ? payload.projects : [];
      setProjects(items);
      setView("list");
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
      const payload = await api(`/api/drama/projects/${encodeURIComponent(snapshot.id)}/preflight`);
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

  const addWatchers = useCallback((items) => {
    setWatchers((previous) => {
      return mergeWatchers(previous, items.filter(Boolean));
    });
  }, []);

  const finishWatcher = useCallback(async (watch, job) => {
    const finalStatus = ["completed", "failed", "canceled", "interrupted"].includes(job.status);
    if (!finalStatus || handlingRef.current.has(watch.key)) return;
    handlingRef.current.add(watch.key);
    try {
      const adopted = job.status === "completed"
        ? await postJson(`/api/jobs/${encodeURIComponent(job.id)}/adopt`, {})
        : null;
      const base = projectRef.current?.id === watch.projectId
        ? projectRef.current
        : await api(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`);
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
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      if (job.status === "completed") {
        const shotIndex = watch.type === "shot"
          ? projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1
          : 0;
        const label = watch.type === "asset"
          ? `${assetName(watch.assetKind)}参考图已生成。`
          : watch.type === "extension" ? "续写片段已完成。"
          : watch.type === "shot" ? `镜头 ${shotIndex} 试拍片段已完成。`
          : "短剧成片已生成。";
        toast(label, "success", 5200);
      } else {
        toast(`短剧任务${statusText(job.status)}：${job.error || job.id}`, "error", 7000);
      }
    } catch (error) {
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
          const job = jobs.find((item) => item.id === watch.jobId);
          if (job) await finishWatcher(watch, job);
        }
      } catch {
        // 网络短暂不可用时下一轮继续轮询
      } finally {
        ticking = false;
      }
    };
    tick();
    const timer = window.setInterval(tick, 2400);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [watchers.length, finishWatcher]);

  const openNewSeriesDialog = useCallback(() => {
    setNewDialogMode("series");
    setNewProjectName(`未命名短剧 ${groupDramaSeries(projects).length + 1}`);
    setNewProjectOpen(true);
  }, [projects]);

  const openNewEpisodeDialog = useCallback((series) => {
    const name = series || activeSeries;
    setNewDialogMode("episode");
    const count = projects.filter((item) => parseDramaTitle(item.title).series === name).length;
    const cn = ["零", "一", "二", "三", "四", "五", "六", "七", "八", "九", "十"];
    setNewProjectName(`第${cn[count + 1] || count + 1}集`);
    setActiveSeries(name);
    setNewProjectOpen(true);
  }, [activeSeries, projects]);

  const submitNewProject = useCallback(async () => {
    const name = newProjectName.trim();
    if (!name || newProjectBusy) return;
    const title = newDialogMode === "episode" && activeSeries
      ? `${activeSeries}·${name}`
      : name;
    const series = parseDramaTitle(title).series;
    setNewProjectBusy(true);
    try {
      if (dirty && projectRef.current) {
        await persistNow(projectRef.current, { quiet: false });
      }
      const blank = createDramaProject({
        title,
        models,
        precision: projectRef.current?.precision || "int4",
      });
      const saved = await postJson("/api/drama/projects", blank);
      setProjects((previous) => [saved, ...previous]);
      projectRef.current = saved;
      setProject(saved);
      setDirty(false);
      setActiveTab("characters");
      setNewProjectOpen(false);
      setActiveSeries(series);
      setView("detail");
      toast(newDialogMode === "episode"
        ? `分集「${name}」已创建。`
        : `短剧「${series}」已创建。`, "success", 4200);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setNewProjectBusy(false);
    }
  }, [activeSeries, dirty, models, newDialogMode, newProjectBusy, newProjectName, persistNow]);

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
      const next = await api(`/api/drama/projects/${encodeURIComponent(projectId)}`);
      projectRef.current = next;
      setProject(next);
      setProjects((previous) => previous.map((item) => (
        item.id === next.id ? next : item
      )));
      setActiveSeries(parseDramaTitle(next.title).series);
      setDirty(false);
      setActiveTab("characters");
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
      title: "删除短剧项目",
      message: `确定要删除「${target.title}」吗？`,
      detail: "项目中的角色、场景、分镜和续写记录会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          const remaining = projects.filter((item) => item.id !== target.id);
          setProjects(remaining);
          setDirty(false);
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => item.projectId !== target.id)
          ));
          setView("list");
          toast("短剧项目已删除。", "success", 3600);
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
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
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
      <div className="drama-page drama-loading">
        <span className="drama-spinner" />
        <strong>正在加载短剧项目…</strong>
      </div>
    );
  }

  const confirmDeleteProject = (target) => {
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
          setProjects((previous) => previous.filter((item) => item.id !== target.id));
          toast("分集已删除。", "success", 3600);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  };

  if (view === "list" || (!project && view !== "episodes")) {
    return (
      <div className="drama-page">
        <DramaSeriesHome
          series={groupDramaSeries(projects)}
          onCreate={openNewSeriesDialog}
          onOpen={openSeries}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title="新建短剧"
          eyebrow="DRAMA STUDIO"
          label="短剧名称"
          placeholder="例如：雨夜追凶"
          value={newProjectName}
          onChange={setNewProjectName}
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
      <div className="drama-page">
        <DramaEpisodes
          seriesName={activeSeries}
          episodes={episodes}
          onOpen={switchProject}
          onBack={backToList}
          onCreateEpisode={() => openNewEpisodeDialog(activeSeries)}
          onDelete={confirmDeleteProject}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title={`新建分集 · ${activeSeries}`}
          eyebrow="EPISODES"
          label="分集名称"
          placeholder="例如：第二集"
          value={newProjectName}
          onChange={setNewProjectName}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel="创建分集"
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

  const totalFrames = (project.shots || []).reduce(
    (sum, shot) => sum + alignFramesUp(Math.round((Number(shot.seconds) || 5) * 24)),
    0
  );
  const readiness = dramaAssetReadiness(project);
  const modelLabel = [
    project.precision?.toUpperCase(),
    `${project.model?.steps || 6} 步`,
    String(project.model?.sampler || "lcm").toUpperCase(),
    (project.model?.loras || []).length ? `${project.model.loras.length} LoRA` : "",
  ].filter(Boolean).join(" · ");

  return (
    <div className="drama-page">
      <section className="drama-head">
        <div className="drama-head-title">
          <span className="eyebrow">{activeSeries ? activeSeries : "DRAMA STUDIO"}</span>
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
          <div className="drama-head-meta">
            <span>{project.characters.length} 个角色</span>
            <span>{project.scenes.length} 个场景</span>
            <span>{project.shots.length} 个分镜</span>
            <span>{modelLabel}</span>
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
              .map((item) => <option key={item.id} value={item.id}>{parseDramaTitle(item.title).episode || item.title}</option>)}
          </Select>
          <button type="button" className="mini-button" onClick={() => openNewEpisodeDialog(parseDramaTitle(project.title).series)}>＋ 新建一集</button>
          <button type="button" className="mini-button accent-outline" onClick={() => runBusy("save-project", async () => {
            await persistNow(projectRef.current, { quiet: false });
            toast("短剧项目已保存。", "success", 3200);
          })}>
            {saving ? "保存中…" : dirty ? "保存项目" : "已保存"}
          </button>
          <button type="button" className="mini-button danger-button" onClick={() => runBusy("delete-project", deleteProject)}>删除</button>
        </div>
      </section>

      <PreflightPanel preflight={preflight} onRefresh={() => runPreflight(projectRef.current)} />

      <section className="drama-overview">
        <div className="drama-flow">
          {[
            ["01", "角色", "固定人物身份与外观"],
            ["02", "场景", "固定空间、光线与风格"],
            ["03", "分镜", "逐镜写动作、时长与承接"],
            ["04", "续写", "从已有视频结尾继续"],
          ].map(([index, title, copy]) => (
            <button
              type="button"
              key={index}
              className={activeTab === (index === "01" ? "characters" : index === "02" ? "scenes" : index === "03" ? "shots" : "extensions") ? "active" : ""}
              onClick={() => setActiveTab(index === "01" ? "characters" : index === "02" ? "scenes" : index === "03" ? "shots" : "extensions")}
            >
              <em>{index}</em>
              <span><strong>{title}</strong><small>{copy}</small></span>
            </button>
          ))}
        </div>
        <details className="drama-settings">
          <summary>
            <span>项目设定与渲染模型</span>
            <em>{project.aspect} · {project.megapixels} MP · {modelLabel}</em>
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
                  {MEGAPIXELS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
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
            splitCount={splitCount}
            onChangeSplitCount={updateSplitCount}
            onRenderAll={submitStoryboard}
            busy={Boolean(busy["storyboard-render"])}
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
                }}
              >
                ＋ 添加角色
              </button>
            </header>
            {project.characters.length ? (
              <div className="drama-asset-grid">
                {project.characters.map((character) => (
                  <AssetCard
                    key={character.id}
                    kind="character"
                    asset={character}
                    refmods={refmods}
                    busy={Boolean(busy[`asset-upload-${character.id}`] || busy[`asset-generate-${character.id}`])}
                    onChange={(patch) => updateAsset("character", character.id, patch)}
                    onDelete={() => deleteAsset("character", character.id)}
                    onUpload={(file) => uploadAssetImage("character", character.id, file)}
                    onGenerate={() => generateAssetImage("character", character.id)}
                  />
                ))}
              </div>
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
                }}
              >
                ＋ 添加场景
              </button>
            </header>
            {project.scenes.length ? (
              <div className="drama-asset-grid">
                {project.scenes.map((scene) => (
                  <AssetCard
                    key={scene.id}
                    kind="scene"
                    asset={scene}
                    refmods={refmods}
                    busy={Boolean(busy[`asset-upload-${scene.id}`] || busy[`asset-generate-${scene.id}`])}
                    onChange={(patch) => updateAsset("scene", scene.id, patch)}
                    onDelete={() => deleteAsset("scene", scene.id)}
                    onUpload={(file) => uploadAssetImage("scene", scene.id, file)}
                    onGenerate={() => generateAssetImage("scene", scene.id)}
                  />
                ))}
              </div>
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
                <button
                  type="button"
                  className="mini-button"
                  onClick={() => {
                    const last = project.shots[project.shots.length - 1];
                    setCurrentProject({ ...project, shots: [...project.shots, createShot(last)] });
                  }}
                >
                  ＋ 添加镜头
                </button>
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
              <div className="drama-shot-list">
                {project.shots.map((shot, index) => (
                  <ShotCard
                    key={shot.id}
                    index={index}
                    total={project.shots.length}
                    shot={shot}
                    characters={project.characters}
                    scenes={project.scenes}
                    onChange={(patch) => updateShot(shot.id, patch)}
                    onMove={(direction) => moveShot(shot.id, direction)}
                    onDelete={() => deleteShot(shot.id)}
                    onRender={() => renderShot(shot.id)}
                    busy={Boolean(busy[`shot-render-${shot.id}`])}
                  />
                ))}
              </div>
            ) : (
              <div className="drama-empty-state">
                <strong>分镜台还是空的</strong>
                <span>添加第一镜，写清主体动作、景别、镜头运动、光线与声音。</span>
                <button type="button" className="mini-button accent-outline" onClick={() => {
                  setCurrentProject({ ...project, shots: [createShot()] });
                }}>添加第一镜</button>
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
                onClick={() => setCurrentProject({
                  ...project,
                  extensions: [...project.extensions, createExtension()],
                })}
              >
                ＋ 新建续写段
              </button>
            </header>
            {project.extensions.length ? (
              <div className="drama-extension-list">
                {project.extensions.map((extension) => (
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
            ) : (
              <div className="drama-empty-state">
                <strong>还没有续写片段</strong>
                <span>上传已有视频，写清结尾之后发生什么，再生成下一段。</span>
              </div>
            )}
          </section>
        ) : null}
      </main>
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
