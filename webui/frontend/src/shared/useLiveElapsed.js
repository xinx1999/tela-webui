import { useSyncExternalStore } from "react";

// 单一秒 ticker：所有正在运行的任务行共享一个 1s 定时器，
// 避免每行一个 setInterval（D2 / 报告 P0-1 配套）。
let tick = 0;
const listeners = new Set();
let timer = null;

function emitTick() {
  tick += 1;
  for (const listener of listeners) listener();
}

function subscribeTick(listener) {
  listeners.add(listener);
  if (listeners.size === 1 && typeof window !== "undefined") {
    timer = window.setInterval(emitTick, 1000);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
  };
}

const noopSubscribe = () => () => {};
const getTick = () => tick;
const getZero = () => 0;

/** 订阅共享秒 ticker；active=false 时不注册定时器、不触发重渲染。 */
export function useLiveTick(active = true) {
  return useSyncExternalStore(
    active ? subscribeTick : noopSubscribe,
    active ? getTick : getZero,
    active ? getTick : getZero,
  );
}

/** 运行中任务按真实时间递增，已结束任务返回落盘的 elapsed_s。 */
export function useLiveElapsed(job) {
  const running = Boolean(job && job.status === "running" && job.started_epoch);
  useLiveTick(running);
  if (!job) return 0;
  if (running) return Math.max(0, Date.now() / 1000 - Number(job.started_epoch));
  return Number(job.elapsed_s || 0);
}

export default useLiveElapsed;
