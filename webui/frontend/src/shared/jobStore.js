import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useLiveTick } from "./useLiveElapsed.js";

/**
 * 零依赖的外部任务 store（P0-1 / A1 / B1）。
 *
 * 渲染边界：
 *  - SSE `progress` 帧只调用 patchProgress，更新 progressMap 并就地替换 jobs 数组中
 *    对应下标的对象；jobs 数组引用与 jobsRevision 都保持不变 → 订阅 useJobsList()
 *    的 App 不重渲染，只有订阅 useJobProgress / useProgressMap / useActiveJobProgress
 *    的组件重渲染。
 *  - SSE `log` 帧由 useJobMonitor 合并后调用 appendLogLines，日志以数组环形缓冲
 *    保存（最多 360 行），只在 flush 时 join 一次文本。
 *  - 任务列表结构变化（新增 / 状态变化 / 删除 / 重试）才调用 setJobs，使
 *    useJobsRevision() 自增，作品库据此重新请求分页数据。
 */
const LOG_LIMIT = 360;
const EMPTY_PROGRESS = Object.freeze({});
const EMPTY_LOGS = Object.freeze({ text: "", hudLines: [], hudStatus: "", jobId: "" });
const TERMINAL_JOB_STATUSES = new Set(["completed", "failed", "canceled", "interrupted"]);

function isTerminalStatus(status) {
  return TERMINAL_JOB_STATUSES.has(status);
}

const state = {
  jobs: [],
  jobsRevision: 0,
  jobTotal: 0,
  progressMap: new Map(),
  logsLines: [],
  logsState: EMPTY_LOGS,
  sseConnected: false,
  shutdownInfo: null,
};

const listeners = {
  jobs: new Set(),
  progress: new Set(),
  logs: new Set(),
  sse: new Set(),
  shutdown: new Set(),
};

function notify(slice) {
  for (const listener of listeners[slice]) listener();
}

function subscribe(slice) {
  return (onStoreChange) => {
    listeners[slice].add(onStoreChange);
    return () => listeners[slice].delete(onStoreChange);
  };
}

const subscribeJobs = subscribe("jobs");
const subscribeProgress = subscribe("progress");
const subscribeLogs = subscribe("logs");
const subscribeSse = subscribe("sse");
const subscribeShutdown = subscribe("shutdown");

const getJobs = () => state.jobs;
const getJobsRevision = () => state.jobsRevision;
const getJobTotal = () => state.jobTotal;
const getProgressMap = () => state.progressMap;
const getLogsState = () => state.logsState;
const getSseConnected = () => state.sseConnected;
const getShutdownInfo = () => state.shutdownInfo;

/** 与渲染进度无关的结构签名：progress / hud 变化不得触发 jobsRevision 自增。 */
function jobsSignature(list) {
  let result = "";
  for (const job of list) {
    result += `${job.id}|${job.status}|${job.title || ""}|${job.error || ""}|${job.output_available ? 1 : 0}|${job.started_epoch || ""}|${job.created_at || ""};`;
  }
  return result;
}

export function setJobs(updater) {
  const incoming = typeof updater === "function" ? updater(state.jobs) : updater;
  const rawList = Array.isArray(incoming) ? incoming : [];
  // 任务状态只会前进（queued → running → 终态）；迟到的旧快照不能把终态改回运行中。
  const previousById = new Map(state.jobs.map((job) => [job.id, job]));
  const list = rawList.map((job) => {
    const previousStatus = state.progressMap.get(job.id)?.status || previousById.get(job.id)?.status;
    if (isTerminalStatus(previousStatus) && !isTerminalStatus(job.status)) {
      return { ...job, status: previousStatus };
    }
    return job;
  });
  const nextSignature = jobsSignature(list);
  if (nextSignature === state.jobsSignature) return state.jobs;
  state.jobsSignature = nextSignature;
  state.jobs = list.map((job) => ({ ...job }));
  state.jobsRevision += 1;
  const nextProgress = new Map(state.progressMap);
  let progressChanged = false;
  for (const job of state.jobs) {
    const current = nextProgress.get(job.id);
    const progressDiffers = job.progress !== undefined && current?.progress !== job.progress;
    const statusDiffers = Boolean(job.status) && current?.status !== job.status;
    if (progressDiffers || statusDiffers) {
      nextProgress.set(job.id, {
        ...(current || {}),
        id: job.id,
        ...(progressDiffers ? { progress: job.progress } : {}),
        ...(statusDiffers ? { status: job.status } : {}),
      });
      progressChanged = true;
    }
  }
  if (progressChanged) state.progressMap = nextProgress;
  notify("jobs");
  if (progressChanged) notify("progress");
  return state.jobs;
}

