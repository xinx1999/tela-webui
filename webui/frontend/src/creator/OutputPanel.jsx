import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { STATUS_LABELS, toast } from "../shared/api.js";
import { formatElapsed } from "../shared/format.js";
import { comparePairForJob } from "../ui/comparePair.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { Icon } from "../ui/icons.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const CompareView = lazy(() => import("../ui/CompareView.jsx").then((module) => ({ default: module.CompareView })));

const ANSI_COLOR_RE = /\x1b\[([0-9;]*)m/g;
const ANSI_OTHER_RE = /\x1b\[(?!\d+(?:;\d+)*m)[0-9;?]*[ -/]*[@-~]/g;
const ANSI_16 = [
  "#121418", "#e06868", "#6fbf73", "#e3c56b",
  "#7aa2f7", "#c792ea", "#56c8d8", "#d7d9df",
  "#6b7280", "#f08a8a", "#92d39a", "#f0d98a",
  "#9dbaff", "#d9b0f5", "#85dce9", "#ffffff",
];

function applyAnsiCodes(style, codes) {
  const next = { ...style };
  for (let i = 0; i < codes.length; i += 1) {
    const code = codes[i];
    if (code === 0) {
      Object.keys(next).forEach((key) => delete next[key]);
    } else if (code === 1) next.fontWeight = 700;
    else if (code === 2) next.opacity = 0.72;
    else if (code === 22) { delete next.fontWeight; delete next.opacity; }
    else if (code === 39) delete next.color;
    else if (code === 49) delete next.backgroundColor;
    else if (code >= 30 && code <= 37) next.color = ANSI_16[code - 30];
    else if (code >= 90 && code <= 97) next.color = ANSI_16[code - 90 + 8];
    else if (code >= 40 && code <= 47) next.backgroundColor = ANSI_16[code - 40];
    else if (code >= 100 && code <= 107) next.backgroundColor = ANSI_16[code - 100 + 8];
    else if ((code === 38 || code === 48) && codes[i + 1] === 2 && i + 4 < codes.length) {
      const key = code === 38 ? "color" : "backgroundColor";
      next[key] = `rgb(${codes[i + 2]},${codes[i + 3]},${codes[i + 4]})`;
      i += 4;
    } else if ((code === 38 || code === 48) && codes[i + 1] === 5 && i + 2 < codes.length) {
      const key = code === 38 ? "color" : "backgroundColor";
      next[key] = ANSI_16[codes[i + 2] % ANSI_16.length];
      i += 2;
    }
  }
  return next;
}

function renderAnsiLine(raw, key) {
  const text = String(raw || "").replace(/\r/g, "").replace(ANSI_OTHER_RE, "");
  const spans = [];
  let cursor = 0;
  let style = {};
  let match;
  ANSI_COLOR_RE.lastIndex = 0;
  const push = (value) => { if (value) spans.push(<span style={style}>{value}</span>); };
  while ((match = ANSI_COLOR_RE.exec(text)) !== null) {
    push(text.slice(cursor, match.index));
    style = applyAnsiCodes(style, (match[1] || "0").split(";").map(Number));
    cursor = ANSI_COLOR_RE.lastIndex;
  }
  push(text.slice(cursor));
  return <span className="hud-line" key={key}>{spans}</span>;
}

const PLACEHOLDER_COLORS = new Set(["31,27,24", "21,18,16"]);
const LOG_VISIBILITY_KEY = "tela.live-logs-open";

function isPlaceholderHudLine(line) {
  const pixels = [...line.matchAll(/\x1b\[38;2;(\d+);(\d+);(\d+)m\x1b\[48;2;(\d+);(\d+);(\d+)m▀/g)];
  if (!pixels.length) return false;
  return pixels.every((pixel) => (
    PLACEHOLDER_COLORS.has(`${pixel[1]},${pixel[2]},${pixel[3]}`)
    && PLACEHOLDER_COLORS.has(`${pixel[4]},${pixel[5]},${pixel[6]}`)
  ));
}

function previewHistoryAverage(logs, job) {
  const candidates = [
    job?.previewMeta?.history?.average_elapsed_s,
    job?.history?.average_elapsed_s,
    logs?.history?.average_elapsed_s,
    logs?.previewMeta?.history?.average_elapsed_s,
  ];
  for (const value of candidates) {
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds > 0) return seconds;
  }
  return null;
}

function useJobElapsed(job) {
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

export function OutputPanel({
  selectedJobId, setSelectedJobId, logs, logRef, onLogScroll, stickLogsToBottom, selectedJob,
  onCancel, onReuse, onDelete, onRetry, onRetryStage2,
  sseConnected = true, setConfirmDialog = null, activeJobProgress = null,
}) {
  const { t } = useI18n();
  const isRunning = selectedJob && ["queued", "running"].includes(selectedJob.status);
  const [compareOpen, setCompareOpen] = useState(false);
  const comparePair = useMemo(() => comparePairForJob(selectedJob), [selectedJob]);
  const [logsOpen, setLogsOpen] = useState(() => {
    try {
      return window.localStorage.getItem(LOG_VISIBILITY_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const hudLines = Array.isArray(logs?.hudLines) ? logs.hudLines : [];
  const hudStatus = String(logs?.hudStatus || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
  const visibleHudLines = hudLines
    .filter((line) => line && line.trim() && !isPlaceholderHudLine(line))
    .slice(-24);
  const hudFrameRef = useRef(null);
  const [hudScale, setHudScale] = useState({ x: 1, y: 1 });
  const hudRows = visibleHudLines.length;
  const hudCols = hudRows ? (visibleHudLines[0].match(/▀/g) || []).length : 0;
  useEffect(() => {
    const container = hudFrameRef.current;
    if (!container || !hudRows || !hudCols || typeof ResizeObserver === "undefined") return undefined;
    const measure = () => {
      // 半块字符按 8px 等宽字体计算：宽约 0.6em，行高 1em。
      const contentWidth = Math.max(1, hudCols * 4.8);
      const contentHeight = Math.max(1, hudRows * 8);
      const availableWidth = Math.max(80, container.clientWidth - 12);
      const availableHeight = Math.max(60, container.clientHeight - 12);
      // 横向、纵向独立缩放，让采样画面在面板内铺满而不是只按宽度等比放大。
      setHudScale({
        x: Math.max(0.4, Math.min(availableWidth / contentWidth, 8)),
        y: Math.max(0.4, Math.min(availableHeight / contentHeight, 12)),
      });
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    return () => observer.disconnect();
  }, [hudRows, hudCols]);
  const [cancelConfirmJob, setCancelConfirmJob] = useState(null);
  const [stoppedJob, setStoppedJob] = useState(null);
  useEffect(() => { setCompareOpen(false); }, [selectedJob?.id]);
  useEffect(() => {
    if (!stoppedJob) return undefined;
    const timer = window.setTimeout(() => setStoppedJob(null), 8000);
    return () => window.clearTimeout(timer);
  }, [stoppedJob]);
  const elapsed = useJobElapsed(selectedJob);
  const percent = !selectedJob
    ? 0
    : selectedJob.status === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(selectedJob.progress) || 0)));
  const timerText = !selectedJob
    ? "--:--"
    : selectedJob.status === "queued"
      ? t("等待中")
      : (selectedJob.status === "running" || elapsed > 0 ? (formatElapsed(elapsed) || "00:00") : "--:--");
  // B1：ETA 与步数优先取 jobStore slice / 任务字段，其次由同规格历史均值与进度推算。
  const estimate = selectedJob?.estimate || selectedJob?.preview?.estimate || logs?.estimate;
  const historyAverage = previewHistoryAverage(logs, selectedJob);
  const etaSeconds = useMemo(() => {
    if (!isRunning) return null;
    const raw = activeJobProgress?.etaSeconds ?? selectedJob?.eta_seconds ?? selectedJob?.etaSeconds;
    if (Number.isFinite(Number(raw)) && Number(raw) >= 0) return Number(raw);
    const estimated = Number(estimate?.estimated_seconds || estimate?.estimated_total_seconds);
    if (Number.isFinite(estimated) && estimated > 0) {
      return Math.max(0, estimated - elapsed);
    }
    if (Number.isFinite(historyAverage) && historyAverage > 0) {
      return Math.max(0, historyAverage * (1 - percent / 100));
    }
    return null;
  }, [activeJobProgress?.etaSeconds, selectedJob, isRunning, estimate, elapsed, historyAverage, percent]);
  const stepProgress = useMemo(() => {
    const stageText = String(selectedJob?.stage_label || activeJobProgress?.title || "");
    const stageMatch = stageText.match(/(\d+)\s*\/\s*(\d+)/);
    const total = Number(activeJobProgress?.totalSteps ?? selectedJob?.total_steps
      ?? selectedJob?.params?.steps ?? estimate?.effective_step_count ?? estimate?.steps) || 0;
    if (stageMatch) {
      return { completed: Number(stageMatch[1]), total: Number(stageMatch[2]) };
    }
    const completed = Number(activeJobProgress?.completedSteps ?? selectedJob?.completed_steps);
    if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
      return { completed, total };
    }
    if (total > 0) {
      return { completed: Math.min(total, Math.round((percent / 100) * total)), total };
    }
    return null;
  }, [selectedJob, activeJobProgress, estimate, percent]);
  const toggleLogs = () => {
    const next = !logsOpen;
    setLogsOpen(next);
    try {
      window.localStorage.setItem(LOG_VISIBILITY_KEY, next ? "1" : "0");
    } catch {}
    if (next) {
      stickLogsToBottom?.();
      window.requestAnimationFrame(() => {
        if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
      });
    }
  };
  const confirmCancel = (job) => {
    if (!job) return;
    setCancelConfirmJob(null);
    setConfirmDialog?.(null);
    onCancel?.(job.id);
    setStoppedJob(job);
    toast(t("任务已停止，可点「重新排队」再次提交。"), "warning", 6000);
  };
  const handleCancel = (jobId) => {
    const job = selectedJob?.id === jobId ? selectedJob : { id: jobId };
    // 仅 queued 状态可跳过确认；running 需危险确认，说明已完成部分不保留。
    if (job.status === "queued") {
      confirmCancel(job);
      return;
    }
    const dialog = {
      title: "停止当前任务",
      message: "确定停止这次生成吗？",
      detail: "已完成的部分不会保留，需要重新生成。",
      confirmLabel: "确认停止",
      cancelLabel: "继续生成",
      tone: "danger",
      onConfirm: () => confirmCancel(job),
    };
    if (setConfirmDialog) setConfirmDialog(dialog);
    else setCancelConfirmJob(job);
  };
  return (
    <aside className="monitor-column">
      <section className="panel stage-panel">
        <div className="panel-heading">
          <div><span className="eyebrow">STAGE</span><h2>{t("生成预览")}</h2></div>
          {selectedJob && (
            <div className={`stage-timer${selectedJob.status === "running" ? " live" : ""}`} title={t("当前任务生成耗时")}>
              <span>{t("生成时间")}</span>
              <strong>{timerText}</strong>
            </div>
          )}
        </div>
        <div className="stage-viewport">
          {selectedJob?.output_available ? (
            (selectedJob.output_extension ? selectedJob.output_extension === ".mp4" : selectedJob.params?.mode !== "image") ? (
              <video src={selectedJob.output_url} controls />
            ) : (
              <img src={selectedJob.output_url} alt={t("生成结果")} />
            )
          ) : isRunning && visibleHudLines.length ? (
            <div className="stage-hud-wrap">
              <div className="stage-hud-head">
                <span>{t("采样预览")} · <span className="stage-live-label" role="status">{t("生成中…")}</span></span>
                {hudStatus && <em title={hudStatus}>{hudStatus.slice(0, 90)}</em>}
              </div>
              <div className="stage-hud-frame" ref={hudFrameRef}>
                <pre className="stage-hud" style={{ transform: `scale(${hudScale.x}, ${hudScale.y})` }}>
                  {visibleHudLines.map((line, index) => renderAnsiLine(line, index))}
                </pre>
              </div>
            </div>
          ) : isRunning ? (
            <div className="stage-empty">
              <div className="stage-sample-placeholder">
                <span className="stage-sample-label">{t("采样预览")}</span>
                <strong>{selectedJob.status === "queued" ? t("排队等待中…") : t("等待 Tela 采样画面…")}</strong>
                <p>{t("采样画面由 Tela 实时返回，开始采样后会自动显示在这里。")}</p>
              </div>
            </div>
          ) : (
            <div className="stage-empty">
              <div className="stage-sample-placeholder">
                <span className="stage-sample-label">{t("采样预览")}</span>
                <strong>{t("准备开始创作")}</strong>
                <p>{t("生成时这里会显示 Tela 的实时采样画面；成片出来后自动切换为预览。")}</p>
              </div>
            </div>
          )}
        </div>
        {selectedJob && (
          <div className="stage-progress">
            <div className="progress-copy">
              <span className={`stage-status${selectedJob.status === "running" ? " live" : ""}`}>
                {t(STATUS_LABELS[selectedJob.status] || selectedJob.status)}
                {selectedJob.stage_label ? <em className="stage-label"> · {selectedJob.stage_label}</em> : null}
              </span>
              <strong className="stage-percent">{percent}%</strong>
            </div>
            <div className="progress-track"><span style={{ width: `${percent}%` }} /></div>
            {isRunning && (etaSeconds !== null || (stepProgress && stepProgress.total > 0)) ? (
              <div className="stage-eta" role="status" aria-live="polite">
                {[
                  etaSeconds !== null
                    ? etaSeconds < 60
                      ? t("即将完成")
                      : t("预计剩余 ≈ {n} 分（同规格近期平均 {x} 分）", {
                        n: Math.max(1, Math.ceil(etaSeconds / 60)),
                        x: historyAverage ? Math.max(1, Math.round(historyAverage / 60)) : Math.max(1, Math.ceil(etaSeconds / 60)),
                      })
                    : "",
                  stepProgress && stepProgress.total > 0
                    ? t("已完成 {a} / {b} 步", { a: stepProgress.completed, b: stepProgress.total })
                    : "",
                ].filter(Boolean).join(" · ")}
              </div>
            ) : null}
            {selectedJob.peak_vram_mb > 0 ? (
              <div className="stage-vram">{t("峰值显存 {gb} GB", { gb: Math.round(selectedJob.peak_vram_mb / 1024 * 10) / 10 })}</div>
            ) : null}
          </div>
        )}
        {stoppedJob ? (
          <div className="stage-stopped-banner" role="status" aria-live="polite">
            <span>{t("任务已停止，可点「重新排队」再次提交。")}</span>
            {onRetry ? (
              <button type="button" className="mini-button accent-outline" onClick={() => { onRetry(stoppedJob); setStoppedJob(null); }}>
                {t("重新排队")}
              </button>
            ) : null}
            <button type="button" className="mini-button" aria-label={t("关闭")} onClick={() => setStoppedJob(null)}><Icon name="close" size={14} /></button>
          </div>
        ) : null}
        {(isRunning || comparePair || selectedJob?.stage1_output_available || selectedJob?.stage2_retry_available || (selectedJob?.params && onReuse) || (selectedJob && onDelete && !isRunning) || (selectedJob && onRetry && !isRunning)) && (
          <div className="stage-actions">
            {isRunning && <button className="mini-button" onClick={() => handleCancel(selectedJob.id)}>{t("停止任务")}</button>}
            {comparePair && !isRunning && (
              <button className="mini-button accent-outline" onClick={() => setCompareOpen(true)}>{t("对比视图")}</button>
            )}
            {selectedJob?.stage1_output_available && (
              <a className="mini-button" href={selectedJob.stage1_output_url} target="_blank" rel="noreferrer">{t("查看第一阶段成片")}</a>
            )}
            {selectedJob?.stage2_retry_available && onRetryStage2 && !isRunning && (
              <button type="button" className="mini-button accent-outline" onClick={() => onRetryStage2(selectedJob)}>{t("只重跑阶段 2")}</button>
            )}
            {selectedJob?.params && onReuse && (
              <button className="mini-button" onClick={() => onReuse(selectedJob)}>{t("复用此任务参数")}</button>
            )}
            {selectedJob && onRetry && !isRunning && (
              <button className="mini-button accent-outline" onClick={() => onRetry(selectedJob)}>{t("一键重试")}</button>
            )}
            {selectedJob && onDelete && !isRunning && (
              <button className="mini-button danger-button" onClick={() => onDelete(selectedJob)}>{t("删除记录")}</button>
            )}
          </div>
        )}
        {selectedJob?.diagnosis?.code && !isRunning ? (
          <div className="job-diagnosis" data-code={selectedJob.diagnosis.code}>
            <strong>{t(selectedJob.diagnosis.label)}</strong>
            <span>{t(selectedJob.diagnosis.hint)}</span>
          </div>
        ) : null}
      </section>

      <section className={`panel log-panel${logsOpen ? "" : " collapsed"}`}>
        <div className="log-heading">
          <div className="log-title-group">
            <span className={`live-indicator${isRunning ? " live" : ""}`} />
            <h2>{t("实时日志")}</h2>
            {sseConnected === false ? (
              <span className="sse-badge" data-state="offline" role="status">{t("实时连接中断，每 2 秒刷新")}</span>
            ) : isRunning ? (
              <span className="sse-badge" data-state="live" role="status">{t("实时连接")}</span>
            ) : null}
            <span className="log-job-id">{selectedJob?.id || t("尚无任务")}</span>
          </div>
          <button
            type="button"
            className={`log-toggle-button${logsOpen ? " open" : ""}`}
            onClick={toggleLogs}
            aria-expanded={logsOpen}
            aria-controls="live-log-output"
            title={logsOpen ? t("收起实时日志") : t("打开实时日志")}
          >
            {logsOpen ? t("收起") : t("打开")}
            <span className="log-toggle-chevron" aria-hidden="true" />
          </button>
        </div>
        <pre
          className="log-output"
          id="live-log-output"
          ref={logRef}
          onScroll={onLogScroll}
          hidden={!logsOpen}
        >
          {logs.text || (isRunning ? t("生成中…") : t("等待任务启动…"))}
        </pre>
      </section>
      {comparePair && compareOpen ? (
        <Suspense fallback={null}>
          <CompareView open onClose={() => setCompareOpen(false)} {...comparePair} />
        </Suspense>
      ) : null}
      {!setConfirmDialog && cancelConfirmJob ? (
        <ConfirmDialog
          open
          title="停止当前任务"
          message="确定停止这次生成吗？"
          detail="已完成的部分不会保留，需要重新生成。"
          confirmLabel="确认停止"
          cancelLabel="继续生成"
          tone="danger"
          onConfirm={() => confirmCancel(cancelConfirmJob)}
          onCancel={() => setCancelConfirmJob(null)}
        />
      ) : null}
    </aside>
  );
}
