import React from "react";
import { STATUS_LABELS } from "./api.js";
import { workflowLabel, workflowForParams } from "./workflows.js";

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

function isVideo(job) {
  if (job?.output_extension) return !IMAGE_EXTS.includes(job.output_extension);
  return job?.params?.mode !== "image";
}

function MiniThumb({ job }) {
  if (!job.output_available) {
    return <div className="recent-mini-empty">{STATUS_LABELS[job.status] || job.status}</div>;
  }
  return isVideo(job)
    ? <video src={job.output_url} muted preload="metadata" playsInline />
    : <img src={job.output_url} alt="" loading="lazy" />;
}

export function RecentTasksPanel({ jobs = [], selectedJobId, onSelect, onNavigate }) {
  const recentJobs = jobs.slice(0, 10);

  return (
    <aside className="right-column recent-tasks-column">
      <section className="panel recent-tasks-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">RECENT</span><h2>最近任务</h2></div>
          <button type="button" className="mini-button" onClick={() => onNavigate?.("library")}>全部</button>
        </div>
        <div className="recent-tasks-list">
          {recentJobs.length ? recentJobs.map((job) => (
            <button
              key={job.id}
              type="button"
              className={`recent-task-row${job.id === selectedJobId ? " selected" : ""}`}
              onClick={() => onSelect?.(job.id)}
            >
              <span className="recent-task-thumb"><MiniThumb job={job} /></span>
              <span className="recent-task-copy">
                <strong title={job.title || job.id}>{job.title || job.id}</strong>
                <small>
                  {workflowLabel(workflowForParams(job.params))} · {STATUS_LABELS[job.status] || job.status}
                  {formatDate(job.created_at) ? ` · ${formatDate(job.created_at)}` : ""}
                </small>
              </span>
              <span className={`recent-dot ${job.status}`} />
            </button>
          )) : (
            <div className="recent-tasks-empty">还没有任务记录，生成后会显示在这里。</div>
          )}
        </div>
      </section>
    </aside>
  );
}
