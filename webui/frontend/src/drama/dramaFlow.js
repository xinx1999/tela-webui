// T1.1 / T1.3 / T1.4：短剧阶段条、下一步阶梯、上手清单与设定摘要的纯计算。
// 全部是纯函数，方便单测；组件层只负责渲染与导航。

import { dramaChainedUpscale, dramaQcGate, dramaShotSeconds } from "./dramaShotUtils.js";
import { planDramaRender } from "./dramaRenderPlan.js";

const TAB_IDS = ["assets", "script", "shots", "timeline", "extensions"];

function joinSeconds(shots) {
  const total = (Array.isArray(shots) ? shots : [])
    .reduce((sum, shot) => sum + dramaShotSeconds(shot), 0);
  return total.toFixed(1);
}

/**
 * 五个页签的状态副标题：资产就绪度、剧本字数、分镜成片进度、时间线总时长、续写段数。
 * 返回与 TAB_IDS 对齐的数组，元素为 { summary, tone }；tone: "ok" | "warn" | "muted"。
 */
/**
 * T4.1：分集卡封面来源——成片 > 首个有成片的镜头 > 首个关键帧 > 占位。
 * 刻意不回退角色参考图：同系列各集共用角色库，回退会出现「30 集同脸」。
 */
export function episodeCoverSource(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  if (project?.render_output_url) return { kind: "film", url: project.render_output_url };
  const rendered = shots.find((shot) => Boolean(shot.output_url));
  if (rendered) return { kind: "shot", shot: rendered };
  const keyframed = shots.find((shot) => Boolean(shot.keyframe_url));
  if (keyframed) return { kind: "keyframe", url: keyframed.keyframe_url };
  return { kind: "placeholder" };
}

const EPISODE_DONE_STATUSES = ["completed", "rendered"];

/** 分集卡制作细阶段（展示用）；筛选仍用粗粒度 episodeStage，两者语义并存。 */
export function episodeProgressStage(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const characters = Array.isArray(project?.characters) ? project.characters : [];
  const scenes = Array.isArray(project?.scenes) ? project.scenes : [];
  if (!characters.length && !scenes.length) return { id: "assets", label: "待资产" };
  if (!shots.length) return { id: "split", label: "待拆镜" };
  const gate = dramaQcGate(project);
  if (gate.keyframePending.length) return { id: "keyframe", label: "待试拍" };
  const done = shots.filter(
    (shot) => Boolean(shot.output_url) || EPISODE_DONE_STATUSES.includes(shot.status || ""),
  ).length;
  if (done < shots.length) return { id: "render", label: "待生成" };
  if (shots.some((shot) => shot.review !== "approved")) return { id: "review", label: "审片中" };
  return { id: "passed", label: "已通过" };
}

export function dramaTabSummaries(project, readiness = {}, shotStats = {}, t = (value) => value) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const characters = Array.isArray(project?.characters) ? project.characters : [];
  const scenes = Array.isArray(project?.scenes) ? project.scenes : [];
  const extensions = Array.isArray(project?.extensions) ? project.extensions : [];
  const scriptLength = String(project?.script || "").length;

  const assetTotal = characters.length + scenes.length;
  const assetReady = Number(readiness?.charactersReady || 0) + Number(readiness?.scenesReady || 0);
  const empty = t("空");
  const assetsSummary = assetTotal
    ? t("{ready}/{total} 就绪", { ready: assetReady, total: assetTotal })
    : empty;
  const assetsTone = assetTotal && assetReady >= assetTotal ? "ok" : assetTotal ? "warn" : "muted";

  const shotsDone = Number(shotStats?.done ?? shots.filter((shot) => Boolean(shot.output_url)).length);
  const shotsSummary = shots.length
    ? t("{n} 镜 · 成片 {done}/{n}", { n: shots.length, done: shotsDone })
    : empty;
  const shotsTone = shots.length && shotsDone >= shots.length ? "ok" : shots.length ? "warn" : "muted";

  const timelineSummary = shots.length ? t("约 {seconds} 秒", { seconds: joinSeconds(shots) }) : empty;

  const byId = {
    assets: { summary: assetsSummary, tone: assetsTone },
    script: {
      summary: scriptLength ? t("{n} 字", { n: scriptLength }) : t("未填写"),
      tone: scriptLength ? "ok" : "muted",
    },
    shots: { summary: shotsSummary, tone: shotsTone },
    timeline: { summary: timelineSummary, tone: shots.length ? "ok" : "muted" },
    extensions: {
      summary: extensions.length ? t("{n} 段", { n: extensions.length }) : empty,
      tone: extensions.length ? "ok" : "muted",
    },
  };
  return TAB_IDS.map((id) => ({ id, ...(byId[id] || { summary: "", tone: "muted" }) }));
}

/**
 * 「下一步」阶梯：任意项目状态都给出唯一建议动作。
 * 只返回 { id, label, tab }；导航与聚焦由组件层处理，绝不自动提交任务。
 */
export function nextDramaStep(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  const script = String(project?.script || "").trim();
  if (!shots.length) {
    return script
      ? { id: "split", label: "拆分为分镜", tab: "script" }
      : { id: "write-script", label: "去写剧本或 AI 拆解", tab: "script" };
  }
  const qcGate = dramaQcGate(project);
  if (qcGate.keyframePending.length) {
    return { id: "keyframes", label: "补拍缺失关键帧", tab: "shots" };
  }
  const hasNeedsFixOutput = shots.some((shot) => shot.review === "needs_fix" && Boolean(shot.output_url));
  if (hasNeedsFixOutput) {
    return { id: "rerun-needs-fix", label: "重新生成需修改镜头", tab: "shots" };
  }
  const plan = planDramaRender(project);
  if (plan.pending.length) {
    return { id: "render", label: "生成短剧成片", tab: "shots" };
  }
  const hasOutput = shots.some((shot) => Boolean(shot.output_url));
  const hasUnreviewed = shots.some((shot) => shot.output_url && !shot.review);
  if (hasOutput && hasUnreviewed) {
    return { id: "review", label: "开始审片", tab: "shots" };
  }
  if (hasOutput) {
    return { id: "view-film", label: "查看成片", tab: "shots" };
  }
  return { id: "continue", label: "继续处理", tab: "shots" };
}

/**
 * T1.3 三步上手清单的完成状态：
 * ① 有角色且已就绪参考图；② 有剧本或有分镜；③ 有任意关键帧/成片。
 */
export function dramaStartSteps(project) {
  const shots = Array.isArray(project?.shots) ? project.shots : [];
  return [
    {
      id: "assets",
      done: (Array.isArray(project?.characters) ? project.characters : [])
        .some((item) => Boolean(item.ref_url)),
    },
    {
      id: "script",
      done: Boolean(String(project?.script || "").trim()) || shots.length > 0,
    },
    {
      id: "shots",
      done: shots.some((shot) => Boolean(shot.keyframe_url || shot.output_url)),
    },
  ];
}

/** 项目设定按钮上的已开启特性摘要（文字 chips，避免再开一排控件）。 */
export function dramaSettingChips(project, chainedUpscale = null, t = (value) => value) {
  const upscale = chainedUpscale || dramaChainedUpscale(project);
  const chips = [];
  if (upscale?.enabled) {
    chips.push(t("超分 x{scale}", { scale: upscale.scale || 2 }));
  }
  if (project?.preview_refine) chips.push(t("先预览再精修"));
  if (project?.qc_gate !== false) {
    chips.push(project?.require_keyframe_all ? t("QC 严格") : t("QC 开"));
  }
  return chips;
}
