import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

  it("角色卡默认只露外观一个输入框，展开更多设定后再编辑造型字段与人物设定、禁改项", () => {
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
    expect(screen.getByDisplayValue("苏晚")).toBeTruthy();
    // T4.2：默认折叠——外观/三视图都不在首屏，生成按钮可见。
    expect(screen.queryByDisplayValue("浅灰风衣")).toBeNull();
    expect(screen.queryByDisplayValue("左耳银耳钉")).toBeNull();
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(0);
    expect(screen.getByRole("button", { name: "生成定妆设定图" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(3);
    expect(container.querySelectorAll(".drama-asset-view.ready")).toHaveLength(2);
    expect(screen.getByRole("button", { name: "生成定妆设定图" })).toBeTruthy();

    const more = screen.getByRole("button", { name: /更多设定（2）/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByDisplayValue("浅灰风衣")).toBeTruthy();
    expect(screen.getByDisplayValue("左耳银耳钉")).toBeTruthy();
    // 可变项与造型风格不再作为输入项出现（内置默认）。
    expect(screen.queryByDisplayValue("表情")).toBeNull();
  });

  it("服装参考图收在更多设定里：可更换、可从作品库选择、可移除", () => {
    const onChange = vi.fn();
    const onSelectWardrobeLibrary = vi.fn();
    render(
      <AssetCard
        kind="character"
        asset={{
          ...asset("char-a", "苏晚"),
          wardrobe_ref_path: "uploads/gown.png",
          wardrobe_ref_url: "/api/uploads/gown.png",
        }}
        refmods={[]}
        busy={false}
        onChange={onChange}
        onDelete={() => {}}
        onUpload={() => {}}
        onSelectWardrobeLibrary={onSelectWardrobeLibrary}
        onGenerate={() => {}}
      />
    );
    // 卡片与更多设定都默认折叠。
    expect(screen.queryByText("更换服装图")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    expect(screen.queryByText("更换服装图")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /更多设定/ }));
    expect(screen.getByAltText("服装参考图").getAttribute("src")).toBe("/api/uploads/gown.png");
    expect(screen.getByText("更换服装图")).toBeTruthy();

    fireEvent.click(screen.getByTitle("从作品库选择服装参考图"));
    expect(onSelectWardrobeLibrary).toHaveBeenCalledWith("");

    fireEvent.click(screen.getByTitle("移除服装参考图"));
    expect(onChange).toHaveBeenCalledWith({ wardrobe_ref_path: "", wardrobe_ref_url: "" });
  });

  it("形象参考图收在外观下方：可上传、从作品库选择与移除", () => {
    const onChange = vi.fn();
    const onUploadIdentity = vi.fn();
    const onSelectIdentityLibrary = vi.fn();
    render(
      <AssetCard
        kind="character"
        asset={{
          ...asset("char-a", "苏晚"),
          identity_ref_path: "uploads/person.png",
          identity_ref_url: "/api/uploads/person.png",
        }}
        refmods={[]}
        busy={false}
        onChange={onChange}
        onDelete={() => {}}
        onUpload={() => {}}
        onUploadIdentity={onUploadIdentity}
        onSelectIdentityLibrary={onSelectIdentityLibrary}
        onGenerate={() => {}}
      />
    );
    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    expect(screen.getByAltText("形象参考图").getAttribute("src")).toBe("/api/uploads/person.png");
    expect(screen.getByText("更换形象图")).toBeTruthy();
    fireEvent.click(screen.getByTitle("从作品库选择形象参考图"));
    expect(onSelectIdentityLibrary).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTitle("移除形象参考图"));
    expect(onChange).toHaveBeenCalledWith({ identity_ref_path: "", identity_ref_url: "" });
  });

  it("角色卡不再内置画质下拉，画质统一在项目设定里设置", () => {
    render(
      <AssetCard
        kind="character"
        asset={asset("char-a", "苏晚")}
        refmods={[]}
        busy={false}
        onChange={() => {}}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={() => {}}
      />
    );
    expect(screen.queryByRole("combobox", { name: "设定图画质" })).toBeNull();
  });

  it("角色卡支持新增造型，切到额外造型后编辑写入该造型并带上 lookId 回调", () => {
    const onChange = vi.fn();
    const onGenerate = vi.fn();
    const withLooks = {
      ...asset("char-a", "苏晚"),
      wardrobe: "浅灰风衣",
      hairstyle: "黑色长直发",
      looks: [{
        id: "look-gown",
        name: "礼服",
        hairstyle: "黑色大波浪",
        wardrobe: "香槟色露肩礼服",
        ref_path: "",
        ref_url: "",
        status: "draft",
        generation_job_id: "",
        source_job_id: "",
      }],
    };
    render(
      <AssetCard
        kind="character"
        asset={withLooks}
        refmods={[]}
        busy={false}
        onChange={onChange}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={onGenerate}
      />
    );
    expect(screen.getByRole("button", { name: "默认造型" })).toBeTruthy();
    // 造型级字段（发型/服装）收进了「更多设定」，展开后再验证切换造型时的读写。
    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    fireEvent.click(screen.getByRole("button", { name: /更多设定/ }));
    fireEvent.click(screen.getByRole("button", { name: "礼服" }));
    expect(screen.getByDisplayValue("香槟色露肩礼服")).toBeTruthy();
    expect(screen.getByDisplayValue("黑色大波浪")).toBeTruthy();
    expect(screen.queryByDisplayValue("浅灰风衣")).toBeNull();

    fireEvent.change(screen.getByDisplayValue("香槟色露肩礼服"), { target: { value: "香槟色鱼尾礼服" } });
    const lookPatch = onChange.mock.calls.at(-1)[0];
    expect(lookPatch.looks).toHaveLength(1);
    expect(lookPatch.looks[0].wardrobe).toBe("香槟色鱼尾礼服");
    expect(lookPatch.looks[0].id).toBe("look-gown");

    fireEvent.click(screen.getByRole("button", { name: "生成此造型设定图" }));
    expect(onGenerate).toHaveBeenCalledWith("look-gown");

    fireEvent.click(screen.getByRole("button", { name: "删除造型 礼服" }));
    expect(onChange.mock.calls.at(-1)[0].looks).toEqual([]);
  });

  it("单张定妆设定图角色只显示一个状态徽标，不再有三视图占位格与重复说明", () => {
    const { container } = render(
      <AssetCard
        kind="character"
        asset={{
          ...asset("char-b", "陆沉"),
          status: "ready",
          ref_path: "C:/output/sheet.png",
          ref_url: "/api/output/sheet.png",
          ref_views: {},
        }}
        refmods={[]}
        busy={false}
        onChange={() => {}}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={() => {}}
      />
    );
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(0);
    expect(container.querySelectorAll(".drama-asset-sheet-note")).toHaveLength(0);
    expect(screen.getByText("已就绪")).toBeTruthy();
    expect(screen.queryByText("缺参考")).toBeNull();
    // T4.2：更多设定随卡片折叠，展开后默认收起。
    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    expect(screen.getByRole("button", { name: /更多设定（0）/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("换图菜单把上传图片与作品库收进次要入口", () => {
    const onSelectLibrary = vi.fn();
    const { container } = render(
      <AssetCard
        kind="character"
        asset={asset("char-a", "苏晚")}
        refmods={[]}
        busy={false}
        onChange={() => {}}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={() => {}}
        onSelectLibrary={onSelectLibrary}
      />
    );
    expect(screen.getByText("换图")).toBeTruthy();
    const swap = container.querySelector(".drama-asset-swap");
    swap.setAttribute("open", "");
    // 形象参考图行也有「从作品库选择」，换图菜单里的按钮用 title 精确定位。
    fireEvent.click(screen.getByTitle("从作品库选择角色参考图"));
    expect(onSelectLibrary).toHaveBeenCalledTimes(1);
    expect(swap.hasAttribute("open")).toBe(false);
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
    expect(screen.getByText("重新定妆")).toBeTruthy();
    expect(screen.getByText("换装")).toBeTruthy();
    // T3.1：头部徽章收敛为「状态 + 聚合待处理」，待试拍/风险明细进 title；定妆/换装 chips 在展开态 meta。
    expect(container.querySelectorAll(".drama-shot-toggle .drama-status")).toHaveLength(2);
    const pending = screen.getByText("待处理 2");
    expect(pending.getAttribute("title")).toContain("待试拍");
    expect(pending.getAttribute("title")).toContain("多人同框、换装");
    // 交接信息默认收起，summary 显示一行摘要；没有成片时不出现 ⋯ 菜单。
    const blueprint = container.querySelector(".drama-shot-blueprint");
    expect(blueprint).toBeTruthy();
    expect(blueprint.open).toBe(false);
    expect(blueprint.querySelector("summary").textContent).toContain("进入：站在门外");
    expect(container.querySelector(".drama-shot-menu")).toBeNull();
  });

  it("T3.1 头部 ⋯ 菜单收纳下载本镜与移除本镜成片", () => {
    const onClearOutput = vi.fn();
    const shot = {
      id: "shot-3",
      prompt: "推门",
      seconds: 5,
      chain: false,
      output_url: "/api/clip.mp4",
      character_ids: [],
      scene_id: "",
      status: "rendered",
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
        onClearOutput={onClearOutput}
      />
    );
    const menu = container.querySelector(".drama-shot-menu");
    expect(menu).toBeTruthy();
    expect(menu.querySelector("a").getAttribute("href")).toBe("/api/clip.mp4");
    menu.setAttribute("open", "");
    fireEvent.click(screen.getByText("移除本镜成片"));
    expect(onClearOutput).toHaveBeenCalledTimes(1);
    expect(menu.hasAttribute("open")).toBe(false);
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
    expect(screen.getByLabelText("镜头 2 需修改原因")).toBeTruthy();
    expect(screen.getByDisplayValue("右手多指")).toBeTruthy();
    expect(screen.getByText("重新生成 2 次")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("镜头 2 需修改原因"));
    fireEvent.click(screen.getByRole("option", { name: "人物身份漂移" }));
    expect(onChange).toHaveBeenCalledWith({ qc_code: "identity_drift" });
  });
  it("T3.6 秒数输入容错：清空/越界不写回，合法值即时写回，失焦回显生效值", () => {
    const onChange = vi.fn();
    const shot = { id: "shot-9", prompt: "p", seconds: 5, chain: false, character_ids: [], scene_id: "", status: "draft" };
    const { container } = render(
      <ShotCard index={0} total={1} shot={shot} characters={[]} scenes={[]} onChange={onChange} onDelete={() => {}} />
    );
    fireEvent.click(container.querySelector(".drama-shot-toggle"));
    const input = screen.getByLabelText(/时长/);
    fireEvent.change(input, { target: { value: "" } });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "7" } });
    expect(onChange).toHaveBeenLastCalledWith({ seconds: 7 });
    fireEvent.change(input, { target: { value: "0" } });
    expect(onChange).toHaveBeenCalledTimes(1);
    fireEvent.blur(input);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(input.value).toBe("5");
  });
  it("T3.8 memo 不阻塞更新：shot 变化后 rerender 刷新状态徽章与审片按钮", () => {
    const shot = { id: "shot-memo", prompt: "p", seconds: 5, chain: false, character_ids: [], scene_id: "", status: "draft" };
    const props = {
      index: 0, total: 1, characters: [], scenes: [],
      onChange: () => {}, onDelete: () => {},
    };
    const view = render(<ShotCard {...props} shot={shot} />);
    expect(screen.getByText("草稿")).toBeTruthy();
    expect(view.container.querySelector(".drama-shot-quick-review")).toBeNull();

    rerenderHelper(view, props, { ...shot, status: "rendered", output_url: "/o.mp4" });
    expect(screen.getByText("已成片")).toBeTruthy();
    expect(view.container.querySelector(".drama-shot-quick-review")).toBeTruthy();

    function rerenderHelper(current, base, nextShot) {
      current.rerender(<ShotCard {...base} shot={nextShot} />);
    }
  });

});

  it("T4.2 资产卡默认折叠：低频字段与 RefMod 不可见，展开后恢复", () => {
    const { container } = render(
      <AssetCard
        kind="character"
        asset={{
          ...asset("char-c", "陆沉"),
          refmod: "gray",
          description: "沉默寡言的刑警",
          ref_views: { front: { path: "a.png", url: "/api/a.png", job_id: "j1" } },
        }}
        refmods={[]}
        busy={false}
        onChange={() => {}}
        onDelete={() => {}}
        onUpload={() => {}}
        onGenerate={() => {}}
      />
    );
    // 折叠：主图/名称/状态/生成按钮可见；外观、RefMod、三视图、更多设定隐藏。
    expect(screen.getByDisplayValue("陆沉")).toBeTruthy();
    expect(screen.getByText("已就绪")).toBeTruthy();
    expect(screen.getByRole("button", { name: "生成定妆设定图" })).toBeTruthy();
    expect(screen.queryByLabelText("外观")).toBeNull();
    expect(container.querySelector(".drama-refmod-select")).toBeNull();
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(0);
    expect(screen.queryByRole("button", { name: /更多设定/ })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /展开设定/ }));
    expect(container.querySelector(".drama-refmod-select")).toBeTruthy();
    expect(container.querySelectorAll(".drama-asset-view")).toHaveLength(3);
    expect(container.querySelectorAll(".drama-asset-view.ready")).toHaveLength(1);
    expect(screen.getByRole("button", { name: /更多设定/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /收起设定/ }).getAttribute("aria-expanded")).toBe("true");
  });