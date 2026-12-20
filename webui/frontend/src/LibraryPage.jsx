import React, { useEffect, useMemo, useState } from "react";
import { STATUS_LABELS, basename, toast } from "./api.js";
import { workflowForParams, workflowLabel } from "./workflows.js";
import { Select } from "./Select.jsx";
import { moveItem, useDragSort } from "./useDragSort.js";

const LIBRARY_ORDER_KEY = "tela.library.order";
const MODE_LABELS = { t2va: "文本生视频", fl2va: "首尾帧", ref2va: "参考驱动", image: "H3 生图", upscale: "独立超分" };

function readSavedOrder() {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(LIBRARY_ORDER_KEY) || "[]");
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!total) return "";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
}

function formatVideoSeconds(frames) {
  const value = Number(frames) || 0;
  if (value <= 0) return "";
  return `${Math.round(value / 24)}s`;
}

function isVideo(job) {
  if (!job?.output_url) return false;
  if (job.output_extension) return ![".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(job.output_extension);
  return job.params?.mode !== "image";
}

function isImageJob(job) {
  const params = job?.params || {};
  if (params.kind === "upscale" || params.mode === "upscale") {
    return params.source_kind === "image";
  }
  if (job?.output_extension) {
    return [".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(job.output_extension);
  }
  return params.mode === "image";
}

function useLiveElapsed(job) {
  const running = Boolean(job && job.status === "running" && job.started_epoch);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [running, job?.id, job?.started_epoch]);
  if (!job) return 0;
  if (running) return Math.max(0, now - Number(job.started_epoch));
  return Number(job.elapsed_s || 0);
}

function JobMeta({ job }) {
  const params = job.params || {};
  const elapsedSeconds = useLiveElapsed(job);
  const details = [];
  const visible = [];
  details.push(workflowLabel(workflowForParams(params)));
  if (params.mode && params.mode !== "t2va") details.push(MODE_LABELS[params.mode] || params.mode);
  if (params.kind === "upscale" || params.mode === "upscale") {
    if (params.upscaler) {
      details.push(params.upscaler);
      visible.push(params.upscaler);
    }
    if (params.source_name) details.push(params.source_name);
  } else if (params.width && params.height) {
    const size = `${params.width}×${params.height}`;
    details.push(size);
    visible.push(size);
  }
  if (params.steps) details.push(`${params.steps}步`);
  if (job.peak_vram_mb) details.push(`峰值 ${Math.round(job.peak_vram_mb / 1024 * 10) / 10}GB`);
  const elapsed = formatElapsed(elapsedSeconds);
  if (elapsed) {
    details.push(elapsed);
    visible.push(elapsed);
  }
  const date = formatDate(job.created_at);
  if (date) {
    details.push(date);
    visible.push(date);
  }
  const tags = visible.length ? visible : details;
  return (
    <div className="library-tags" title={details.join(" · ")}>
      {tags.map((part) => <span key={part}>{part}</span>)}
    </div>
  );
}

function JobThumb({ job }) {
  if (!job.output_available) {
    const active = ["queued", "running"].includes(job.status);
    if (active) {
      const pct = Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)));
      return (
        <div className="library-loading">
          <div className="loading-ring small" style={{ "--pct": pct }}>
            <strong>{job.status === "queued" ? "…" : `${pct}%`}</strong>
          </div>
          <span>{job.status === "queued" ? "排队中" : "正在生成"}</span>
        </div>
      );
    }
    return (
      <div className="library-placeholder">
        <span>{STATUS_LABELS[job.status] || job.status}</span>
      </div>
    );
  }
  return isVideo(job)
    ? <video src={job.output_url} preload="metadata" muted playsInline />
    : <img src={job.output_url} alt={job.title} loading="lazy" />;
}

