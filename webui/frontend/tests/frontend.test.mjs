import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  api,
  alignedResolution,
  alignFramesUp,
  countPromptBeats,
  nearestAlignedFrames,
  normalizeMegapixels,
  parseAspect,
  recommendedLongVideoBeats,
  shortName,
  uploadPreviewUrl,
  DEFAULT_VIDEO_DECODE_QUANT,
  withDefaultVideoDecodeQuant,
} from "../src/shared/api.js";
import { comparePairForJob } from "../src/ui/comparePair.js";
import { findH3Ref2vaSwapModel, isUniversalInt8VideoModel, resolveQuickPreset } from "../src/shared/modelPresets.js";
import { checkSkillVersion, readSkillVersion } from "../src/shared/skillVersion.js";
import { extractMentionTokens, protectCanvasMentions } from "../src/shared/promptAssistantClient.js";
import { resolveCanvasVideoPreset } from "../src/canvas/canvasPayload.js";
import {
  formatExtraLoras,
  parseControlnetSpec,
  parseExtraLoras,
  parseMaskSpec,
} from "../src/shared/paramParsers.js";
import {
  addEdge,
  applyGroupExit,
  buildGroup,
  canConnect,
  createCanvasNode,
  createCanvasProject,
  dissolveGroups,
  duplicateCanvasNode,
  edgeMidpoint,
  edgePath,
  fitViewport,
  genPanelPosition,
  groupBounds,
  groupMembersOf,
  isEffectiveEdge,
  isGroupNode,
  minimapLayout,
  minimapToWorld,
  nodeAnchor,
  nodesInRect,
  normalizeRect,
  removeNodes,
  screenToWorld,
  syncGroupGeometry,
  upstreamImageAssets,
  upstreamNodeIds,
  upstreamPrompt,
  viewportForCenter,
  viewportWorldRect,
  wouldCreateCycle,
  worldToMinimap,
  zoomViewportAt,
} from "../src/canvas/canvasModel.js";
import {
  promptFromTemplate,
  storyboardFrameCount,
  templatesForWorkflow,
} from "../src/storyboard/storyboard.js";
import { WORKFLOW_PROMPT_TEMPLATES } from "../src/storyboard/storyboardData.js";
import {
  getWorkflow,
  workflowForMode,
  workflowForParams,
  workflowLabel,
  WORKFLOWS,
} from "../src/shared/workflows.js";

test("workflowForParams mirrors backend _job_workflow_id", () => {
  assert.equal(workflowForParams({ kind: "upscale" }), "upscale");
  assert.equal(workflowForParams({ mode: "upscale" }), "upscale");
  assert.equal(workflowForParams({ mode: "ref2va", workflow: "character" }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: ["a", "b"] }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: "a b" }), "character");
  assert.equal(workflowForParams({ mode: "ref2va", refmods: "" }), "reference");
  assert.equal(workflowForParams({ mode: "t2va", storyboard: [{ prompt: "x" }] }), "storyboard");
  assert.equal(workflowForParams({ mode: "t2va", extend_clip: "clip.mp4" }), "extend");
  assert.equal(workflowForParams({ mode: "t2va", dub: "dub.mp4" }), "dub");
  assert.equal(workflowForParams({ mode: "t2va", canvas: "canvas.png" }), "edit");
  assert.equal(workflowForParams({ mode: "image" }), "image");
  assert.equal(workflowForParams({ mode: "fl2va" }), "frames");
  assert.equal(workflowForParams({}), "text");
});

test("workflow labels and mode mapping stay consistent", () => {
  assert.equal(workflowForMode("image"), "image");
  assert.equal(workflowForMode("fl2va"), "frames");
  assert.equal(workflowForMode("ref2va"), "reference");
  assert.equal(workflowForMode("t2va"), "text");
  assert.equal(getWorkflow("missing").id, WORKFLOWS[0].id);
  assert.equal(workflowLabel("text"), "文生视频");
  assert.equal(workflowLabel("upscale"), "超分");
});

test("comparePairForJob builds upscale and character swaps only", () => {
  const upscale = comparePairForJob({
    output_url: "/api/jobs/j1/output",
    params: {
      kind: "upscale",
      source_url: "/api/uploads/src.png",
      source_kind: "image",
      source_name: "src.png",
      upscaler_modifiers: "relayvsr:x2:detail",
    },
  });
  assert.equal(upscale.sourceUrl, "/api/uploads/src.png");
  assert.equal(upscale.resultUrl, "/api/jobs/j1/output");
  assert.equal(upscale.mediaKind, "image");
  assert.match(upscale.resultLabel, /x2/);

  const swap = comparePairForJob({
    output_url: "/api/jobs/j2/output",
    params: {
      workflow: "character",
      refs: [{ kind: "video", url: "/api/uploads/act.mp4" }],
    },
  });
  assert.equal(swap.mediaKind, "video");
  assert.equal(swap.sourceUrl, "/api/uploads/act.mp4");

  assert.equal(comparePairForJob({ output_url: "", params: {} }), null);
  assert.equal(comparePairForJob({ output_url: "/x", params: { kind: "upscale" } }), null);
  assert.equal(
    comparePairForJob({ output_url: "/x", params: { workflow: "character", refs: [] } }),
    null
  );
});

