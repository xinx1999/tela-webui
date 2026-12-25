import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "../src/shared/api.js";

describe("toast auto-dismiss", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML = '<div class="toast-stack" id="toastStack"></div>';
  });

  afterEach(() => {
    vi.advanceTimersByTime(30000);
    document.querySelectorAll(".toast-close").forEach((btn) => btn.click());
    vi.useRealTimers();
  });

  it("auto-dismisses default success toasts within 2.4 seconds", () => {
    toast("作品已删除。", "success");
    expect(document.querySelectorAll(".toast")).toHaveLength(1);
    vi.advanceTimersByTime(2300);
    expect(document.querySelectorAll(".toast")).toHaveLength(1);
    vi.advanceTimersByTime(200);
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
  });

  it("merges duplicate messages instead of stacking them", () => {
    toast("作品已删除。", "success");
    vi.advanceTimersByTime(1000);
    toast("作品已删除。", "success");
    toast("作品已删除。", "success");
    expect(document.querySelectorAll(".toast")).toHaveLength(1);
    expect(document.querySelector(".toast-collapse")).toBeNull();
    vi.advanceTimersByTime(2500);
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
  });

  it("also dismisses toasts folded behind '还有 N 条提示'", () => {
    for (let i = 0; i < 6; i += 1) toast(`第 ${i} 条消息`, "success", 2000);
    expect(document.querySelectorAll(".toast")).toHaveLength(3);
    expect(document.querySelector(".toast-collapse")).not.toBeNull();
    vi.advanceTimersByTime(2100);
    expect(document.querySelectorAll(".toast")).toHaveLength(0);
    expect(document.querySelector(".toast-collapse")).toBeNull();
  });
});
