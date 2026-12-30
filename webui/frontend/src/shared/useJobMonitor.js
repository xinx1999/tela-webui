import { useCallback, useEffect, useRef, useState } from "react";
import { readStorage, writeStorage, removeStorage } from "./storage.js";
import { api, postJson, toast } from "./api.js";
import { playChime } from "./appHelpers.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  jobStore,
  useJobsList,
  useJobTotal,
  useSseConnected,
  useShutdownInfo,
  setJobs,
  setJobTotal,
  patchProgress,
  appendLogLines,
  setLogs,
  setSseConnected,
  setShutdownInfo,
  clearShutdownInfo,
} from "./jobStore.js";

const SELECTED_JOB_STORAGE_KEY = "tela.selectedJobId";
let notificationPermissionRequested = false;

function readStoredSelectedJobId() {
  try {
    return readStorage(SELECTED_JOB_STORAGE_KEY, null);
  } catch {
    return null;
  }
}

function persistSelectedJobId(id) {
  try {
    if (id) writeStorage(SELECTED_JOB_STORAGE_KEY, id);
    else removeStorage(SELECTED_JOB_STORAGE_KEY);
  } catch {
    // 本地存储不可用时只保留当前会话选择
  }
}

export function useJobMonitor({ settings, setView, setConfirmDialog, initialSelectedJobId = null }) {
  const { t } = useI18n();
  const jobs = useJobsList();
  const jobTotal = useJobTotal();
  const sseConnected = useSseConnected();
  const shutdownInfo = useShutdownInfo();
  const [shutdownNow, setShutdownNow] = useState(() => Date.now() / 1000);
  const [selectedJobId, setSelectedJobIdState] = useState(
    () => initialSelectedJobId || readStoredSelectedJobId(),
  );
  const selectedJobRef = useRef(selectedJobId);
  const mountedRef = useRef(true);
  const abortRef = useRef(null);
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

  const setSelectedJobId = useCallback((id) => {
    const next = id || null;
    selectedJobRef.current = next;
    setSelectedJobIdState(next);
    persistSelectedJobId(next);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    abortRef.current = controller;
    return () => {
      mountedRef.current = false;
      controller.abort();
      abortRef.current = null;
    };
  }, []);

  const requestOptions = useCallback(() => (
    abortRef.current ? { signal: abortRef.current.signal } : undefined
  ), []);

  const refreshJobs = useCallback(async () => {
    const payload = await api("/api/jobs", requestOptions());
    if (!mountedRef.current) return;
    const list = payload?.jobs || [];
    setJobs(list);
    setJobTotal(Number.isFinite(Number(payload?.total)) ? Number(payload.total) : list.length);
  }, [requestOptions]);

  useEffect(() => { refreshJobs().catch(() => {}); }, [refreshJobs]);

  useEffect(() => {
    api("/api/system/power", requestOptions())
      .then((payload) => {
        if (mountedRef.current) setShutdownInfo(payload?.shutdown || null);
      })
      .catch(() => {});
  }, [requestOptions]);

  useEffect(() => {
    if (!shutdownInfo) return undefined;
    setShutdownNow(Date.now() / 1000);
    const timer = window.setInterval(() => setShutdownNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [shutdownInfo]);

  const cancelShutdown = useCallback(async () => {
    try {
      await postJson("/api/system/shutdown/cancel", {});
      setShutdownNow(Date.now() / 1000);
      clearShutdownInfo();
      toast(t("已取消自动关机。"), "success", 3600);
    } catch (error) {
      toast(t(error.message), "error", 6000);
    }
  }, [t]);

  // SSE 实时推送任务快照、进度/HUD 与日志；断线时自动切回轮询兜底。
  useEffect(() => {
    if (typeof EventSource === "undefined") return undefined;
    const source = new EventSource("/api/events");
    const pendingLines = [];
    let flushFrame = null;
    let flushTimer = null;

    const flushLogs = () => {
      flushFrame = null;
      flushTimer = null;
      if (!mountedRef.current) {
        pendingLines.length = 0;
        return;
      }
      if (!pendingLines.length) return;
      const jobId = selectedJobRef.current;
      const batch = pendingLines.splice(0);
      appendLogLines(jobId, batch);
    };

    const scheduleFlush = () => {
      if (flushFrame !== null || flushTimer !== null) return;
      if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
        flushFrame = window.requestAnimationFrame(flushLogs);
      } else {
        flushTimer = window.setTimeout(flushLogs, 60);
      }
    };

    const cancelFlush = () => {
      if (flushFrame !== null && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(flushFrame);
      }
      if (flushTimer !== null) window.clearTimeout(flushTimer);
      flushFrame = null;
      flushTimer = null;
      pendingLines.length = 0;
    };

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
        patchProgress(JSON.parse(event.data));
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("log", (event) => {
      try {
        const entry = JSON.parse(event.data);
        if (entry.id !== selectedJobRef.current) return;
        pendingLines.push(entry.line || "");
        scheduleFlush();
      } catch (_) { /* ignore malformed frame */ }
    });
    source.addEventListener("shutdown", (event) => {
      try { setShutdownInfo(JSON.parse(event.data)); } catch { /* ignore */ }
    });
    source.addEventListener("shutdown_canceled", () => clearShutdownInfo());
    source.onopen = () => setSseConnected(true);
    source.onerror = () => setSseConnected(false);
    return () => {
      cancelFlush();
      source.close();
      setSseConnected(false);
    };
  }, []);

  // 桌面通知开关打开时向浏览器申请一次权限；SettingsModal 内也有入口，用 once 标记去重（A6/B1）。
  useEffect(() => {
    if (settings?.desktop_notify === false || notificationPermissionRequested) return;
    if (typeof Notification === "undefined" || Notification.permission !== "default") return;
    notificationPermissionRequested = true;
    try {
      const result = Notification.requestPermission();
      if (result && typeof result.catch === "function") result.catch(() => {});
    } catch {
      // 某些浏览器在iframe中禁止申请权限，忽略即可
    }
  }, [settings?.desktop_notify]);

  const previousStatuses = useRef(new Map());
  useEffect(() => {
    for (const job of jobs) {
      const previous = previousStatuses.current.get(job.id);
      previousStatuses.current.set(job.id, job.status);
      if (!previous || previous === job.status) continue;
      const notifyEnabled = settings?.desktop_notify !== false;
      const soundEnabled = settings?.notify_sound !== false;
      if (job.status === "completed") {
        const message = t("任务完成：{title}", { title: job.title || job.id });
        toast(message, "success", 6000);
        if (soundEnabled) playChime(false);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      } else if (job.status === "failed") {
        const message = t("任务失败：{error}", { error: job.error || job.id });
        toast(message, "error", 7000);
        if (soundEnabled) playChime(true);
        if (notifyEnabled && typeof Notification !== "undefined" && Notification.permission === "granted") {
          new Notification("Tela WebUI", { body: message });
        }
      }
    }
  }, [jobs, settings?.desktop_notify, settings?.notify_sound, t]);

  const logsSeqRef = useRef(0);
  const loadLogs = useCallback(async (jobId) => {
    const seq = ++logsSeqRef.current;
    const payload = await api(
      `/api/jobs/${encodeURIComponent(jobId)}/logs?tail=360`,
      requestOptions(),
    );
    // 旧请求可能晚于新请求返回；只接受最新一次、且仍是当前选中任务的响应。
    if (!mountedRef.current || seq !== logsSeqRef.current || selectedJobRef.current !== jobId) return;
    const prev = jobStore.getLogsState();
    if (prev.jobId !== jobId) logStickRef.current = true;
    setLogs({
      text: payload?.text || "",
      hudLines: Array.isArray(payload?.hud_lines) ? payload.hud_lines : [],
      hudStatus: payload?.hud_status || "",
      jobId,
    });
  }, [requestOptions]);

  const selectJob = useCallback((id) => {
    logsSeqRef.current += 1;
    logStickRef.current = true;
    setSelectedJobId(id);
    if (id) loadLogs(id).catch(() => {});
  }, [loadLogs, setSelectedJobId]);

  const onRetry = async (job) => {
    if (!job) return;
    try {
      const retried = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/retry`, {});
      setSelectedJobId(retried.id);
      await refreshJobs();
      await loadLogs(retried.id);
      toast(t("已创建重试任务 {id}。", { id: retried.id }), "success", 5000);
      setView("create");
    } catch (error) {
      toast(t(error.message), "error", 6500);
    }
  };

  const onRetryStage2 = async (job) => {
    if (!job) return;
    try {
      const retried = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/retry-stage2`, {});
      setSelectedJobId(retried.id);
      await refreshJobs();
      await loadLogs(retried.id);
      toast(t("已创建仅重跑阶段 2 的任务 {id}，复用第一阶段成片。", { id: retried.id }), "success", 5500);
    } catch (error) {
      toast(t(error.message), "error", 6500);
    }
  };

  // 轮询加 in-flight 锁，避免慢请求 (>2s) 叠发（A4）。
  const pollingRef = useRef(false);
  useEffect(() => {
    if (sseConnected) return undefined;
    const timer = window.setInterval(async () => {
      if (pollingRef.current || !mountedRef.current) return;
      const current = jobStore.getJobs();
      const nowSeconds = Date.now() / 1000;
      const running = current.some((j) => ["queued", "running"].includes(j.status));
      const recentInterrupted = current.some((j) => (
        j.status === "interrupted"
        && j.started_epoch
        && nowSeconds - Number(j.started_epoch) < 1800
      ));
      if (!running && !recentInterrupted) return;
      pollingRef.current = true;
      try {
        await refreshJobs();
        if (selectedJobRef.current) await loadLogs(selectedJobRef.current);
      } catch (_) { /* ignore transient poll errors */ }
      finally { pollingRef.current = false; }
    }, 2000);
    return () => window.clearInterval(timer);
  }, [sseConnected, refreshJobs, loadLogs]);

  // 日志只订阅滚动，不进 React 状态：日志与 HUD 刷新不再让 App 整树重渲染。
  useEffect(() => jobStore.subscribe("logs")(() => {
    if (logStickRef.current && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }), []);

  const onCancel = async (jobId) => {
    try {
      await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
      toast(t("已发送停止请求。"), "warning");
      await refreshJobs();
    } catch (error) {
      toast(t(error.message), "error");
    }
  };

  const onDeleteJob = (job) => {
    if (!job) return;
    if (["queued", "running"].includes(job.status)) {
      toast(t("任务正在排队或运行中，请先停止后再删除。"), "warning");
      return;
    }
    const label = job.title || job.id;
    setConfirmDialog({
      title: t("删除作品"),
      message: t("确定要删除「{label}」吗？", { label }),
      detail: t("对应的输出文件、日志和参数快照也会一并删除，此操作不可恢复。"),
      confirmLabel: t("确认删除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        try {
          await postJson(`/api/jobs/${encodeURIComponent(job.id)}/delete`, {});
          if (selectedJobRef.current === job.id) {
            logsSeqRef.current += 1;
            setSelectedJobId(null);
            setLogs({ text: "", hudLines: [], hudStatus: "", jobId: "" });
          }
          await refreshJobs();
          setConfirmDialog(null);
          toast(t("作品已删除。"), "success");
        } catch (error) {
          toast(t(error.message), "error", 6000);
        }
      },
    });
  };

  return {
    jobs, setJobs, jobTotal, selectedJobId, setSelectedJobId, selectedJobRef,
    logRef, onLogScroll, stickLogsToBottom,
    refreshJobs, loadLogs, selectJob, onRetry, onRetryStage2,
    onCancel, onDeleteJob, shutdownInfo, shutdownNow, cancelShutdown,
    // 供订阅方按需使用的 store 切片（A4 测试与 T2/T4 直接使用 jobStore 亦可）
    sseConnected,
  };
}