test("resolution and frame alignment helpers keep engine constraints", () => {
  const portrait = alignedResolution("9:16", 1);
  assert.equal(portrait.width % 32, 0);
  assert.equal(portrait.height % 32, 0);
  assert.ok(Math.abs(portrait.width / portrait.height - 9 / 16) < 0.03);
  assert.equal(alignFramesUp(1), 5);
  assert.equal(alignFramesUp(6), 22);
  assert.equal(nearestAlignedFrames(21), 22);
  assert.equal(parseAspect("bad"), 9 / 16);
  assert.equal(countPromptBeats("a || b || "), 2);
  assert.equal(recommendedLongVideoBeats(209), 1);
  assert.ok(recommendedLongVideoBeats(532) >= 2);
});

test("storyboard templates survive the data/prompt split", () => {
  assert.ok(WORKFLOW_PROMPT_TEMPLATES.length > 10);
  const templates = templatesForWorkflow("text");
  assert.ok(templates.length > 0);
  const templateId = templates[0].id;
  const english = promptFromTemplate(templateId, "", {
    language: "en",
    frames: 120,
    seconds: 5,
  });
  const chinese = promptFromTemplate(templateId, "", {
    language: "zh",
    frames: 120,
    seconds: 5,
  });
  assert.ok(english.length > 20);
  assert.ok(chinese.length > 10);
  assert.ok(storyboardFrameCount([{ seconds: 5 }]) >= 120);
});

test("canvas viewport zoom keeps the world point under the anchor fixed", () => {
  const viewport = { x: 100, y: 50, zoom: 1 };
  const rect = { left: 0, top: 0 };
  const before = screenToWorld(300, 200, rect, viewport);
  const next = zoomViewportAt(viewport, 300, 200, 2);
  const after = screenToWorld(300, 200, rect, next);
  assert.ok(Math.abs(next.zoom - 2) < 1e-6);
  assert.ok(Math.abs(before.x - after.x) < 1e-6);
  assert.ok(Math.abs(before.y - after.y) < 1e-6);
  // 缩放夹在 0.1–4 之间
  assert.equal(zoomViewportAt(viewport, 0, 0, 99).zoom, 4);
  assert.equal(zoomViewportAt(viewport, 0, 0, -5).zoom, 0.1);
});

test("canvas marquee, fit and node bounds behave on world coordinates", () => {
  const a = createCanvasNode("image", 0, 0);
  const b = createCanvasNode("text", 500, 200);
  const rect = normalizeRect({ x: 100, y: 100 }, { x: -10, y: -10 });
  assert.deepEqual(rect, { x1: -10, y1: -10, x2: 100, y2: 100 });
  assert.deepEqual(nodesInRect([a, b], rect), [a.id]);
  const fitted = fitViewport([a, b], 1000, 800, 50);
  assert.ok(fitted.zoom > 0.1 && fitted.zoom <= 1);
  // 两个节点应当落在视口内
  for (const node of [a, b]) {
    const left = node.x * fitted.zoom + fitted.x;
    const top = node.y * fitted.zoom + fitted.y;
    assert.ok(left >= 49 && left + node.width * fitted.zoom <= 951.5);
    assert.ok(top >= 0 && top + node.height * fitted.zoom <= 800.5);
  }
  assert.deepEqual(fitViewport([], 1000, 800), { x: 0, y: 0, zoom: 1 });
});

test("canvas edges reject duplicates, self loops and cycles and clean up with nodes", () => {
  const project = {
    ...createCanvasProject("t"),
    nodes: [
      createCanvasNode("text", 0, 0, { id: "a" }),
      createCanvasNode("image", 400, 0, { id: "b" }),
      createCanvasNode("video", 800, 0, { id: "c" }),
    ],
    edges: [],
  };
  let edges = addEdge(project.edges, "a", "b");
  assert.equal(edges.length, 1);
  assert.equal(addEdge(edges, "a", "b"), null);
  assert.equal(addEdge(edges, "a", "a"), null);
  edges = addEdge(edges, "b", "c");
  assert.equal(edges.length, 2);
  assert.equal(wouldCreateCycle(edges, "c", "a"), true);
  assert.equal(canConnect(edges, "c", "a"), false);
  assert.equal(addEdge(edges, "c", "a"), null);
  assert.equal(wouldCreateCycle(edges, "a", "c"), false);

  const remaining = removeNodes({ ...project, edges }, ["b"]);
  assert.deepEqual(remaining.nodes.map((node) => node.id), ["a", "c"]);
  assert.deepEqual(remaining.edges, []);
});

