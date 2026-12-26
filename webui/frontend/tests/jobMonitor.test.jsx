import React from "react";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

function seedJobs() {
  return [
    { id: "job-a", title: "A", status: "running", progress: 10, started_epoch: 1000 },
    { id: "job-b", title: "B", status: "running", progress: 10, started_epoch: 1000 },
  ];
}

vi.mock("../src/shared/api.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    api: vi.fn(async (path) => {
      if (path === "/api/jobs") return { jobs: seedJobs(), total: 2 };
      if (path === "/api/system/power") return { shutdown: null };
      if (String(path).includes("/logs")) return { text: "initial log", hud_lines: [], hud_status: "" };
      return {};
    }),
    postJson: vi.fn(async () => ({})),
    toast: vi.fn(),
  };
});

import { api } from "../src/shared/api.js";
import { useJobMonitor } from "../src/shared/useJobMonitor.js";
import { jobStore, useLogsState } from "../src/shared/jobStore.js";

class FakeEventSource {
  static instances = [];

  constructor(url) {
    this.url = url;
    this.listeners = new Map();
    this.onopen = null;
    this.onerror = null;
    this.closed = false;
    FakeEventSource.instances.push(this);
  }

  addEventListener(name, fn) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(fn);
  }

  close() {
    this.closed = true;
  }
}

function emit(instance, event, data) {
  const frame = { data: typeof data === "string" ? data : JSON.stringify(data) };
  for (const listener of instance.listeners.get(event) || []) listener(frame);
}

let latest = null;

function Harness() {
  latest = useJobMonitor({
    settings: { desktop_notify: false, notify_sound: false },
    setView: vi.fn(),
    setConfirmDialog: vi.fn(),
  });
  const logs = useLogsState();
  return (
    <div>
      <div data-testid="jobs">
        {JSON.stringify(latest.jobs.map((job) => ({ id: job.id, status: job.status, progress: job.progress })))}
      </div>
      <div data-testid="logs">{logs.text}</div>
      <div data-testid="sse">{String(latest.sseConnected)}</div>
    </div>
  );
}

const logsText = () => document.querySelector('[data-testid="logs"]').textContent;

async function flushMicrotasks() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

describe("useJobMonitor SSE + polling boundary", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("EventSource", FakeEventSource);
    FakeEventSource.instances = [];
    localStorage.clear();
    jobStore.setJobs([]);
    jobStore.setJobTotal(0);
    jobStore.setLogs({ text: "", hudLines: [], hudStatus: "", jobId: "" });
    jobStore.setSseConnected(false);
    jobStore.setShutdownInfo(null);
    api.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    latest = null;
  });

  it("applies progress frames only to the matching job id", async () => {
    render(<Harness />);
    await flushMicrotasks();
    const source = FakeEventSource.instances[0];

    let jobsRefBefore = null;
    let revisionBefore = 0;
    act(() => {
      emit(source, "snapshot", { jobs: seedJobs(), total: 2 });
      jobsRefBefore = jobStore.getJobs();
      revisionBefore = jobStore.getJobsRevision();
      emit(source, "progress", { id: "job-b", progress: 42, hud_status: "采样中" });
    });

    const jobs = JSON.parse(document.querySelector('[data-testid="jobs"]').textContent);
    expect(jobs.find((job) => job.id === "job-b").progress).toBe(42);
    expect(jobs.find((job) => job.id === "job-a").progress).toBe(10);
    expect(jobStore.getJobs()).toBe(jobsRefBefore);
    expect(jobStore.getJobsRevision()).toBe(revisionBefore);
  });

  it("does not notify logs subscribers when progress hud content is unchanged", () => {
    jobStore.setLogs({ text: "", hudLines: [], hudStatus: "", jobId: "job-x" });
    let logNotifications = 0;
    const unsubscribe = jobStore.subscribe("logs")(() => { logNotifications += 1; });
    try {
      jobStore.patchProgress({ id: "job-x", progress: 40, hud_status: "", hud_lines: [] });
      expect(logNotifications).toBe(0);
      jobStore.patchProgress({ id: "job-x", progress: 41, hud_status: "采样中", hud_lines: [] });
      expect(logNotifications).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  it("ignores log frames emitted for a non-selected job", async () => {
    render(<Harness />);
    await flushMicrotasks();
    const source = FakeEventSource.instances[0];

    act(() => {
      emit(source, "snapshot", { jobs: seedJobs(), total: 2 });
    });
    await act(async () => {
      latest.selectJob("job-a");
      await Promise.resolve();
    });
    expect(logsText()).toBe("initial log");

    act(() => {
      emit(source, "log", { id: "job-b", line: "FROM_B" });
      emit(source, "log", { id: "job-a", line: "FROM_A" });
      vi.advanceTimersByTime(100);
    });

    expect(logsText()).toContain("FROM_A");
    expect(logsText()).not.toContain("FROM_B");
  });

  it("stops polling on SSE open and starts 2s polling on SSE error", async () => {
    render(<Harness />);
    await flushMicrotasks();
    const source = FakeEventSource.instances[0];
    const pollingCalls = () => api.mock.calls.filter(([path]) => path === "/api/jobs").length;

    act(() => {
      emit(source, "snapshot", { jobs: seedJobs(), total: 2 });
      source.onopen();
    });
    expect(document.querySelector('[data-testid="sse"]').textContent).toBe("true");
    const beforeOpenAdvance = pollingCalls();
    act(() => { vi.advanceTimersByTime(6000); });
    expect(pollingCalls()).toBe(beforeOpenAdvance);

    act(() => {
      source.onerror();
    });
    expect(document.querySelector('[data-testid="sse"]').textContent).toBe("false");
    const beforeErrorAdvance = pollingCalls();
    act(() => { vi.advanceTimersByTime(2000); });
    expect(pollingCalls()).toBeGreaterThan(beforeErrorAdvance);
  });

  it("drops buffered log lines and aborts in-flight requests after unmount", async () => {
    const view = render(<Harness />);
    await flushMicrotasks();
    const source = FakeEventSource.instances[0];
    await act(async () => {
      latest.selectJob("job-a");
      await Promise.resolve();
    });
    const textBefore = jobStore.getLogsState().text;
    const signals = api.mock.calls.map(([, options]) => options?.signal).filter(Boolean);

    act(() => {
      emit(source, "log", { id: "job-a", line: "PENDING_1" });
      emit(source, "log", { id: "job-a", line: "PENDING_2" });
    });
    view.unmount();
    act(() => { vi.advanceTimersByTime(200); });

    expect(jobStore.getLogsState().text).toBe(textBefore);
    expect(jobStore.getLogsState().text).not.toContain("PENDING_1");
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });
});
