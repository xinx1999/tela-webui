import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetCard, ExtensionCard, PreflightPanel, ShotCard } from "../src/drama/dramaParts.jsx";

const asset = (id, name) => ({
  id,
  name,
  description: "",
  appearance: "",
  style: "",
  ref_path: "",
  ref_url: "",
  refmod: "",
  status: "draft",
});

afterEach(cleanup);

describe("drama asset ids stay unique per card", () => {
  it("每个角色卡的上传输入都有独立 id，点击 label 不会误触其它卡片或页面字段", () => {
    const onUpload = vi.fn();
    const { container } = render(
      <div>
        <input id="drama-field-3" defaultValue="1" />
        <AssetCard
          kind="character"
          asset={asset("char-a", "苏晚")}
          refmods={[]}
          busy={false}
          onChange={() => {}}
          onDelete={() => {}}
          onUpload={onUpload}
          onGenerate={() => {}}
        />
        <AssetCard
          kind="character"
          asset={asset("char-b", "陆沉")}
          refmods={[]}
          busy={false}
          onChange={() => {}}
          onDelete={() => {}}
          onUpload={onUpload}
          onGenerate={() => {}}
        />
      </div>
    );
    const labels = [...container.querySelectorAll("label.mini-button")].filter(
      (label) => label.textContent.includes("上传图片")
    );
    expect(labels).toHaveLength(2);
    const ids = labels.map((label) => label.getAttribute("for"));
    expect(ids[0]).not.toBe(ids[1]);
    labels.forEach((label, index) => {
      const input = container.querySelector(`#${CSS.escape(ids[index])}`);
      expect(input).toBeTruthy();
      expect(input.type).toBe("file");
      expect(input.closest("label")).toBe(labels[index]);
    });
  });

  it("多个分镜卡片与用户卡的勾选项互不串扰", () => {
    const characters = [
      { id: "char-a", name: "苏晚", ref_url: "" },
      { id: "char-b", name: "陆沉", ref_url: "" },
    ];
    const shot = {
      id: "shot-1",
      prompt: "雨夜窗边",
      seconds: 5,
      chain: true,
      character_ids: [],
      scene_id: "",
      status: "draft",
    };
    const { container } = render(
      <div>
        <ShotCard
          index={0}
          total={2}
          shot={shot}
          characters={characters}
          scenes={[]}
          onChange={() => {}}
          onDelete={() => {}}
        />
        <ShotCard
          index={1}
          total={2}
          shot={{ ...shot, id: "shot-2" }}
          characters={characters}
          scenes={[]}
          onChange={() => {}}
          onDelete={() => {}}
        />
      </div>
    );
    const checkboxIds = [...container.querySelectorAll('input[type="checkbox"]')].map(
      (input) => input.id
    );
    expect(new Set(checkboxIds).size).toBe(checkboxIds.length);
    expect(checkboxIds.every(Boolean)).toBe(true);
  });

  it("续写段的角色勾选与源视频上传同样使用唯一 id", () => {
    const characters = [
      { id: "char-a", name: "苏晚", ref_url: "" },
      { id: "char-b", name: "陆沉", ref_url: "" },
    ];
    const extension = {
      id: "ext-1",
      source_path: "",
      source_url: "",
      prompt: "",
      seconds: 5,
      status: "draft",
      character_ids: [],
      scene_id: "",
    };
    const { container } = render(
      <div>
        <ExtensionCard
          extension={extension}
          characters={characters}
          scenes={[]}
          busy={false}
          onUpdate={() => {}}
          onUpload={() => {}}
          onRender={() => {}}
          onDelete={() => {}}
          onContinue={() => {}}
        />
        <ExtensionCard
          extension={{ ...extension, id: "ext-2" }}
          characters={characters}
          scenes={[]}
          busy={false}
          onUpdate={() => {}}
          onUpload={() => {}}
          onRender={() => {}}
          onDelete={() => {}}
          onContinue={() => {}}
        />
      </div>
    );
    const ids = [...container.querySelectorAll("[id]")].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(screen.queryAllByText("上传前续视频")).toHaveLength(2);
  });

  it("角色卡展示三视图与禁改项/可变项，并提供一键生成三视图定妆", () => {
    const { container } = render(
      <AssetCard
        kind="character"
        asset={{
          ...asset("char-a", "苏晚"),
          lock_fields: "左耳银耳钉",
          flex_fields: "表情",
          wardrobe: "浅灰风衣",
          ref_views: {
            front: { path: "a.png", url: "/api/a.png", job_id: "j1" },
            three_quarter: { path: "b.png", url: "/api/b.png", job_id: "j2" },
          },
        }}
        refmods={[]}
        busy={false}
        onChange={() => {}}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={() => {}}
      />
    );
    expect(screen.getByDisplayValue("左耳银耳钉")).toBeTruthy();
    expect(screen.getByDisplayValue("表情")).toBeTruthy();
    expect(screen.getByDisplayValue("浅灰风衣")).toBeTruthy();
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(3);
    expect(container.querySelectorAll(".drama-asset-view.ready")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "生成三视图定妆" })).toBeTruthy();
  });

  it("分镜卡展示可编辑的施工图字段与回锚/换装/风险徽标", () => {
    const shot = {
      id: "shot-1",
      prompt: "雨夜推门",
      seconds: 5,
      chain: false,
      anchor: true,
      wardrobe: "黑色雨衣",
      entry_state: "站在门外",
      exit_state: "走进客厅",
      transition: "动作接续",
      risk_flags: ["多人同框", "换装"],
      character_ids: [],
      scene_id: "",
      status: "draft",
    };
    const { container } = render(
      <ShotCard
        index={0}
        total={1}
        shot={shot}
        characters={[]}
        scenes={[]}
        onChange={() => {}}
        onDelete={() => {}}
      />
    );
    fireEvent.click(container.querySelector(".drama-shot-toggle"));
    expect(screen.getByDisplayValue("站在门外")).toBeTruthy();
    expect(screen.getByDisplayValue("走进客厅")).toBeTruthy();
    expect(screen.getByDisplayValue("动作接续")).toBeTruthy();
    expect(screen.getByDisplayValue("黑色雨衣")).toBeTruthy();
    expect(screen.getByDisplayValue("多人同框、换装")).toBeTruthy();
    expect(screen.getByText("回锚")).toBeTruthy();
    expect(screen.getByText("换装")).toBeTruthy();
    expect(screen.getByText("待核验")).toBeTruthy();
    expect(container.querySelector(".drama-shot-blueprint")).toBeTruthy();
  });

  it("审片标记需修改后可选择 QC 原因码并填写备注，显示重抽次数", () => {
    const onChange = vi.fn();
    const shot = {
      id: "shot-2",
      prompt: "手部特写",
      seconds: 5,
      chain: false,
      risk_flags: ["手部特写"],
      output_url: "/api/clip.mp4",
      review: "needs_fix",
      qc_code: "hand_artifact",
      qc_note: "右手多指",
      rerun_count: 2,
      character_ids: [],
      scene_id: "",
      status: "rendered",
    };
    const { container } = render(
      <ShotCard
        index={1}
        total={2}
        shot={shot}
        characters={[]}
        scenes={[]}
        onChange={onChange}
        onDelete={() => {}}
      />
    );
    fireEvent.click(container.querySelector(".drama-shot-toggle"));
    expect(screen.getByLabelText("镜头 2 QC 原因码")).toBeTruthy();
    expect(screen.getByDisplayValue("右手多指")).toBeTruthy();
    expect(screen.getByText("重抽 2")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("镜头 2 QC 原因码"));
    fireEvent.click(screen.getByRole("option", { name: "人物身份漂移" }));
    expect(onChange).toHaveBeenCalledWith({ qc_code: "identity_drift" });
  });

  it("预检面板显示 QC 关卡统计与原因分布", () => {
    render(
      <PreflightPanel
        preflight={{
          status: "blocked",
          errors: ["第 1 镜未通过关键帧核验"],
          warnings: [],
          counts: { characters: 1, scenes: 1, shots: 2, extensions: 0 },
          qc: {
            gate: true, strict: false, approved: 1, needs_fix: 0,
            keyframe_pending: 1, reruns: 3, reason_counts: { hand_artifact: 2 },
          },
        }}
        onRefresh={() => {}}
      />
    );
    expect(screen.getByText("QC 关卡 · 高风险关键帧必检")).toBeTruthy();
    expect(screen.getByText("累计重抽 3")).toBeTruthy();
    expect(screen.getByText(/手部畸形 2/)).toBeTruthy();
  });
});