test("canvas upstream lookup collects text prompts and image assets", () => {
  const nodes = [
    createCanvasNode("text", 0, 100, { id: "t2", text: "第二段" }),
    createCanvasNode("text", 0, 0, { id: "t1", text: "第一段" }),
    createCanvasNode("image", 300, 0, {
      id: "img",
      asset: { kind: "upload", media: "image", path: "D:/data/uploads/ref.png", url: "/api/uploads/ref.png", name: "ref.png" },
    }),
    createCanvasNode("video", 600, 0, { id: "vid" }),
  ];
  const edges = [
    { id: "e1", from: "t1", to: "vid" },
    { id: "e2", from: "t2", to: "vid" },
    { id: "e3", from: "img", to: "vid" },
  ];
  assert.deepEqual(upstreamNodeIds(edges, "vid").sort(), ["img", "t1", "t2"]);
  assert.equal(upstreamPrompt(nodes, edges, "vid"), "第一段\n\n第二段");
  assert.deepEqual(upstreamImageAssets(nodes, edges, "vid").map((asset) => asset.name), ["ref.png"]);
  assert.equal(upstreamPrompt(nodes, edges, "t1"), "");
});

test("canvas anchors, edge paths and duplicate offsets stay deterministic", () => {
  const from = createCanvasNode("text", 10, 20, { id: "from", width: 200, height: 100 });
  const to = createCanvasNode("image", 500, 200, { id: "to", width: 300, height: 300 });
  assert.deepEqual(nodeAnchor(from, "output"), { x: 210, y: 70 });
  assert.deepEqual(nodeAnchor(to, "input"), { x: 500, y: 350 });
  assert.match(edgePath(from, to), /^M 210 70 C /);
  const copy = duplicateCanvasNode(from, 30);
  assert.notEqual(copy.id, from.id);
  assert.equal(copy.x, 40);
  assert.equal(copy.y, 50);
  assert.equal(copy.text, from.text);
});

test("canvas minimap layout keeps world→map→world round trip stable", () => {
  const nodes = [
    createCanvasNode("image", 100, 50, { width: 300, height: 200 }),
    createCanvasNode("video", 600, 300, { width: 320, height: 260 }),
  ];
  const layout = minimapLayout(nodes, null, 190, 130, 8);
  for (const [x, y] of [[100, 50], [700, 400], [-250, 900]]) {
    const mapped = worldToMinimap(x, y, layout);
    const back = minimapToWorld(mapped.x, mapped.y, layout);
    assert.ok(Math.abs(back.x - x) < 1e-6);
    assert.ok(Math.abs(back.y - y) < 1e-6);
  }
  const first = worldToMinimap(100, 50, layout);
  const last = worldToMinimap(920, 560, layout);
  assert.ok(first.x >= 8 - 1e-6 && first.y >= 8 - 1e-6);
  assert.ok(last.x <= 190 - 8 + 1e-6 && last.y <= 130 - 8 + 1e-6);
  // 不受视口矩形影响：传入视口只影响布局边界时仍可逆
  const layoutWithRect = minimapLayout(nodes, { x: -500, y: -300, width: 2400, height: 1400 }, 190, 130, 8);
  const point = worldToMinimap(250, 180, layoutWithRect);
  const round = minimapToWorld(point.x, point.y, layoutWithRect);
  assert.ok(Math.abs(round.x - 250) < 1e-6 && Math.abs(round.y - 180) < 1e-6);
  assert.equal(minimapLayout([createCanvasNode("group", 0, 0, { group_members: ["x"] })], null, 190, 130).scale, 1);
});

test("canvas viewport center and world rect are consistent", () => {
  const rect = viewportWorldRect({ x: -200, y: -100, zoom: 2 }, 1000, 800);
  assert.deepEqual(rect, { x: 100, y: 50, width: 500, height: 400 });
  const centered = viewportForCenter({ x: 300, y: 200 }, 1000, 800, 2);
  assert.equal(centered.x, -100);
  assert.equal(centered.y, 0);
  const check = viewportWorldRect(centered, 1000, 800);
  assert.equal(check.x, 50);
  assert.equal(check.y, 0);
  assert.equal(check.x + check.width / 2, 300);
  assert.equal(check.y + check.height / 2, 200);
});

