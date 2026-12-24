import React, { useEffect, useRef, useState } from "react";
import { STATUS_LABELS } from "../shared/api.js";
import { workflowLabel, workflowForParams } from "../shared/workflows.js";
import { ThumbImage } from "../ui/ThumbImage.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const IMAGE_EXTS = [".png", ".jpg", ".jpeg", ".webp", ".bmp"];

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

function isVideo(job) {
  if (job?.output_extension) return !IMAGE_EXTS.includes(job.output_extension);
  return job?.params?.mode !== "image";
}

function MiniThumb({ job }) {
  const { t } = useI18n();
  if (!job.output_available) {
    return <div className="recent-mini-empty">{t(STATUS_LABELS[job.status] || job.status)}</div>;
  }
  return (
    <ThumbImage
      jobId={job.id}
      fallbackUrl={job.output_url}
      videoFallback={isVideo(job)}
      width={160}
      alt=""
    />
  );
}

const PAGE_STEP = 10;
const SCROLL_LOAD_THRESHOLD = 80;

function RecentTaskRow({ job, selected, onSelect }) {
  const { t } = useI18n();
  const elapsedSeconds = useLiveElapsed(job);
  const duration = formatElapsed(elapsedSeconds);
  return (
    <button
      type="button"
      className={`recent-task-row${selected ? " selected" : ""}`}
      data-job-id={job.id}
      onClick={() => onSelect?.(job.id)}
    >
      <span className="recent-task-thumb"><MiniThumb job={job} /></span>
      <span className="recent-task-copy">
        <strong title={job.title || job.id}>{job.title || job.id}</strong>
        <small>
          {t(workflowLabel(workflowForParams(job.params)))} · {t(STATUS_LABELS[job.status] || job.status)}
          {formatDate(job.created_at) ? ` · ${formatDate(job.created_at)}` : ""}
        </small>
      </span>
      {duration ? (
        <span className="recent-task-duration" data-active={job.status === "running" ? "true" : undefined}>
          {duration}
        </span>
      ) : null}
      <span className={`recent-dot ${job.status}`} />
    </button>
  );
}

export function RecentTasksPanel({
  jobs = [], total = 0, selectedJobId, onSelect, onNavigate, collapsed = false, onToggleCollapsed,
}) {
  const { t } = useI18n();
  const jobCount = jobs.length;
  const [visibleCount, setVisibleCount] = useState(PAGE_STEP);
  const shownCount = Math.min(visibleCount, jobCount);
  const hasMore = shownCount < jobCount;
  // 服务端只返回最近 200 条，超出部分提示去作品库查看。
  const remoteMore = Math.max(Number(total) || 0, jobCount) > jobCount;
  const recentJobs = jobs.slice(0, shownCount);
  const listRef = useRef(null);
  const loadLockRef = useRef(0);
  const pendingScrollRef = useRef("");

  const loadMore = () => {
    if (!hasMore) return;
    const now = Date.now();
    // 滚动事件一帧内会连续触发，短暂加锁避免一次滚到底跳过好几页。
    if (now - loadLockRef.current < 120) return;
    loadLockRef.current = now;
    setVisibleCount((count) => Math.min(count + PAGE_STEP, jobCount));
  };

  // 从作品库等处选中了未显示的任务时，自动展开到它所在的位置。
  useEffect(() => {
    if (!selectedJobId) return;
    const index = jobs.findIndex((job) => job.id === selectedJobId);
    if (index < 0) return;
    setVisibleCount((count) => {
      const needed = Math.ceil((index + 1) / PAGE_STEP) * PAGE_STEP;
      return needed > count ? needed : count;
    });
  }, [selectedJobId, jobs]);

  // 选中任务变化后，如果它已渲染出来，滚动到可见区域（只滚一次）。
  useEffect(() => {
    pendingScrollRef.current = selectedJobId || "";
  }, [selectedJobId]);

  useEffect(() => {
    const target = pendingScrollRef.current;
    if (!target) return;
    const list = listRef.current;
    if (!list) return;
    const row = [...list.querySelectorAll("[data-job-id]")]
      .find((node) => node.dataset.jobId === target);
    if (!row) return;
    pendingScrollRef.current = "";
    if (typeof row.scrollIntoView === "function") {
      row.scrollIntoView({ block: "nearest" });
    }
  }, [selectedJobId, shownCount, jobs]);

  const handleListScroll = (event) => {
    const el = event.currentTarget;
    if (!hasMore) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distance <= SCROLL_LOAD_THRESHOLD) loadMore();
  };

  return (
    <aside className={`right-column recent-tasks-column${collapsed ? " is-collapsed" : ""}`}>
      <button type="button" className="recent-collapse-toggle" onClick={onToggleCollapsed} title={t("展开最近任务")}>
        <span>{t("最近任务")}</span><span aria-hidden="true">‹</span>
      </button>
      <section className="panel recent-tasks-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">RECENT</span><h2>{t("最近任务")}</h2></div>
          <div className="recent-heading-actions">
            <button type="button" className="mini-button" onClick={() => onNavigate?.("library")}>{t("全部")}</button>
            <button type="button" className="mini-button" onClick={onToggleCollapsed} title={t("收起最近任务")} aria-label={t("收起最近任务")}>›</button>
          </div>
        </div>
        <div className="recent-tasks-list" ref={listRef} onScroll={handleListScroll}>
          {recentJobs.length ? recentJobs.map((job) => (
            <RecentTaskRow
              key={job.id}
              job={job}
              selected={job.id === selectedJobId}
              onSelect={onSelect}
            />
          )) : (
            <div className="recent-tasks-empty">{t("还没有任务记录，生成后会显示在这里。")}</div>
          )}
        </div>
        {jobCount > PAGE_STEP || remoteMore ? (
          <div className="recent-tasks-footer">
            {hasMore ? (
              <button type="button" className="mini-button recent-load-more" onClick={loadMore}>
                {t("加载更多（还有 {n} 条）", { n: jobCount - shownCount })}
              </button>
            ) : remoteMore ? (
              <button type="button" className="mini-button recent-load-more" onClick={() => onNavigate?.("library")}>
                {t("仅显示最近 {n} 条，查看全部", { n: jobCount })}
              </button>
            ) : (
              <span className="recent-tasks-end">{t("已显示全部 {n} 条", { n: jobCount })}</span>
            )}
          </div>
        ) : null}
      </section>
    </aside>
  );
}