export function setJobTotal(total) {
  const next = Number.isFinite(Number(total)) ? Number(total) : state.jobs.length;
  if (next === state.jobTotal) return;
  state.jobTotal = next;
  notify("jobs");
}

/** SSE progress 帧：只更新同 id 任务对象 + progressMap，不动 jobs 引用与 jobsRevision。 */
export function patchProgress(patch) {
  if (!patch || !patch.id) return;
  const id = patch.id;
  const index = state.jobs.findIndex((job) => job.id === id);
  // 终态任务忽略迟到的运行中进度帧，避免“已完成却仍显示停止任务”。
  const nextPatch = index >= 0 && isTerminalStatus(state.jobs[index].status)
    && !isTerminalStatus(patch.status)
    ? { ...patch, status: state.jobs[index].status }
    : patch;
  const nextProgress = { ...(state.progressMap.get(id) || {}), ...nextPatch };
  state.progressMap = new Map(state.progressMap);
  state.progressMap.set(id, nextProgress);

  if (index >= 0) {
    // 就地替换单个元素但保持数组引用不变，使 useJobsList() 的快照稳定；
    // 任何因 progress slice 重渲染的组件都能读到最新的 job.progress。
    state.jobs[index] = { ...state.jobs[index], ...nextPatch };
  }

  if (state.logsState.jobId === id && (Array.isArray(patch.hud_lines) || patch.hud_status !== undefined)) {
    const nextHud = Array.isArray(patch.hud_lines) ? patch.hud_lines : [];
    const hasHudPicture = nextHud.some((line) => typeof line === "string" && line.trim());
    const nextLines = hasHudPicture ? nextHud : state.logsState.hudLines;
    const nextStatus = patch.hud_status || "";
    const linesChanged = nextLines !== state.logsState.hudLines && (
      nextLines.length !== state.logsState.hudLines.length
      || nextLines.some((line, index) => line !== state.logsState.hudLines[index])
    );
    // 进度帧每 0.35s 都带 hud 字段；内容没变时不能 notify，否则 App 会跟着每帧重渲染。
    if (linesChanged || nextStatus !== state.logsState.hudStatus) {
      state.logsState = {
        ...state.logsState,
        hudLines: nextLines,
        hudStatus: nextStatus,
      };
      notify("logs");
    }
  }
  notify("progress");
}

function commitLogLines(lines) {
  const current = state.logsLines;
  const merged = lines.length >= LOG_LIMIT
    ? lines.slice(-LOG_LIMIT)
    : [...current, ...lines].slice(-LOG_LIMIT);
  state.logsLines = merged;
  state.logsState = { ...state.logsState, text: merged.join("\n") };
  notify("logs");
}

export function appendLogLine(jobId, line) {
  appendLogLines(jobId, [line]);
}

export function appendLogLines(jobId, lines) {
  if (!Array.isArray(lines) || !lines.length) return;
  if (state.logsState.jobId && jobId && state.logsState.jobId !== jobId) return;
  commitLogLines(lines.map((line) => String(line ?? "")));
}

export function setLogs(next) {
  const lines = String(next?.text || "").split("\n").slice(-LOG_LIMIT);
  state.logsLines = lines.length === 1 && lines[0] === "" ? [] : lines;
  state.logsState = {
    text: state.logsLines.join("\n"),
    hudLines: Array.isArray(next?.hudLines) ? next.hudLines : [],
    hudStatus: next?.hudStatus || "",
    jobId: next?.jobId || "",
  };
  notify("logs");
}

export function setSseConnected(connected) {
  const next = Boolean(connected);
  if (next === state.sseConnected) return;
  state.sseConnected = next;
  notify("sse");
}

export function setShutdownInfo(info) {
  state.shutdownInfo = info || null;
  notify("shutdown");
}

export function clearShutdownInfo() {
  setShutdownInfo(null);
}