test("canvas groups wrap members, regroup moves membership and dissolve keeps cards", () => {
  const a = createCanvasNode("text", 0, 0, { id: "a", width: 200, height: 100 });
  const b = createCanvasNode("image", 300, 40, { id: "b", width: 200, height: 200 });
  const c = createCanvasNode("video", 700, 0, { id: "c", width: 200, height: 100 });

  const bounds = groupBounds([a, b], 20);
  assert.equal(bounds.x, -20);
  assert.ok(bounds.y <= -38);
  assert.ok(bounds.width >= 540);
  assert.ok(bounds.height >= 280);
  assert.equal(groupBounds([]), null);
  assert.equal(groupBounds([createCanvasNode("group", 0, 0, { group_members: ["a"] })]), null);

  const first = buildGroup([a, b, c], ["a", "b"], "分组 1");
  assert.ok(first);
  assert.equal(isGroupNode(first.group), true);
  assert.deepEqual(first.group.group_members, ["a", "b"]);
  const groupA = first.nodes.find(isGroupNode);
  assert.deepEqual(groupMembersOf(groupA, first.nodes).map((node) => node.id), ["a", "b"]);

  // 把 b 和 c 重新打组：旧分组只剩 a；新分组包含 b、c
  const second = buildGroup(first.nodes, ["b", "c"], "分组 2");
  const groups = second.nodes.filter(isGroupNode);
  assert.equal(groups.length, 2);
  assert.deepEqual(groups.find((group) => group.id === groupA.id).group_members, ["a"]);
  assert.deepEqual(groups.find((group) => group.id !== groupA.id).group_members, ["b", "c"]);

  // 选中整组再打组：等价于组内成员收进新组，旧组被清空丢弃
  const groupB = groups.find((group) => group.id !== groupA.id);
  const regrouped = buildGroup(second.nodes, [groupB.id], "分组 3");
  assert.equal(regrouped.nodes.filter(isGroupNode).length, 3 - 1);
  assert.deepEqual(regrouped.group.group_members, ["b", "c"]);
  assert.equal(regrouped.nodes.filter(isGroupNode).some((group) => group.id === groupB.id), false);

  const dissolved = dissolveGroups(second.nodes, [groupA.id]);
  assert.equal(dissolved.filter(isGroupNode).length, 1);
  assert.deepEqual(dissolved.filter((node) => !isGroupNode(node)).map((node) => node.id), ["a", "b", "c"]);
  assert.equal(buildGroup([a], []), null);
  assert.equal(buildGroup([a], ["missing"]), null);
});

test("canvas edges only count as effective for text/image → image/video", () => {
  const nodes = [
    createCanvasNode("text", 0, 0, { id: "t" }),
    createCanvasNode("image", 0, 0, { id: "i" }),
    createCanvasNode("video", 0, 0, { id: "v" }),
    createCanvasNode("group", 0, 0, { id: "g", group_members: ["t", "i"] }),
  ];
  const map = new Map(nodes.map((node) => [node.id, node]));
  const check = (from, to) => isEffectiveEdge({ from, to }, map);
  assert.equal(check("t", "i"), true);
  assert.equal(check("t", "v"), true);
  assert.equal(check("i", "i"), true);
  assert.equal(check("i", "v"), true);
  // 分组可作输入一次性带入组内卡片；视频作上游、图片/文本作目标、分组作目标都不参与生成
  assert.equal(check("g", "i"), true);
  assert.equal(check("g", "v"), true);
  assert.equal(check("v", "i"), false);
  assert.equal(check("v", "v"), false);
  assert.equal(check("i", "t"), false);
  assert.equal(check("t", "t"), false);
  assert.equal(check("g", "g"), false);
  assert.equal(check("i", "g"), false);
  assert.equal(check("t", "g"), false);
  assert.equal(check("missing", "i"), false);
  assert.equal(isEffectiveEdge(null, map), false);
});

test("canvas edge midpoint sits at bezier t=0.5 between anchors", () => {
  const from = createCanvasNode("text", 0, 0, { id: "f", width: 200, height: 100 });
  const to = createCanvasNode("image", 500, 200, { id: "t", width: 300, height: 300 });
  const mid = edgeMidpoint(from, to);
  // 起点 (200,50)，终点 (500,350)，控制点水平偏移 max(60, 150)=150
  assert.equal(mid.x, (200 + 3 * 350 + 3 * 350 + 500) / 8);
  assert.equal(mid.y, (50 + 3 * 50 + 3 * 350 + 350) / 8);
  assert.ok(mid.x > 200 && mid.x < 500);
  assert.ok(mid.y > 50 && mid.y < 350);
});

