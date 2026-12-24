import { useCallback, useEffect, useRef, useState } from "react";
import { api, postJson, toast } from "./api.js";
import { playChime } from "./appHelpers.js";

export function useJobMonitor({ settings, setView, setConfirmDialog }) {
  const [jobs, setJobs] = useState([]);
  const [jobTotal, setJobTotal] = useState(0);
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [logs, setLogs] = useState({ text: "", hudLines: [], hudStatus: "", jobId: "" });
  const [sseConnected, setSseConnected] = useState(false);
  const [shutdownInfo, setShutdownInfo] = useState(null);
  const [shutdownNow, setShutdownNow] = useState(() => Date.now() / 1000);
  const logRef = useRef(null);
  // 用户手动向上滚动查看历史日志时暂停自动贴底，滚回底部附近再恢复跟随。
  const logStickRef = useRef(true);
  const onLogScroll = useCallback(() => {
    const el = logRef.current;
    if (!el) return;
    logStickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight <= 24;
  }, []);
  const stickLogsToBottom = useCallback(() => {
    logStickRef.current = true;
  }, []);

  const refreshJobs = useCallback(async () => {
    const payload = await api("/api/jobs");
    const list = payload.jobs || [];
    setJobs(list);
    setJobTotal(Number.isFinite(Number(payload.total)) ? Number(payload.total) : list.length);
  }, []);

  useEffect(() => { refreshJobs().catch(() => {}); }, [refreshJobs]);

  useEffect(() => {
    api("/api/system/power")
      .then((payload) => setShutdownInfo(payload?.shutdown || null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!shutdownInfo) return undefined;
    setShutdownNow(Date.now() / 1000);
    const timer = window.setInterval(() => setShutdownNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [shutdownInfo]);

  const cancelShutdown = useCallback(async () => {
    try {
      await postJson("/api/system/shutdown/cancel", {});
      setShutdownInfo(null);
      toast("已取消自动关机。", "success", 3600);
    } catch (error) {
      toast(error.message, "error", 6000);
    }
  }, []);

  const selectedJobRef = useRef(selectedJobId);
  useEffect(() => { selectedJobRef.current = selectedJobId; }, [selectedJobId]);

  // SSE 实时推送任务快照、进度/HUD 与日志；断线时自动切回轮询兜底。
  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    const source = new EventSource("/api/events");
    const applySnapshot = (event) => {
      try {
        const payload = JSON.parse(event.data);
        const list = payload.jobs || [];
        setJobs(list);
        setJobTotal(Number.isFinite(Number(payload.total)) ? Number(payload.total) : list.length);
        setSseConnected(true);
      } catch (_) { /* ignore malformed frame */ }
    };
    source.addEventListener("snapshot", applySnapshot);
    source.addEventListener("jobs", applySnapshot);
    source.addEventListener("progress", (event) => {
      try {
        const patch = JSON.parse(event.data);
        setJobs((prev) => prev.map((job) => (job.id === patch.id ? { ...job, ...patch } : job)));
        const nextHud = Array.isArray(patch.hud_lines) ? patch.hud_lines : [];
        const hasHudPicture = nextHud.some((line) => typeof line === "string" && line.trim());
        setLogs((prev) => (
          prev.jobId === patch.id
            ? {
                ...prev,
                hudLines: hasHudPicture ? nextHud : prev.hudLines,
                hudStatus: patch.hud_status || "",
              }
            : prev
        ));
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("log", (event) => {
      try {
        const entry = JSON.parse(event.data);
        if (entry.id !== selectedJobRef.current) return;
        setLogs((prev) => {
          if (prev.jobId !== entry.id) return prev;
          const lines = prev.text ? prev.text.split("\n") : [];
          lines.push(entry.line || "");
          return { ...prev, text: lines.slice(-360).join("\n") };
        });
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("shutdown", (event) => {
      try { setShutdownInfo(JSON.parse(event.data)); } catch { /* ignore */ }
    });
    source.addEventListener("shutdown_canceled", () => setShutdownInfo(null));
    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);
    return () => {
      source.close();
      setSseConnected(false);
    };
  }, []);

  const previousStatuses = useRef(new Map());
  useEffect(() => {
    for (const job of jobs) {
      const previous = previousStatuses.current.get(job.id);
      previousStatuses.current.set(job.id, job.status);
      if (!previous || previous === job.status) continue;
      const notifyEnabled = settings?.desktop_notify !== false;
      const soundEnabled = settings?.notify_sound !== false;
      if (job.status === "completed") {
        const message = `任务完成：${job.title || job.id}`;
        toast(message, "success", 6000);
        if (soundEnabled) playChime(false);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      } else if (job.status === "failed") {
        const message = `任务失败：${job.error || job.id}`;
        toast(message, "error", 7000);
        if (soundEnabled) playChime(true);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      }
    }
  }, [jobs, settings?.desktop_notify, settings?.notify_sound]);

  const logsSeqRef = useRef(0);
  const loadLogs = useCallback(async (jobId) => {
    const seq = ++logsSeqRef.current;
    const payload = await api(`/api/jobs/${encodeURIComponent(jobId)}/logs?tail=360`);
    // 旧请求可能晚于新请求返回；只接受最新一次、且仍是当前选中任务的响应。
    if (seq !== logsSeqRef.current || selectedJobRef.current !== jobId) return;
    setLogs((prev) => {
      if (prev.jobId !== jobId) logStickRef.current = true;
      return {
        text: payload.text || "",
        hudLines: Array.isArray(payload.hud_lines) ? payload.hud_lines : [],
        hudStatus: payload.hud_status || "",
        jobId,
      };
    });
  }, []);

  const selectJob = useCallback((id) => {
    logsSeqRef.current += 1;
    logStickRef.current = true;
    setSelectedJobId(id);
    if (id) loadLogs(id).catch(() => {});
  }, [loadLogs]);

  const onRetry = async (job) => {
    if (!job) return;
    try {
      const retried = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/retry`, {});
      setSelectedJobId(retried.id);
      selectedJobRef.current = retried.id;
      await refreshJobs();
      await loadLogs(retried.id);
      toast(`已创建重试任务 ${retried.id}。`, "success", 5000);
      setView("create");
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  };

  const onRetryStage2 = async (job) => {
    if (!job) return;
    try {
      const retried = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/retry-stage2`, {});
      setSelectedJobId(retried.id);
      selectedJobRef.current = retried.id;
      await refreshJobs();
      await loadLogs(retried.id);
      toast(`已创建仅重跑阶段 2 的任务 ${retried.id}，复用第一阶段成片。`, "success", 5500);
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  };

  const jobsRef = useRef(jobs);
  useEffect(() => { jobsRef.current = jobs; }, [jobs]);

  const pollTimer = useRef(null);
  useEffect(() => {
    if (sseConnected) return undefined;
    pollTimer.current = window.setInterval(async () => {
      const current = jobsRef.current;
      const nowSeconds = Date.now() / 1000;
      const running = current.some((j) => ["queued", "running"].includes(j.status));
      const recentInterrupted = current.some((j) => (
        j.status === "interrupted"
        && j.started_epoch
        && nowSeconds - Number(j.started_epoch) < 1800
      ));
      if (!running && !recentInterrupted) return;
      await refreshJobs().catch(() => {});
      if (selectedJobId) await loadLogs(selectedJobId).catch(() => {});
    }, 2000);
    return () => window.clearInterval(pollTimer.current);
  }, [sseConnected, selectedJobId, refreshJobs, loadLogs]);

  useEffect(() => {
    if (logStickRef.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logs]);

  const onCancel = async (jobId) => {
    try { await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}); toast("已发送停止请求。", "warning"); await refreshJobs(); }
    catch (error) { toast(error.message, "error"); }
  };

  const onDeleteJob = (job) => {
    if (!job) return;
    if (["queued", "running"].includes(job.status)) {
      toast("任务正在排队或运行中，请先停止后再删除。", "warning");
      return;
    }
    const label = job.title || job.id;
    setConfirmDialog({
      title: "删除作品",
      message: `确定要删除「${label}」吗？`,
      detail: "对应的输出文件、日志和参数快照也会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await postJson(`/api/jobs/${encodeURIComponent(job.id)}/delete`, {});
          if (selectedJobId === job.id) {
            logsSeqRef.current += 1;
            setSelectedJobId(null);
            setLogs({ text: "", jobId: "" });
          }
          await refreshJobs();
          setConfirmDialog(null);
          toast("作品已删除。", "success");
        } catch (error) {
          toast(error.message, "error", 6000);
        }
      },
    });
  };

  return {
    jobs, setJobs, jobTotal, selectedJobId, setSelectedJobId, selectedJobRef,
    logs, logRef, onLogScroll, stickLogsToBottom,
    refreshJobs, loadLogs, selectJob, onRetry, onRetryStage2,
    onCancel, onDeleteJob, shutdownInfo, shutdownNow, cancelShutdown,
  };
}
