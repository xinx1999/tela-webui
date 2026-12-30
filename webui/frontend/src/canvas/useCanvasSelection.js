import { useCallback } from "react";
import { toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  buildGroup,
  dissolveGroups,
  duplicateCanvasNode,
  duplicateCanvasSubgraph,
  isGroupNode,
  removeNodes,
} from "./canvasModel.js";

/**
 * 画布选中节点操作：删除、复制/粘贴、打组/解散、复制单节点、删除连线。
 *
 * 从 CanvasPage 抽出的逻辑块；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasSelection({
  projectRef,
  selectedIdsRef,
  selectedEdgeIdRef,
  clipboardRef,
  pasteCountRef,
  setSelectedIds,
  setSelectedEdgeId,
  setGenNodeId,
  setClipboardSize,
  mutateProject,
}) {
  const { t } = useI18n();
  const deleteSelection = useCallback(() => {
    const current = projectRef.current;
    if (!current) return;
    if (selectedEdgeIdRef.current) {
      const edgeId = selectedEdgeIdRef.current;
      mutateProject({ ...current, edges: current.edges.filter((edge) => edge.id !== edgeId) });
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
      return;
    }
    const ids = selectedIdsRef.current;
    if (!ids.length) return;
    mutateProject((previous) => (previous ? removeNodes(previous, ids) : previous));
    const removed = new Set(ids);
    setSelectedIds([]);
    selectedIdsRef.current = [];
    setGenNodeId((previous) => (removed.has(previous) ? "" : previous));
  }, [mutateProject, projectRef, selectedEdgeIdRef, selectedIdsRef, setGenNodeId, setSelectedEdgeId, setSelectedIds]);

  const selectNewNodes = useCallback((ids) => {
    setSelectedIds(ids);
    selectedIdsRef.current = ids;
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
  }, [selectedEdgeIdRef, selectedIdsRef, setSelectedEdgeId, setSelectedIds]);

  const duplicateSelection = useCallback(() => {
    const current = projectRef.current;
    const ids = selectedIdsRef.current;
    if (!current || !ids.length) return;
    const { nodes: copies, edges: internalEdges } = duplicateCanvasSubgraph(
      current.nodes,
      current.edges,
      ids,
      36
    );
    if (!copies.length) return;
    mutateProject({
      ...current,
      nodes: [...current.nodes, ...copies],
      edges: [...current.edges, ...internalEdges],
    });
    selectNewNodes(copies.map((node) => node.id));
  }, [mutateProject, projectRef, selectNewNodes, selectedIdsRef]);

  const copySelection = useCallback(() => {
    const current = projectRef.current;
    const ids = selectedIdsRef.current;
    if (!current || !ids.length) return;
    // 存一份相对坐标（offset=0）的子图快照，粘贴时再整体平移。
    const clip = duplicateCanvasSubgraph(current.nodes, current.edges, ids, 0);
    if (!clip.nodes.length) return;
    clipboardRef.current = { nodes: clip.nodes, edges: clip.edges };
    pasteCountRef.current = 0;
    setClipboardSize(clip.nodes.length);
    toast(t("已复制 {n} 张卡片{edges}。", {
      n: clip.nodes.length,
      edges: clip.edges.length ? t("与 {n} 条连线", { n: clip.edges.length }) : "",
    }), "success", 3000);
  }, [clipboardRef, pasteCountRef, projectRef, selectedIdsRef, setClipboardSize, t]);

  const pasteClipboard = useCallback(() => {
    const clip = clipboardRef.current;
    const current = projectRef.current;
    if (!clip?.nodes?.length || !current) return;
    pasteCountRef.current += 1;
    const offset = 36 * pasteCountRef.current;
    const pasted = duplicateCanvasSubgraph(
      clip.nodes,
      clip.edges,
      clip.nodes.map((node) => node.id),
      offset
    );
    if (!pasted.nodes.length) return;
    mutateProject({
      ...current,
      nodes: [...current.nodes, ...pasted.nodes],
      edges: [...current.edges, ...pasted.edges],
    });
    selectNewNodes(pasted.nodes.map((node) => node.id));
    toast(t("已粘贴 {n} 张卡片{edges}。", {
      n: pasted.nodes.length,
      edges: pasted.edges.length ? t("与 {n} 条连线", { n: pasted.edges.length }) : "",
    }), "success", 3000);
  }, [clipboardRef, mutateProject, pasteCountRef, projectRef, selectNewNodes, t]);

  const duplicateNode = (node) => {
    const copy = duplicateCanvasNode(node);
    if (!copy) return;
    mutateProject((previous) => (previous ? { ...previous, nodes: [...previous.nodes, copy] } : previous));
    setSelectedIds([copy.id]);
    selectedIdsRef.current = [copy.id];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
  };

  const deleteNode = (node) => {
    mutateProject((previous) => (previous ? removeNodes(previous, [node.id]) : previous));
    setSelectedIds((previous) => previous.filter((id) => id !== node.id));
    selectedIdsRef.current = selectedIdsRef.current.filter((id) => id !== node.id);
    setGenNodeId((previous) => (previous === node.id ? "" : previous));
  };

  const groupSelection = useCallback(() => {
    const current = projectRef.current;
    const ids = selectedIdsRef.current;
    if (!current || !ids.length) {
      toast(t("先选中要打组的卡片。"), "warning", 3200);
      return;
    }
    const groupCount = current.nodes.filter(isGroupNode).length + 1;
    const built = buildGroup(current.nodes, ids, t("分组 {n}", { n: groupCount }));
    if (!built) {
      toast(t("请先选中至少一张卡片再打组。"), "warning", 3200);
      return;
    }
    mutateProject({ ...current, nodes: built.nodes });
    setSelectedIds([built.group.id]);
    selectedIdsRef.current = [built.group.id];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    setGenNodeId("");
    toast(t("已打组（{n} 张卡片），拖动分组可整体移动。", { n: built.group.group_members.length }), "success", 3600);
  }, [mutateProject, projectRef, selectedEdgeIdRef, selectedIdsRef, setGenNodeId, setSelectedEdgeId, setSelectedIds, t]);

  const dissolveGroup = useCallback((groupId) => {
    const current = projectRef.current;
    if (!current) return;
    mutateProject({ ...current, nodes: dissolveGroups(current.nodes, [groupId]) });
    setSelectedIds((previous) => {
      const next = previous.filter((id) => id !== groupId);
      selectedIdsRef.current = next;
      return next;
    });
    toast(t("已解散分组，卡片保留。"), "success", 3200);
  }, [mutateProject, projectRef, selectedIdsRef, setSelectedIds, t]);

  const dissolveSelection = useCallback(() => {
    const current = projectRef.current;
    const ids = selectedIdsRef.current;
    if (!current) return;
    const groupIds = ids.filter((id) => isGroupNode(current.nodes.find((node) => node.id === id)));
    if (!groupIds.length) {
      toast(t("没有选中分组。"), "warning", 3000);
      return;
    }
    mutateProject({ ...current, nodes: dissolveGroups(current.nodes, groupIds) });
    setSelectedIds([]);
    selectedIdsRef.current = [];
    toast(t("已解散分组，卡片保留。"), "success", 3200);
  }, [mutateProject, projectRef, selectedIdsRef, setSelectedIds, t]);

  const deleteEdge = (edgeId) => {
    mutateProject((previous) => (previous ? {
      ...previous,
      edges: previous.edges.filter((edge) => edge.id !== edgeId),
    } : previous));
    if (selectedEdgeIdRef.current === edgeId) {
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    }
  };

  const deleteSelectedEdge = useCallback(() => {
    const edgeId = selectedEdgeIdRef.current;
    const current = projectRef.current;
    if (!edgeId || !current) return;
    mutateProject({ ...current, edges: current.edges.filter((edge) => edge.id !== edgeId) });
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
  }, [mutateProject, projectRef, selectedEdgeIdRef, setSelectedEdgeId]);

  return {
    deleteSelection,
    duplicateSelection,
    copySelection,
    pasteClipboard,
    duplicateNode,
    deleteNode,
    groupSelection,
    dissolveGroup,
    dissolveSelection,
    deleteEdge,
    deleteSelectedEdge,
  };
}