test("canvas group stored geometry stays in sync with member bounds", () => {
  const a = createCanvasNode("text", 0, 0, { id: "a", width: 200, height: 100 });
  const b = createCanvasNode("image", 300, 40, { id: "b", width: 200, height: 200 });
  const built = buildGroup([a, b], ["a", "b"], "分组");
  const group = built.group;
  const stale = built.nodes.map((node) => (
    node.id === group.id ? { ...node, x: -999, y: -999, width: 10, height: 10 } : node
  ));
  const synced = syncGroupGeometry(stale);
  const syncedGroup = synced.find(isGroupNode);
  const bounds = groupBounds([a, b]);
  assert.equal(syncedGroup.x, bounds.x);
  assert.equal(syncedGroup.y, bounds.y);
  assert.equal(syncedGroup.width, bounds.width);
  assert.equal(syncedGroup.height, bounds.height);
  // 已同步时返回原数组引用，避免无意义重渲染
  assert.equal(syncGroupGeometry(synced), synced);
  // 成员移动后分组坐标自动跟随
  const moved = synced.map((node) => (node.id === "b" ? { ...node, x: 900 } : node));
  const after = syncGroupGeometry(moved).find(isGroupNode);
  assert.equal(after.x, bounds.x);
  assert.ok(after.width > bounds.width);
  // 没有分组时原样返回
  const cards = [a, b];
  assert.equal(syncGroupGeometry(cards), cards);
});

test("canvas dragging a member out of a group removes it and drops empty groups", () => {
  const a = createCanvasNode("text", 0, 0, { id: "a", width: 200, height: 100 });
  const b = createCanvasNode("image", 300, 40, { id: "b", width: 200, height: 200 });
  const built = buildGroup([a, b], ["a", "b"], "分组");
  const project = { ...createCanvasProject("t"), nodes: built.nodes, edges: [] };

  // 小幅移动仍在原分组框内 → 不退出
  const slight = { ...project, nodes: project.nodes.map((node) => (node.id === "b" ? { ...node, x: 320, y: 50 } : node)) };
  assert.equal(applyGroupExit(slight, new Set(["b"]), project), slight);
  // 没移动的成员即使位置在框外也不处理
  const far = { ...project, nodes: project.nodes.map((node) => (node.id === "b" ? { ...node, x: 1200, y: 700 } : node)) };
  assert.equal(applyGroupExit(far, new Set(["a"]), project), far);
  assert.equal(applyGroupExit(far, new Set(), project), far);

  // 拖远：移出分组，分组只剩 a
  const after = applyGroupExit(far, new Set(["b"]), project);
  const group = after.nodes.find(isGroupNode);
  assert.deepEqual(group.group_members, ["a"]);
  // 再拖走最后一个成员（基线是上一步的项目状态）：空分组被移除
  const farA = { ...after, nodes: after.nodes.map((node) => (node.id === "a" ? { ...node, x: -900, y: -900 } : node)) };
  const emptied = applyGroupExit(farA, new Set(["a"]), after);
  assert.equal(emptied.nodes.filter(isGroupNode).length, 0);
  assert.deepEqual(emptied.nodes.filter((node) => !isGroupNode(node)).map((node) => node.id), ["a", "b"]);

  // 整组成员一起拖远：两个成员都退出，空分组被移除
  const bothFar = {
    ...project,
    nodes: project.nodes.map((node) => (
      node.id === "a" ? { ...node, x: 1200, y: 700 } : node.id === "b" ? { ...node, x: 1500, y: 700 } : node
    )),
  };
  const bothOut = applyGroupExit(bothFar, new Set(["a", "b"]), project);
  assert.equal(bothOut.nodes.filter(isGroupNode).length, 0);
});

test("canvas gen panel anchors to the node and flips/clamps inside the viewport", () => {
  const stage = { width: 1200, height: 800 };
  const viewport = { x: 0, y: 0, zoom: 1 };
  const node = { x: 100, y: 120, width: 300, height: 240 };

  const below = genPanelPosition(node, viewport, stage, { height: 300 });
  assert.equal(below.placement, "below");
  assert.equal(below.top, 120 + 240 + 12);
  assert.equal(below.width, 460);
  assert.equal(below.left, 100 + 150 - 230);

  // 节点靠左：水平夹到 padding
  const leftClamped = genPanelPosition({ ...node, x: -200 }, viewport, stage, { height: 300 });
  assert.equal(leftClamped.left, 12);

  // 节点靠下：翻到卡片上方
  const above = genPanelPosition({ x: 500, y: 600, width: 300, height: 240 }, viewport, stage, { height: 300 });
  assert.equal(above.placement, "above");
  assert.equal(above.top, 600 - 12 - 300);

  // 卡片几乎占满高度：上下都放不下，贴右侧；右侧不够则贴左侧
  const right = genPanelPosition({ x: 100, y: 80, width: 300, height: 680 }, viewport, stage, { height: 360 });
  assert.equal(right.placement, "right");
  assert.equal(right.left, 100 + 300 + 12);
  const left = genPanelPosition({ x: 700, y: 80, width: 300, height: 680 }, viewport, stage, { height: 360 });
  assert.equal(left.placement, "left");
  assert.equal(left.left, 700 - 12 - 460);

  // 缩放与平移：按屏幕位置计算
  const zoomed = genPanelPosition(node, { x: 50, y: -30, zoom: 0.5 }, stage, { height: 200 });
  assert.equal(zoomed.placement, "below");
  assert.equal(zoomed.top, 120 * 0.5 - 30 + 240 * 0.5 + 12);

  // 窄视口：面板宽度收缩并保留左右边距
  const narrow = genPanelPosition(node, viewport, { width: 420, height: 800 }, { height: 300 });
  assert.equal(narrow.width, 420 - 24);
  assert.ok(narrow.left >= 12);
  assert.ok(narrow.left + narrow.width <= 420 - 12);

  // 底部始终给工具栏留出空间
  const lowest = genPanelPosition(node, viewport, stage, { height: 300 });
  assert.ok(lowest.top + 300 <= 800 - 78);
  assert.equal(genPanelPosition(null, viewport, stage), null);
});

