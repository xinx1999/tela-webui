import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  defaultDramaTab,
  formatDramaRoute,
  isValidDramaTab,
  parseDramaRoute,
} from "../src/shared/dramaRoute.js";
import {
  dramaSettingChips,
  dramaStartSteps,
  dramaTabSummaries,
  nextDramaStep,
  episodeCoverSource,
  episodeProgressStage,
} from "../src/drama/dramaFlow.js";
import { DramaStartChecklist } from "../src/drama/dramaCommon.jsx";
import { dramaShotFingerprint } from "../src/drama/dramaRenderPlan.js";

afterEach(cleanup);

// 已成片且指纹匹配的镜头（planDramaRender 判定可复用）。
const doneShot = (id, extra = {}) => {
  const base = shot(id, { chain: false, status: "rendered", output_url: "/o.mp4", output_path: "C:/o.mp4", ...extra });
  const project = { characters: [], scenes: [], shots: [base] };
  return { ...base, output_fingerprint: dramaShotFingerprint(project, base, "", false) };
};

// 纯函数测试用的极简 t：只做占位符插值。
const tt = (key, params) => Object.entries(params || {}).reduce(
  (text, [key2, value]) => text.replaceAll(`{${key2}}`, String(value)), key,
);

const shot = (id, extra = {}) => ({
  id, prompt: `prompt ${id}`, seconds: 5, chain: true, character_ids: [], scene_id: "", status: "draft", ...extra,
});

describe("dramaRoute（T1.2）", () => {
  it("解析 #/drama 的 query 形式内部路由", () => {
    expect(parseDramaRoute("#/drama")).toEqual({ series: "", project: "", tab: "" });
    expect(parseDramaRoute("#/drama?series=雨夜追凶")).toEqual({ series: "雨夜追凶", project: "", tab: "" });
    expect(parseDramaRoute("#/drama?project=p1&tab=shots")).toEqual({ series: "", project: "p1", tab: "shots" });
    expect(parseDramaRoute("#/library")).toBeNull();
    expect(parseDramaRoute("")).toBeNull();
  });

  it("生成 hash：未知 tab 丢弃，特殊字符编码", () => {
    expect(formatDramaRoute({})).toBe("#/drama");
    expect(formatDramaRoute({ series: "雨夜追凶" })).toBe("#/drama?series=%E9%9B%A8%E5%A4%9C%E8%BF%BD%E5%87%B6");
    expect(formatDramaRoute({ project: "p1", tab: "shots" })).toBe("#/drama?project=p1&tab=shots");
    expect(formatDramaRoute({ project: "p1", tab: "bogus" })).toBe("#/drama?project=p1");
    expect(parseDramaRoute(formatDramaRoute({ series: "雨夜追凶" }))).toEqual({ series: "雨夜追凶", project: "", tab: "" });
  });

  it("默认页签与合法 tab 判定", () => {
    expect(defaultDramaTab({ shots: [shot("s1")] })).toBe("shots");
    expect(defaultDramaTab({ shots: [] })).toBe("script");
    expect(defaultDramaTab({})).toBe("script");
    expect(isValidDramaTab("timeline")).toBe(true);
    expect(isValidDramaTab("assets")).toBe(true);
    expect(isValidDramaTab("bogus")).toBe(false);
  });
});

