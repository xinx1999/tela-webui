import React from "react";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ShotCard } from "../src/drama/dramaParts.jsx";

afterEach(() => cleanup());

const SHOT = {
  id: "shot-1",
  prompt: "她推门走进办公室。",
  seconds: 5,
  status: "draft",
};

describe("短剧单镜 AI 优化入口", () => {
  it("调用 onOptimize 并只把建议写回本镜 prompt", async () => {
    const onChange = vi.fn();
    const onOptimize = vi.fn(async () => "她缓缓推门走进办公室，镜头跟移，脚步声回响。");
    const view = render(
      <ShotCard
        index={0}
        total={1}
        shot={SHOT}
        characters={[]}
        scenes={[]}
        onChange={onChange}
        onOptimize={onOptimize}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-shot-toggle"));
    const button = view.getByRole("button", { name: "AI 优化本镜" });
    fireEvent.click(button);
    await waitFor(() => expect(view.container.querySelector(".drama-shot-ai-preview")).toBeTruthy());
    expect(onOptimize).toHaveBeenCalledWith("shot-1", "optimize");
    expect(view.container.querySelector(".drama-shot-ai-preview pre").textContent)
      .toBe("她缓缓推门走进办公室，镜头跟移，脚步声回响。");
    fireEvent.click(view.getByRole("button", { name: "应用建议" }));
    expect(onChange).toHaveBeenCalledWith({ prompt: "她缓缓推门走进办公室，镜头跟移，脚步声回响。" });
  });

  it("一句话生成使用 generate 模式，并展示接口错误", async () => {
    const onOptimize = vi.fn(async () => { throw new Error("AI 模型接口不可用"); });
    const view = render(
      <ShotCard
        index={0}
        total={1}
        shot={SHOT}
        characters={[]}
        scenes={[]}
        onChange={() => {}}
        onOptimize={onOptimize}
      />
    );
    fireEvent.click(view.container.querySelector(".drama-shot-toggle"));
    fireEvent.click(view.getByRole("button", { name: "AI 一句话生成" }));
    await waitFor(() => expect(view.container.querySelector(".drama-shot-ai-error")).toBeTruthy());
    expect(onOptimize).toHaveBeenCalledWith("shot-1", "generate");
    expect(view.container.querySelector(".drama-shot-ai-error").textContent).toBe("AI 模型接口不可用");
  });
});