test("megapixel, shortName and upload url helpers", () => {
  assert.equal(normalizeMegapixels("image", "2"), "2");
  assert.equal(normalizeMegapixels("image", "999"), "4");
  assert.equal(normalizeMegapixels("t2va", "2"), "2");
  assert.equal(normalizeMegapixels("t2va", "999"), "1");
  const shortened = shortName("very-long-model-name-that-keeps-going.safetensors", 24);
  assert.ok(shortened.length <= 26);
  assert.ok(shortened.endsWith(".safetensors"));
  assert.equal(
    uploadPreviewUrl("D:/data/uploads/a b.png"),
    "/api/uploads/a%20b.png"
  );
  assert.equal(uploadPreviewUrl("D:/data/outputs/a.png"), "");
  assert.equal(uploadPreviewUrl("", "/api/uploads/x.png"), "/api/uploads/x.png");
});

test("default video decode quant applies to video modes only and keeps explicit values", () => {
  assert.equal(DEFAULT_VIDEO_DECODE_QUANT, "vae-video-dec=int8");
  assert.equal(withDefaultVideoDecodeQuant("", "t2va"), "vae-video-dec=int8");
  assert.equal(
    withDefaultVideoDecodeQuant("dit=w4a8 text=w4a8", "fl2va"),
    "dit=w4a8 text=w4a8 vae-video-dec=int8"
  );
  assert.equal(
    withDefaultVideoDecodeQuant("dit=int8", "ref2va"),
    "dit=int8 vae-video-dec=int8"
  );
  assert.equal(withDefaultVideoDecodeQuant("", "image"), "");
  assert.equal(
    withDefaultVideoDecodeQuant("dit=int8 text=int8", "image"),
    "dit=int8 text=int8"
  );
  assert.equal(
    withDefaultVideoDecodeQuant("dit=int8 vae-video-dec=fp16", "image"),
    "dit=int8"
  );
  assert.equal(
    withDefaultVideoDecodeQuant("dit=int8 vae-video-dec=fp16", "t2va"),
    "dit=int8 vae-video-dec=fp16"
  );
  assert.equal(
    withDefaultVideoDecodeQuant("vae-video-dec=int8:bf16", "t2va"),
    "vae-video-dec=int8:bf16"
  );
});

test("paramParsers split composite P1 strings without breaking drive colons", () => {
  assert.deepEqual(parseControlnetSpec("C:////models////cn.safetensors:1.5:0.1:0.8"), {
    model: "C:////models////cn.safetensors",
    strength: "1.5",
    start: "0.1",
    end: "0.8",
  });
  assert.deepEqual(parseControlnetSpec("cn.safetensors"), {
    model: "cn.safetensors",
    strength: "",
    start: "",
    end: "",
  });
  assert.deepEqual(parseMaskSpec("C:////m////mask.png:invert:grow=5:feather=2"), {
    model: "C:////m////mask.png",
    invert: true,
    grow: "5",
    feather: "2",
  });
  assert.deepEqual(parseMaskSpec("mask.png:invert|grow=5"), {
    model: "mask.png",
    invert: true,
    grow: "5",
    feather: "",
  });
  assert.deepEqual(parseExtraLoras("detail.safetensors:0.8:branch\nstyle.safetensors"), [
    { file: "detail.safetensors", strength: 0.8, mode: "branch", sigma: "", blocks: "" },
    { file: "style.safetensors", strength: 1, mode: "", sigma: "", blocks: "" },
  ]);
  assert.deepEqual(
    parseExtraLoras("style.safetensors:0.8:branch:sigma=0.76..1.0:blocks=0..41"),
    [{ file: "style.safetensors", strength: 0.8, mode: "branch", sigma: "0.76..1.0", blocks: "0..41" }]
  );
  assert.equal(
    formatExtraLoras([
      { file: "a.safetensors", strength: 1, mode: "" },
      { file: "b.safetensors", strength: 0.5, mode: "fold" },
      { file: "c.safetensors", strength: 0.8, mode: "branch", sigma: "0.76..1.0", blocks: "0..41" },
    ]),
    "a.safetensors\nb.safetensors:0.5:fold\nc.safetensors:0.8:branch:sigma=0.76..1.0:blocks=0..41"
  );
});