describe("nextDramaStep（T1.1 下一步阶梯）", () => {
  it("空项目：没有剧本先写剧本，有剧本则拆分为分镜", () => {
    expect(nextDramaStep({})).toEqual({ id: "write-script", label: "去写剧本或 AI 拆解", tab: "script" });
    expect(nextDramaStep({ script: "已有剧本" })).toEqual({ id: "split", label: "拆分为分镜", tab: "script" });
  });

  it("高风险镜头未试拍关键帧时先补关键帧", () => {
    const project = { characters: [], scenes: [], shots: [shot("s1", { chain: false, risk_flags: ["多人同框"] })] };
    expect(nextDramaStep(project)).toEqual({ id: "keyframes", label: "补拍缺失关键帧", tab: "shots" });
  });

  it("有需修改成片时先重跑这些镜头", () => {
    const project = { characters: [], scenes: [], shots: [shot("s1", { chain: false, output_url: "/o.mp4", review: "needs_fix" })] };
    expect(nextDramaStep(project)).toEqual({ id: "rerun-needs-fix", label: "重新生成需修改镜头", tab: "shots" });
  });

  it("有未成片镜头时生成整集", () => {
    const project = { characters: [], scenes: [], shots: [shot("s1", { chain: false })] };
    expect(nextDramaStep(project)).toEqual({ id: "render", label: "生成短剧成片", tab: "shots" });
  });

  it("全部成片但有未审镜头时开始审片", () => {
    const project = { characters: [], scenes: [], shots: [doneShot("s1")] };
    expect(nextDramaStep(project)).toEqual({ id: "review", label: "开始审片", tab: "shots" });
  });

  it("全部通过后指向查看成片", () => {
    const project = {
      render_output_url: "/final.mp4",
      characters: [],
      scenes: [],
      shots: [doneShot("s1", { review: "approved" })],
    };
    expect(nextDramaStep(project)).toEqual({ id: "view-film", label: "查看成片", tab: "shots" });
  });

  it("其余情况兜底为继续处理", () => {
    const project = { characters: [], scenes: [], shots: [shot("s1", { chain: false, skipped: true, status: "skipped" })] };
    expect(nextDramaStep(project)).toEqual({ id: "continue", label: "继续处理", tab: "shots" });
  });
});

describe("dramaTabSummaries（T1.1 副标题）", () => {
  it("空项目全部显示空态", () => {
    const summaries = dramaTabSummaries({}, {}, {}, tt);
    expect(summaries.map((item) => item.summary)).toEqual(["空", "未填写", "空", "空", "空"]);
    expect(summaries.map((item) => item.id)).toEqual(["assets", "script", "shots", "timeline", "extensions"]);
  });

  it("有数据时显示就绪度、字数、成片进度与总时长", () => {
    const project = {
      script: "剧本正文",
      characters: [{ id: "c1" }],
      scenes: [],
      shots: [shot("s1", { output_url: "/o1.mp4", chain: false }), shot("s2", { chain: true })],
      extensions: [{ id: "e1" }],
    };
    const summaries = dramaTabSummaries(project, { charactersReady: 1, scenesReady: 0 }, { done: 1 }, tt);
    expect(summaries[0].summary).toBe("1/1 就绪");
    expect(summaries[0].tone).toBe("ok");
    expect(summaries[1].summary).toBe("4 字");
    expect(summaries[2].summary).toBe("2 镜 · 成片 1/2");
    expect(summaries[2].tone).toBe("warn");
    expect(summaries[3].summary).toBe("约 10.0 秒");
    expect(summaries[4].summary).toBe("1 段");
  });
});

describe("dramaStartSteps + DramaStartChecklist（T1.3）", () => {
  it("空白项目三步都未完成；角色就绪且写了剧本后前两步完成", () => {
    expect(dramaStartSteps({}).map((step) => step.done)).toEqual([false, false, false]);
    const project = {
      characters: [{ id: "c1", ref_url: "/a.png" }],
      script: "剧本",
      shots: [],
    };
    expect(dramaStartSteps(project).map((step) => step.done)).toEqual([true, true, false]);
  });

  it("清单未完成时显示步骤与跳转按钮，全部完成后不渲染", () => {
    const onGoAssets = vi.fn();
    const onGoShots = vi.fn();
    const steps = dramaStartSteps({});
    const view = render(
      <DramaStartChecklist steps={steps} onGoAssets={onGoAssets} onGoShots={onGoShots} />
    );
    expect(screen.getByText("三步开始你的短剧")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "去添加角色" }));
    expect(onGoAssets).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "去分镜台" }));
    expect(onGoShots).toHaveBeenCalledTimes(1);
    expect(view.container.querySelectorAll(".drama-start-checklist li.done")).toHaveLength(0);

    cleanup();
    const done = render(
      <DramaStartChecklist steps={steps.map((step) => ({ ...step, done: true }))} onGoAssets={onGoAssets} onGoShots={onGoShots} />
    );
    expect(done.container.querySelector(".drama-start-checklist")).toBeNull();
  });
});

