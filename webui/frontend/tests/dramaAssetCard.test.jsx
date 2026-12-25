import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssetCard, ExtensionCard, ShotCard } from "../src/drama/dramaParts.jsx";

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
});
