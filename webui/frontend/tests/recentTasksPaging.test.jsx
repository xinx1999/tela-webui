import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { RecentTasksPanel } from "../src/creator/RecentTasksPanel.jsx";

const makeJobs = (count) => Array.from({ length: count }, (_, index) => ({
  id: `job-${index + 1}`,
  title: `任务 ${index + 1}`,
  status: "completed",
  created_at: "2026-12-23T10:00:00",
  elapsed_s: 12,
  output_available: false,
  params: { mode: "image" },
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("RecentTasksPanel load more", () => {
  it("renders ten tasks first and loads more when clicking the button", () => {
    const { container } = render(<RecentTasksPanel jobs={makeJobs(14)} total={14} />);
    const rows = () => container.querySelectorAll(".recent-task-row");
    expect(rows().length).toBe(10);
    expect(screen.getByRole("button", { name: /加载更多/ }).textContent).toContain("4");

    fireEvent.click(screen.getByRole("button", { name: /加载更多/ }));
    expect(rows().length).toBe(14);
    expect(screen.queryByRole("button", { name: /加载更多/ })).toBeNull();
    expect(container.querySelector(".recent-tasks-end").textContent).toContain("14");
  });

  it("loads more when scrolling near the bottom of the list", () => {
    const { container } = render(<RecentTasksPanel jobs={makeJobs(20)} total={20} />);
    const list = container.querySelector(".recent-tasks-list");
    const rows = () => container.querySelectorAll(".recent-task-row");
    Object.defineProperty(list, "scrollHeight", { configurable: true, value: 900 });
    Object.defineProperty(list, "clientHeight", { configurable: true, value: 300 });
    Object.defineProperty(list, "scrollTop", { configurable: true, writable: true, value: 0 });

    fireEvent.scroll(list);
    expect(rows().length).toBe(10);

    list.scrollTop = 520;
    fireEvent.scroll(list);
    expect(rows().length).toBe(20);
  });

  it("expands to include a selected task beyond the first page", () => {
    const { container } = render(
      <RecentTasksPanel jobs={makeJobs(14)} total={14} selectedJobId="job-13" />,
    );
    expect(container.querySelectorAll(".recent-task-row").length).toBe(14);
    expect(container.querySelector(".recent-task-row.selected")?.dataset.jobId).toBe("job-13");
  });

  it("points to the library when the server only returns the latest 200 tasks", () => {
    const onNavigate = vi.fn();
    let now = 1000000;
    vi.spyOn(Date, "now").mockImplementation(() => (now += 200));
    render(
      <RecentTasksPanel jobs={makeJobs(200)} total={260} onNavigate={onNavigate} />,
    );
    for (let i = 0; i < 19; i += 1) {
      fireEvent.click(screen.getByRole("button", { name: /加载更多/ }));
    }
    const allButton = screen.getByRole("button", { name: /仅显示最近 200 条，查看全部/ });
    fireEvent.click(allButton);
    expect(onNavigate).toHaveBeenCalledWith("library");
  });
});
