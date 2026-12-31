import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import Thumb from "../src/ui/Thumb.jsx";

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
});
