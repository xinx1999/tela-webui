import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { readStorage, writeStorage } from "../shared/storage.js";
import { STATUS_LABELS, postJson, toast } from "../shared/api.js";
import { formatElapsed } from "../shared/format.js";
import { comparePairForJob } from "../ui/comparePair.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import Modal from "../ui/Modal.jsx";
import { Icon } from "../ui/icons.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import { parseHudPictureFrame } from "./hudPreview.js";
import { dramaProjectIdForJob, isDramaStoryboardJob } from "../shared/appHelpers.js";
import { computeJobProgress, useJobProgress, useLogsState } from "../shared/jobStore.js";

const CompareView = lazy(() => import("../ui/CompareView.jsx").then((module) => ({ default: module.CompareView })));

const LOG_VISIBILITY_KEY = "tela.live-logs-open";

function LatentChainModal({ open, initialJobId, onClose, onCreated }) {
  const { t } = useI18n();
  const [inputs, setInputs] = useState(initialJobId || "");
  const [overlap, setOverlap] = useState("auto");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (open) {
      setInputs(initialJobId || "");
      setOverlap("auto");
      setError("");
    }
  }, [open, initialJobId]);

  const submit = async (event) => {
    event.preventDefault();
    const latents = inputs.split(/[\n,]+/).map((item) => item.trim()).filter(Boolean);
    if (!latents.length) {
      setError(t("请填写至少一个任务 ID 或潜变量路径。"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      const created = await postJson("/api/latent-chain", { latents, overlap });
      toast(t("已加入连续解码导出队列"));
      onCreated?.(created);
      onClose?.();
    } catch (err) {
      setError(err?.message || String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open={open} onClose={() => { if (!busy) onClose?.(); }} closeDisabled={busy} title={t("连续解码导出")} width="sm" portal={false}>
      <form className="settings-field" onSubmit={submit}>
        <label htmlFor="latent-chain-inputs">{t("潜变量任务 ID 或文件路径")}</label>
        <textarea
          id="latent-chain-inputs"
          rows={4}
          value={inputs}
          disabled={busy}
          onChange={(e) => setInputs(e.target.value)}
          placeholder={t("每行一个任务 ID 或 .latent.safetensors 路径，按顺序连续解码")}
        />
        <small>{t("仅支持 Tela 0.6.0+ 导出的最终视频潜变量；多段连续解码需要段间存在真实重叠（5+17k 帧相位对齐）。")}</small>
        <label htmlFor="latent-chain-overlap">{t("重叠帧数（--overlap）")}</label>
        <input
          id="latent-chain-overlap"
          value={overlap}
          disabled={busy}
          onChange={(e) => setOverlap(e.target.value)}
          placeholder="auto"
        />
        {error ? <small className="ai-key-warning" role="alert">{error}</small> : null}
        <div className="modal-actions">
          <button type="button" className="button secondary-button" onClick={onClose} disabled={busy}>{t("取消")}</button>
          <button type="submit" className="button model-path-button" disabled={busy}>{busy ? t("提交中…") : t("开始连续解码")}</button>
        </div>
      </form>
    </Modal>
  );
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
  selectedJobId, setSelectedJobId, logs = null, logRef, onLogScroll, stickLogsToBottom, selectedJob,
  onCancel, onReuse, onOpenDrama, onDelete, onRetry, onRetryStage2,
  onRefinePreview, onDiscardPreview,
  sseConnected = true, setConfirmDialog = null, activeJobProgress = null,
}) {
  const { t } = useI18n();
  const storeLogs = useLogsState();
  const resolvedLogs = logs ?? storeLogs;
  // 自己订阅选中任务的进度帧：App 不再为进度/日志重渲染整棵树。
  const jobPatch = useJobProgress(selectedJobId);
  const liveJob = useMemo(() => {
    if (!selectedJob) return null;
    if (!jobPatch || jobPatch.id !== selectedJob.id) return selectedJob;
    return { ...selectedJob, ...jobPatch };
  }, [selectedJob, jobPatch]);
  const isRunning = liveJob && ["queued", "running"].includes(liveJob.status);
  const canReuseJob = Boolean(selectedJob?.params && onReuse && !isDramaStoryboardJob(selectedJob));
  const canOpenDrama = Boolean(onOpenDrama && dramaProjectIdForJob(selectedJob));
  const canRetryJob = Boolean(selectedJob && onRetry && !isDramaStoryboardJob(selectedJob));
  const [compareOpen, setCompareOpen] = useState(false);
  const [latentChainOpen, setLatentChainOpen] = useState(false);
  const comparePair = useMemo(() => comparePairForJob(selectedJob), [selectedJob]);
  const [logsOpen, setLogsOpen] = useState(() => {
    try {
      return readStorage(LOG_VISIBILITY_KEY) !== "0";
    } catch {
      return true;
    }
  });
  const hudStatus = String(resolvedLogs?.hudStatus || "").replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "").trim();
  const hudPicture = useMemo(() => {
    const lines = Array.isArray(resolvedLogs?.hudLines) ? resolvedLogs.hudLines : [];
    return parseHudPictureFrame(lines);
  }, [resolvedLogs?.hudLines]);
  const hudCanvasRef = useRef(null);
  useEffect(() => {
    const canvas = hudCanvasRef.current;
    if (!canvas || !hudPicture) return;
    canvas.width = hudPicture.width;
    canvas.height = hudPicture.height;
    const context = canvas.getContext("2d");
    if (!context) return;
    const image = context.createImageData(hudPicture.width, hudPicture.height);
    image.data.set(hudPicture.data);
    context.putImageData(image, 0, 0);
  }, [hudPicture]);
  const [cancelConfirmJob, setCancelConfirmJob] = useState(null);
  const [stoppedJob, setStoppedJob] = useState(null);
  useEffect(() => { setCompareOpen(false); }, [selectedJob?.id]);
  useEffect(() => {
    if (!stoppedJob) return undefined;
    const timer = window.setTimeout(() => setStoppedJob(null), 8000);
    return () => window.clearTimeout(timer);
  }, [stoppedJob]);
  const elapsed = useJobElapsed(liveJob);
  const localProgress = useMemo(() => computeJobProgress(liveJob, jobPatch), [liveJob, jobPatch]);
  const propProgress = activeJobProgress && (!activeJobProgress.id || activeJobProgress.id === selectedJob?.id)
    ? activeJobProgress
    : null;
  const liveProgress = propProgress || localProgress;
  const percent = !selectedJob
    ? 0
    : liveJob.status === "completed"
      ? 100
      : Math.max(0, Math.min(100, Math.round(Number(liveProgress?.percent ?? liveJob.progress) || 0)));
  const timerText = !selectedJob
    ? "--:--"
    : liveJob.status === "queued"
      ? t("等待中")
      : (liveJob.status === "running" || elapsed > 0 ? (formatElapsed(elapsed) || "00:00") : "--:--");
  // B1：ETA 与步数优先取本地进度推导，其次由同规格历史均值与进度推算。
  const estimate = selectedJob?.estimate || selectedJob?.preview?.estimate || resolvedLogs?.estimate;
  const historyAverage = previewHistoryAverage(resolvedLogs, selectedJob);
  const etaSeconds = useMemo(() => {
    if (!isRunning) return null;
    const raw = liveProgress?.etaSeconds ?? selectedJob?.eta_seconds ?? selectedJob?.etaSeconds;
    if (Number.isFinite(Number(raw)) && Number(raw) >= 0) return Number(raw);
    const estimated = Number(estimate?.estimated_seconds || estimate?.estimated_total_seconds);
    if (Number.isFinite(estimated) && estimated > 0) {
      return Math.max(0, estimated - elapsed);
    }
    if (Number.isFinite(historyAverage) && historyAverage > 0) {
      return Math.max(0, historyAverage * (1 - percent / 100));
    }
    return null;
  }, [liveProgress, selectedJob, isRunning, estimate, elapsed, historyAverage, percent]);
  const stepProgress = useMemo(() => {
    const stageText = String(liveJob?.stage_label || "");
    const stageMatch = stageText.match(/(\d+)\s*\/\s*(\d+)/);
    const total = Number(liveProgress?.totalSteps ?? liveJob?.total_steps
      ?? liveJob?.params?.steps ?? estimate?.effective_step_count ?? estimate?.steps) || 0;
    if (stageMatch) {
      return { completed: Number(stageMatch[1]), total: Number(stageMatch[2]) };
    }
    const completed = Number(liveProgress?.completedSteps ?? liveJob?.completed_steps);
    if (Number.isFinite(completed) && Number.isFinite(total) && total > 0) {
      return { completed, total };
    }
    if (total > 0) {
      return { completed: Math.min(total, Math.round((percent / 100) * total)), total };
    }
    return null;
  }, [liveJob, liveProgress, estimate, percent]);
  const toggleLogs = () => {
    const next = !logsOpen;
    setLogsOpen(next);
    try {
      writeStorage(LOG_VISIBILITY_KEY, next ? "1" : "0");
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
            <div className={`stage-timer${liveJob.status === "running" ? " live" : ""}`} title={t("当前任务生成耗时")}>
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
          ) : isRunning && hudPicture ? (
            <div className="stage-hud-wrap">
              <div className="stage-hud-head">
                <span>{t("采样预览")} · <span className="stage-live-label" role="status">{t("生成中…")}</span></span>
                {hudStatus && <em title={hudStatus}>{hudStatus.slice(0, 90)}</em>}
              </div>
              <div className="stage-hud-frame">
                <canvas ref={hudCanvasRef} className="stage-hud-canvas" aria-label={t("采样预览")} />
              </div>
            </div>
          ) : isRunning ? (
            <div className="stage-empty">
              <div className="stage-sample-placeholder">
                <span className="stage-sample-label">{t("采样预览")}</span>
                <strong>{liveJob.status === "queued" ? t("排队等待中…") : t("等待 Tela 采样画面…")}</strong>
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
              <span className={`stage-status${liveJob.status === "running" ? " live" : ""}`}>
                {t(STATUS_LABELS[liveJob.status] || liveJob.status)}
                {liveJob.stage_label ? <em className="stage-label"> · {liveJob.stage_label}</em> : null}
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
            {liveJob.peak_vram_mb > 0 ? (
              <div className="stage-vram">{t("峰值显存 {gb} GB", { gb: Math.round(liveJob.peak_vram_mb / 1024 * 10) / 10 })}</div>
            ) : null}
          </div>
        )}
        {stoppedJob ? (
          <div className="stage-stopped-banner" role="status" aria-live="polite">
            <span>{t("任务已停止，可点「重新排队」再次提交。")}</span>
            {canRetryJob ? (
              <button type="button" className="mini-button accent-outline" onClick={() => { onRetry(stoppedJob); setStoppedJob(null); }}>
                {t("重新排队")}
              </button>
            ) : null}
            <button type="button" className="mini-button" aria-label={t("关闭")} onClick={() => setStoppedJob(null)}><Icon name="close" size={14} /></button>
          </div>
        ) : null}
        {selectedJob?.preview_refine_available && !isRunning ? (
          <div className="stage-stopped-banner stage-preview-banner" role="status" aria-live="polite">
            <span>{t("一采预览已完成。确认效果后提交二采精修，或丢弃预览释放潜变量。")}</span>
            <button type="button" className="mini-button accent-outline" onClick={() => onRefinePreview?.(selectedJob)}>{t("精修此条")}</button>
            <button type="button" className="mini-button danger-outline" onClick={() => onDiscardPreview?.(selectedJob)}>{t("丢弃预览")}</button>
          </div>
        ) : null}
        {(isRunning || comparePair || selectedJob?.stage1_output_available || selectedJob?.stage2_retry_available || selectedJob?.latent_available || canReuseJob || canOpenDrama || canRetryJob || (selectedJob && onDelete && !isRunning)) && (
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
            {selectedJob?.latent_available && (
              <button type="button" className="mini-button accent-outline" onClick={() => setLatentChainOpen(true)}>{t("连续解码导出")}</button>
            )}
            {selectedJob?.latent_available && (
              <a className="mini-button" href={selectedJob.latent_url} target="_blank" rel="noreferrer">{t("下载视频潜变量")}</a>
            )}
            {canReuseJob && (
              <button className="mini-button" onClick={() => onReuse(selectedJob)}>{t("复用此任务参数")}</button>
            )}
            {canOpenDrama && (
              <button type="button" className="mini-button accent-outline" onClick={() => onOpenDrama(selectedJob)}>{t("回到短剧")}</button>
            )}
            {canRetryJob && !isRunning && (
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
          {resolvedLogs.text || (isRunning ? t("生成中…") : t("等待任务启动…"))}
        </pre>
      </section>
      <LatentChainModal
        open={latentChainOpen}
        initialJobId={selectedJob?.latent_available ? selectedJob.id : ""}
        onClose={() => setLatentChainOpen(false)}
        onCreated={(job) => setSelectedJobId?.(job.id)}
      />
      {comparePair && compareOpen ? (
        <Suspense fallback={null}>
          <CompareView open onClose={() => setCompareOpen(false)} {...comparePair} />
        </Suspense>
      ) : null}
      {!setConfirmDialog && cancelConfirmJob ? (
        <ConfirmDialog
          open
          title={t("停止当前任务")}
          message={t("确定停止这次生成吗？")}
          detail={t("已完成的部分不会保留，需要重新生成。")}
          confirmLabel={t("确认停止")}
          cancelLabel={t("继续生成")}
          tone="danger"
          onConfirm={() => confirmCancel(cancelConfirmJob)}
          onCancel={() => setCancelConfirmJob(null)}
        />
      ) : null}
    </aside>
  );
}
