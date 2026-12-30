import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { DramaAssetsPage } from "../src/drama/DramaAssetsPage.jsx";

const makePager = (items) => ({
  pageItems: items,
  page: 1,
  pageSize: 20,
  total: items.length,
  setPage: vi.fn(),
  setPageSize: vi.fn(),
});

const makeAsset = (id, name) => ({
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

const baseProps = (overrides = {}) => ({
  project: { id: "p1", title: "系列A·第一集", characters: [], scenes: [] },
  setCurrentProject: vi.fn(),
  characterPager: makePager([]),
  scenePager: makePager([]),
  refmods: [],
  busy: {},
  assetProgress: {},
  updateAsset: vi.fn(),
  deleteAsset: vi.fn(),
  uploadAssetImage: vi.fn(),
  generateAssetImage: vi.fn(),
  setAssetPreview: vi.fn(),
  setAssetLibraryTarget: vi.fn(),
  onBack: vi.fn(),
  ...overrides,
});

afterEach(cleanup);

describe("DramaAssetsPage", () => {
  it("默认显示角色库，点击场景页签后只显示场景库空态", () => {
    render(<DramaAssetsPage {...baseProps()} />);
    expect(screen.getByRole("button", { name: /^角色/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("角色库")).toBeTruthy();
    expect(screen.getByText("还没有角色")).toBeTruthy();
    expect(screen.queryByText("场景库")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /^场景/ }));
    expect(screen.getByRole("button", { name: /^场景/ }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByText("场景库")).toBeTruthy();
    expect(screen.getByText("还没有场景")).toBeTruthy();
    expect(screen.queryByText("角色库")).toBeNull();
  });

  it("角色列表有数据时始终显示分页条", () => {
    const character = makeAsset("c1", "林小凡");
    render(
      <DramaAssetsPage
        {...baseProps({
          project: { id: "p1", characters: [character], scenes: [] },
          characterPager: makePager([character]),
        })}
      />
    );
    expect(screen.getByRole("navigation", { name: "分页" })).toBeTruthy();
    expect(screen.getByText(/共 1 个角色/)).toBeTruthy();
  });

  it("点击添加角色会追加一个新角色", () => {
    const setCurrentProject = vi.fn();
    const characterPager = makePager([]);
    render(<DramaAssetsPage {...baseProps({ setCurrentProject, characterPager })} />);
    fireEvent.click(screen.getByRole("button", { name: /添加角色/ }));
    expect(setCurrentProject).toHaveBeenCalledTimes(1);
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.characters).toHaveLength(1);
    expect(characterPager.setPage).toHaveBeenCalledWith(1);
  });

  it("点击添加场景会追加一个新场景", () => {
    const setCurrentProject = vi.fn();
    render(<DramaAssetsPage {...baseProps({ setCurrentProject })} />);
    fireEvent.click(screen.getByRole("button", { name: /^场景/ }));
    fireEvent.click(screen.getByRole("button", { name: /添加场景/ }));
    const next = setCurrentProject.mock.calls[0][0];
    expect(next.scenes).toHaveLength(1);
  });

  it("已有角色时渲染卡片并把改名转发给 updateAsset", () => {
    const updateAsset = vi.fn();
    const character = makeAsset("c1", "林小凡");
    render(
      <DramaAssetsPage
        {...baseProps({
          project: { id: "p1", characters: [character], scenes: [] },
          characterPager: makePager([character]),
          updateAsset,
        })}
      />
    );
    const nameInput = screen.getByDisplayValue("林小凡");
    fireEvent.change(nameInput, { target: { value: "林小凡改" } });
    expect(updateAsset).toHaveBeenCalledWith("character", "c1", { name: "林小凡改" });
  });

  it("点击返回本集触发 onBack", () => {
    const onBack = vi.fn();
    render(<DramaAssetsPage {...baseProps({ onBack })} />);
    fireEvent.click(screen.getByRole("button", { name: "返回本集" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
