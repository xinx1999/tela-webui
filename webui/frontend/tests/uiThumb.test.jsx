import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import Thumb from "../src/ui/Thumb.jsx";

afterEach(cleanup);

describe("Thumb 视频 URL 处理（T4.1 复查修复）", () => {
  it("mp4 直链渲染 <video> 而不是 <img>", () => {
    const view = render(
      <Thumb src="/api/output/drama/final.mp4" alt="成片封面" className="drama-episode-thumb" />
    );
    expect(view.container.querySelector("video")).toBeTruthy();
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("video").getAttribute("aria-label")).toBe("成片封面");
    expect(screen.queryByText("尚无成片")).toBeNull();
  });

  it("图片 URL 与 jobId 行为不变", () => {
    const view = render(<Thumb src="/api/a.png" alt="图" />);
    expect(view.container.querySelector("img")).toBeTruthy();
    expect(view.container.querySelector("video")).toBeNull();
    view.unmount();
    const withJob = render(<Thumb jobId="job-9" src="/api/ignored.mp4" alt="缩略" width={220} />);
    expect(withJob.container.querySelector("img")?.getAttribute("src")).toContain("job=job-9");
    expect(withJob.container.querySelector("video")).toBeNull();
  });

  it("图片加载失败（onError）降级为占位文案", () => {
    const view = render(<Thumb src="/api/broken.png" alt="坏图" />);
    const img = view.container.querySelector("img");
    expect(img).toBeTruthy();

    fireEvent.error(img);

    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("video")).toBeNull();
    expect(screen.getByText("尚无成片")).toBeTruthy();
    expect(view.container.querySelector(".ui-thumb").getAttribute("aria-label")).toBe("尚无成片");
  });

  it("无 src 时直接显示占位文案，不渲染媒体元素", () => {
    const view = render(<Thumb />);
    expect(view.container.querySelector("img")).toBeNull();
    expect(view.container.querySelector("video")).toBeNull();
    expect(screen.getByText("尚无成片")).toBeTruthy();
    expect(view.container.querySelector(".ui-thumb").getAttribute("aria-label")).toBe("尚无成片");
  });

  it("src 变化后重置失败状态，可重新渲染媒体元素", () => {
    const view = render(<Thumb src="/api/broken.png" alt="第一张" />);
    fireEvent.error(view.container.querySelector("img"));
    expect(screen.getByText("尚无成片")).toBeTruthy();

    view.rerender(<Thumb src="/api/good.png" alt="第二张" />);
    expect(view.container.querySelector("img")).toBeTruthy();
    expect(view.container.querySelector("img").getAttribute("src")).toBe("/api/good.png");
    expect(screen.queryByText("尚无成片")).toBeNull();
  });
});
