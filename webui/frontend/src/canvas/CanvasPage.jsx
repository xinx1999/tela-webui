import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import "../styles/canvas-gen.css";
import "../styles/styles.canvas.css";
import { useI18n } from "../i18n/i18n.jsx";
import { shortName, toast } from "../shared/api.js";
import { CanvasNodeCard } from "./CanvasNodeCard.jsx";
import { FINAL_JOB_STATUSES, JOB_STATUS_LABELS } from "./canvasNodeStatus.js";
import { readLastOptions, readMinimapPref } from "./canvasStorage.js";
import { useCanvasHistory } from "./useCanvasHistory.js";
import { useCanvasJobsSync } from "./useCanvasJobsSync.js";
import { useCanvasPointer } from "./useCanvasPointer.js";
import { useCanvasPersistence } from "./useCanvasPersistence.js";
import { useCanvasGeneration } from "./useCanvasGeneration.js";
import { useCanvasSelection } from "./useCanvasSelection.js";
import { useCanvasNodes } from "./useCanvasNodes.js";
import { useCanvasProjects } from "./useCanvasProjects.js";
import { useCanvasAi } from "./useCanvasAi.js";
import { CanvasToolbar, CanvasZoomControls } from "./CanvasToolbar.jsx";
import { CanvasMinimap } from "./CanvasMinimap.jsx";
import { CanvasGenPanel } from "./CanvasGenPanel.jsx";
import { CanvasHelpDialog } from "./CanvasHelpDialog.jsx";
import { CanvasImageLightbox } from "./CanvasImageLightbox.jsx";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { LibraryAssetPicker } from "../library/LibraryAssetPicker.jsx";
import { PromptViewer } from "../ui/PromptViewer.jsx";
import { formatUpdatedAt } from "../drama/dramaParts.jsx";
import {
  CANVAS_MINIMAP_HEIGHT,
  CANVAS_MINIMAP_WIDTH,
  clampNumber,
  edgeMidpoint,
  edgePath,
  fitViewport,
  genPanelPosition,
  groupBounds,
  groupMembersOf,
  isEffectiveEdge,
  isGroupNode,
  minimapLayout,
  orderedUpstreamImageNodes,
  patchCanvasNode,
  screenToWorld,
  upstreamNodeIds,
  upstreamPrompt,
  viewportWorldRect,
  zoomViewportAt,
} from "./canvasModel.js";
import {
  resolveCanvasMentions,
} from "./canvasMentions.js";
import {
  canvasCheckpointGroups,
  canvasPresetSummary,
  isCheckpointAllowedForMode,
  resolveCanvasImagePreset,
  resolveCanvasVideoMode,
  resolveCanvasVideoPreset,
} from "./canvasPayload.js";

const EMPTY_VIEWPORT = { x: 0, y: 0, zoom: 1 };
const EMPTY_ARRAY = [];

function formatZoom(zoom) {
  return `${Math.round(clampNumber(zoom, 0, 99, 1) * 100)}%`;
}

