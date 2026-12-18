import React from "react";
import { STATUS_LABELS } from "./api.js";

export function OutputPanel({ jobs, selectedJobId, setSelectedJobId, logs, logRef, selectedJob, onCancel }) {
  const isRunning = selectedJob && ["queued", "running"].includes(selectedJob.status);

  return (
    <aside className="right-column">
      <section className="panel stage-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">STAGE</span><h2>生成预览</h2></div>
        </div>
        <div className="stage-viewport">
          {selectedJob?.output_available ? (
            selectedJob.output_url.endsWith(".mp4") ? (
              <video src={selectedJob.output_url} controls />
            ) : (
              <img src={selectedJob.output_url} alt="生成结果" />
            )
          ) : (
            <div className="stage-empty">
              <strong>准备开始创作</strong>
              <p>生成的视频或图片会显示在这里。首次使用请先在顶部确认模型路径与主模型。</p>
            </div>
          )}
        </div>
        {selectedJob && (
          <div className="stage-progress">
            <div className="progress-track"><span style={{ width: `${selectedJob.progress || 0}%` }} /></div>
            <div className="progress-copy">
              <span>{STATUS_LABELS[selectedJob.status] || selectedJob.status}</span>
              <strong>{Math.round(selectedJob.progress || 0)}%</strong>
            </div>
          </div>
        )}
        {isRunning && (
          <div style={{ padding: "0 16px 12px" }}>
            <button className="mini-button" onClick={() => onCancel(selectedJob.id)}>停止任务</button>
          </div>
        )}
      </section>

      <section className="panel log-panel">
        <div className="log-heading">
          <div className="log-title-group">
            <span className={`live-indicator${isRunning ? " live" : ""}`} />
            <h2>实时日志</h2>
            <span className="log-job-id">{selectedJob?.id || "尚无任务"}</span>
          </div>
        </div>
        <pre className="log-output" ref={logRef}>{logs.text || "等待任务启动…"}</pre>
      </section>

      <section className="panel history-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">ARCHIVE</span><h2>历史记录</h2></div>
          <span className="count-badge">{jobs.length} 条</span>
        </div>
        <div className="history-grid">
          {jobs.map((job) => (
            <div
              key={job.id}
              className={`history-item${job.id === selectedJobId ? " selected" : ""}`}
              onClick={() => setSelectedJobId(job.id)}
            >
              <div className="history-thumb">
                {job.output_available ? (
                  job.output_url.endsWith(".mp4") ? <video src={job.output_url} /> : <img src={job.output_url} alt="" />
                ) : (
                  <span>{STATUS_LABELS[job.status]}</span>
                )}
              </div>
              <div className="history-meta">
                <strong>{job.title}</strong>
                <span>{STATUS_LABELS[job.status]}</span>
              </div>
            </div>
          ))}
        </div>
        {jobs.length === 0 && <div className="history-empty">还没有完成的作品，生成后会自动出现在这里。</div>}
      </section>
    </aside>
  );
}