export function LibraryPage({ jobs, selectedJobId, onOpen, onReuse, onDelete, onCancel, onRetry }) {
  const [filter, setFilter] = useState("all");
  const [workflowFilter, setWorkflowFilter] = useState("");
  const [checkpointFilter, setCheckpointFilter] = useState("");
  const [loraFilter, setLoraFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [previewId, setPreviewId] = useState(null);
  const [manualOrder, setManualOrder] = useState(readSavedOrder);

  useEffect(() => {
    try {
      window.localStorage.setItem(LIBRARY_ORDER_KEY, JSON.stringify(manualOrder));
    } catch {
      // 本地存储不可用时仅保留本次会话的顺序。
    }
  }, [manualOrder]);

  const orderedJobs = useMemo(() => {
    const savedRank = new Map(manualOrder.map((id, index) => [id, index]));
    const baseRank = new Map(jobs.map((job, index) => [job.id, index]));
    return [...jobs].sort((a, b) => {
      const aSaved = savedRank.has(a.id);
      const bSaved = savedRank.has(b.id);
      // 新生成（尚未记录在手动排序里）的作品始终排在最前，按任务列表顺序（从新到旧）。
      if (aSaved !== bSaved) return aSaved ? 1 : -1;
      if (aSaved && bSaved) return savedRank.get(a.id) - savedRank.get(b.id);
      return (baseRank.get(a.id) || 0) - (baseRank.get(b.id) || 0);
    });
  }, [jobs, manualOrder]);

  const librarySort = useDragSort((from, to) => {
    setManualOrder(() => moveItem(orderedJobs, from, to).map((job) => job.id));
  });

  const counts = useMemo(() => ({
    all: jobs.length,
    video: jobs.filter((job) => !isImageJob(job)).length,
    image: jobs.filter((job) => isImageJob(job)).length,
  }), [jobs]);

  const facets = useMemo(() => {
    const workflows = new Set();
    const checkpoints = new Set();
    const loras = new Set();
    for (const job of jobs) {
      const params = job.params || {};
      workflows.add(workflowLabel(workflowForParams(params)));
      if (params.checkpoint) checkpoints.add(basename(params.checkpoint));
      for (const lora of Array.isArray(params.loras) ? params.loras : []) {
        const name = basename(lora?.path || "");
        if (name) loras.add(name);
      }
    }
    return {
      workflows: [...workflows].filter(Boolean).sort(),
      checkpoints: [...checkpoints].filter(Boolean).sort(),
      loras: [...loras].filter(Boolean).sort(),
    };
  }, [jobs]);

  const hasAdvancedFilters = Boolean(workflowFilter || checkpointFilter || loraFilter || statusFilter);
  const activeFilterCount = [workflowFilter, checkpointFilter, loraFilter, statusFilter].filter(Boolean).length;

  const filtered = useMemo(() => orderedJobs.filter((job) => {
    if (filter === "video" && isImageJob(job)) return false;
    if (filter === "image" && !isImageJob(job)) return false;
    const params = job.params || {};
    if (workflowFilter && workflowLabel(workflowForParams(params)) !== workflowFilter) return false;
    if (checkpointFilter && basename(params.checkpoint || "") !== checkpointFilter) return false;
    if (loraFilter && !(Array.isArray(params.loras) ? params.loras : [])
      .some((lora) => basename(lora?.path || "") === loraFilter)) return false;
    if (statusFilter === "success" && job.status !== "completed") return false;
    if (statusFilter === "failed" && job.status !== "failed") return false;
    if (statusFilter === "active" && !["queued", "running"].includes(job.status)) return false;
    return true;
  }), [orderedJobs, filter, workflowFilter, checkpointFilter, loraFilter, statusFilter]);

  const previewJob = previewId ? jobs.find((job) => job.id === previewId) || null : null;

  const filters = [
    ["all", "全部", counts.all],
    ["video", "视频", counts.video],
    ["image", "图片", counts.image],
  ];

  return (
    <div className="library-page">
      <section className="panel library-panel">
        <div className="library-head">
          <div className="library-head-copy">
            <span className="eyebrow">LIBRARY</span>
            <h1>作品库</h1>
            <p>所有生成过的视频与图片都保存在这里，可随时预览、复用参数或下载；拖动卡片右上角的 ⠿ 可调整顺序。</p>
          </div>
          <div className="library-head-tools">
            <div className="library-filters">
              {filters.map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className={`library-filter${filter === key ? " active" : ""}`}
                  onClick={() => setFilter(key)}
                >
                  {label}<span>{count}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`library-filter library-filter-toggle${filtersOpen || hasAdvancedFilters ? " active" : ""}`}
              aria-expanded={filtersOpen || hasAdvancedFilters}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              筛选{activeFilterCount ? <span>{activeFilterCount}</span> : null}
              <em aria-hidden="true">{filtersOpen || hasAdvancedFilters ? "▴" : "▾"}</em>
            </button>
          </div>
        </div>

        {(filtersOpen || hasAdvancedFilters) && (
        <div className="library-filter-bar">
          <label>
            <span>工作流</span>
            <Select size="sm" value={workflowFilter} onChange={(event) => setWorkflowFilter(event.target.value)}>
              <option value="">全部工作流</option>
              {facets.workflows.map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>主模型</span>
            <Select size="sm" value={checkpointFilter} onChange={(event) => setCheckpointFilter(event.target.value)}>
              <option value="">全部主模型</option>
              {facets.checkpoints.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>LoRA</span>
            <Select size="sm" value={loraFilter} onChange={(event) => setLoraFilter(event.target.value)}>
              <option value="">全部 LoRA</option>
              {facets.loras.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>状态</span>
            <Select size="sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">全部状态</option>
              <option value="active">排队 / 生成中</option>
              <option value="success">成功</option>
              <option value="failed">失败</option>
            </Select>
          </label>
          {hasAdvancedFilters && (
            <button
              type="button"
              className="mini-button"
              onClick={() => {
                setWorkflowFilter("");
                setCheckpointFilter("");
                setLoraFilter("");
                setStatusFilter("");
              }}
            >
              清除筛选
            </button>
          )}
        </div>
        )}

        {filtered.length > 0 ? (
          <div className="library-grid">
            {filtered.map((job, index) => {
              const active = ["queued", "running"].includes(job.status);
              const imageJob = isImageJob(job);
              const videoSeconds = formatVideoSeconds(job.params?.frames);
              const workflow = workflowForParams(job.params || {});
              const workflowName = workflowLabel(workflow);
              return (
                <article
                  key={job.id}
                  className={`library-card${job.id === selectedJobId ? " selected" : ""}${librarySort.dragIndex === index ? " sorting-dragging" : ""}${librarySort.overIndex === index ? " sorting-over" : ""}`}
                  {...librarySort.dropProps(index)}
                >
                  <div
                    className={`library-thumb${job.output_available || active ? " clickable" : ""}`}
                    onClick={() => {
                      if (job.output_available) setPreviewId(job.id);
                      else if (active) onOpen?.(job);
                      else toast("该任务还没有可预览的输出。", "warning");
                    }}
                  >
                    <JobThumb job={job} />
                    <div className="library-badges">
                      <span className="library-kind-badge" data-kind={imageJob ? "image" : "video"}>
                        {imageJob ? "图片" : `视频${videoSeconds ? ` ${videoSeconds}` : ""}`}
                      </span>
                      <span className="library-workflow-badge" data-workflow={workflow} title={`工作流：${workflowName}`}>
                        {workflowName}
                      </span>
                      <span className="library-status" data-status={job.status}>
                        {STATUS_LABELS[job.status] || job.status}
                      </span>
                    </div>
                    <span className="sort-handle library-sort-handle" aria-label="拖动排序" {...librarySort.handleProps(index)}>⠿</span>
                    {job.output_available && (
                      <span className="library-play" aria-hidden="true">{isVideo(job) ? "▶" : "⤢"}</span>
                    )}
                  </div>
                  <div className="library-info">
                    <strong className="library-title" title={job.title}>{job.title || job.id}</strong>
                    <JobMeta job={job} />
                    {job.diagnosis?.code ? (
                      <div className="library-diagnosis" data-code={job.diagnosis.code}>
                        <strong>{job.diagnosis.label}</strong>
                        <span>{job.diagnosis.hint}</span>
                      </div>
                    ) : null}
                    <div className="library-actions">
                      <button
                        type="button"
                        className="mini-button library-primary-action"
                        onClick={() => {
                          if (job.output_available) setPreviewId(job.id);
                          else if (active) onOpen?.(job);
                          else toast("该任务还没有可预览的输出。", "warning");
                        }}
                      >
                        {active ? "查看进度" : "预览"}
                      </button>
                      <div className="library-secondary-actions">
                        {job.params && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title="复用参数"
                            aria-label="复用参数"
                            onClick={() => onReuse?.(job)}
                          >⧉</button>
                        )}
                        {!active && job.params && onRetry && (
                          <button
                            type="button"
                            className="library-icon-button accent"
                            title="重试"
                            aria-label="重试"
                            onClick={() => onRetry(job)}
                          >↻</button>
                        )}
                        {job.output_available && (
                          <a
                            className="library-icon-button"
                            href={job.output_url}
                            download
                            title="下载"
                            aria-label="下载"
                          >↓</a>
                        )}
                        {active ? (
                          <button
                            type="button"
                            className="library-icon-button"
                            title="停止"
                            aria-label="停止"
                            onClick={() => onCancel?.(job.id)}
                          >■</button>
                        ) : onDelete && (
                          <button
                            type="button"
                            className="library-icon-button danger"
                            title="删除"
                            aria-label="删除"
                            onClick={() => onDelete(job)}
                          >✕</button>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="library-empty">
            <strong>{jobs.length ? (hasAdvancedFilters ? "没有符合筛选条件的作品" : "这个分类下还没有作品") : "作品库还是空的"}</strong>
            <span>回到创作台生成第一个作品，完成后会自动收进作品库。</span>
            <button type="button" className="button model-path-button" onClick={() => onOpen?.(null)}>去创作</button>
          </div>
        )}
      </section>

      {previewJob && (
        <div className="library-modal-backdrop" onClick={() => setPreviewId(null)}>
          <div className="library-modal" onClick={(e) => e.stopPropagation()}>
            <div className="library-modal-head">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <h2 title={previewJob.title}>{previewJob.title || previewJob.id}</h2>
              </div>
              <button type="button" className="icon-button" onClick={() => setPreviewId(null)} aria-label="关闭预览">✕</button>
            </div>
            <div className="library-modal-media">
              {previewJob.output_available ? (
                isVideo(previewJob)
                  ? <video src={previewJob.output_url} controls autoPlay />
                  : <img src={previewJob.output_url} alt={previewJob.title} />
              ) : (
                <div className="library-placeholder"><span>{STATUS_LABELS[previewJob.status] || previewJob.status}</span></div>
              )}
            </div>
            <div className="library-modal-foot">
              <JobMeta job={previewJob} />
              <div className="library-actions">
                {previewJob.params && (
                  <button type="button" className="mini-button" onClick={() => { setPreviewId(null); onReuse?.(previewJob); }}>复用参数</button>
                )}
                {previewJob.params && onRetry && (
                  <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onRetry(previewJob); }}>重试</button>
                )}
                {previewJob.output_available && (
                  <a className="mini-button" href={previewJob.output_url} download>下载</a>
                )}
                <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onOpen?.(previewJob); }}>
                  打开工作区
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