test("INT8 video presets uniformly prefer Singularity Ref2VA across creator, drama and canvas", () => {
  const singularity = "C:/models/diffusion_models/Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors";
  const fl2vaInt4 = "C:/models/diffusion_models/minimax-h3-fl2va-int4.safetensors";
  const imageInt8 = "C:/models/diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors";
  const models = {
    checkpoints: [
      { name: "minimax-h3-fl2va-int4.safetensors", path: fl2vaInt4 },
      { name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors", path: singularity },
      { name: "minimax_h3_image_pruned_int8_convrot.safetensors", path: imageInt8 },
    ],
    loras: [
      { name: "pika_h3_flex_ref2va_v1_bf16.safetensors", path: "C:/models/loras/pika_h3_flex_ref2va_v1_bf16.safetensors" },
    ],
    text_encoders: [
      { name: "qwen3vl_32b_minimax_h3_int8_convrot.safetensors", path: "C:/models/text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors" },
    ],
  };

  for (const mode of ["t2va", "fl2va", "ref2va"]) {
    const preset = resolveQuickPreset(mode, 6, models, "int8");
    assert.equal(preset.base?.path, singularity, `${mode} INT8 should pick Singularity Ref2VA`);
    assert.equal(preset.precision, "int8");
    assert.equal(preset.quant, "dit=int8");
  }
  assert.equal(resolveQuickPreset("image", 6, models, "int8").base?.path, imageInt8);
  assert.equal(resolveQuickPreset("t2va", 8, models, "int4").base?.path, fl2vaInt4);
  assert.equal(
    resolveCanvasVideoPreset(models, "t2va", { checkpoint: singularity }).base?.path,
    singularity
  );
});

test("INT8 video presets use role/precision metadata for arbitrarily named checkpoints", () => {
  const customInt8 = {
    name: "my_custom_weights.safetensors",
    path: "C:/models/diffusion_models/my_custom_weights.safetensors",
    role: "ref2va",
    precision: "int8",
  };
  const customInt4 = {
    name: "another_random_name.safetensors",
    path: "C:/models/diffusion_models/another_random_name.safetensors",
    role: "fl2va",
    precision: "int4",
  };
  const models = {
    checkpoints: [customInt4, customInt8],
    loras: [],
    text_encoders: [],
  };
  assert.equal(isUniversalInt8VideoModel(customInt8), true);
  assert.equal(isUniversalInt8VideoModel(customInt4), false);
  assert.equal(findH3Ref2vaSwapModel(models, "int8").path, customInt8.path);
  for (const mode of ["t2va", "fl2va", "ref2va"]) {
    assert.equal(resolveQuickPreset(mode, 6, models, "int8").base?.path, customInt8.path);
  }
  assert.equal(resolveQuickPreset("t2va", 6, models, "int4").base?.path, customInt4.path);
});

test("newer Singularity versions win over older ones without changing config", () => {
  const v13 = {
    name: "Minimax-h3_Singularity_ref2va_Pruned_v1.3_int8.safetensors",
    path: "C:/models/diffusion_models/v13.safetensors",
    role: "ref2va",
    precision: "int8",
  };
  const v4 = {
    name: "SingularityV4_custom_name.safetensors",
    path: "C:/models/diffusion_models/v4.safetensors",
    role: "ref2va",
    precision: "int8",
  };
  const models = { checkpoints: [v13, v4], loras: [], text_encoders: [] };
  assert.equal(resolveQuickPreset("t2va", 6, models, "int8").base?.path, v4.path);
  assert.equal(findH3Ref2vaSwapModel(models, "int8").path, v4.path);
});

test("skillVersion detects changes without warning on first load", () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => store.set(key, String(value)),
  };
  try {
    assert.equal(readSkillVersion(), "");
    assert.equal(checkSkillVersion(""), false);
    assert.equal(checkSkillVersion("skills-aaa"), false);
    assert.equal(readSkillVersion(), "skills-aaa");
    assert.equal(checkSkillVersion("skills-aaa"), false);
    assert.equal(checkSkillVersion("skills-bbb"), true);
    assert.equal(readSkillVersion(), "skills-bbb");
    assert.equal(checkSkillVersion("skills-bbb"), false);
  } finally {
    delete globalThis.localStorage;
  }
});