export function CanvasPage({
  refreshKey = 0,
  jobs = [],
  models = {},
  onReuseJob,
  onRefreshJobs,
  active = false,
}) {
  const { t } = useI18n();
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState("");
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [saveState, setSaveState] = useState({ status: "saved", error: "" });
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [genNodeId, setGenNodeId] = useState("");
  const [lightbox, setLightbox] = useState(null);
  const [promptPreview, setPromptPreview] = useState("");
  const [busyNodeId, setBusyNodeId] = useState("");
  const [canvasAi, setCanvasAi] = useState({ busyId: "", suggestion: null });
  const [picker, setPicker] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState("");
  const [marquee, setMarquee] = useState(null);
  const [connecting, setConnecting] = useState(null);
  const [connectMenu, setConnectMenu] = useState(null);
  const [isPanning, setIsPanning] = useState(false);
  const [showMinimap, setShowMinimap] = useState(() => readMinimapPref());
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [renamingNodeId, setRenamingNodeId] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [genPanelHeight, setGenPanelHeight] = useState(330);
  const [clipboardSize, setClipboardSize] = useState(0);
  // 列表 / 详情：进入时若最近使用过的画布还在列表里就直接进详情，否则先显示列表。
  const [mode, setMode] = useState("list");
  const [renamingListId, setRenamingListId] = useState("");
  const [listRenameDraft, setListRenameDraft] = useState("");
  const [failedMedia, setFailedMedia] = useState({});
  const [helpOpen, setHelpOpen] = useState(false);

  const projectRef = useRef(null);
  const savedSnapshotRef = useRef(null);
  const skipSaveRef = useRef(true);
  const canvasRef = useRef(null);
  const minimapRef = useRef(null);
  const fileInputRef = useRef(null);
  const importInputRef = useRef(null);
  const uploadTargetRef = useRef("");
  const textBaselineRef = useRef(null);
  const submittingRef = useRef(false);
  const selectedIdsRef = useRef([]);
  const selectedEdgeIdRef = useRef("");
  const nodeActionsRef = useRef({});
  const genPanelRef = useRef(null);
  const connectMenuRef = useRef(null);
  const skipRenameCommitRef = useRef(false);
  const renameDraftRef = useRef("");
  const listRenameDraftRef = useRef("");
  const lastOptionsRef = useRef(null);
  const clipboardRef = useRef(null);
  const pasteCountRef = useRef(0);
  const initializedRef = useRef(false);

  selectedIdsRef.current = selectedIds;
  selectedEdgeIdRef.current = selectedEdgeId;
  if (lastOptionsRef.current === null) lastOptionsRef.current = readLastOptions();

  const {
    historyRef, mutateProject, pushHistorySnapshot, undo, redo, resetHistory,
  } = useCanvasHistory({
    projectRef, setProject, setSelectedIds, selectedIdsRef,
    setSelectedEdgeId, setGenNodeId, setTitleDraft,
  });

  const jobById = useCanvasJobsSync({ jobs, projectRef, project, mutateProject });

  const handleConnectDropEmpty = useCallback(({ fromId, clientX, clientY }) => {
    const current = projectRef.current;
    const el = canvasRef.current;
    if (!current || !el) return;
    const fromNode = current.nodes?.find((node) => node.id === fromId);
    if (!fromNode) return;
    if (fromNode.type !== "text" && fromNode.type !== "image" && !isGroupNode(fromNode)) {
      toast(t("视频卡片暂不支持作为上游输入，请从文本、图片或分组连出。"), "warning", 4200);
      return;
    }
    const world = screenToWorld(
      clientX,
      clientY,
      el.getBoundingClientRect(),
      current.viewport || EMPTY_VIEWPORT,
    );
    setConnectMenu({
      fromId,
      clientX,
      clientY,
      worldX: world.x,
      worldY: world.y,
    });
  }, [t]);

  const pointer = useCanvasPointer({
    projectRef, canvasRef, minimapRef, genPanelRef,
    mutateProject, pushHistorySnapshot,
    selectedIdsRef, selectedEdgeIdRef,
    setSelectedIds, setSelectedEdgeId,
    setIsPanning, setMarquee, setConnecting,
    setStageSize, setGenPanelHeight, setShowMinimap,
    hasViewport: Boolean(projectId), genNodeId,
    onConnectDropEmpty: handleConnectDropEmpty,
  });
  const {
    onCanvasPointerDown, onNodePointerDown, onResizePointerDown,
    onConnectPointerDown, onGroupPointerDown, onMinimapPointerDown, toggleMinimap,
  } = pointer;

  // ---------- 服务端保存 ----------  // ---------- 服务端保存 ----------
  const savingRef = useRef(false);
  const queuedProjectRef = useRef(null);
  const saveWaitersRef = useRef([]);

  const {
    persistProject,
    flushPendingSave,
    selectProject,
  } = useCanvasPersistence({
    refreshKey,
    projectRef,
    savedSnapshotRef,
    skipSaveRef,
    savingRef,
    queuedProjectRef,
    saveWaitersRef,
    initializedRef,
    project,
    setProjects,
    setProject,
    setProjectId,
    setTitleDraft,
    setSaveState,
    setSelectedIds,
    setSelectedEdgeId,
    setGenNodeId,
    setConnecting,
    setMarquee,
    setPicker,
    setBusyNodeId,
    setFailedMedia,
    setRenamingNodeId,
    setRenameDraft,
    setRenamingListId,
    setListRenameDraft,
    setLoading,
    setMode,
    selectedIdsRef,
    selectedEdgeIdRef,
    renameDraftRef,
    listRenameDraftRef,
    textBaselineRef,
    resetHistory,
  });

  // ---------- 任务状态回填 ----------
  useEffect(() => {
    const current = projectRef.current;
    if (!current?.nodes?.length) return;
    let changed = false;
    const nodes = current.nodes.map((node) => {
      if (!node.job_id || FINAL_JOB_STATUSES.has(node.job_status)) return node;
      const job = jobById.get(node.job_id);
      if (!job) return node;
      if (FINAL_JOB_STATUSES.has(job.status)) {
        changed = true;
        if (job.status === "completed" && job.output_url) {
          const media = node.type === "video" ? "video" : "image";
          return {
            ...node,
            job_status: "completed",
            error: "",
            asset: {
              kind: "job",
              media,
              path: "",
              url: job.output_url,
              name: job.title || `${job.id}${job.output_extension || ""}`,
              source_job_id: job.id,
            },
          };
        }
        return {
          ...node,
          job_status: job.status,
          error: job.error || (job.status === "canceled" ? "已取消" : "生成失败"),
        };
      }
      const nextStatus = job.status === "running" ? "running" : "queued";
      if (node.job_status === nextStatus) return node;
      changed = true;
      return { ...node, job_status: nextStatus };
    });
    if (changed) mutateProject({ ...current, nodes }, { record: false });
  }, [jobById, mutateProject]);

  const {
    beginTextEdit,
    endTextEdit,
    beginRename,
    changeRename,
    cancelRename,
    commitRename,
    defaultNodeOptions,
    addBlankNode,
    addConnectedNode,
    openPicker,
    handleAdopted,
    handleFilesPicked,
  } = useCanvasNodes({
    projectRef,
    canvasRef,
    textBaselineRef,
    skipRenameCommitRef,
    renameDraftRef,
    selectedIdsRef,
    selectedEdgeIdRef,
    uploadTargetRef,
    lastOptionsRef,
    setRenamingNodeId,
    setRenameDraft,
    setSelectedIds,
    setSelectedEdgeId,
    setGenNodeId,
    setPicker,
    picker,
    setFailedMedia,
    pushHistorySnapshot,
    mutateProject,
    models,
  });

  const {
    openGeneration,
    updateGenPrompt,
    updateGenOption,
    submitGeneration,
    retryGeneration,
    runUpscale,
    refinePreview,
    discardPreview,
    cancelNodeJob,
    reuseNodeJob,
  } = useCanvasGeneration({
    projectRef,
    selectedIdsRef,
    selectedEdgeIdRef,
    submittingRef,
    lastOptionsRef,
    setGenNodeId,
    setSelectedIds,
    setSelectedEdgeId,
    setBusyNodeId,
    jobById,
    mutateProject,
    flushPendingSave,
    models,
    onReuseJob,
    onRefreshJobs,
    defaultNodeOptions,
  });

  // 视频节点开启「生成后自动超分」且成片完成时，自动派生一张超分卡片并连线。
  useEffect(() => {
    const current = projectRef.current;
    if (!current?.nodes?.length) return;
    const target = current.nodes.find((node) => {
      if (
        node.type !== "video"
        || !node.options?.auto_upscale
        || node.job_status !== "completed"
        || !node.asset
        || node.auto_upscale_spawned
      ) return false;
      const job = node.job_id ? jobById.get(node.job_id) : null;
      // 一采预览只是低步数草稿：等二采精修成片生成后再派生超分卡片，避免把 GPU 花在预览上。
      return !job?.preview_state;
    });
    if (!target) return;
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: patchCanvasNode(previous.nodes, target.id, { auto_upscale_spawned: true }),
    } : previous), { record: false });
    runUpscale(target.id, { allowAuto: true });
  }, [jobById, mutateProject, runUpscale]);

  const {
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
  } = useCanvasSelection({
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
  });

  // ---------- 视图操作 ----------
  const zoomBy = (factor) => {
    const current = projectRef.current;
    const el = canvasRef.current;
    if (!current || !el) return;
    const rect = el.getBoundingClientRect();
    const viewport = current.viewport || { x: 0, y: 0, zoom: 1 };
    const next = zoomViewportAt(viewport, rect.width / 2, rect.height / 2, viewport.zoom * factor);
    mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous));
  };

  const fitAll = () => {
    const current = projectRef.current;
    const el = canvasRef.current;
    if (!current || !el) return;
    const rect = el.getBoundingClientRect();
    const next = fitViewport(current.nodes || [], rect.width, rect.height, 90);
    mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous));
  };

  const resetView = () => {
    mutateProject((previous) => (previous ? { ...previous, viewport: { x: 0, y: 0, zoom: 1 } } : previous));
  };

  const {
    commitTitle,
    createProject,
    exportCanvas,
    handleImportPicked,
    onSwitchProject,
    confirmDeleteProject,
    retrySave,
    showProjectList,
    commitListRename,
    deleteListProject,
  } = useCanvasProjects({
    projectRef,
    savedSnapshotRef,
    listRenameDraftRef,
    projectId,
    creating,
    projects,
    titleDraft,
    setTitleDraft,
    setCreating,
    setProjects,
    setConfirmDelete,
    setRenamingListId,
    setListRenameDraft,
    setConfirmDeleteListId,
    setProject,
    flushPendingSave,
    selectProject,
    persistProject,
    mutateProject,
  });

  // ---------- 键盘快捷键 ----------
  useEffect(() => {
    if (!active) return undefined;
    const onKeyDown = (event) => {
      const target = event.target;
      const typing = target instanceof HTMLElement && (
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName) || target.isContentEditable
      );
      if (typing) return;
      if (helpOpen) return;
      // 列表模式（还没有进入某张画布）时，快捷键与选择操作都不生效。
      if (!projectRef.current) return;
      if (picker || confirmDelete || lightbox || promptPreview) return;
      const mod = event.ctrlKey || event.metaKey;
      const key = String(event.key || "").toLowerCase();
      if ((event.key === "?" || key === "f1") && !mod) {
        event.preventDefault();
        setHelpOpen(true);
        return;
      }
      if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && key === "y") {
        event.preventDefault();
        redo();
        return;
      }
      if (mod && key === "g") {
        event.preventDefault();
        if (event.shiftKey) dissolveSelection();
        else groupSelection();
        return;
      }
      if (mod && key === "d") {
        event.preventDefault();
        duplicateSelection();
        return;
      }
      if (mod && key === "c" && selectedIdsRef.current.length) {
        event.preventDefault();
        copySelection();
        return;
      }
      if (mod && key === "v" && clipboardRef.current?.nodes?.length) {
        event.preventDefault();
        pasteClipboard();
        return;
      }
      if (mod && key === "a") {
        event.preventDefault();
        const ids = (projectRef.current?.nodes || []).map((node) => node.id);
        setSelectedIds(ids);
        selectedIdsRef.current = ids;
        setSelectedEdgeId("");
        selectedEdgeIdRef.current = "";
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        deleteSelection();
        return;
      }
      if (event.key === "Escape") {
        setSelectedIds([]);
        selectedIdsRef.current = [];
        setSelectedEdgeId("");
        selectedEdgeIdRef.current = "";
        setConnecting(null);
        setMarquee(null);
        setGenNodeId("");
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active, helpOpen, picker, confirmDelete, lightbox, promptPreview, undo, redo, duplicateSelection, copySelection, pasteClipboard, deleteSelection, groupSelection, dissolveSelection]);

  // 拖线松手在空白处后，自动弹出的「新建并连接」菜单：点外部或 Esc 关闭。
  useEffect(() => {
    if (!connectMenu) return undefined;
    const onPointerDown = (event) => {
      if (connectMenuRef.current?.contains(event.target)) return;
      setConnectMenu(null);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") setConnectMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [connectMenu]);

  const finishConnectMenu = (type) => {
    const menu = connectMenu;
    setConnectMenu(null);
    if (!menu) return;
    addConnectedNode(menu.fromId, type, menu.worldX, menu.worldY);
  };

  // ---------- 派生数据 ----------
  const viewport = project?.viewport || EMPTY_VIEWPORT;
  const nodes = project?.nodes || EMPTY_ARRAY;
  const edges = project?.edges || EMPTY_ARRAY;
  const nodeMap = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const groupNodes = useMemo(() => nodes.filter(isGroupNode), [nodes]);
  const cardNodes = useMemo(() => nodes.filter((node) => !isGroupNode(node)), [nodes]);
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedGroupCount = selectedIds.filter((id) => isGroupNode(nodeMap.get(id))).length;
  const selectedCardIds = selectedIds.filter((id) => {
    const node = nodeMap.get(id);
    return node && !isGroupNode(node);
  });
  const genNode = useMemo(
    () => (genNodeId ? nodes.find((node) => node.id === genNodeId) || null : null),
    [nodes, genNodeId]
  );
  const genUpstream = useMemo(() => {
    if (!genNode || !project) {
      return { images: [], imageNodes: [], textNodes: [], textCount: 0, textPrompt: "" };
    }
    const imageNodes = orderedUpstreamImageNodes(
      nodes,
      edges,
      genNode.id,
      genNode.options?.ref_order
    );
    const orderedIds = upstreamNodeIds(edges, genNode.id, nodes);
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const textNodes = orderedIds
      .map((id) => byId.get(id))
      .filter((node) => node && node.type === "text" && String(node.text || "").trim());
    const textPrompt = upstreamPrompt(nodes, edges, genNode.id);
    return {
      images: imageNodes.map((node) => node.asset),
      imageNodes,
      textNodes,
      textCount: textNodes.length,
      textPrompt,
    };
  }, [genNode, project, nodes, edges]);

  // @ 引用解析预览：用于在面板上提示失效引用，以及统计显式引用的图片数。
  const genMentionInfo = useMemo(() => {
    if (!genNode || (genNode.type !== "image" && genNode.type !== "video")) {
      return { ignoredTokens: [], explicitCount: 0 };
    }
    const resolved = resolveCanvasMentions({
      prompt: String(genNode.prompt || ""),
      mentions: genNode.options?.mentions,
      nodes,
      edges,
      nodeId: genNode.id,
      targetType: genNode.type,
      videoMode: resolveCanvasVideoMode(genNode.options?.gen_mode, genUpstream.imageNodes.length),
    });
    return {
      ignoredTokens: resolved.ignoredTokens,
      explicitCount: resolved.hasExplicitImages ? resolved.imageNodes.length : 0,
    };
  }, [genNode, nodes, edges, genUpstream.imageNodes.length]);

  // 显式覆盖上游图片顺序：存成完整的节点 id 数组，新增连线会自动追加在末尾。
  const setRefOrder = (nodeId, ids) => updateGenOption(nodeId, { ref_order: ids });
  const moveRefImage = (nodeId, delta) => {
    if (!genNode) return;
    const ids = genUpstream.imageNodes.map((node) => node.id);
    const index = ids.indexOf(nodeId);
    const target = index + delta;
    if (index < 0 || target < 0 || target >= ids.length) return;
    const next = [...ids];
    next.splice(index, 1);
    next.splice(target, 0, nodeId);
    setRefOrder(genNode.id, next);
  };
  const setFirstRefImage = (nodeId) => {
    if (!genNode) return;
    const ids = genUpstream.imageNodes.map((node) => node.id);
    if (!ids.includes(nodeId) || ids[0] === nodeId) return;
    setRefOrder(genNode.id, [nodeId, ...ids.filter((id) => id !== nodeId)]);
  };

  const genVideoMode = resolveCanvasVideoMode(genNode?.options?.gen_mode, genUpstream.images.length);

  const { runCanvasAiPrompt } = useCanvasAi({
    projectRef,
    genNode,
    canvasAi,
    setCanvasAi,
  });

  const genMeta = useMemo(() => {
    if (!genNode) return null;
    try {
      const checkpoint = genNode.options?.checkpoint || "";
      const steps = genNode.options?.steps || "";
      if (genNode.type === "image") {
        const preset = resolveCanvasImagePreset(models, { checkpoint, steps });
        return {
          label: shortName(preset.base.path || preset.base.name || "", 34),
          fullLabel: preset.base.path || preset.base.name || "",
          precision: preset.precision,
          steps: preset.steps,
          summary: canvasPresetSummary(models, preset, t),
        };
      }
      const imageCount = genUpstream.images.length;
      const preset = resolveCanvasVideoPreset(models, genVideoMode, { checkpoint, steps });
      const modeLabel = genVideoMode === "ref2va"
        ? t("多图参考 · {n} 张", { n: imageCount })
        : genVideoMode === "t2va"
          ? t("文生视频")
          : imageCount >= 2 ? t("首尾帧生视频") : imageCount === 1 ? t("首帧生视频") : t("文生视频");
      return {
        label: shortName(preset.base.path || preset.base.name || "", 34),
        fullLabel: preset.base.path || preset.base.name || "",
        modeLabel,
        precision: preset.precision,
        steps: preset.steps,
        summary: canvasPresetSummary(models, preset, t),
      };
    } catch (error) {
      return { error: t(error.message) };
    }
  }, [genNode, genUpstream, genVideoMode, models, t]);

  const genAutoModel = useMemo(() => {
    if (!genNode) return { label: t("自动预设"), fullPath: "" };
    try {
      const steps = genNode.options?.steps || "";
      const preset = genNode.type === "image"
        ? resolveCanvasImagePreset(models, { steps })
        : resolveCanvasVideoPreset(models, genVideoMode, { steps });
      const fullPath = preset.base.path || preset.base.name || t("自动预设");
      return { label: t(shortName(fullPath, 28)), fullPath };
    } catch {
      return { label: t("自动预设"), fullPath: "" };
    }
  }, [genNode, genVideoMode, models, t]);

  const genCheckpointMode = genNode?.type === "image" ? "image" : "video";
  const genVideoModeArg = genNode?.type === "image" ? "" : genVideoMode;
  const genCheckpointGroups = useMemo(
    () => canvasCheckpointGroups(models?.checkpoints || [], genCheckpointMode, genVideoModeArg, t),
    [models, genCheckpointMode, genVideoModeArg, t]
  );
  const genCheckpointMismatch = Boolean(
    genNode?.options?.checkpoint
    && !isCheckpointAllowedForMode(genNode.options.checkpoint, models, genCheckpointMode, genVideoModeArg)
  );

  const canUndo = historyRef.current.past.length > 0;
  const canRedo = historyRef.current.future.length > 0;
  const zoom = viewport.zoom || 1;
  const worldStyle = {
    transform: `translate(${viewport.x || 0}px, ${viewport.y || 0}px) scale(${zoom})`,
  };
  const viewportStyle = {
    backgroundSize: `${24 * zoom}px ${24 * zoom}px`,
    backgroundPosition: `${viewport.x || 0}px ${viewport.y || 0}px`,
  };
  // 小地图布局只按卡片包围盒计算，平移/拖动小地图时映射保持稳定。
  const minimap = useMemo(() => {
    if (!showMinimap || !project) return null;
    const layout = minimapLayout(cardNodes, null, CANVAS_MINIMAP_WIDTH, CANVAS_MINIMAP_HEIGHT, 8);
    return {
      layout,
      viewRect: viewportWorldRect(viewport, stageSize.width, stageSize.height),
    };
  }, [showMinimap, project, cardNodes, viewport, stageSize]);

  // 生成面板跟随选中卡片：放在卡片上方/下方或侧边，缩放、平移、拖动卡片时实时跟随。
  const genPanelPos = useMemo(() => {
    if (!genNode) return null;
    const stage = stageSize.width > 0 && stageSize.height > 0 ? stageSize : { width: 900, height: 600 };
    return genPanelPosition(genNode, viewport, stage, { height: genPanelHeight });
  }, [genNode, viewport, stageSize, genPanelHeight]);

  const renderNodeJobState = (node) => {
    if (!node.job_id) return null;
    const job = jobById.get(node.job_id);
    const rawStatus = job?.status || node.job_status;
    if (FINAL_JOB_STATUSES.has(rawStatus)) return null;
    if (FINAL_JOB_STATUSES.has(node.job_status)) return null;
    const progress = Number(job?.progress);
    return {
      label: t(JOB_STATUS_LABELS[rawStatus] || "排队中"),
      percent: Number.isFinite(progress) && progress > 0 ? Math.round(progress) : null,
      job,
    };
  };

  const genJobState = genNode ? renderNodeJobState(genNode) : null;

  nodeActionsRef.current = {
    onNodePointerDown,
    onResizePointerDown,
    onConnectPointerDown,
    openGeneration,
    previewImage: (image) => setLightbox(image),
    viewPrompt: (nodeId) => {
      const node = projectRef.current?.nodes.find((item) => item.id === nodeId);
      if (node?.prompt) setPromptPreview(node.prompt);
    },
    runUpscale,
    refinePreview: (node) => refinePreview(node),
    discardPreview: (node) => discardPreview(node),
    retryNode: retryGeneration,
    reuseNodeJob,
    cancelNodeJob,
    pickAsset: openPicker,
    uploadToNode: (nodeId) => {
      uploadTargetRef.current = nodeId;
      fileInputRef.current?.click();
    },
    duplicateNode,
    deleteNode,
    changeText: (nodeId, value) => {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, { text: value }),
      } : previous), { record: false });
    },
    beginTextEdit,
    endTextEdit,
    beginRename,
    changeRename,
    commitRename,
    cancelRename,
    mediaError: (url) => setFailedMedia((previous) => ({ ...previous, [url]: true })),
  };

  const connectingFrom = connecting ? nodeMap.get(connecting.fromId) : null;

  return (
    <div className="canvas-page">
      <header className="canvas-topbar">
        <div className="canvas-topbar-main">
          <div>
            <span className="eyebrow">INFINITE CANVAS</span>
            <div className="canvas-project-row">
              {project && projects.length > 1 ? (
                <select
                  className="canvas-project-select"
                  value={projectId}
                  onChange={onSwitchProject}
                  disabled={creating}
                  aria-label={t("切换画布项目")}
                >
                  {projects.map((item) => (
                    <option key={item.id} value={item.id}>{item.title || t("未命名画布")}</option>
                  ))}
                </select>
              ) : null}
              {project ? (
                <input
                  className="canvas-title-input"
                  value={titleDraft}
                  maxLength={120}
                  aria-label={t("画布名称")}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onBlur={commitTitle}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") event.currentTarget.blur();
                    if (event.key === "Escape") {
                      setTitleDraft(projectRef.current?.title || "");
                      event.currentTarget.blur();
                    }
                  }}
                />
              ) : null}
            </div>
          </div>
        </div>
        <div className="canvas-topbar-actions">
          {project ? (
            <button type="button" className="mini-button" onClick={showProjectList}>
              {t("← 画布列表")}
            </button>
          ) : null}
          <button type="button" className="mini-button accent-outline" onClick={createProject} disabled={creating}>
            {creating ? t("新建中…") : t("＋ 新建画布")}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => importInputRef.current?.click()}
            disabled={creating}
            title={t("从 JSON 备份导入为新画布")}
          >
            {t("导入 JSON")}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => setHelpOpen(true)}
            title={t("查看画布快捷键与节点手册 (?)")}
          >
            {t("? 帮助")}
          </button>
          {project ? (
            <>
              <button
                type="button"
                className="mini-button danger-outline"
                onClick={() => setConfirmDelete(true)}
              >
                {t("删除画布")}
              </button>
              <button
                type="button"
                className="canvas-save-chip"
                data-state={saveState.status}
                onClick={saveState.status === "error" ? retrySave : undefined}
                title={saveState.status === "error" ? t("点击重试保存") : t("画布自动保存到本机")}
              >
                {saveState.status === "saved" ? t("已保存") : null}
                {saveState.status === "pending" ? t("待保存…") : null}
                {saveState.status === "saving" ? t("保存中…") : null}
                {saveState.status === "error" ? t("保存失败 · 点击重试") : null}
              </button>
            </>
          ) : null}
        </div>
      </header>

      <div className="canvas-stage">
        {loading ? (
          <div className="canvas-empty-state" role="status">
            <span className="view-loading-spinner" aria-hidden="true" />
            <strong>{t("正在加载画布…")}</strong>
          </div>
        ) : mode === "list" ? (
          <div className="canvas-project-list">
            <div className="canvas-project-list-head">
              <span className="eyebrow">INFINITE CANVAS</span>
              <strong>{t("画布项目")}</strong>
              <p>{t("点击任意画布进入工作区；最近使用过的会自动直接进入。")}</p>
            </div>
            {projects.length ? (
              <div className="canvas-project-grid">
                {projects.map((item) => {
                  const cardCount = (item.nodes || []).filter((node) => !isGroupNode(node)).length;
                  const groupCount = (item.nodes || []).filter(isGroupNode).length;
                  const isRenaming = renamingListId === item.id;
                  return (
                    <div
                      key={item.id}
                      className={`canvas-project-item${isRenaming ? " renaming" : ""}`}
                      role="button"
                      tabIndex={0}
                      aria-label={t("进入画布 {name}", { name: item.title || t("未命名画布") })}
                      onClick={() => {
                        const flushed = flushPendingSave();
                        selectProject(item);
                        if (flushed instanceof Promise) flushed.catch(() => {});
                      }}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          selectProject(item);
                        }
                      }}
                    >
                      <div className="canvas-project-item-head">
                        {isRenaming ? (
                          <input
                            className="canvas-project-item-title-input"
                            value={listRenameDraft}
                            maxLength={120}
                            aria-label={t("画布名称")}
                            autoFocus
                            onFocus={(event) => event.currentTarget.select()}
                            onChange={(event) => {
                              listRenameDraftRef.current = event.target.value;
                              setListRenameDraft(event.target.value);
                            }}
                            onBlur={() => commitListRename(item)}
                            onKeyDown={(event) => {
                              event.stopPropagation();
                              if (event.key === "Enter") event.currentTarget.blur();
                              if (event.key === "Escape") {
                                listRenameDraftRef.current = "";
                                setRenamingListId("");
                                setListRenameDraft("");
                                event.currentTarget.blur();
                              }
                            }}
                            onClick={(event) => event.stopPropagation()}
                            onPointerDown={(event) => event.stopPropagation()}
                          />
                        ) : (
                          <span
                            className="canvas-project-item-title"
                            title={t("{title}（双击重命名）", { title: item.title || t("未命名画布") })}
                            onClick={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => {
                              event.stopPropagation();
                              listRenameDraftRef.current = item.title || "";
                              setRenamingListId(item.id);
                              setListRenameDraft(item.title || "");
                            }}
                          >
                            {item.title || t("未命名画布")}
                          </span>
                        )}
                        <div className="canvas-project-item-actions">
                          <button
                            type="button"
                            className="mini-button danger-outline"
                            onClick={(event) => {
                              event.stopPropagation();
                              setConfirmDeleteListId(item.id);
                            }}
                          >
                            {t("删除")}
                          </button>
                        </div>
                      </div>
                      <div className="canvas-project-item-meta">
                        {t("{n} 张卡片{groups}", {
                          n: cardCount,
                          groups: groupCount > 0 ? t(" · {n} 个分组", { n: groupCount }) : "",
                        })}
                        {" · "}
                        {item.updated_at ? t("更新 {time}", { time: formatUpdatedAt(item.updated_at, t) }) : t("未记录时间")}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="canvas-empty-state">
                <div className="canvas-empty-card">
                  <svg className="canvas-empty-art" viewBox="0 0 260 128" aria-hidden="true">
                    <defs>
                      <pattern id="canvas-empty-dots" width="14" height="14" patternUnits="userSpaceOnUse">
                        <circle cx="2" cy="2" r="0.9" fill="rgba(148, 163, 184, 0.2)" />
                      </pattern>
                    </defs>
                    <rect x="1" y="1" width="258" height="126" rx="10" fill="url(#canvas-empty-dots)" stroke="rgba(148, 163, 184, 0.12)" />
                    <path d="M 96 46 C 122 46, 126 84, 156 84" fill="none" stroke="rgba(63, 224, 180, 0.55)" strokeWidth="1.6" strokeLinecap="round" />
                    <path d="M 96 46 C 122 46, 126 84, 156 84" fill="none" stroke="rgba(63, 224, 180, 0.16)" strokeWidth="5" strokeLinecap="round" />
                    <path d="M 138 36 C 152 36, 152 36, 166 36" fill="none" stroke="rgba(148, 163, 184, 0.28)" strokeWidth="1.2" strokeDasharray="3 3" />
                    <g>
                      <rect x="24" y="24" width="72" height="44" rx="7" fill="#0e171d" stroke="rgba(148, 163, 184, 0.3)" />
                      <rect x="31" y="31" width="58" height="22" rx="4" fill="rgba(63, 224, 180, 0.14)" />
                      <circle cx="46" cy="40" r="3.2" fill="rgba(63, 224, 180, 0.7)" />
                      <path d="M 34 51 L 45 41 L 54 48 L 62 42 L 74 51 Z" fill="rgba(63, 224, 180, 0.32)" />
                      <rect x="31" y="57" width="36" height="3" rx="1.5" fill="rgba(148, 163, 184, 0.35)" />
                    </g>
                    <g>
                      <rect x="166" y="62" width="72" height="44" rx="7" fill="#0e171d" stroke="rgba(63, 224, 180, 0.42)" />
                      <rect x="173" y="69" width="58" height="22" rx="4" fill="rgba(63, 224, 180, 0.1)" />
                      <path d="M 197 75 L 197 85 L 207 80 Z" fill="rgba(63, 224, 180, 0.8)" />
                      <rect x="173" y="95" width="42" height="3" rx="1.5" fill="rgba(148, 163, 184, 0.35)" />
                    </g>
                    <g>
                      <rect x="172" y="16" width="58" height="28" rx="6" fill="#0e171d" stroke="rgba(148, 163, 184, 0.24)" />
                      <rect x="179" y="23" width="30" height="3" rx="1.5" fill="rgba(148, 163, 184, 0.38)" />
                      <rect x="179" y="31" width="42" height="3" rx="1.5" fill="rgba(148, 163, 184, 0.2)" />
                    </g>
                    <circle cx="156" cy="84" r="2.6" fill="#3fe0b4" />
                  </svg>
                  <span className="eyebrow">FREE-FORM WORKSPACE</span>
                  <strong>{t("从一张空白画布开始")}</strong>
                  <p>{t("把作品库里的图片和视频拖到画布上，用连线表达参考与派生关系，在卡片里直接生成、续写和超分。")}</p>
                  <button type="button" className="canvas-empty-cta" onClick={createProject} disabled={creating}>
                    {creating ? t("新建中…") : t("＋ 新建第一张画布")}
                  </button>
                </div>
              </div>
            )}
          </div>
        ) : project ? (
          <div
            className={`canvas-viewport${isPanning ? " panning" : ""}`}
            ref={canvasRef}
            style={viewportStyle}
            onPointerDown={onCanvasPointerDown}
          >
            <div className="canvas-world" style={worldStyle}>
              {groupNodes.map((group) => {
                const members = groupMembersOf(group, nodes);
                const bounds = groupBounds(members) || {
                  x: group.x,
                  y: group.y,
                  width: group.width || 320,
                  height: group.height || 220,
                };
                return (
                  <div
                    key={group.id}
                    className={`canvas-group${selectedSet.has(group.id) ? " selected" : ""}`}
                    style={{ left: bounds.x, top: bounds.y, width: bounds.width, height: bounds.height }}
                    data-group-id={group.id}
                    onPointerDown={(event) => onGroupPointerDown(event, group)}
                  >
                    <div className="canvas-group-head">
                      <span className="canvas-group-title">{group.title || t("分组")}</span>
                      <span className="canvas-group-count">{t("{n} 张卡片", { n: members.length })}</span>
                      <button
                        type="button"
                        className="canvas-group-btn"
                        title={t("解散分组（保留卡片，也可按 Ctrl+Shift+G）")}
                        aria-label={t("解散分组")}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          dissolveGroup(group.id);
                        }}
                      >
                        {t("解散")}
                      </button>
                    </div>
                    <span
                      className="canvas-handle canvas-handle-out canvas-group-handle-out"
                      data-side="output"
                      title={t("拖动连线到图片或视频卡片，一次性带入组内所有卡片")}
                      onPointerDown={(event) => onConnectPointerDown(event, group)}
                    />
                  </div>
                );
              })}
              <svg className="canvas-edges" aria-hidden="true">
                {edges.map((edge) => {
                  const from = nodeMap.get(edge.from);
                  const to = nodeMap.get(edge.to);
                  if (!from || !to) return null;
                  const d = edgePath(from, to);
                  const mid = edgeMidpoint(from, to);
                  const active = selectedEdgeId === edge.id;
                  const related = selectedSet.has(edge.from) || selectedSet.has(edge.to);
                  const inert = !isEffectiveEdge(edge, nodeMap);
                  return (
                    <g key={edge.id} className={`canvas-edge${active ? " selected" : ""}${related ? " related" : ""}${inert ? " inert" : ""}`}>
                      {inert ? <title>{t("该连线类型不会参与生成（文本/图片/分组 → 图片/视频 才有效）")}</title> : null}
                      <path
                        className="canvas-edge-hit"
                        d={d}
                        onPointerDown={(event) => {
                          event.stopPropagation();
                          setSelectedEdgeId(edge.id);
                          selectedEdgeIdRef.current = edge.id;
                          setSelectedIds([]);
                          selectedIdsRef.current = [];
                        }}
                        onDoubleClick={(event) => {
                          event.stopPropagation();
                          mutateProject({ ...project, edges: edges.filter((item) => item.id !== edge.id) });
                          if (selectedEdgeIdRef.current === edge.id) {
                            setSelectedEdgeId("");
                            selectedEdgeIdRef.current = "";
                          }
                        }}
                      />
                      <path className="canvas-edge-line" d={d} />
                      <g
                        className="canvas-edge-delete"
                        transform={`translate(${mid.x} ${mid.y})`}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          deleteEdge(edge.id);
                        }}
                      >
                        <title>{t("删除连线")}</title>
                        <circle r="11" className="canvas-edge-delete-bg" />
                        <path d="M -4 -4 L 4 4 M 4 -4 L -4 4" className="canvas-edge-delete-icon" />
                      </g>
                    </g>
                  );
                })}
                {connecting && connectingFrom ? (
                  <path
                    className="canvas-edge-preview"
                    d={`M ${connecting.start.x} ${connecting.start.y} C ${connecting.start.x + 90} ${connecting.start.y}, ${connecting.cursor.x - 90} ${connecting.cursor.y}, ${connecting.cursor.x} ${connecting.cursor.y}`}
                  />
                ) : null}
              </svg>
              {cardNodes.map((node) => {
                const jobState = renderNodeJobState(node);
                const nodeJob = node.job_id ? jobById.get(node.job_id) : null;
                const previewPending = Boolean(
                  nodeJob?.preview_state === "pending" && nodeJob?.preview_refine_available,
                );
                return (
                  <CanvasNodeCard
                    key={node.id}
                    node={node}
                    selected={selectedSet.has(node.id)}
                    busy={busyNodeId === node.id}
                    jobLabel={jobState?.label || ""}
                    jobPercent={jobState?.percent != null ? String(jobState.percent) : ""}
                    failedUrl={Boolean(node.asset?.url && failedMedia[node.asset.url])}
                    previewPending={previewPending}
                    renaming={renamingNodeId === node.id}
                    renameDraft={renamingNodeId === node.id ? renameDraft : ""}
                    actionsRef={nodeActionsRef}
                  />
                );
              })}
            </div>

            {marquee && project ? (
              <div
                className="canvas-marquee"
                style={{
                  left: marquee.x1 * zoom + (viewport.x || 0),
                  top: marquee.y1 * zoom + (viewport.y || 0),
                  width: Math.max(0, (marquee.x2 - marquee.x1) * zoom),
                  height: Math.max(0, (marquee.y2 - marquee.y1) * zoom),
                }}
              />
            ) : null}

            {!nodes.length ? (
              <div className="canvas-empty-hint">
                <strong>{t("画布是空的")}</strong>
                <span>{t("用底部工具栏添加文本、图片或视频卡片，或从作品库添加作品。")}</span>
              </div>
            ) : null}

            <CanvasZoomControls
              zoomLabel={formatZoom(zoom)}
              showMinimap={showMinimap}
              onZoomOut={() => zoomBy(1 / 1.2)}
              onZoomIn={() => zoomBy(1.2)}
              onToggleMinimap={toggleMinimap}
            />

            {showMinimap && minimap ? (
              <CanvasMinimap
                minimapRef={minimapRef}
                minimap={minimap}
                cardNodes={cardNodes}
                selectedSet={selectedSet}
                stageWidth={stageSize.width}
                onPointerDown={(event) => onMinimapPointerDown(event, minimap)}
              />
            ) : null}

            {selectedIds.length ? (
              <div className="canvas-selection-bar" data-canvas-no-zoom>
                <span>
                  {selectedGroupCount && !selectedCardIds.length
                    ? t("已选 {n} 个分组", { n: selectedGroupCount })
                    : t("已选 {n} 项", { n: selectedIds.length })}
                </span>
                {selectedCardIds.length ? (
                  <button type="button" className="mini-button" onClick={groupSelection} title={t("打组 (Ctrl+G)")}>{t("打组")}</button>
                ) : null}
                {selectedGroupCount ? (
                  <button type="button" className="mini-button" onClick={dissolveSelection} title={t("解散分组 (Ctrl+Shift+G)")}>{t("解散分组")}</button>
                ) : null}
                {selectedCardIds.length ? (
                  <button type="button" className="mini-button" onClick={duplicateSelection} title={t("复制所选卡片与内部连线 (Ctrl+D)")}>{t("复制")}</button>
                ) : null}
                <button
                  type="button"
                  className="mini-button danger-outline"
                  onClick={deleteSelection}
                >
                  {selectedGroupCount && !selectedCardIds.length ? t("解散") : t("删除")}
                </button>
              </div>
            ) : null}
            {selectedEdgeId && !selectedIds.length ? (
              <div className="canvas-selection-bar" data-canvas-no-zoom>
                <span>{t("已选 1 条连线")}</span>
                <button type="button" className="mini-button danger-outline" onClick={deleteSelectedEdge}>{t("删除连线")}</button>
              </div>
            ) : null}

            {genNode ? (
              <CanvasGenPanel
                genNode={genNode}
                genPanelRef={genPanelRef}
                genPanelPos={genPanelPos}
                nodes={nodes}
                genUpstream={genUpstream}
                genMentionInfo={genMentionInfo}
                genMeta={genMeta}
                genVideoMode={genVideoMode}
                canvasAi={canvasAi}
                busyNodeId={busyNodeId}
                genJobState={genJobState}
                genAutoModel={genAutoModel}
                genCheckpointGroups={genCheckpointGroups}
                genCheckpointMismatch={genCheckpointMismatch}
                onClose={() => setGenNodeId("")}
                onUpdatePrompt={updateGenPrompt}
                onUpdateOption={updateGenOption}
                onRunAiPrompt={runCanvasAiPrompt}
                onDismissAi={() => setCanvasAi({ busyId: "", suggestion: null })}
                onSetRefOrder={setRefOrder}
                onMoveRefImage={moveRefImage}
                onSetFirstRefImage={setFirstRefImage}
                onViewPrompt={setPromptPreview}
                onRetryGeneration={retryGeneration}
                onCancelNodeJob={cancelNodeJob}
                onSubmitGeneration={submitGeneration}
                onBeginTextEdit={beginTextEdit}
                onEndTextEdit={endTextEdit}
              />
            ) : null}

            <CanvasToolbar
              canUndo={canUndo}
              canRedo={canRedo}
              clipboardSize={clipboardSize}
              creating={creating}
              onAddText={() => addBlankNode("text")}
              onAddImage={() => addBlankNode("image")}
              onAddVideo={() => addBlankNode("video")}
              onUploadFile={() => { uploadTargetRef.current = ""; fileInputRef.current?.click(); }}
              onUndo={undo}
              onRedo={redo}
              onPaste={pasteClipboard}
              onFitAll={fitAll}
              onResetView={resetView}
              onExport={exportCanvas}
              onImport={() => importInputRef.current?.click()}
              onHelp={() => setHelpOpen(true)}
            />

            {!genNode ? (
              <div className="canvas-hint" data-canvas-no-zoom>
                {t("拖动空白平移 · 滚轮缩放 · Ctrl/⌘+拖动框选 · 拖动右侧圆点连线 · Ctrl+C/V 复制粘贴（含连线） · Ctrl+G 打组 · Delete 删除 · Ctrl+Z 撤销 · 按 ? 查看完整快捷键与节点手册")}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={handleFilesPicked}
      />

      <input
        ref={importInputRef}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={handleImportPicked}
      />

      <CanvasImageLightbox
        image={lightbox}
        onClose={() => setLightbox(null)}
        onViewPrompt={(text) => setPromptPreview(text)}
      />

      <PromptViewer
        label={t("卡片提示词")}
        open={Boolean(promptPreview)}
        value={promptPreview}
        readOnly
        onClose={() => setPromptPreview("")}
      />

      {connectMenu ? (
        <div
          className="canvas-connect-menu"
          ref={connectMenuRef}
          data-canvas-no-zoom
          role="menu"
          aria-label={t("新建并连接")}
          style={{ left: connectMenu.clientX, top: connectMenu.clientY }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <span className="canvas-connect-menu-title">{t("新建并连接")}</span>
          <div className="canvas-connect-menu-actions">
            <button type="button" role="menuitem" onClick={() => finishConnectMenu("image")}>
              {t("图片卡片")}
            </button>
            <button type="button" role="menuitem" onClick={() => finishConnectMenu("video")}>
              {t("视频卡片")}
            </button>
          </div>
        </div>
      ) : null}

      <LibraryAssetPicker
        open={Boolean(picker)}
        jobs={jobs}
        kinds={picker?.kinds || ["image"]}
        multiple={Boolean(picker?.multiple)}
        title={picker?.title || t("从作品库添加")}
        eyebrow="LIBRARY ASSETS"
        description={t("采用后会复制一份上传素材副本并放到画布上，原作品之后删除也不影响画布。")}
        emptyTitle={t("作品库里还没有完成的图片或视频")}
        emptyHint={t("先在创作台完成一次生成，再回来添加到画布。")}
        footHint={picker?.multiple ? t("可多选；每个作品会成为一张独立卡片。") : t("选择 1 个作品替换当前卡片素材。")}
        confirmLabel={picker?.multiple ? t("添加到画布") : t("替换素材")}
        successMessage=""
        onClose={() => setPicker(null)}
        onAdopted={handleAdopted}
      />

      <ConfirmDialog
        open={confirmDelete}
        title={t("删除画布项目")}
        message={t("确定要删除「{title}」吗？", { title: project?.title || t("未命名画布") })}
        detail={t("画布上的卡片、连线与位置记录会一并删除，此操作不可恢复；已生成的作品和上传素材仍保留在作品库。")}
        confirmLabel={t("确认删除")}
        cancelLabel={t("取消")}
        tone="danger"
        onConfirm={confirmDeleteProject}
        onCancel={() => setConfirmDelete(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteListId)}
        title={t("删除画布项目")}
        message={t("确定要删除「{title}」吗？", {
          title: projects.find((item) => item.id === confirmDeleteListId)?.title || t("未命名画布"),
        })}
        detail={t("画布上的卡片、连线与位置记录会一并删除，此操作不可恢复；已生成的作品和上传素材仍保留在作品库。")}
        confirmLabel={t("确认删除")}
        cancelLabel={t("取消")}
        tone="danger"
        onConfirm={() => deleteListProject(confirmDeleteListId)}
        onCancel={() => setConfirmDeleteListId("")}
      />

      <CanvasHelpDialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
      />
    </div>
  );
}
