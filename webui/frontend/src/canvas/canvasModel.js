// 无限画布纯函数：视口变换、节点几何、连线与上下游计算，便于独立测试。
export const CANVAS_MIN_ZOOM = 0.1;
export const CANVAS_MAX_ZOOM = 4;
export const CANVAS_NODE_MIN = 80;
export const CANVAS_NODE_MAX = 4000;
// 节点拖拽缩放宽高边界（沿用原 CanvasPage.jsx 的 CANVAS_RESIZE_MIN/MAX）。
export const CANVAS_RESIZE_MIN = 140;
export const CANVAS_RESIZE_MAX = 4000;

export const CANVAS_NODE_DEFAULTS = {
  text: { width: 300, height: 190, title: "文本", label: "文本" },
  image: { width: 320, height: 320, title: "图片", label: "图片" },
  video: { width: 320, height: 270, title: "视频", label: "视频" },
  group: { width: 400, height: 300, title: "分组", label: "分组" },
};
export const CANVAS_MINIMAP_WIDTH = 190;
export const CANVAS_MINIMAP_HEIGHT = 130;
export const CANVAS_GROUP_PADDING = 30;

export const CANVAS_ASPECTS = ["9:16", "16:9", "1:1", "4:3", "3:4", "3:2", "2:3", "21:9"];

export function canvasId(prefix = "node") {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function clampNumber(value, low, high, fallback = low) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  return Math.min(high, Math.max(low, numeric));
}

export function clampZoom(value) {
  return clampNumber(value, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM, 1);
}

export function createCanvasProject(title = "未命名画布") {
  return {
    schema: 1,
    id: "",
    title,
    viewport: { x: 0, y: 0, zoom: 1 },
    nodes: [],
    edges: [],
  };
}

export function createCanvasNode(type, x, y, extras = {}) {
  const preset = CANVAS_NODE_DEFAULTS[type] || CANVAS_NODE_DEFAULTS.text;
  const normalizedType = CANVAS_NODE_DEFAULTS[type] ? type : "text";
  const node = {
    id: canvasId("node"),
    type: normalizedType,
    title: extras.title || preset.title,
    x: Math.round(Number(x) || 0),
    y: Math.round(Number(y) || 0),
    width: preset.width,
    height: preset.height,
    text: "",
    prompt: "",
    job_id: "",
    job_status: "",
    error: "",
    options: {
      aspect: normalizedType === "image" ? "1:1" : "16:9",
      megapixels: normalizedType === "image" ? "4" : "1",
      steps: "6",
      seconds: 5,
      video_mode: "t2va",
      gen_mode: "",
    },
    ...extras,
  };
  if (normalizedType === "image" || normalizedType === "video") {
    node.asset = extras.asset || {
      kind: "job",
      media: normalizedType === "video" ? "video" : "image",
      path: "",
      url: "",
      name: "",
      source_job_id: "",
    };
  }
  if (normalizedType === "group") {
    node.group_members = Array.isArray(extras.group_members) ? extras.group_members : [];
  }
  return node;
}

/** 把容器内坐标换算成画布世界坐标。rect 为容器 getBoundingClientRect()。 */
export function screenToWorld(clientX, clientY, rect, viewport) {
  const zoom = clampZoom(viewport?.zoom);
  return {
    x: (clientX - rect.left - (Number(viewport?.x) || 0)) / zoom,
    y: (clientY - rect.top - (Number(viewport?.y) || 0)) / zoom,
  };
}

/** 以容器内某个锚点（一般指鼠标位置）为中心缩放，保持锚点下的世界坐标不动。 */
export function zoomViewportAt(viewport, anchorX, anchorY, nextZoom) {
  const current = clampZoom(viewport?.zoom);
  const zoom = clampZoom(nextZoom);
  const worldX = (anchorX - (Number(viewport?.x) || 0)) / current;
  const worldY = (anchorY - (Number(viewport?.y) || 0)) / current;
  return {
    x: Math.round((anchorX - worldX * zoom) * 100) / 100,
    y: Math.round((anchorY - worldY * zoom) * 100) / 100,
    zoom: Math.round(zoom * 10000) / 10000,
  };
}

