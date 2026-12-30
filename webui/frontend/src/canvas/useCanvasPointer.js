import { useCallback, useEffect, useRef } from "react";
import { toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  CANVAS_RESIZE_MAX,
  CANVAS_RESIZE_MIN,
  addEdge,
  applyGroupExit,
  clampNumber,
  groupMembersOf,
  isEffectiveEdge,
  isGroupNode,
  minimapToWorld,
  nodeAnchor,
  nodesInRect,
  normalizeRect,
  screenToWorld,
  syncGroupGeometry,
  viewportForCenter,
  zoomViewportAt,
} from "./canvasModel.js";
import { writeMinimapPref } from "./canvasStorage.js";

function groupMembershipSignature(nodes) {
  return (nodes || [])
    .filter(isGroupNode)
    .map((group) => `${group.id}:${(group.group_members || []).join(",")}`)
    .sort()
    .join("|");
}

function findByDataId(root, attr, id) {
  return Array.from(root.querySelectorAll(`[${attr}]`))
    .find((node) => node.getAttribute(attr) === id) || null;
}

function paintViewport(el, viewport) {
  if (!el) return;
  const world = el.querySelector(".canvas-world");
  const x = viewport.x || 0;
  const y = viewport.y || 0;
  const zoom = viewport.zoom || 1;
  if (world) world.style.transform = `translate(${x}px, ${y}px) scale(${zoom})`;
  el.style.backgroundPosition = `${x}px ${y}px`;
  el.style.backgroundSize = `${24 * zoom}px ${24 * zoom}px`;
}

/**
 * 画布指针交互：拖动 / 平移 / 缩放 / 选框 / 连线 / 小地图。
 * A2：pointermove 期间直接改 DOM 样式，不落 React state；pointerup/cancel 一次性
 * mutateProject 落盘并复用 drag.baseline 入历史栈，避免每帧重渲染整棵画布。
 */