describe("dramaSettingChips（T1.4 摘要）", () => {
  it("按项目开关生成特性摘要", () => {
    const project = { preview_refine: true, qc_gate: true, require_keyframe_all: true };
    expect(dramaSettingChips(project, { enabled: true, scale: 4 }, tt))
      .toEqual(["超分 x4", "先预览再精修", "QC 严格"]);
    expect(dramaSettingChips({ qc_gate: false }, { enabled: false }, tt))
      .toEqual([]);
  });

  it("QC 默认档显示「QC 开」；超分未传 scale 时缺省 x2", () => {
    expect(dramaSettingChips({ qc_gate: true }, null, tt)).toEqual(["QC 开"]);
    expect(dramaSettingChips({ qc_gate: false }, { enabled: true }, tt)).toEqual(["超分 x2"]);
  });
});


describe("T4.1 分集卡封面与细阶段", () => {
  const shotsFor = (extra = []) => ({
    characters: [{ id: "c1", name: "林夏" }],
    scenes: [{ id: "sc1", name: "咖啡馆" }],
    shots: [
      { id: "s1", seconds: 5, chain: false, character_ids: [], scene_id: "", status: "draft", review: "", ...extra[0] },
      ...extra.slice(1).map((item, index) => ({
        id: `s${index + 2}`, seconds: 5, chain: true, character_ids: [], scene_id: "", status: "draft", review: "", ...item,
      })),
    ],
  });

  it("episodeCoverSource：成片 > 首镜成片 > 关键帧 > 占位，不回退角色参考图", () => {
    expect(episodeCoverSource({ render_output_url: "/f.mp4", shots: [] })).toEqual({ kind: "film", url: "/f.mp4" });
    const withShot = { shots: [{ id: "s1", output_url: "/o.mp4" }] };
    expect(episodeCoverSource(withShot)).toEqual({ kind: "shot", shot: withShot.shots[0] });
    const withKf = { shots: [{ id: "s1", keyframe_url: "/k.png" }] };
    expect(episodeCoverSource(withKf)).toEqual({ kind: "keyframe", url: "/k.png" });
    // 角色有参考图也不作为封面
    expect(episodeCoverSource({ characters: [{ id: "c1", ref_url: "/c.png" }], shots: [] })).toEqual({ kind: "placeholder" });
  });

  it("episodeProgressStage：六段阶梯", () => {
    expect(episodeProgressStage({ characters: [], scenes: [], shots: [] }).label).toBe("待资产");
    expect(episodeProgressStage({ characters: [{ id: "c1" }], scenes: [], shots: [] }).label).toBe("待拆镜");
    // 有分镜且 QC 关卡待试拍（高风险镜头未完成关键帧核验）
    expect(episodeProgressStage(shotsFor([{ prompt: "p", risk_flags: ["多人同框"] }])).label).toBe("待试拍");
    // 全部关键帧就绪并通过 → 待生成
    const ready = shotsFor([{ prompt: "p", keyframe_url: "/k.png", keyframe_path: "/k.png", review: "approved" }, { prompt: "q" }]);
    expect(episodeProgressStage(ready).label).toBe("待生成");
    // 全部成片但有未审 → 审片中
    const reviewing = shotsFor([
      { prompt: "p", output_url: "/o1.mp4", status: "rendered" },
      { prompt: "q", output_url: "/o2.mp4", status: "rendered", review: "approved" },
    ]);
    expect(episodeProgressStage(reviewing).label).toBe("审片中");
    // 全部成片且全部通过 → 已通过
    const passed = shotsFor([
      { prompt: "p", output_url: "/o1.mp4", status: "rendered", review: "approved" },
      { prompt: "q", output_url: "/o2.mp4", status: "rendered", review: "approved" },
    ]);
    expect(episodeProgressStage(passed).label).toBe("已通过");
  });
});
