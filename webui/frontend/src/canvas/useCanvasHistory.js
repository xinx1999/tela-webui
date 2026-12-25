import { useCallback, useRef, useState } from "react";
import { isGroupNode, syncGroupGeometry } from "./canvasModel.js";

const CANVAS_HISTORY_LIMIT = 60;

export function useCanvasHistory({
  projectRef,
  setProject,
  setSelectedIds,
  selectedIdsRef,
  setSelectedEdgeId,
  setGenNodeId,
  setTitleDraft,
}) {
  const [, setHistoryTick] = useState(0);
  const historyRef = useRef({ past: [], future: [] });

  const resetHistory = useCallback(() => {
    historyRef.current = { past: [], future: [] };
    setHistoryTick((value) => value + 1);
  }, []);

  const applySnapshot = useCallback((snapshot) => {
    projectRef.current = snapshot;
    setProject(snapshot);
    const existing = new Set((snapshot?.nodes || []).map((node) => node.id));
    setSelectedIds((previous) => {
      const next = previous.filter((id) => existing.has(id));
      selectedIdsRef.current = next;
      return next;
    });
    setSelectedEdgeId((previous) => (
      (snapshot?.edges || []).some((edge) => edge.id === previous) ? previous : ""
    ));
    setGenNodeId((previous) => (existing.has(previous) ? previous : ""));
    if (snapshot?.title !== undefined) setTitleDraft(snapshot.title || "");
  }, [projectRef, setProject, setSelectedIds, selectedIdsRef, setSelectedEdgeId, setGenNodeId, setTitleDraft]);

  const mutateProject = useCallback((updater, { record = true, skipGroupSync = false } = {}) => {
    const previous = projectRef.current;
    if (!previous) return null;
    const next = typeof updater === "function" ? updater(previous) : updater;
    if (!next || next === previous) return previous;
    if (record) {
      const history = historyRef.current;
      history.past.push(previous);
      if (history.past.length > CANVAS_HISTORY_LIMIT) history.past.shift();
      history.future = [];
      setHistoryTick((value) => value + 1);
    }
    // 分组框坐标始终跟随成员包围盒，保证框选、适应视图与落盘数据一致。
    // 拖拽中跳过分组包围盒同步，pointerup 落盘时再统一计算。
    const syncedNodes = next.nodes && !skipGroupSync && next.nodes.some(isGroupNode)
      ? syncGroupGeometry(next.nodes)
      : next.nodes;
    const finalNext = syncedNodes === next.nodes ? next : { ...next, nodes: syncedNodes };
    projectRef.current = finalNext;
    setProject(finalNext);
    return finalNext;
  }, [projectRef, setProject]);

  const pushHistorySnapshot = useCallback((snapshot) => {
    if (!snapshot || snapshot === projectRef.current) return;
    const history = historyRef.current;
    history.past.push(snapshot);
    if (history.past.length > CANVAS_HISTORY_LIMIT) history.past.shift();
    history.future = [];
    setHistoryTick((value) => value + 1);
  }, [projectRef]);

  const undo = useCallback(() => {
    const history = historyRef.current;
    const current = projectRef.current;
    if (!current || !history.past.length) return;
    const previous = history.past.pop();
    history.future.push(current);
    applySnapshot(previous);
    setHistoryTick((value) => value + 1);
  }, [applySnapshot, projectRef]);

  const redo = useCallback(() => {
    const history = historyRef.current;
    const current = projectRef.current;
    if (!current || !history.future.length) return;
    const next = history.future.pop();
    history.past.push(current);
    applySnapshot(next);
    setHistoryTick((value) => value + 1);
  }, [applySnapshot, projectRef]);

  return { historyRef, applySnapshot, mutateProject, pushHistorySnapshot, undo, redo, resetHistory };
}