export function useCanvasPointer({
  projectRef,
  canvasRef,
  minimapRef,
  genPanelRef,
  mutateProject,
  pushHistorySnapshot,
  selectedIdsRef,
  selectedEdgeIdRef,
  setSelectedIds,
  setSelectedEdgeId,
  setIsPanning,
  setMarquee,
  setConnecting,
  setStageSize,
  setGenPanelHeight,
  setShowMinimap,
  hasViewport,
  genNodeId,
  onConnectDropEmpty,
}) {
  const { t } = useI18n();
  const dragRef = useRef(null);
  const wheelBaselineRef = useRef(null);
  const wheelTimerRef = useRef(null);
  const stageSizeRef = useRef({ width: 0, height: 0 });

  const applyDragMove = useCallback((event) => {
    const drag = dragRef.current;
    const el = canvasRef.current;
    if (!drag || !el) return;
    const rect = el.getBoundingClientRect();
    const viewport = projectRef.current?.viewport || { x: 0, y: 0, zoom: 1 };

    if (drag.kind === "pan") {
      const dx = event.clientX - drag.startX;
      const dy = event.clientY - drag.startY;
      if (Math.abs(dx) + Math.abs(dy) > 2) drag.moved = true;
      if (!drag.moved) return;
      drag.pendingViewport = {
        ...viewport,
        x: Math.round((drag.origin.x + dx) * 100) / 100,
        y: Math.round((drag.origin.y + dy) * 100) / 100,
      };
      paintViewport(el, drag.pendingViewport);
    } else if (drag.kind === "minimap") {
      const mapEl = minimapRef.current;
      if (!mapEl) return;
      const mapRect = mapEl.getBoundingClientRect();
      const world = minimapToWorld(event.clientX - mapRect.left, event.clientY - mapRect.top, drag.layout);
      drag.pendingViewport = viewportForCenter(world, drag.stage.width, drag.stage.height, viewport.zoom || 1);
      drag.moved = true;
      paintViewport(el, drag.pendingViewport);
    } else if (drag.kind === "nodes") {
      const zoom = viewport.zoom || 1;
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
      drag.dx = dx;
      drag.dy = dy;
      for (const [id, origin] of drag.positions) {
        const nodeEl = findByDataId(el, "data-node-id", id);
        if (nodeEl) {
          nodeEl.style.transform = `translate(${Math.round(origin.x + dx) - origin.x}px, ${Math.round(origin.y + dy) - origin.y}px)`;
        }
      }
      for (const groupEl of drag.groupEls) {
        groupEl.style.transform = `translate(${Math.round(dx)}px, ${Math.round(dy)}px)`;
      }
    } else if (drag.kind === "resize") {
      const zoom = viewport.zoom || 1;
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
      const width = Math.round(clampNumber(drag.width + dx, CANVAS_RESIZE_MIN, CANVAS_RESIZE_MAX, drag.width));
      const height = Math.round(clampNumber(drag.height + dy, CANVAS_RESIZE_MIN, CANVAS_RESIZE_MAX, drag.height));
      drag.pendingSize = { width, height };
      const nodeEl = findByDataId(el, "data-node-id", drag.nodeId);
      if (nodeEl) {
        nodeEl.style.width = `${width}px`;
        nodeEl.style.height = `${height}px`;
      }
    } else if (drag.kind === "marquee" || drag.kind === "connect") {
      // 选框与临时连线必须渲染，用 rAF 合并到每帧一次 setState。
      drag.pendingEvent = event;
      if (drag.raf) return;
      drag.raf = window.requestAnimationFrame(() => {
        drag.raf = 0;
        const pending = drag.pendingEvent;
        const current = dragRef.current;
        if (!pending || current !== drag) return;
        if (drag.kind === "marquee") {
          const cursor = screenToWorld(pending.clientX, pending.clientY, rect, viewport);
          setMarquee(normalizeRect(drag.start, cursor));
        } else {
          const cursor = screenToWorld(pending.clientX, pending.clientY, rect, viewport);
          const hit = document.elementFromPoint(pending.clientX, pending.clientY);
          const hoverId = hit instanceof Element
            ? hit.closest("[data-node-id]")?.getAttribute("data-node-id") || ""
            : "";
          setConnecting({
            fromId: drag.fromId,
            start: drag.start,
            cursor,
            hoverId: hoverId && hoverId !== drag.fromId ? hoverId : "",
          });
        }
      });
    }
  }, [canvasRef, minimapRef, projectRef, setConnecting, setMarquee]);

  const clearDragStyles = useCallback((drag, el) => {
    if (!drag || !el) return;
    if (drag.kind === "pan" || drag.kind === "minimap") {
      const viewport = projectRef.current?.viewport || { x: 0, y: 0, zoom: 1 };
      paintViewport(el, viewport);
    } else if (drag.kind === "nodes") {
      for (const id of drag.positions.keys()) {
        const nodeEl = findByDataId(el, "data-node-id", id);
        if (nodeEl) nodeEl.style.transform = "";
      }
      for (const groupEl of drag.groupEls) groupEl.style.transform = "";
    } else if (drag.kind === "resize") {
      const nodeEl = findByDataId(el, "data-node-id", drag.nodeId);
      if (nodeEl) {
        nodeEl.style.width = "";
        nodeEl.style.height = "";
      }
    }
  }, [projectRef]);

  const handleWindowPointerUp = useCallback((event) => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    if (drag.raf) {
      window.cancelAnimationFrame(drag.raf);
      drag.raf = 0;
    }
    const el = canvasRef.current;
    // pointercancel 的 clientX/Y 可能为 0，只按最后一次有效的 pointermove 提交。
    if (event.type === "pointerup") applyDragMove(event);
    clearDragStyles(drag, el);

    if (drag.kind === "pan") {
      setIsPanning(false);
      if (drag.moved && drag.pendingViewport) {
        mutateProject((previous) => (
          previous ? { ...previous, viewport: drag.pendingViewport } : previous
        ), { record: false });
        pushHistorySnapshot(drag.baseline);
      } else {
        setSelectedIds([]);
        selectedIdsRef.current = [];
        setSelectedEdgeId("");
        selectedEdgeIdRef.current = "";
      }
    } else if (drag.kind === "marquee") {
      setMarquee(null);
      if (!el || !drag.moved) return;
      const rect = el.getBoundingClientRect();
      const viewport = projectRef.current?.viewport || { x: 0, y: 0, zoom: 1 };
      const cursor = screenToWorld(event.clientX, event.clientY, rect, viewport);
      const hitIds = nodesInRect(projectRef.current?.nodes || [], normalizeRect(drag.start, cursor));
      const next = drag.additive
        ? Array.from(new Set([...selectedIdsRef.current, ...hitIds]))
        : hitIds;
      setSelectedIds(next);
      selectedIdsRef.current = next;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    } else if (drag.kind === "nodes") {
      if (drag.moved) {
        const dx = drag.dx || 0;
        const dy = drag.dy || 0;
        const positions = drag.positions;
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: previous.nodes.map((node) => (
            positions.has(node.id)
              ? {
                  ...node,
                  x: Math.round(positions.get(node.id).x + dx),
                  y: Math.round(positions.get(node.id).y + dy),
                }
              : node
          )),
        } : previous), { record: false, skipGroupSync: true });
        pushHistorySnapshot(drag.baseline);
        // 拖的是单张/多张卡片（不是分组整体）时，检查是否被拖出了所属分组。
        if (!drag.fromGroup) {
          const movedCardIds = new Set(drag.positions.keys());
          const before = projectRef.current;
          if (before) {
            const next = applyGroupExit(before, movedCardIds, drag.baseline);
            if (next !== before) {
              const membershipChanged = groupMembershipSignature(before.nodes) !== groupMembershipSignature(next.nodes);
              mutateProject(next, { record: false, skipGroupSync: true });
              if (membershipChanged) toast(t("卡片已移出分组。"), "success", 2600);
            }
          }
        }
        // 拖动结束后一次性同步分组包围盒（拖拽中跳过）。
        mutateProject((previous) => (
          previous?.nodes?.some(isGroupNode)
            ? { ...previous, nodes: syncGroupGeometry(previous.nodes) }
            : previous
        ), { record: false });
      }
    } else if (drag.kind === "resize") {
      if (drag.moved && drag.pendingSize) {
        const { width, height } = drag.pendingSize;
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: previous.nodes.map((node) => (
            node.id === drag.nodeId ? { ...node, width, height } : node
          )),
        } : previous), { record: false });
        pushHistorySnapshot(drag.baseline);
      }
    } else if (drag.kind === "minimap") {
      if (drag.moved && drag.pendingViewport) {
        mutateProject((previous) => (
          previous ? { ...previous, viewport: drag.pendingViewport } : previous
        ), { record: false });
        pushHistorySnapshot(drag.baseline);
      }
    } else if (drag.kind === "connect") {
      setConnecting(null);
      if (event.type !== "pointerup") return;
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const targetId = hit instanceof Element
        ? hit.closest("[data-node-id]")?.getAttribute("data-node-id") || ""
        : "";
      if (!targetId) {
        onConnectDropEmpty?.({
          fromId: drag.fromId,
          clientX: event.clientX,
          clientY: event.clientY,
        });
        return;
      }
      if (targetId === drag.fromId) return;
      const current = projectRef.current;
      if (!current) return;
      const fromNode = current.nodes.find((node) => node.id === drag.fromId);
      const toNode = current.nodes.find((node) => node.id === targetId);
      if (!fromNode || !toNode) return;
      if (isGroupNode(toNode)) {
        toast(t("分组框只能作为输入连出，不能作为生成目标；请连到具体的图片或视频卡片。"), "warning", 3600);
        return;
      }
      if (!isEffectiveEdge({ from: fromNode.id, to: toNode.id }, new Map([[fromNode.id, fromNode], [toNode.id, toNode]]))) {
        toast(t("这样连不会参与生成：文本/图片/分组可连到图片或视频卡片（文本作提示词，图片作参考图或首帧，分组一次性带入组内卡片），视频卡片暂不支持作为上游。"), "warning", 5600);
        return;
      }
      const nextEdges = addEdge(current.edges, drag.fromId, targetId);
      if (nextEdges) {
        mutateProject({ ...current, edges: nextEdges });
      } else {
        toast(t("这两张卡片之间已有连线，或这样连会形成环路。"), "warning", 3200);
      }
    }
  }, [
    applyDragMove, canvasRef, clearDragStyles, mutateProject, onConnectDropEmpty,
    projectRef, pushHistorySnapshot, selectedEdgeIdRef, selectedIdsRef,
    setConnecting, setMarquee, setSelectedEdgeId, setSelectedIds, setIsPanning, t,
  ]);

  useEffect(() => {
    const onPointerMove = (event) => applyDragMove(event);
    window.addEventListener("pointermove", onPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerUp);
    return () => {
      window.removeEventListener("pointermove", onPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerUp);
    };
  }, [applyDragMove, handleWindowPointerUp]);

  // ---------- 滚轮缩放（需要 non-passive 才能阻止页面滚动） ----------
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      if (!projectRef.current) return;
      if (event.target instanceof Element && event.target.closest(
        "input, textarea, select, option, [contenteditable='true'], [data-canvas-no-zoom]"
      )) return;
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const viewport = projectRef.current.viewport || { x: 0, y: 0, zoom: 1 };
      const factor = event.deltaY < 0 ? 1.1 : 1 / 1.1;
      const next = zoomViewportAt(
        viewport,
        event.clientX - rect.left,
        event.clientY - rect.top,
        viewport.zoom * factor
      );
      if (!wheelBaselineRef.current) wheelBaselineRef.current = projectRef.current;
      if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
      wheelTimerRef.current = window.setTimeout(() => {
        if (wheelBaselineRef.current && projectRef.current?.viewport !== wheelBaselineRef.current.viewport) {
          pushHistorySnapshot(wheelBaselineRef.current);
        }
        wheelBaselineRef.current = null;
      }, 450);
      mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous), { record: false });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      el.removeEventListener("wheel", onWheel);
      if (wheelTimerRef.current) window.clearTimeout(wheelTimerRef.current);
    };
  }, [hasViewport, canvasRef, mutateProject, projectRef, pushHistorySnapshot]);

  // 生成面板高度会随提示/报错变化，量出来再决定放卡片上方还是下方。
  useEffect(() => {
    const el = genPanelRef.current;
    if (!genNodeId || !el) return undefined;
    const measure = () => {
      const nextHeight = el.offsetHeight || 330;
      setGenPanelHeight((previous) => (Math.abs(previous - nextHeight) > 1 ? nextHeight : previous));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [genNodeId, genPanelRef, setGenPanelHeight]);

  const onCanvasPointerDown = (event) => {
    if (!projectRef.current) return;
    if (event.button !== 0 && event.button !== 1) return;
    if (event.target instanceof Element && event.target.closest(
      "button, input, textarea, select, a, label, [data-canvas-no-zoom]"
    )) return;
    const el = canvasRef.current;
    if (!el) return;
    const wantMarquee = event.button === 0 && (event.ctrlKey || event.metaKey);
    const wantPan = event.button === 1 || (event.button === 0 && !wantMarquee);
    if (!wantPan && !wantMarquee) return;
    event.preventDefault();
    const baseline = projectRef.current;
    if (wantMarquee) {
      const rect = el.getBoundingClientRect();
      const start = screenToWorld(event.clientX, event.clientY, rect, baseline.viewport || { x: 0, y: 0, zoom: 1 });
      dragRef.current = { kind: "marquee", start, additive: event.shiftKey, raf: 0, pendingEvent: null };
      setMarquee({ x1: start.x, y1: start.y, x2: start.x, y2: start.y });
      return;
    }
    const viewport = baseline.viewport || { x: 0, y: 0, zoom: 1 };
    dragRef.current = {
      kind: "pan",
      startX: event.clientX,
      startY: event.clientY,
      origin: viewport,
      baseline,
      moved: false,
      pendingViewport: null,
    };
    setIsPanning(true);
  };

  const onNodePointerDown = (event, node) => {
    if (event.button !== 0) return;
    if (event.target instanceof Element && event.target.closest(
      "button, input, textarea, select, video, audio, a, label, .canvas-handle, .canvas-resize"
    )) return;
    event.stopPropagation();
    const additive = event.shiftKey || event.ctrlKey || event.metaKey;
    let nextSelected = selectedIdsRef.current;
    if (additive) {
      nextSelected = nextSelected.includes(node.id)
        ? nextSelected.filter((id) => id !== node.id)
        : [...nextSelected, node.id];
      setSelectedIds(nextSelected);
      selectedIdsRef.current = nextSelected;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
      if (!nextSelected.includes(node.id)) return;
    } else {
      if (!nextSelected.includes(node.id)) {
        nextSelected = [node.id];
        setSelectedIds(nextSelected);
        selectedIdsRef.current = nextSelected;
      }
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    }
    const current = projectRef.current;
    if (!current) return;
    const selected = new Set(nextSelected);
    const positions = new Map(
      current.nodes
        .filter((item) => selected.has(item.id))
        .map((item) => [item.id, { x: item.x, y: item.y }])
    );
    const groupEls = [];
    const el = canvasRef.current;
    if (el) {
      for (const group of current.nodes.filter(isGroupNode)) {
        const memberIds = group.group_members || [];
        // 仅当整组成员一起移动时，分组框可用同一位移实时跟随。
        if (memberIds.length && memberIds.every((id) => positions.has(id))) {
          const groupEl = findByDataId(el, "data-group-id", group.id);
          if (groupEl) groupEls.push(groupEl);
        }
      }
    }
    dragRef.current = {
      kind: "nodes",
      startX: event.clientX,
      startY: event.clientY,
      positions,
      baseline: current,
      moved: false,
      fromGroup: false,
      dx: 0,
      dy: 0,
      groupEls,
    };
  };

  const onResizePointerDown = (event, node) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const current = projectRef.current;
    if (!current) return;
    dragRef.current = {
      kind: "resize",
      nodeId: node.id,
      startX: event.clientX,
      startY: event.clientY,
      width: node.width,
      height: node.height,
      baseline: current,
      moved: false,
      pendingSize: null,
    };
  };

  const onConnectPointerDown = (event, node) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const anchor = nodeAnchor(node, "output");
    dragRef.current = { kind: "connect", fromId: node.id, start: anchor, moved: false, raf: 0, pendingEvent: null };
    setConnecting({ fromId: node.id, start: anchor, cursor: anchor, hoverId: "" });
  };

  // 拖动分组背景/标题栏：整体移动组内卡片（若还选中了其它分组/卡片也一起移动）。
  const onGroupPointerDown = (event, group) => {
    if (event.button !== 0) return;
    if (event.ctrlKey || event.metaKey) return; // 让 Ctrl/⌘ 拖动走框选
    if (event.target instanceof Element && event.target.closest("button")) return;
    event.stopPropagation();
    const current = projectRef.current;
    if (!current) return;
    const additive = event.shiftKey;
    let nextSelected = selectedIdsRef.current;
    if (additive) {
      nextSelected = nextSelected.includes(group.id)
        ? nextSelected.filter((id) => id !== group.id)
        : [...nextSelected, group.id];
      setSelectedIds(nextSelected);
      selectedIdsRef.current = nextSelected;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
      if (!nextSelected.includes(group.id)) return;
    } else if (!nextSelected.includes(group.id)) {
      nextSelected = [group.id];
      setSelectedIds(nextSelected);
      selectedIdsRef.current = nextSelected;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    }
    const movingIds = new Set([group.id]);
    for (const id of nextSelected) {
      movingIds.add(id);
      const node = current.nodes.find((item) => item.id === id);
      if (isGroupNode(node)) {
        for (const member of groupMembersOf(node, current.nodes)) movingIds.add(member.id);
      }
    }
    const positions = new Map(
      current.nodes
        .filter((item) => movingIds.has(item.id))
        .map((item) => [item.id, { x: item.x, y: item.y }])
    );
    const groupEls = [];
    const el = canvasRef.current;
    if (el) {
      for (const item of current.nodes.filter(isGroupNode)) {
        if (!movingIds.has(item.id)) continue;
        const groupEl = findByDataId(el, "data-group-id", item.id);
        if (groupEl) groupEls.push(groupEl);
      }
    }
    dragRef.current = {
      kind: "nodes",
      startX: event.clientX,
      startY: event.clientY,
      positions,
      baseline: current,
      moved: false,
      fromGroup: true,
      dx: 0,
      dy: 0,
      groupEls,
    };
  };

  const onMinimapPointerDown = (event, minimap) => {
    if (event.button !== 0 || !minimap || !projectRef.current) return;
    event.stopPropagation();
    event.preventDefault();
    const mapEl = minimapRef.current;
    const el = canvasRef.current;
    const current = projectRef.current;
    if (!mapEl || !el) return;
    const mapRect = mapEl.getBoundingClientRect();
    const stageRect = el.getBoundingClientRect();
    const stage = {
      width: stageSizeRef.current.width || stageRect.width || 1,
      height: stageSizeRef.current.height || stageRect.height || 1,
    };
    const layout = minimap.layout;
    const world = minimapToWorld(event.clientX - mapRect.left, event.clientY - mapRect.top, layout);
    const next = viewportForCenter(world, stage.width, stage.height, current.viewport?.zoom || 1);
    mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous), { record: false });
    dragRef.current = { kind: "minimap", layout, stage, baseline: current, moved: false, pendingViewport: next };
  };

  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const measure = () => {
      stageSizeRef.current = { width: el.clientWidth, height: el.clientHeight };
      setStageSize({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasViewport, canvasRef, setStageSize]);

  const toggleMinimap = () => {
    setShowMinimap((previous) => {
      const next = !previous;
      writeMinimapPref(next);
      return next;
    });
  };

  return {
    dragRef,
    onCanvasPointerDown,
    onNodePointerDown,
    onResizePointerDown,
    onConnectPointerDown,
    onGroupPointerDown,
    onMinimapPointerDown,
    toggleMinimap,
  };
}