export function nodeBounds(nodes) {
  if (!Array.isArray(nodes) || !nodes.length) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    minX = Math.min(minX, node.x);
    minY = Math.min(minY, node.y);
    maxX = Math.max(maxX, node.x + node.width);
    maxY = Math.max(maxY, node.y + node.height);
  }
  return { minX, minY, maxX, maxY };
}

/** 把所有节点装进当前视口；没有节点时回到默认视图。 */
export function fitViewport(nodes, width, height, padding = 80) {
  const bounds = nodeBounds(nodes);
  if (!bounds || width <= 0 || height <= 0) return { x: 0, y: 0, zoom: 1 };
  const contentWidth = Math.max(1, bounds.maxX - bounds.minX);
  const contentHeight = Math.max(1, bounds.maxY - bounds.minY);
  const zoom = clampNumber(
    Math.min((width - padding * 2) / contentWidth, (height - padding * 2) / contentHeight),
    CANVAS_MIN_ZOOM,
    1,
    1
  );
  return {
    x: Math.round(((width - contentWidth * zoom) / 2 - bounds.minX * zoom) * 100) / 100,
    y: Math.round(((height - contentHeight * zoom) / 2 - bounds.minY * zoom) * 100) / 100,
    zoom: Math.round(zoom * 10000) / 10000,
  };
}

export function normalizeRect(a, b) {
  return {
    x1: Math.min(a.x, b.x),
    y1: Math.min(a.y, b.y),
    x2: Math.max(a.x, b.x),
    y2: Math.max(a.y, b.y),
  };
}

/** 返回与框选矩形相交（而非被完全包住）的节点 id，和常见画布工具一致。 */
export function nodesInRect(nodes, rect) {
  if (!rect) return [];
  return (nodes || [])
    .filter((node) => (
      node.x < rect.x2
      && node.x + node.width > rect.x1
      && node.y < rect.y2
      && node.y + node.height > rect.y1
    ))
    .map((node) => node.id);
}