test("canvas mention tokens survive AI rewriting in original order", () => {
  const original = "@图1 中的女孩在雨夜回头，参考 @文1 的灯光氛围。";
  assert.deepEqual(extractMentionTokens(original), ["@图1", "@文1"]);
  const rewritten = "@图1 女孩撑伞缓缓回头，@图2 霓虹映在积水里，@文1 冷暖对比的灯光氛围。";
  const protectedText = protectCanvasMentions(original, rewritten);
  assert.deepEqual(extractMentionTokens(protectedText), ["@图1", "@文1"]);
  assert.ok(protectedText.indexOf("@图1") < protectedText.indexOf("@文1"));
  assert.ok(protectedText.includes("女孩撑伞缓缓回头"));
  assert.ok(protectedText.includes("冷暖对比的灯光氛围"));
  assert.equal(
    protectCanvasMentions("@图1 女孩回头，@文1 灯光氛围", "@图1 女孩撑伞缓缓回头，@图2 冷暖对比的灯光氛围。"),
    "@图1 女孩撑伞缓缓回头，@文1 冷暖对比的灯光氛围。"
  );
  assert.equal(protectCanvasMentions("雨夜女孩回头", "雨夜霓虹街头，女孩撑伞回头。"), "雨夜霓虹街头，女孩撑伞回头。");
  const missing = protectCanvasMentions("@图1 女孩回头，@文1 灯光氛围", "雨夜霓虹街头，女孩撑伞缓缓回头。");
  assert.deepEqual(extractMentionTokens(missing), ["@图1", "@文1"]);
  assert.ok(!missing.includes("以 为参考"));
});

test("creator first-screen modules do not statically import heavy storyboard data (A6)", () => {
  const files = [
    "src/creator/CreatorPanel.jsx",
    "src/creator/creatorParts.jsx",
    "src/creator/CreatorStepPrompt.jsx",
    "src/creator/CreatorStepReview.jsx",
  ];
  for (const file of files) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    const staticImports = source.match(/^import[\s\S]*?from\s+["'][^"']+["'];/gm) || [];
    assert.ok(
      !staticImports.some((line) => /storyboard\/(storyboard|storyboardPrompts|storyboardData)\.js/.test(line)),
      `${file} must not statically import heavy storyboard modules`,
    );
  }
  const creator = readFileSync(new URL("../src/creator/creatorParts.jsx", import.meta.url), "utf8");
  assert.match(creator, /import\("\.\.\/storyboard\/storyboard\.js"\)/);
});

test("OutputPanel reuses the shared formatElapsed helper (D2)", () => {
  const source = readFileSync(new URL("../src/creator/OutputPanel.jsx", import.meta.url), "utf8");
  assert.match(source, /import\s*\{\s*formatElapsed\s*\}\s*from\s*"\.\.\/shared\/format\.js"/);
  assert.doesNotMatch(source, /function formatElapsed\(/);
});

test("creator form DEFAULTS keeps all creative fields required by validation (D1 regression)", () => {
  const source = readFileSync(new URL("../src/creator/useCreatorForm.js", import.meta.url), "utf8");
  const defaults = source.match(/export const DEFAULTS = \{([\s\S]*?)\n\};/);
  assert.ok(defaults, "DEFAULTS must be exported");
  for (const field of ["prompt", "negativePrompt", "checkpoint", "storyboard", "storyboardEnabled", "chainedUpscale", "quant", "customWidth", "customHeight"]) {
    assert.match(defaults[1], new RegExp(`\\b${field}\\s*:`), `DEFAULTS must define ${field}`);
  }
});

test("api() gives long-running backend routes enough timeout and respects explicit overrides", async () => {
  const realFetch = globalThis.fetch;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  let capturedDelay = null;
  globalThis.fetch = async () => ({ ok: true, json: async () => ({}) });
  globalThis.setTimeout = (fn, ms) => {
    capturedDelay = ms;
    return 1;
  };
  globalThis.clearTimeout = () => {};
  try {
    await api("/api/jobs");
    assert.equal(capturedDelay, 15_000);
    await api("/api/drama/ai-storyboard");
    assert.equal(capturedDelay, 300_000);
    await api("/api/drama/ai-draft");
    assert.equal(capturedDelay, 600_000);
    await api("/api/drama/ai-episode");
    assert.equal(capturedDelay, 300_000);
    await api("/api/ai/test?refresh=1");
    assert.equal(capturedDelay, 120_000);
    await api("/api/settings", { method: "POST" });
    assert.equal(capturedDelay, 120_000);
    await api("/api/drama/ai-storyboard", { timeout: 45_000 });
    assert.equal(capturedDelay, 45_000);
    capturedDelay = null;
    await api("/api/drama/ai-storyboard", { timeout: 0 });
    assert.equal(capturedDelay, null);
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
  }
});