export const jobStore = {
  getJobs,
  getJobsRevision,
  getJobTotal,
  getProgressMap,
  getLogsState,
  getSseConnected,
  getShutdownInfo,
  subscribe,
  setJobs,
  setJobTotal,
  patchProgress,
  appendLogLine,
  appendLogLines,
  setLogs,
  setSseConnected,
  setShutdownInfo,
  clearShutdownInfo,
};

export function useJobsList() {
  return useSyncExternalStore(subscribeJobs, getJobs, getJobs);
}

export function useJobsRevision() {
  return useSyncExternalStore(subscribeJobs, getJobsRevision, getJobsRevision);
}

export function useJobTotal() {
  return useSyncExternalStore(subscribeJobs, getJobTotal, getJobTotal);
}

export function useProgressMap() {
  return useSyncExternalStore(subscribeProgress, getProgressMap, getProgressMap);
}

export function useJobProgress(jobId) {
  // 只订阅该任务自己的进度条目：其它任务的 progress 帧不会让本组件重渲染。
  const getSnapshot = useCallback(
    () => (jobId ? state.progressMap.get(jobId) || EMPTY_PROGRESS : EMPTY_PROGRESS),
    [jobId],
  );
  return useSyncExternalStore(subscribeProgress, getSnapshot, getSnapshot);
}

export function useLogsState() {
  return useSyncExternalStore(subscribeLogs, getLogsState, getLogsState);
}

export function useSseConnected() {
  return useSyncExternalStore(subscribeSse, getSseConnected, getSseConnected);
}

export function useShutdownInfo() {
  return useSyncExternalStore(subscribeShutdown, getShutdownInfo, getShutdownInfo);
}

/** 关机倒计时用的秒级当前时间（仅在使用方订阅时启动共享 ticker）。 */
export function useShutdownNow() {
  useLiveTick(true);
  return Date.now() / 1000;
}

/** 单个任务的进度、ETA 与步数推导（进度帧 / 任务字段 -> 展示数据）。 */
export function computeJobProgress(job, live = {}) {
  if (!job) return null;
  const percent = Math.max(0, Math.min(100, Number(live.progress ?? job.progress ?? 0) || 0));
  const started = Number(job.started_epoch || 0);
  const elapsed = started > 0 ? Math.max(0, Date.now() / 1000 - started) : 0;
  const estimated = Number(job.estimated_seconds ?? job.params?.estimated_seconds ?? 0) || 0;
  const effectiveSteps = Number(job.effective_step_count ?? job.params?.effective_step_count ?? 0) || 0;
  let etaSeconds = null;
  if (estimated > 0) {
    etaSeconds = Math.max(0, estimated - elapsed);
  } else if (effectiveSteps > 0 && percent > 0 && elapsed > 0) {
    const doneSteps = effectiveSteps * (percent / 100);
    etaSeconds = doneSteps > 0 ? Math.max(0, (effectiveSteps - doneSteps) * (elapsed / doneSteps)) : null;
  }
  return {
    id: job.id,
    title: job.title || job.id,
    percent: Math.round(percent),
    etaSeconds: etaSeconds === null ? null : Math.ceil(etaSeconds),
    totalSteps: effectiveSteps || null,
    completedSteps: effectiveSteps > 0 ? Math.round(effectiveSteps * (percent / 100)) : null,
  };
}

export function computeActiveJobProgress(jobs, progressMap) {
  const running = [];
  const queued = [];
  for (const job of jobs) {
    if (job.status === "running") running.push(job);
    else if (job.status === "queued") queued.push(job);
  }
  const candidates = running.length ? running : queued;
  if (!candidates.length) return null;
  if (running.length) {
    candidates.sort((a, b) => Number(b.started_epoch || 0) - Number(a.started_epoch || 0));
  } else {
    // 排队任务还没有 started_epoch，按创建时间取队首（FIFO 下一个要跑的）。
    candidates.sort((a, b) => String(a.created_at || "").localeCompare(String(b.created_at || "")));
  }
  const job = candidates[0];
  return computeJobProgress(job, progressMap.get(job.id) || {});
}

/** 正在运行/排队任务的进度胶囊数据；无数据时返回 null（B1）。 */
export function useActiveJobProgress() {
  const jobs = useSyncExternalStore(subscribeJobs, getJobs, getJobs);
  const progressMap = useSyncExternalStore(subscribeProgress, getProgressMap, getProgressMap);
  return useMemo(() => computeActiveJobProgress(jobs, progressMap), [jobs, progressMap]);
}

export default jobStore;