export function wouldCreateCycle(edges, from, to) {
  if (!from || !to) return true;
  if (from === to) return true;
  const adjacency = new Map();
  for (const edge of edges || []) {
    if (!adjacency.has(edge.from)) adjacency.set(edge.from, []);
    adjacency.get(edge.from).push(edge.to);
  }
  const queue = [to];
  const visited = new Set([to]);
  while (queue.length) {
    const current = queue.shift();
    if (current === from) return true;
    for (const next of adjacency.get(current) || []) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return false;
}

export function canConnect(edges, from, to) {
  if (!from || !to || from === to) return false;
  if ((edges || []).some((edge) => edge.from === from && edge.to === to)) return false;
  return !wouldCreateCycle(edges, from, to);
}

export function addEdge(edges, from, to) {
  if (!canConnect(edges, from, to)) return null;
  return [...(edges || []), { id: canvasId("edge"), from, to }];
}

/** 删除节点时同步清掉挂在它们身上的连线。 */
export function removeNodes(project, nodeIds) {
  const ids = new Set(nodeIds || []);
  if (!ids.size) return project;
  return {
    ...project,
    nodes: (project.nodes || []).filter((node) => !ids.has(node.id)),
    edges: (project.edges || []).filter((edge) => !ids.has(edge.from) && !ids.has(edge.to)),
  };
}

export function duplicateCanvasNode(node, offset = 36) {
  if (!node) return null;
  return {
    ...node,
    id: canvasId("node"),
    title: node.title ? `${node.title} 副本` : "",
    x: node.x + offset,
    y: node.y + offset,
    options: { ...(node.options || {}) },
    ...(node.asset ? { asset: { ...node.asset } } : {}),
  };
}

/**
 * 复制选中的卡片及它们之间的内部连线，生成一套全新 id 的子图。
 * 只保留两端都在选中集合内的连线（外部连线不复制），避免副本与原图互相串连；
 * 生成节点上的显式 ref_order 也按新 id 重映射，只保留落在副本内的上游卡片。
 */
export function duplicateCanvasSubgraph(nodes, edges, selectedIds, offset = 36) {
  const idSet = new Set(selectedIds || []);
  const sources = (nodes || []).filter((node) => idSet.has(node.id) && !isGroupNode(node));
  if (!sources.length) return { nodes: [], edges: [], idMap: new Map() };
  const idMap = new Map();
  const copies = sources.map((node) => {
    const copy = duplicateCanvasNode(node, offset);
    idMap.set(node.id, copy.id);
    return copy;
  });
  for (const copy of copies) {
    const order = copy.options?.ref_order;
    const mentions = copy.options?.mentions;
    const nextOptions = { ...(copy.options || {}) };
    if (Array.isArray(order) && order.length) {
      nextOptions.ref_order = order.map((id) => idMap.get(id)).filter(Boolean);
    }
    if (Array.isArray(mentions) && mentions.length) {
      nextOptions.mentions = mentions.map((item) => (
        item && idMap.has(item.nodeId) ? { ...item, nodeId: idMap.get(item.nodeId) } : item
      ));
    }
    if (nextOptions.ref_order !== copy.options?.ref_order || nextOptions.mentions !== mentions) {
      copy.options = nextOptions;
    }
  }
  const internalEdges = (edges || [])
    .filter((edge) => idMap.has(edge.from) && idMap.has(edge.to))
    .map((edge) => ({
      ...edge,
      id: canvasId("edge"),
      from: idMap.get(edge.from),
      to: idMap.get(edge.to),
    }));
  return { nodes: copies, edges: internalEdges, idMap };
}

/** 节点某条边的锚点（世界坐标）：输出在右中，输入在左中。 */
export function nodeAnchor(node, side) {
  if (side === "input") return { x: node.x, y: node.y + node.height / 2 };
  return { x: node.x + node.width, y: node.y + node.height / 2 };
}

export function edgePath(fromNode, toNode) {
  const start = nodeAnchor(fromNode, "output");
  const end = nodeAnchor(toNode, "input");
  const distance = Math.max(60, Math.abs(end.x - start.x) * 0.5);
  return `M ${start.x} ${start.y} C ${start.x + distance} ${start.y}, ${end.x - distance} ${end.y}, ${end.x} ${end.y}`;
}

/** 连线贝塞尔曲线 t=0.5 的中点，用于放置 hover 删除按钮。 */
export function edgeMidpoint(fromNode, toNode) {
  const start = nodeAnchor(fromNode, "output");
  const end = nodeAnchor(toNode, "input");
  const distance = Math.max(60, Math.abs(end.x - start.x) * 0.5);
  const control1 = { x: start.x + distance, y: start.y };
  const control2 = { x: end.x - distance, y: end.y };
  return {
    x: (start.x + 3 * control1.x + 3 * control2.x + end.x) / 8,
    y: (start.y + 3 * control1.y + 3 * control2.y + end.y) / 8,
  };
}

/**
 * 从 nodeId 出发沿连线反查所有上游节点 id（由近到远）。
 * 传入 nodes 时，遇到分组节点会按 group_members 顺序展开其成员：
 * 「分组 → 生成卡片」的连线等价于把组内每张卡片分别连入，并保留组内先后顺序。
 */
export function upstreamNodeIds(edges, nodeId, nodes = []) {
  const incoming = new Map();
  for (const edge of edges || []) {
    if (!incoming.has(edge.to)) incoming.set(edge.to, []);
    incoming.get(edge.to).push(edge.from);
  }
  const byId = new Map((nodes || []).map((node) => [node.id, node]));
  const result = [];
  const visited = new Set([nodeId]);
  const queue = [...(incoming.get(nodeId) || [])];
  const enqueue = (id) => {
    if (!visited.has(id)) queue.push(id);
  };
  while (queue.length) {
    const current = queue.shift();
    if (visited.has(current)) continue;
    visited.add(current);
    const node = byId.get(current);
    if (node && isGroupNode(node)) {
      for (const memberId of node.group_members || []) {
        if (visited.has(memberId)) continue;
        visited.add(memberId);
        result.push(memberId);
        for (const next of incoming.get(memberId) || []) enqueue(next);
      }
      for (const next of incoming.get(current) || []) enqueue(next);
      continue;
    }
    result.push(current);
    for (const next of incoming.get(current) || []) enqueue(next);
  }
  return result;
}

/** 上游文本节点拼接成提示词；按节点位置从上到下排列，避免依赖连线顺序。 */
export function upstreamPrompt(nodes, edges, nodeId) {
  const ids = new Set(upstreamNodeIds(edges, nodeId, nodes));
  return (nodes || [])
    .filter((node) => ids.has(node.id) && node.type === "text")
    .sort((a, b) => (a.y - b.y) || (a.x - b.x))
    .map((node) => String(node.text || "").trim())
    .filter(Boolean)
    .join("\n\n");
}

/** 上游图片节点里「已经落在 uploads 里的素材」，可直接作为生成参考。 */
export function upstreamImageAssets(nodes, edges, nodeId) {
  const byId = new Map((nodes || []).map((node) => [node.id, node]));
  return upstreamNodeIds(edges, nodeId, nodes)
    .map((id) => byId.get(id))
    .filter((node) => node && node.type === "image" && node.asset && node.asset.media === "image")
    .map((node) => node.asset);
}

/**
 * 上游图片卡片按「连线顺序」排列：由近到远、同层按连线建立顺序；
 * 分组连入时按 group_members 顺序展开组内成员。
 * 若传入显式顺序 refOrder（节点 id 数组），其中仍属于上游的卡片优先按该顺序排布，
 * 其余（包括之后新连入的卡片）按连线顺序追加在末尾；已删除的连线会自动失效。
 * 生成面板预览与实际提交共用此函数，避免顺序在两处不一致。
 */
export function orderedUpstreamImageNodes(nodes, edges, nodeId, refOrder = []) {
  const byId = new Map((nodes || []).map((node) => [node.id, node]));
  const defaultOrder = upstreamNodeIds(edges || [], nodeId, nodes).filter((id) => {
    const node = byId.get(id);
    return node && node.type === "image" && node.asset
      && node.asset.media === "image" && node.asset.url;
  });
  const allowed = new Set(defaultOrder);
  const explicit = (Array.isArray(refOrder) ? refOrder : []).filter((id) => allowed.has(id));
  const seen = new Set(explicit);
  const orderedIds = [...explicit, ...defaultOrder.filter((id) => !seen.has(id))];
  return orderedIds.map((id) => byId.get(id));
}

/** 上游图片在生成中的角色标签，供顺序列表展示。 */
export function canvasRefRole(index, nodeType, videoMode = "") {
  if (nodeType === "video") {
    if (videoMode === "ref2va") return `参考 ${index + 1}`;
    if (videoMode === "t2va") return "不使用";
    if (index === 0) return "首帧";
    if (index === 1) return "尾帧";
    return "忽略";
  }
  return `参考 ${index + 1}`;
}

export function patchCanvasNode(nodes, nodeId, patch) {
  return (nodes || []).map((node) => (
    node.id === nodeId
      ? { ...node, ...(typeof patch === "function" ? patch(node) : patch) }
      : node
  ));
}

/**
 * 连线是否会被生成流程使用：只有「文本 / 图片 / 分组」连到「图片 / 视频」卡片才有效
 * （文本 → 提示词；图片 → 参考图或首/尾帧；分组 → 展开组内卡片一次性作为输入）。
 * 其余组合（视频→任意、图片→文本、文本→文本、分组→分组）不参与生成，
 * 前端禁止新建并把历史遗留连线标成无效。
 */
export function isEffectiveEdge(edge, nodeMap) {
  if (!edge || !nodeMap) return false;
  const from = typeof nodeMap.get === "function" ? nodeMap.get(edge.from) : null;
  const to = typeof nodeMap.get === "function" ? nodeMap.get(edge.to) : null;
  if (!from || !to) return false;
  const sourceOk = from.type === "text" || from.type === "image" || isGroupNode(from);
  const targetOk = to.type === "image" || to.type === "video";
  return sourceOk && targetOk;
}

// ---------- 分组 ----------
export function isGroupNode(node) {
  return node?.type === "group";
}

/** 一组成员卡片的包围盒（含内边距）；没有成员时返回 null。 */
export function groupBounds(memberNodes, padding = CANVAS_GROUP_PADDING) {
  const bounds = nodeBounds((memberNodes || []).filter((node) => node && !isGroupNode(node)));
  if (!bounds) return null;
  let minX = bounds.minX;
  let minY = bounds.minY;
  let maxX = bounds.maxX;
  let maxY = bounds.maxY;
  // 给分组标题条留出顶部空间。
  minY -= padding + 18;
  minX -= padding;
  maxX += padding;
  maxY += padding;
  return {
    x: minX,
    y: minY,
    width: Math.max(120, maxX - minX),
    height: Math.max(80, maxY - minY),
  };
}

export function groupMembersOf(group, nodes) {
  if (!isGroupNode(group)) return [];
  const map = new Map((nodes || []).map((node) => [node.id, node]));
  return (group.group_members || [])
    .map((id) => map.get(id))
    .filter((node) => node && !isGroupNode(node));
}

/** 把选中的卡片（或选中分组里的卡片）收进一个新分组；返回 {group, nodes} 或 null。 */
export function buildGroup(nodes, selectedIds, title = "分组") {
  const byId = new Map((nodes || []).map((node) => [node.id, node]));
  const memberIds = [];
  for (const id of selectedIds || []) {
    const node = byId.get(id);
    if (!node) continue;
    const ids = isGroupNode(node) ? (node.group_members || []) : [node.id];
    for (const memberId of ids) {
      const member = byId.get(memberId);
      if (member && !isGroupNode(member) && !memberIds.includes(memberId)) memberIds.push(memberId);
    }
  }
  if (!memberIds.length) return null;
  const bounds = groupBounds(memberIds.map((id) => byId.get(id)));
  const group = createCanvasNode("group", bounds.x, bounds.y, {
    title,
    width: bounds.width,
    height: bounds.height,
    group_members: memberIds,
  });
  const memberSet = new Set(memberIds);
  const remaining = (nodes || [])
    .map((node) => {
      if (!isGroupNode(node)) return node;
      // 成员被收进新分组后从旧分组移除；旧分组被清空则丢弃。
      const left = (node.group_members || []).filter((id) => !memberSet.has(id));
      return { ...node, group_members: left };
    })
    .filter((node) => !isGroupNode(node) || node.group_members.length > 0);
  return { group, nodes: [...remaining, group] };
}

/** 解散分组只移除分组框，成员卡片保留。 */
export function dissolveGroups(nodes, groupIds) {
  const ids = new Set(groupIds || []);
  return (nodes || []).filter((node) => !(isGroupNode(node) && ids.has(node.id)));
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/**
 * 把分组节点的存档坐标同步为成员卡片的实时包围盒。
 * 只在分组坐标确实变化时返回新数组，避免无意义的引用变化影响 React.memo。
 */
export function syncGroupGeometry(nodes) {
  if (!Array.isArray(nodes) || !nodes.length) return nodes;
  // 无分组节点时直接短路，避免每次 mutate 都建 Map + 全量 map。
  if (!nodes.some(isGroupNode)) return nodes;
  const byId = new Map(nodes.map((node) => [node.id, node]));
  let changed = false;
  const next = nodes.map((node) => {
    if (!isGroupNode(node)) return node;
    const members = (node.group_members || [])
      .map((id) => byId.get(id))
      .filter((member) => member && !isGroupNode(member));
    const bounds = groupBounds(members);
    if (!bounds) return node;
    const x = round2(bounds.x);
    const y = round2(bounds.y);
    const width = round2(bounds.width);
    const height = round2(bounds.height);
    if (node.x === x && node.y === y && node.width === width && node.height === height) return node;
    changed = true;
    return { ...node, x, y, width, height };
  });
  return changed ? next : nodes;
}

/**
 * 拖动成员卡片后检查是否被拖出分组：用「拖动前的分组包围盒」（含内边距与容差）判断，
 * 成员中心落在旧组框外即视为拖出并从分组移除；分组被清空时连同分组框一起删除。
 * 组内只有自己时，拖离原位置同样会退出并解散空组。整体拖动分组不走这里（fromGroup）。
 */
export function applyGroupExit(project, movedCardIds, baseline = project, margin = 24) {
  if (!project || !Array.isArray(project.nodes) || !movedCardIds || !movedCardIds.size) return project;
  const byId = new Map(project.nodes.map((node) => [node.id, node]));
  const baselineById = new Map(((baseline || project).nodes || []).map((node) => [node.id, node]));
  let changed = false;
  const nodes = project.nodes.map((node) => {
    if (!isGroupNode(node)) return node;
    const memberIds = (node.group_members || [])
      .filter((id) => byId.has(id) && !isGroupNode(byId.get(id)));
    const baseGroup = baselineById.get(node.id);
    const baseMembers = ((baseGroup?.group_members || node.group_members || []))
      .map((id) => baselineById.get(id))
      .filter((member) => member && !isGroupNode(member));
    const bounds = groupBounds(baseMembers);
    if (!bounds) return node;
    const exiting = new Set();
    for (const memberId of memberIds) {
      if (!movedCardIds.has(memberId)) continue;
      const member = byId.get(memberId);
      const centerX = member.x + member.width / 2;
      const centerY = member.y + member.height / 2;
      const inside = centerX >= bounds.x - margin
        && centerX <= bounds.x + bounds.width + margin
        && centerY >= bounds.y - margin
        && centerY <= bounds.y + bounds.height + margin;
      if (!inside) exiting.add(memberId);
    }
    if (!exiting.size) return node;
    changed = true;
    return { ...node, group_members: memberIds.filter((id) => !exiting.has(id)) };
  });
  if (!changed) return project;
  return {
    ...project,
    nodes: nodes.filter((node) => !(isGroupNode(node) && (!node.group_members || !node.group_members.length))),
  };
}

// ---------- 小地图 ----------
/** 当前视口对应的世界坐标矩形。 */
export function viewportWorldRect(viewport, width, height) {
  const zoom = clampZoom(viewport?.zoom);
  const x = -(Number(viewport?.x) || 0) / zoom;
  const y = -(Number(viewport?.y) || 0) / zoom;
  return {
    x: x || 0,
    y: y || 0,
    width: Math.max(1, (Number(width) || 0) / zoom),
    height: Math.max(1, (Number(height) || 0) / zoom),
  };
}

/** 让指定世界坐标点落在视口正中央（保持当前缩放）。 */
export function viewportForCenter(worldPoint, width, height, zoom) {
  const nextZoom = clampZoom(zoom);
  return {
    x: (Math.round(((Number(width) || 0) / 2 - worldPoint.x * nextZoom) * 100) / 100) || 0,
    y: (Math.round(((Number(height) || 0) / 2 - worldPoint.y * nextZoom) * 100) / 100) || 0,
    zoom: Math.round(nextZoom * 10000) / 10000,
  };
}

/**
 * 小地图布局：把「所有卡片 + 当前视口」并集适配进 mapWidth×mapHeight。
 * 返回的 scale/offset 用于 world → map 的线性变换：map = offset + (world - origin) * scale。
 */
export function minimapLayout(nodes, viewRect, mapWidth, mapHeight, padding = 8) {
  const bounds = nodeBounds((nodes || []).filter((node) => !isGroupNode(node)));
  const rects = [];
  if (bounds) rects.push(bounds);
  if (viewRect) {
    rects.push({
      minX: viewRect.x,
      minY: viewRect.y,
      maxX: viewRect.x + viewRect.width,
      maxY: viewRect.y + viewRect.height,
    });
  }
  if (!rects.length) {
    return { scale: 1, offsetX: padding, offsetY: padding, originX: 0, originY: 0, width: mapWidth, height: mapHeight };
  }
  const minX = Math.min(...rects.map((rect) => rect.minX));
  const minY = Math.min(...rects.map((rect) => rect.minY));
  const maxX = Math.max(...rects.map((rect) => rect.maxX));
  const maxY = Math.max(...rects.map((rect) => rect.maxY));
  const spanX = Math.max(1, maxX - minX);
  const spanY = Math.max(1, maxY - minY);
  const scale = Math.min(
    (mapWidth - padding * 2) / spanX,
    (mapHeight - padding * 2) / spanY
  );
  const offsetX = padding + (mapWidth - padding * 2 - spanX * scale) / 2 - minX * scale;
  const offsetY = padding + (mapHeight - padding * 2 - spanY * scale) / 2 - minY * scale;
  return { scale, offsetX, offsetY, originX: 0, originY: 0, width: mapWidth, height: mapHeight };
}

export function worldToMinimap(x, y, layout) {
  return {
    x: layout.offsetX + x * layout.scale,
    y: layout.offsetY + y * layout.scale,
  };
}

export function minimapToWorld(mx, my, layout) {
  return {
    x: (mx - layout.offsetX) / layout.scale,
    y: (my - layout.offsetY) / layout.scale,
  };
}

// ---------- 生成面板定位 ----------
export const CANVAS_GEN_PANEL_WIDTH = 460;
export const CANVAS_GEN_PANEL_HEIGHT = 330;

/**
 * 把生成面板锚定到选中卡片的屏幕位置：优先放在卡片下方，下方放不下放上方，
 * 上下都放不下时贴到卡片右侧 / 左侧，最后夹在视口内（底部给工具栏留出空间）。
 * 返回相对画布视口的 left/top/width 及 placement。
 */
export function genPanelPosition(node, viewport, stageSize, options = {}) {
  if (!node) return null;
  const {
    width = CANVAS_GEN_PANEL_WIDTH,
    height = CANVAS_GEN_PANEL_HEIGHT,
    gap = 12,
    padding = 12,
    bottomReserve = 78,
  } = options;
  const viewW = Math.max(1, Number(stageSize?.width) || 0);
  const viewH = Math.max(1, Number(stageSize?.height) || 0);
  const panelW = Math.min(width, Math.max(240, viewW - padding * 2));
  const zoom = clampZoom(viewport?.zoom);
  const nodeLeft = node.x * zoom + (Number(viewport?.x) || 0);
  const nodeTop = node.y * zoom + (Number(viewport?.y) || 0);
  const nodeW = (Number(node.width) || 0) * zoom;
  const nodeH = (Number(node.height) || 0) * zoom;
  const minLeft = padding;
  const maxLeft = Math.max(minLeft, viewW - padding - panelW);
  const clampLeft = (value) => Math.min(Math.max(Math.round(value), minLeft), maxLeft);
  const maxTop = Math.max(padding, viewH - bottomReserve - height);
  const clampTop = (value) => Math.min(Math.max(Math.round(value), padding), maxTop);
  const centeredLeft = () => clampLeft(nodeLeft + nodeW / 2 - panelW / 2);

  const belowTop = nodeTop + nodeH + gap;
  if (belowTop <= maxTop) {
    return { left: centeredLeft(), top: clampTop(belowTop), width: panelW, placement: "below" };
  }
  const aboveTop = nodeTop - gap - height;
  if (aboveTop >= padding) {
    return { left: centeredLeft(), top: clampTop(aboveTop), width: panelW, placement: "above" };
  }
  const rightLeft = nodeLeft + nodeW + gap;
  if (rightLeft + panelW <= viewW - padding) {
    return { left: Math.round(rightLeft), top: clampTop(nodeTop), width: panelW, placement: "right" };
  }
  const leftSide = nodeLeft - gap - panelW;
  if (leftSide >= padding) {
    return { left: Math.round(leftSide), top: clampTop(nodeTop), width: panelW, placement: "left" };
  }
  return { left: centeredLeft(), top: clampTop(belowTop), width: panelW, placement: "overlay" };
}
