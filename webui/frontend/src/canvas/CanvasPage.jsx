import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { api, basename, postJson, shortName, toast } from "../shared/api.js";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import { mergeSnapshots } from "../shared/snapshotMerge.js";
import { extractMentionTokens, protectCanvasMentions, requestPromptAssistant } from "../shared/promptAssistantClient.js";
import { CanvasNodeCard } from "./CanvasNodeCard.jsx";
import { FINAL_JOB_STATUSES, JOB_STATUS_LABELS, isJobActive, sourceJobIdOf } from "./canvasNodeStatus.js";
import { readLastOptions, readLastVisit, readMinimapPref, writeLastOptions, writeLastVisit } from "./canvasStorage.js";
import { useCanvasHistory } from "./useCanvasHistory.js";
import { useCanvasJobsSync } from "./useCanvasJobsSync.js";
import { useCanvasPointer } from "./useCanvasPointer.js";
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
  CANVAS_NODE_DEFAULTS,
  addEdge,
  buildGroup,
  canvasRefRole,
  clampNumber,
  createCanvasNode,
  dissolveGroups,
  duplicateCanvasNode,
  duplicateCanvasSubgraph,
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
  removeNodes,
  screenToWorld,
  syncGroupGeometry,
  upstreamNodeIds,
  upstreamPrompt,
  viewportWorldRect,
  zoomViewportAt,
} from "./canvasModel.js";
import {
  canvasExportFilename,
  canvasExportPayload,
  parseCanvasImport,
} from "./canvasExport.js";
import {
  pruneMentions,
  resolveCanvasMentions,
} from "./canvasMentions.js";
import {
  buildGenMeta,
  buildRetryPayload,
  findMissingGenMetaInputs,
  snapshotInputsFromImages,
} from "./canvasGenMeta.js";
import {
  CANVAS_DEFAULT_STEPS,
  CANVAS_VIDEO_REF_LIMIT,
  buildCanvasImagePayload,
  buildCanvasUpscalePayload,
  buildCanvasVideoPayload,
  canUpscaleAsset,
  canvasCheckpointGroups,
  canvasPresetSummary,
  isCheckpointAllowedForMode,
  normalizeCanvasMegapixels,
  resolveCanvasImagePreset,
  resolveCanvasVideoMode,
  resolveCanvasVideoPreset,
  resolveRememberedOptions,
} from "./canvasPayload.js";

const CANVAS_SAVE_DELAY_MS = 700;
const EMPTY_VIEWPORT = { x: 0, y: 0, zoom: 1 };
const EMPTY_ARRAY = [];

function formatZoom(zoom) {
  return `${Math.round(clampNumber(zoom, 0, 99, 1) * 100)}%`;
}

function adoptedToAsset(item, media) {
  return {
    kind: "upload",
    media,
    path: item.path || "",
    url: item.url || "",
    name: item.name || "",
    source_job_id: item.source_job_id || "",
  };
}

export function CanvasPage({
  refreshKey = 0,
  jobs = [],
  models = {},
  onReuseJob,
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

  const jobById = useCanvasJobsSync({ jobs, projectRef, mutateProject });

  const pointer = useCanvasPointer({
    projectRef, canvasRef, minimapRef, genPanelRef,
    mutateProject, pushHistorySnapshot,
    selectedIdsRef, selectedEdgeIdRef,
    setSelectedIds, setSelectedEdgeId,
    setIsPanning, setMarquee, setConnecting,
    setStageSize, setGenPanelHeight, setShowMinimap,
    hasViewport: Boolean(projectId), genNodeId,
  });
  const {
    onCanvasPointerDown, onNodePointerDown, onResizePointerDown,
    onConnectPointerDown, onGroupPointerDown, onMinimapPointerDown, toggleMinimap,
  } = pointer;

  // ---------- 服务端保存 ----------  // ---------- 服务端保存 ----------
  const savingRef = useRef(false);
  const queuedProjectRef = useRef(null);
  const saveWaitersRef = useRef([]);

  const persistProject = useCallback((target) => {
    if (!target?.id) return Promise.resolve(true);
    queuedProjectRef.current = target;
    return new Promise((resolve) => {
      saveWaitersRef.current.push(resolve);
      if (savingRef.current) return;
      const drain = async () => {
        savingRef.current = true;
        while (queuedProjectRef.current) {
          const queued = queuedProjectRef.current;
          queuedProjectRef.current = null;
          const base = savedSnapshotRef.current?.id === queued.id ? savedSnapshotRef.current : null;
          const next = base?.rev != null && queued.rev !== base.rev
            ? { ...queued, rev: base.rev }
            : queued;
          setSaveState({ status: "saving", error: "" });
          try {
            const result = await saveSnapshotWithMerge(
              `/api/canvas/projects/${encodeURIComponent(next.id)}`,
              next,
              base,
            );
            const saved = result.saved;
            savedSnapshotRef.current = saved;
            if (result.conflicts.length) {
              toast(
                `画布也已在其他窗口被修改，已合并 ${result.conflicts.length} 处同字段冲突并保存当前修改。`,
                "warning",
                7600,
              );
            }
            setProjects((previous) => {
              const others = previous.filter((item) => item.id !== saved.id);
              return [saved, ...others].sort((a, b) => (
                String(b.updated_at || "").localeCompare(String(a.updated_at || ""))
              ));
            });
            const localCurrent = projectRef.current;
            const localQueued = queuedProjectRef.current;
            const hasNewer = Boolean(
              localCurrent?.id === saved.id
              && (localCurrent !== next || localQueued?.id === saved.id),
            );
            if (hasNewer) {
              const latestLocal = localQueued?.id === saved.id ? localQueued : localCurrent;
              const mergedLocal = mergeSnapshots(next, result.snapshot, latestLocal).value;
              mergedLocal.rev = saved.rev;
              projectRef.current = mergedLocal;
              setProject(mergedLocal);
              if (localQueued?.id === saved.id) queuedProjectRef.current = mergedLocal;
            } else if (localCurrent?.id === saved.id) {
              projectRef.current = saved;
              setProject(saved);
            }
            if (!queuedProjectRef.current && projectRef.current === saved) {
              setSaveState({ status: "saved", error: "" });
            }
          } catch (error) {
            savingRef.current = false;
            queuedProjectRef.current = null;
            setSaveState({ status: "error", error: error.message });
            toast(`画布保存失败：${error.message}`, "error", 6500);
            const waiters = saveWaitersRef.current;
            saveWaitersRef.current = [];
            waiters.forEach((done) => done(false));
            return;
          }
        }
        savingRef.current = false;
        const waiters = saveWaitersRef.current;
        saveWaitersRef.current = [];
        waiters.forEach((done) => done(true));
      };
      drain();
    });
  }, []);

  const flushPendingSave = useCallback(async () => {
    const current = projectRef.current;
    if (!current?.id) return true;
    if (
      current === savedSnapshotRef.current
      && !queuedProjectRef.current
      && !savingRef.current
    ) {
      return true;
    }
    return persistProject(current);
  }, [persistProject]);

  // 离开页面或切到后台时立即落盘，避免 700ms 防抖窗口内丢掉最后一次改动。
  useEffect(() => {
    const isDirty = () => {
      const current = projectRef.current;
      if (!current?.id) return false;
      return current !== savedSnapshotRef.current || Boolean(queuedProjectRef.current) || savingRef.current;
    };
    const flushNow = () => {
      if (!isDirty()) return;
      persistProject(projectRef.current);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") flushNow();
    };
    const onPageHide = () => flushNow();
    const onBeforeUnload = (event) => {
      if (!isDirty()) return undefined;
      const current = projectRef.current;
      // 载荷不大时用 keepalive 请求兜底提交一次，同时弹原生确认避免真正丢数据。
      try {
        const body = JSON.stringify(current);
        if (body.length < 60000) {
          fetch(`/api/canvas/projects/${encodeURIComponent(current.id)}`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
            keepalive: true,
          }).catch(() => {});
        }
      } catch {
        // 序列化失败时交给下面的确认弹窗兜底。
      }
      event.preventDefault();
      event.returnValue = "";
      return "";
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("beforeunload", onBeforeUnload);
    };
  }, [persistProject]);

  const selectProject = useCallback((target, { clearVisit = true } = {}) => {
    resetHistory();
    setSelectedIds([]);
    selectedIdsRef.current = [];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    setGenNodeId("");
    setConnecting(null);
    setMarquee(null);
    setPicker(null);
    setBusyNodeId("");
    setFailedMedia({});
    setRenamingNodeId("");
    renameDraftRef.current = "";
    setRenameDraft("");
    setRenamingListId("");
    listRenameDraftRef.current = "";
    setListRenameDraft("");
    textBaselineRef.current = null;
    skipSaveRef.current = true;
    if (!target) {
      projectRef.current = null;
      savedSnapshotRef.current = null;
      setProject(null);
      setProjectId("");
      setTitleDraft("");
      setSaveState({ status: "saved", error: "" });
      if (clearVisit) writeLastVisit("");
      setMode("list");
      return;
    }
    const normalized = target.nodes ? { ...target, nodes: syncGroupGeometry(target.nodes) } : target;
    projectRef.current = normalized;
    savedSnapshotRef.current = normalized;
    setProject(normalized);
    setProjectId(target.id);
    setTitleDraft(target.title || "未命名画布");
    setSaveState({ status: "saved", error: "" });
    writeLastVisit(target.id);
    setMode("detail");
  }, [resetHistory]);

  const loadProjects = useCallback(async ({ refresh = false } = {}) => {
    setLoading(true);
    try {
      const payload = await api("/api/canvas/projects");
      const list = Array.isArray(payload?.projects) ? payload.projects : [];
      setProjects(list);
      // 最近使用过的画布还在列表里 → 直接进详情；否则先显示列表。
      const lastId = readLastVisit();
      const target = list.find((item) => item.id === lastId) || null;
      if (refresh && target && projectRef.current?.id === target.id) {
        // 保留选中节点与面板状态，只刷新项目数据并重置失效图片缓存。
        const normalized = target.nodes ? { ...target, nodes: syncGroupGeometry(target.nodes) } : target;
        projectRef.current = normalized;
        savedSnapshotRef.current = normalized;
        setFailedMedia({});
        skipSaveRef.current = true;
        setProject(normalized);
        setTitleDraft(target.title || "未命名画布");
      } else if (target) {
        selectProject(target);
      } else {
        selectProject(null, { clearVisit: false });
      }
    } catch (error) {
      toast(`加载画布项目失败：${error.message}`, "error", 6500);
    } finally {
      setLoading(false);
    }
  }, [selectProject]);

  // 每次进入画布页重新拉取项目数据；先把尚未落盘的改动保存掉，避免覆盖本地编辑。
  useEffect(() => {
    if (!initializedRef.current) {
      initializedRef.current = true;
      loadProjects();
      return;
    }
    flushPendingSave().then((ok) => {
      if (ok !== false) loadProjects({ refresh: true });
    });
  }, [loadProjects, flushPendingSave, refreshKey]);

  useEffect(() => {
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return undefined;
    }
    if (!project?.id) return undefined;
    setSaveState((previous) => (
      previous.status === "saving" ? previous : { status: "pending", error: "" }
    ));
    const timer = window.setTimeout(() => {
      persistProject(project);
    }, CANVAS_SAVE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [project, persistProject]);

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

  const beginTextEdit = () => {
    textBaselineRef.current = projectRef.current;
  };

  const endTextEdit = () => {
    const baseline = textBaselineRef.current;
    textBaselineRef.current = null;
    if (baseline && baseline !== projectRef.current) pushHistorySnapshot(baseline);
  };

  // ---------- 卡片改名 ----------
  const beginRename = (node, currentTitle) => {
    skipRenameCommitRef.current = false;
    const initial = currentTitle || "";
    renameDraftRef.current = initial;
    setRenamingNodeId(node.id);
    setRenameDraft(initial);
  };

  const changeRename = (value) => {
    renameDraftRef.current = value;
    setRenameDraft(value);
  };

  const cancelRename = () => {
    skipRenameCommitRef.current = true;
    renameDraftRef.current = "";
    setRenamingNodeId("");
    setRenameDraft("");
  };

  const commitRename = (node) => {
    if (skipRenameCommitRef.current) {
      skipRenameCommitRef.current = false;
      renameDraftRef.current = "";
      setRenamingNodeId("");
      return;
    }
    const current = projectRef.current;
    setRenamingNodeId("");
    if (!current) return;
    const target = current.nodes.find((item) => item.id === node.id);
    if (!target) {
      renameDraftRef.current = "";
      setRenameDraft("");
      return;
    }
    // 用 ref 读取最新输入，避免失焦与最后一次输入同批次时的旧闭包问题。
    const value = renameDraftRef.current.trim();
    const nextTitle = value || CANVAS_NODE_DEFAULTS[target.type]?.title || "";
    renameDraftRef.current = "";
    setRenameDraft("");
    if (nextTitle !== (target.title || "")) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, target.id, { title: nextTitle }),
      } : previous));
    }
  };

  // ---------- 节点与项目操作 ----------
  const viewportCenter = () => {
    const current = projectRef.current;
    const el = canvasRef.current;
    if (!current || !el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return screenToWorld(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      rect,
      current.viewport || { x: 0, y: 0, zoom: 1 }
    );
  };

  const spawnNodes = (items, { record = true, select = true } = {}) => {
    if (!items.length) return;
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: [...previous.nodes, ...items],
    } : previous), { record });
    if (select) {
      const ids = items.map((item) => item.id);
      setSelectedIds(ids);
      selectedIdsRef.current = ids;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    }
  };

  // 记住上次使用的生成参数（模型/步数/画幅/时长），新建图片、视频卡片时沿用。
  const rememberOptions = (type, options) => {
    if (type !== "image" && type !== "video") return;
    const stored = lastOptionsRef.current || {};
    const next = {
      ...stored,
      [type]: {
        checkpoint: options?.checkpoint || "",
        steps: options?.steps || "",
        aspect: options?.aspect || "",
        megapixels: options?.megapixels || "",
        seconds: options?.seconds || 5,
        gen_mode: options?.gen_mode || "",
      },
    };
    lastOptionsRef.current = next;
    writeLastOptions(next);
  };

  const defaultNodeOptions = (type) => {
    const remembered = resolveRememberedOptions(type, lastOptionsRef.current, models);
    return {
      aspect: remembered.aspect,
      megapixels: remembered.megapixels,
      seconds: type === "video" ? remembered.seconds : 5,
      video_mode: "t2va",
      gen_mode: type === "video" ? remembered.gen_mode : "",
      checkpoint: remembered.checkpoint,
      steps: remembered.steps,
    };
  };

  // 新卡片优先放在当前选中卡片右侧，形成从左到右的流程；没有选中时放到视口中心。
  const nextNodePosition = (preset) => {
    const current = projectRef.current;
    const selectedNode = current?.nodes.find((node) => selectedIdsRef.current.includes(node.id));
    if (selectedNode) {
      return {
        x: Math.round(selectedNode.x + selectedNode.width + 80),
        y: Math.round(selectedNode.y),
      };
    }
    const center = viewportCenter();
    return {
      x: Math.round(center.x - preset.width / 2),
      y: Math.round(center.y - preset.height / 2),
    };
  };

  const addBlankNode = (type) => {
    const preset = CANVAS_NODE_DEFAULTS[type] || CANVAS_NODE_DEFAULTS.text;
    const position = nextNodePosition(preset);
    const extras = type === "image" || type === "video" ? { options: defaultNodeOptions(type) } : {};
    const node = createCanvasNode(type, position.x, position.y, extras);
    spawnNodes([node]);
    if (type === "image" || type === "video") {
      setGenNodeId(node.id);
    }
  };

  const openPicker = (kind, targetId = "") => {
    setPicker({
      kinds: [kind],
      multiple: !targetId,
      targetId,
      title: targetId ? `更换${kind === "image" ? "图片" : "视频"}` : `从作品库添加${kind === "image" ? "图片" : "视频"}`,
    });
  };

  const handleAdopted = (adopted) => {
    if (!picker || !adopted?.length) {
      setPicker(null);
      return;
    }
    const media = picker.kinds[0] === "video" ? "video" : "image";
    if (picker.targetId) {
      const first = adopted[0];
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: previous.nodes.map((node) => (
          node.id === picker.targetId
            ? {
                ...node,
                asset: adoptedToAsset(first, media),
                job_id: "",
                job_status: "completed",
                error: "",
              }
            : node
        )),
      } : previous));
      setFailedMedia((previous) => {
        const next = { ...previous };
        if (first.url) delete next[first.url];
        return next;
      });
      setPicker(null);
      return;
    }
    const preset = CANVAS_NODE_DEFAULTS[media];
    const origin = nextNodePosition(preset);
    const created = adopted.map((item, index) => createCanvasNode(
      media,
      origin.x + index * (preset.width + 28),
      origin.y,
      {
        title: item.name || "",
        asset: adoptedToAsset(item, media),
        job_status: "completed",
        options: defaultNodeOptions(media),
      }
    ));
    spawnNodes(created);
    setPicker(null);
  };

  const handleFilesPicked = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    const targetId = uploadTargetRef.current;
    uploadTargetRef.current = "";
    if (!files.length || !projectRef.current) return;
    const created = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      try {
        const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          body: file,
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!response.ok || !payload?.path) {
          throw new Error(payload?.error || `上传失败（HTTP ${response.status}）`);
        }
        const media = payload.kind === "video" ? "video" : payload.kind === "image" ? "image" : "";
        if (!media) throw new Error("画布只支持图片或视频文件。");
        const asset = {
          kind: "upload",
          media,
          path: payload.path,
          url: payload.url || "",
          name: payload.name || file.name,
          source_job_id: "",
        };
        if (targetId && !created.length) {
          mutateProject((previous) => (previous ? {
            ...previous,
            nodes: previous.nodes.map((node) => (
              node.id === targetId
                ? { ...node, asset, job_id: "", job_status: "completed", error: "" }
                : node
            )),
          } : previous));
          setFailedMedia((previous) => {
            const next = { ...previous };
            if (asset.url) delete next[asset.url];
            return next;
          });
          continue;
        }
        const preset = CANVAS_NODE_DEFAULTS[media];
        const origin = nextNodePosition(preset);
        created.push(createCanvasNode(
          media,
          origin.x + (index % 4) * (preset.width + 24),
          origin.y + Math.floor(index / 4) * (preset.height + 24),
          { title: asset.name, asset, job_status: "completed", options: defaultNodeOptions(media) }
        ));
      } catch (error) {
        toast(`${file.name}：${error.message}`, "error", 6500);
      }
    }
    if (created.length) spawnNodes(created);
  };

  const openGeneration = (nodeId) => {
    const current = projectRef.current;
    if (!current) return;
    const node = current.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    setGenNodeId(nodeId);
    setSelectedIds([nodeId]);
    selectedIdsRef.current = [nodeId];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    if (!String(node.prompt || "").trim()) {
      const inherited = upstreamPrompt(current.nodes, current.edges, nodeId);
      if (inherited) {
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { prompt: inherited }),
        } : previous), { record: false });
      }
    }
  };

  const ensureUploadAsset = async (asset, nodeId) => {
    if (asset?.kind === "upload" && asset.path && /(^|[\\/])uploads[\\/]/i.test(asset.path)) {
      return { asset, nodeId, adopted: false };
    }
    const jobId = asset?.source_job_id
      || String(asset?.url || "").match(/\/api\/jobs\/([^/]+)\/output/)?.[1]
      || "";
    if (!jobId) throw new Error("上游素材缺少可采用的源文件。");
    const adopted = await postJson(`/api/jobs/${encodeURIComponent(jobId)}/adopt`, {});
    const next = {
      kind: "upload",
      media: asset?.media === "video" ? "video" : "image",
      path: adopted.path || "",
      url: adopted.url || asset?.url || "",
      name: adopted.name || asset?.name || basename(adopted.path || ""),
      source_job_id: jobId,
    };
    if (!next.path) throw new Error("采用上游素材失败：服务端没有返回文件路径。");
    if (nodeId) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: previous.nodes.map((node) => (
          node.id === nodeId ? { ...node, asset: next } : node
        )),
      } : previous), { record: false });
    }
    return { asset: next, nodeId, adopted: true };
  };

  const updateGenPrompt = (nodeId, value, nextMentions) => {
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: patchCanvasNode(previous.nodes, nodeId, (node) => ({
        prompt: value,
        ...(nextMentions !== undefined ? {
          options: { ...(node.options || {}), mentions: nextMentions },
        } : {}),
      })),
    } : previous), { record: false });
  };

  const updateGenOption = (nodeId, patch) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (target && (target.type === "image" || target.type === "video")) {
      rememberOptions(target.type, { ...(target.options || {}), ...patch });
    }
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: patchCanvasNode(previous.nodes, nodeId, (node) => ({
        options: { ...(node.options || {}), ...patch },
      })),
    } : previous));
  };

  const resolveImageAssetsForNodes = async (imageNodes, limit = 8) => {
    const assets = [];
    const nodeIds = [];
    for (const node of (imageNodes || []).slice(0, limit)) {
      const upgraded = await ensureUploadAsset(node.asset, node.id);
      assets.push(upgraded.asset);
      nodeIds.push(node.id);
    }
    return { assets, nodeIds };
  };

  const submitGeneration = async (nodeId) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (!current || !target || submittingRef.current) return;
    if (isJobActive(target, jobById)) {
      toast("这张卡片的任务还在运行中，完成或停止后再生成。", "warning", 3600);
      return;
    }
    const upstreamImageNodes = orderedUpstreamImageNodes(
      current.nodes,
      current.edges,
      nodeId,
      target.options?.ref_order
    );
    const rawGenMode = target.options?.gen_mode || "";
    const baseVideoMode = resolveCanvasVideoMode(rawGenMode, upstreamImageNodes.length);
    const mentionResult = resolveCanvasMentions({
      prompt: String(target.prompt || ""),
      mentions: target.options?.mentions,
      nodes: current.nodes,
      edges: current.edges,
      nodeId,
      targetType: target.type,
      videoMode: baseVideoMode,
    });
    const promptText = mentionResult.prompt || upstreamPrompt(current.nodes, current.edges, nodeId);
    if (!promptText) {
      toast("请先填写提示词，或连接一个上游文本卡片。", "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      if (mentionResult.ignoredTokens.length) {
        const detail = mentionResult.ignoredTokens
          .slice(0, 3)
          .map((item) => `${item.token}（${item.reason}）`)
          .join("、");
        toast(`部分 @ 引用未参与本次生成，已忽略：${detail}`, "warning", 5200);
      }
      if (target.type === "image") {
        const imageNodes = mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes;
        const { assets: images, nodeIds } = await resolveImageAssetsForNodes(imageNodes, 8);
        const refs = images.map((asset) => ({
          path: asset.path,
          name: asset.name || basename(asset.path),
          kind: "image",
        }));
        const payload = buildCanvasImagePayload({
          models,
          prompt: promptText,
          refs,
          aspect: target.options?.aspect || "1:1",
          megapixels: normalizeCanvasMegapixels("image", target.options?.megapixels),
          checkpoint: target.options?.checkpoint || "",
          steps: target.options?.steps || CANVAS_DEFAULT_STEPS,
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { prompt: promptText, error: "" }),
        } : previous), { record: false });
        const job = await postJson("/api/jobs", payload);
        const genMeta = buildGenMeta({
          payload,
          jobId: job.id,
          inputs: snapshotInputsFromImages(images, nodeIds, "image", payload.mode),
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            job_id: job.id,
            job_status: job.status || "queued",
            error: "",
            gen_meta: genMeta,
          }),
        } : previous), { record: false });
        toast(`图片任务 ${job.id} 已加入队列。`, "success", 4200);
      } else if (target.type === "video") {
        const effectiveGenMode = mentionResult.hasExplicitImages ? mentionResult.videoMode : rawGenMode;
        // 多图参考收集全部参与图片作 --ref；其余模式沿用首帧/首尾帧（只需前两张）。
        const limit = effectiveGenMode === "ref2va" ? CANVAS_VIDEO_REF_LIMIT : 2;
        const imageNodes = mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes;
        const { assets: images, nodeIds } = await resolveImageAssetsForNodes(imageNodes, limit);
        const firstFrame = images[0]?.path || "";
        const lastFrame = images[1]?.path || "";
        const refs = effectiveGenMode === "ref2va"
          ? images.map((asset) => ({ path: asset.path, name: asset.name || basename(asset.path), kind: "image" }))
          : [];
        const payload = buildCanvasVideoPayload({
          models,
          prompt: promptText,
          firstFrame,
          lastFrame,
          refs,
          genMode: effectiveGenMode,
          aspect: target.options?.aspect || "16:9",
          megapixels: normalizeCanvasMegapixels("video", target.options?.megapixels),
          seconds: target.options?.seconds || 5,
          checkpoint: target.options?.checkpoint || "",
          steps: target.options?.steps || CANVAS_DEFAULT_STEPS,
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            prompt: promptText,
            error: "",
            options: {
              ...(previous.nodes.find((item) => item.id === nodeId)?.options || {}),
              video_mode: payload.mode,
            },
          }),
        } : previous), { record: false });
        const job = await postJson("/api/jobs", payload);
        const genMeta = buildGenMeta({
          payload,
          jobId: job.id,
          inputs: snapshotInputsFromImages(images, nodeIds, "video", payload.mode),
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            job_id: job.id,
            job_status: job.status || "queued",
            error: "",
            gen_meta: genMeta,
          }),
        } : previous), { record: false });
        toast(`视频任务 ${job.id} 已加入队列。`, "success", 4200);
      }
    } catch (error) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, { error: error.message }),
      } : previous), { record: false });
      toast(`提交失败：${error.message}`, "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  // 按上次提交快照重试：参考素材逐一确认仍可访问，绝不因当前连线变化而静默降级。
  const retryGeneration = async (nodeOrId) => {
    const current = projectRef.current;
    const nodeId = typeof nodeOrId === "string" ? nodeOrId : nodeOrId?.id;
    const target = current?.nodes.find((node) => node.id === nodeId);
    const meta = target?.gen_meta;
    if (!current || !target || !meta || submittingRef.current) {
      if (target && !meta) toast("这张卡片还没有可重试的生成记录，请先正常生成一次。", "warning", 3200);
      return;
    }
    if (isJobActive(target, jobById)) {
      toast("这张卡片的任务还在运行中，完成或停止后再重试。", "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const missing = await findMissingGenMetaInputs(meta);
      if (missing.length) {
        const detail = missing.slice(0, 3).join("、") + (missing.length > 3 ? ` 等 ${missing.length} 项` : "");
        const message = `无法按上次快照重试：以下参考素材已丢失或不可用（${detail}）。请重新上传或连线后再生成。`;
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { error: message }),
        } : previous), { record: false });
        toast(message, "error", 7000);
        return;
      }
      const payload = buildRetryPayload(meta);
      const job = await postJson("/api/jobs", payload);
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, {
          job_id: job.id,
          job_status: job.status || "queued",
          error: "",
          gen_meta: { ...meta, job_id: job.id, submitted_at: new Date().toISOString() },
        }),
      } : previous), { record: false });
      toast(`已按上次提交快照重试，任务 ${job.id} 已加入队列。`, "success", 4200);
    } catch (error) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, { error: error.message }),
      } : previous), { record: false });
      toast(`重试提交失败：${error.message}`, "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  const runUpscale = async (nodeId) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (!current || !target || submittingRef.current) return;
    if (!canUpscaleAsset(target.asset)) {
      toast("这张卡片还没有可超分的图片或视频。", "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const upgraded = await ensureUploadAsset(target.asset, target.id);
      const payload = buildCanvasUpscalePayload({
        source: upgraded.asset.path,
        sourceName: upgraded.asset.name || basename(upgraded.asset.path),
        sourceUrl: upgraded.asset.url,
      });
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const source = latest?.nodes.find((node) => node.id === nodeId) || target;
      const media = source.type === "video" || source.asset?.media === "video" ? "video" : "image";
      const child = createCanvasNode(
        media,
        Math.round(source.x + source.width + 90),
        Math.round(source.y),
        {
          title: `超分 · ${source.title || upgraded.asset.name || "素材"}`,
          job_id: job.id,
          job_status: job.status || "queued",
          options: {
            ...defaultNodeOptions(media),
            aspect: source.options?.aspect || (media === "image" ? "1:1" : "16:9"),
            seconds: source.options?.seconds || 5,
            video_mode: "t2va",
          },
        }
      );
      mutateProject((previous) => {
        if (!previous) return previous;
        const edges = addEdge(previous.edges, nodeId, child.id) || previous.edges;
        return { ...previous, nodes: [...previous.nodes, child], edges };
      });
      setSelectedIds([child.id]);
      selectedIdsRef.current = [child.id];
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
      setGenNodeId("");
      toast(`超分任务 ${job.id} 已加入队列，完成后会在新卡片显示结果。`, "success", 4400);
    } catch (error) {
      toast(`超分提交失败：${error.message}`, "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  const cancelNodeJob = async (node) => {
    const jobId = node.job_id;
    if (!jobId) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
      toast("已发送停止请求。", "warning", 3000);
    } catch (error) {
      toast(`停止失败：${error.message}`, "error", 6000);
    }
  };

  const reuseNodeJob = async (node) => {
    const jobId = sourceJobIdOf(node);
    if (!jobId) {
      toast("这张卡片没有关联的生成任务。", "warning", 3200);
      return;
    }
    try {
      const job = jobById.get(jobId) || await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (!job?.params) throw new Error("该任务没有可复用的参数快照。");
      await flushPendingSave();
      onReuseJob?.(job);
    } catch (error) {
      toast(`无法带入创作台：${error.message}`, "error", 6500);
    }
  };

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
  }, [mutateProject]);

  const selectNewNodes = (ids) => {
    setSelectedIds(ids);
    selectedIdsRef.current = ids;
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
  };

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
  }, [mutateProject]);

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
    toast(`已复制 ${clip.nodes.length} 张卡片${clip.edges.length ? `与 ${clip.edges.length} 条连线` : ""}。`, "success", 3000);
  }, []);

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
    toast(`已粘贴 ${pasted.nodes.length} 张卡片${pasted.edges.length ? `与 ${pasted.edges.length} 条连线` : ""}。`, "success", 3000);
  }, [mutateProject]);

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
      toast("先选中要打组的卡片。", "warning", 3200);
      return;
    }
    const groupCount = current.nodes.filter(isGroupNode).length + 1;
    const built = buildGroup(current.nodes, ids, `分组 ${groupCount}`);
    if (!built) {
      toast("请先选中至少一张卡片再打组。", "warning", 3200);
      return;
    }
    mutateProject({ ...current, nodes: built.nodes });
    setSelectedIds([built.group.id]);
    selectedIdsRef.current = [built.group.id];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    setGenNodeId("");
    toast(`已打组（${built.group.group_members.length} 张卡片），拖动分组可整体移动。`, "success", 3600);
  }, [mutateProject]);

  const dissolveGroup = useCallback((groupId) => {
    const current = projectRef.current;
    if (!current) return;
    mutateProject({ ...current, nodes: dissolveGroups(current.nodes, [groupId]) });
    setSelectedIds((previous) => {
      const next = previous.filter((id) => id !== groupId);
      selectedIdsRef.current = next;
      return next;
    });
    toast("已解散分组，卡片保留。", "success", 3200);
  }, [mutateProject]);

  const dissolveSelection = useCallback(() => {
    const current = projectRef.current;
    const ids = selectedIdsRef.current;
    if (!current) return;
    const groupIds = ids.filter((id) => isGroupNode(current.nodes.find((node) => node.id === id)));
    if (!groupIds.length) {
      toast("没有选中分组。", "warning", 3000);
      return;
    }
    mutateProject({ ...current, nodes: dissolveGroups(current.nodes, groupIds) });
    setSelectedIds([]);
    selectedIdsRef.current = [];
    toast("已解散分组，卡片保留。", "success", 3200);
  }, [mutateProject]);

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
  }, [mutateProject]);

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

  // ---------- 项目操作 ----------
  const commitTitle = () => {
    const current = projectRef.current;
    if (!current) return;
    const value = titleDraft.trim();
    if (!value) {
      setTitleDraft(current.title || "未命名画布");
      return;
    }
    if (value !== current.title) mutateProject({ ...current, title: value });
  };

  const createProject = async () => {
    if (creating) return;
    const flushed = await flushPendingSave();
    if (!flushed) return;
    setCreating(true);
    try {
      const created = await postJson("/api/canvas/projects", { title: "未命名画布" });
      setProjects((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      selectProject(created);
      toast("已新建画布，点底部工具栏开始添加卡片。", "success", 3600);
    } catch (error) {
      toast(`新建画布失败：${error.message}`, "error", 6500);
    } finally {
      setCreating(false);
    }
  };

  const exportCanvas = useCallback(() => {
    const current = projectRef.current;
    if (!current) return;
    const text = JSON.stringify(canvasExportPayload(current), null, 2);
    const url = URL.createObjectURL(new Blob([text], { type: "application/json;charset=utf-8" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = canvasExportFilename(current.title);
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    toast(`已导出「${current.title || "未命名画布"}」的 JSON 备份。`, "success", 3600);
  }, []);

  const importCanvasText = useCallback(async (text) => {
    const parsed = parseCanvasImport(text);
    if (!parsed.ok) {
      toast(`导入失败：${parsed.error}`, "error", 6000);
      return null;
    }
    const flushed = await flushPendingSave();
    if (!flushed) return null;
    setCreating(true);
    try {
      const created = await postJson("/api/canvas/projects", parsed.project);
      setProjects((previous) => [created, ...previous.filter((item) => item.id !== created.id)]);
      selectProject(created);
      toast(`已导入「${created.title || "导入的画布"}」为新画布。`, "success", 4200);
      return created;
    } catch (error) {
      toast(`导入画布失败：${error.message}`, "error", 6500);
      return null;
    } finally {
      setCreating(false);
    }
  }, [flushPendingSave, selectProject]);

  const handleImportPicked = useCallback(async (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      await importCanvasText(text);
    } catch (error) {
      toast(`读取导入文件失败：${error.message}`, "error", 6500);
    }
  }, [importCanvasText]);

  const onSwitchProject = async (event) => {
    const nextId = event.target.value;
    if (!nextId || nextId === projectId) return;
    const target = projects.find((item) => item.id === nextId);
    if (!target) return;
    const flushed = await flushPendingSave();
    if (!flushed) return;
    selectProject(target);
  };

  const confirmDeleteProject = async () => {
    const current = projectRef.current;
    if (!current) return;
    const flushed = await flushPendingSave();
    if (!flushed) {
      setConfirmDelete(false);
      return;
    }
    try {
      await api(`/api/canvas/projects/${encodeURIComponent(current.id)}`, { method: "DELETE" });
      const remaining = projects.filter((item) => item.id !== current.id);
      setProjects(remaining);
      setConfirmDelete(false);
      toast("画布项目已删除，已生成的作品仍保留在作品库。", "success", 4200);
      selectProject(remaining[0] || null);
    } catch (error) {
      toast(`删除画布失败：${error.message}`, "error", 6500);
    }
  };

  const retrySave = () => {
    const current = projectRef.current;
    if (current?.id) persistProject(current);
  };

  // ---------- 列表模式操作 ----------
  const showProjectList = async () => {
    const flushed = await flushPendingSave();
    if (!flushed) return;
    // 回到列表时保留「最近使用」记录，下次进入画布仍可直接回到刚才的画布。
    selectProject(null, { clearVisit: false });
  };

  const commitListRename = async (item) => {
    const value = listRenameDraftRef.current.trim();
    setRenamingListId("");
    listRenameDraftRef.current = "";
    setListRenameDraft("");
    if (!value || value === item.title) return;
    try {
      const result = await saveSnapshotWithMerge(
        `/api/canvas/projects/${encodeURIComponent(item.id)}`,
        { ...item, title: value },
        item,
      );
      const updated = result.saved;
      setProjects((previous) => previous.map((entry) => (entry.id === item.id ? updated : entry)));
      if (projectRef.current?.id === item.id) {
        const next = { ...projectRef.current, title: updated.title, rev: updated.rev, updated_at: updated.updated_at };
        projectRef.current = next;
        savedSnapshotRef.current = next;
        setProject(next);
        setTitleDraft(updated.title);
      }
      if (result.conflicts.length) {
        toast(`画布名称已在其他窗口修改，已合并 ${result.conflicts.length} 处冲突。`, "warning", 7000);
      }
      toast("画布名称已更新。", "success", 2600);
    } catch (error) {
      toast(`重命名画布失败：${error.message}`, "error", 5600);
    }
  };

  const deleteListProject = async (id) => {
    const item = projects.find((entry) => entry.id === id);
    if (!item) return;
    try {
      await api(`/api/canvas/projects/${encodeURIComponent(id)}`, { method: "DELETE" });
      setProjects((previous) => previous.filter((entry) => entry.id !== id));
      if (readLastVisit() === id) writeLastVisit("");
      setConfirmDeleteListId("");
      toast("画布项目已删除，已生成的作品仍保留在作品库。", "success", 4200);
    } catch (error) {
      toast(`删除画布失败：${error.message}`, "error", 6500);
    }
  };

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

  const runCanvasAiPrompt = async (requestedAction = "optimize") => {
    const current = projectRef.current;
    const node = current?.nodes.find((item) => item.id === genNode?.id);
    if (!current || !node || canvasAi.busyId) return;
    const action = ["optimize", "generate", "motion"].includes(requestedAction)
      ? requestedAction
      : "optimize";
    const currentPrompt = String(node.prompt || "").trim();
    const upstreamText = upstreamPrompt(current.nodes, current.edges, node.id);
    const source = action === "generate"
      ? (currentPrompt || upstreamText)
      : currentPrompt;
    if (!source) {
      toast(
        action === "generate"
          ? "请先写一句创意，或连接一个上游文本卡片。"
          : "请先填写提示词，再让 AI 优化。",
        "warning",
        3600
      );
      return;
    }

    const upstreamImageNodes = orderedUpstreamImageNodes(
      current.nodes,
      current.edges,
      node.id,
      node.options?.ref_order
    );
    const baseVideoMode = resolveCanvasVideoMode(
      node.options?.gen_mode || "",
      upstreamImageNodes.length
    );
    const mentionResult = resolveCanvasMentions({
      prompt: source,
      mentions: node.options?.mentions,
      nodes: current.nodes,
      edges: current.edges,
      nodeId: node.id,
      targetType: node.type,
      videoMode: baseVideoMode,
    });
    const effectiveGenMode = mentionResult.hasExplicitImages
      ? mentionResult.videoMode
      : baseVideoMode;
    const effectiveImages = (
      mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes
    ).slice(0, node.type === "video"
      ? (effectiveGenMode === "ref2va" ? CANVAS_VIDEO_REF_LIMIT : 2)
      : 8);
    const imageRoles = effectiveImages.map((item, index) => ({
      role: canvasRefRole(index, node.type, effectiveGenMode),
      name: item.title || item.asset?.name || basename(item.asset?.path || "") || "",
    }));
    const usedImageRoles = imageRoles.filter(
      (item) => !["不使用", "忽略"].includes(item.role)
    );
    const motionInstruction = [
      "保留原有主体、动作、场景、@ 引用和参考顺序，",
      "重点补全镜头运动、动作连续性、同步环境声与氛围；",
      "不要新增剧情、切换场景或改变参考图职责。",
    ].join("");

    setCanvasAi({ busyId: node.id, suggestion: null });
    try {
      const data = await requestPromptAssistant({
        mode: action === "generate" ? "generate" : "optimize",
        prompt: action === "generate" ? "" : source,
        instruction: action === "generate" ? source : (action === "motion" ? motionInstruction : ""),
        language: "zh",
        workflow: node.type === "video" ? "text" : "image",
        context: {
          canvas_prompt: true,
          canvas_mentions: extractMentionTokens(source),
          target_type: node.type,
          aspect: node.options?.aspect || "",
          frames: node.type === "video" ? node.options?.frames : undefined,
          seconds: node.type === "video" ? node.options?.seconds : undefined,
          video_mode: node.type === "video" ? effectiveGenMode : "",
          image_roles: usedImageRoles,
          upstream_text: upstreamText.slice(0, 4000),
          reference_kinds: usedImageRoles.length ? { image: usedImageRoles.length } : {},
        },
      });
      const safe = protectCanvasMentions(source, data.prompt);
      setCanvasAi({
        busyId: "",
        suggestion: {
          nodeId: node.id,
          action,
          prompt: safe,
          mentions: pruneMentions(safe, node.options?.mentions || []),
          basePrompt: String(node.prompt || ""),
          baseUpstreamText: upstreamText,
        },
      });
    } catch (error) {
      setCanvasAi({ busyId: "", suggestion: null });
      toast(error.message, "error", 7200);
    }
  };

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
          summary: canvasPresetSummary(models, preset),
        };
      }
      const imageCount = genUpstream.images.length;
      const preset = resolveCanvasVideoPreset(models, genVideoMode, { checkpoint, steps });
      const modeLabel = genVideoMode === "ref2va"
        ? `多图参考 · ${imageCount} 张`
        : genVideoMode === "t2va"
          ? "文生视频"
          : imageCount >= 2 ? "首尾帧生视频" : imageCount === 1 ? "首帧生视频" : "文生视频";
      return {
        label: shortName(preset.base.path || preset.base.name || "", 34),
        fullLabel: preset.base.path || preset.base.name || "",
        modeLabel,
        precision: preset.precision,
        steps: preset.steps,
        summary: canvasPresetSummary(models, preset),
      };
    } catch (error) {
      return { error: error.message };
    }
  }, [genNode, genUpstream, genVideoMode, models]);

  const genAutoModel = useMemo(() => {
    if (!genNode) return { label: "自动预设", fullPath: "" };
    try {
      const steps = genNode.options?.steps || "";
      const preset = genNode.type === "image"
        ? resolveCanvasImagePreset(models, { steps })
        : resolveCanvasVideoPreset(models, genVideoMode, { steps });
      const fullPath = preset.base.path || preset.base.name || "自动预设";
      return { label: shortName(fullPath, 28), fullPath };
    } catch {
      return { label: "自动预设", fullPath: "" };
    }
  }, [genNode, genVideoMode, models]);

  const genCheckpointMode = genNode?.type === "image" ? "image" : "video";
  const genVideoModeArg = genNode?.type === "image" ? "" : genVideoMode;
  const genCheckpointGroups = useMemo(
    () => canvasCheckpointGroups(models?.checkpoints || [], genCheckpointMode, genVideoModeArg),
    [models, genCheckpointMode, genVideoModeArg]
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
      label: JOB_STATUS_LABELS[rawStatus] || "排队中",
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
                    <option key={item.id} value={item.id}>{item.title || "未命名画布"}</option>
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
              ← 画布列表
            </button>
          ) : null}
          <button type="button" className="mini-button accent-outline" onClick={createProject} disabled={creating}>
            {creating ? "新建中…" : "＋ 新建画布"}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => importInputRef.current?.click()}
            disabled={creating}
            title="从 JSON 备份导入为新画布"
          >
            导入 JSON
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => setHelpOpen(true)}
            title="查看画布快捷键与节点手册 (?)"
          >
            ? 帮助
          </button>
          {project ? (
            <>
              <button
                type="button"
                className="mini-button danger-outline"
                onClick={() => setConfirmDelete(true)}
              >
                删除画布
              </button>
              <button
                type="button"
                className="canvas-save-chip"
                data-state={saveState.status}
                onClick={saveState.status === "error" ? retrySave : undefined}
                title={saveState.status === "error" ? "点击重试保存" : "画布自动保存到本机"}
              >
                {saveState.status === "saved" ? "已保存" : null}
                {saveState.status === "pending" ? "待保存…" : null}
                {saveState.status === "saving" ? "保存中…" : null}
                {saveState.status === "error" ? `保存失败 · 点击重试` : null}
              </button>
            </>
          ) : null}
        </div>
      </header>

      <div className="canvas-stage">
        {loading ? (
          <div className="canvas-empty-state" role="status">
            <span className="view-loading-spinner" aria-hidden="true" />
            <strong>正在加载画布…</strong>
          </div>
        ) : mode === "list" ? (
          <div className="canvas-project-list">
            <div className="canvas-project-list-head">
              <span className="eyebrow">INFINITE CANVAS</span>
              <strong>画布项目</strong>
              <p>点击任意画布进入工作区；最近使用过的会自动直接进入。</p>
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
                      aria-label={`进入画布 ${item.title || "未命名画布"}`}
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
                            title={`${item.title || "未命名画布"}（双击重命名）`}
                            onClick={(event) => event.stopPropagation()}
                            onDoubleClick={(event) => {
                              event.stopPropagation();
                              listRenameDraftRef.current = item.title || "";
                              setRenamingListId(item.id);
                              setListRenameDraft(item.title || "");
                            }}
                          >
                            {item.title || "未命名画布"}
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
                            删除
                          </button>
                        </div>
                      </div>
                      <div className="canvas-project-item-meta">
                        {cardCount} 张卡片{groupCount > 0 ? ` · ${groupCount} 个分组` : ""} ·
                        {item.updated_at ? ` 更新 ${formatUpdatedAt(item.updated_at)}` : " 未记录时间"}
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
                  <strong>从一张空白画布开始</strong>
                  <p>把作品库里的图片和视频拖到画布上，用连线表达参考与派生关系，在卡片里直接生成、续写和超分。</p>
                  <button type="button" className="canvas-empty-cta" onClick={createProject} disabled={creating}>
                    {creating ? "新建中…" : "＋ 新建第一张画布"}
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
                      <span className="canvas-group-title">{group.title || "分组"}</span>
                      <span className="canvas-group-count">{members.length} 张卡片</span>
                      <button
                        type="button"
                        className="canvas-group-btn"
                        title="解散分组（保留卡片，也可按 Ctrl+Shift+G）"
                        aria-label={t("解散分组")}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          dissolveGroup(group.id);
                        }}
                      >
                        解散
                      </button>
                    </div>
                    <span
                      className="canvas-handle canvas-handle-out canvas-group-handle-out"
                      data-side="output"
                      title="拖动连线到图片或视频卡片，一次性带入组内所有卡片"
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
                      {inert ? <title>该连线类型不会参与生成（文本/图片/分组 → 图片/视频 才有效）</title> : null}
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
                        <title>删除连线</title>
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
                return (
                  <CanvasNodeCard
                    key={node.id}
                    node={node}
                    selected={selectedSet.has(node.id)}
                    busy={busyNodeId === node.id}
                    jobLabel={jobState?.label || ""}
                    jobPercent={jobState?.percent != null ? String(jobState.percent) : ""}
                    failedUrl={Boolean(node.asset?.url && failedMedia[node.asset.url])}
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
                <strong>画布是空的</strong>
                <span>用底部工具栏添加文本、图片或视频卡片，或从作品库添加作品。</span>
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
                    ? `已选 ${selectedGroupCount} 个分组`
                    : `已选 ${selectedIds.length} 项`}
                </span>
                {selectedCardIds.length ? (
                  <button type="button" className="mini-button" onClick={groupSelection} title="打组 (Ctrl+G)">打组</button>
                ) : null}
                {selectedGroupCount ? (
                  <button type="button" className="mini-button" onClick={dissolveSelection} title="解散分组 (Ctrl+Shift+G)">解散分组</button>
                ) : null}
                {selectedCardIds.length ? (
                  <button type="button" className="mini-button" onClick={duplicateSelection} title="复制所选卡片与内部连线 (Ctrl+D)">复制</button>
                ) : null}
                <button
                  type="button"
                  className="mini-button danger-outline"
                  onClick={deleteSelection}
                >
                  {selectedGroupCount && !selectedCardIds.length ? "解散" : "删除"}
                </button>
              </div>
            ) : null}
            {selectedEdgeId && !selectedIds.length ? (
              <div className="canvas-selection-bar" data-canvas-no-zoom>
                <span>已选 1 条连线</span>
                <button type="button" className="mini-button danger-outline" onClick={deleteSelectedEdge}>删除连线</button>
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
                拖动空白平移 · 滚轮缩放 · Ctrl/⌘+拖动框选 · 拖动右侧圆点连线 · Ctrl+C/V 复制粘贴（含连线） · Ctrl+G 打组 · Delete 删除 · Ctrl+Z 撤销 · 按 ? 查看完整快捷键与节点手册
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
        label="卡片提示词"
        open={Boolean(promptPreview)}
        value={promptPreview}
        readOnly
        onClose={() => setPromptPreview("")}
      />

      <LibraryAssetPicker
        open={Boolean(picker)}
        jobs={jobs}
        kinds={picker?.kinds || ["image"]}
        multiple={Boolean(picker?.multiple)}
        title={picker?.title || "从作品库添加"}
        eyebrow="LIBRARY ASSETS"
        description="采用后会复制一份上传素材副本并放到画布上，原作品之后删除也不影响画布。"
        emptyTitle="作品库里还没有完成的图片或视频"
        emptyHint="先在创作台完成一次生成，再回来添加到画布。"
        footHint={picker?.multiple ? "可多选；每个作品会成为一张独立卡片。" : "选择 1 个作品替换当前卡片素材。"}
        confirmLabel={picker?.multiple ? "添加到画布" : "替换素材"}
        successMessage=""
        onClose={() => setPicker(null)}
        onAdopted={handleAdopted}
      />

      <ConfirmDialog
        open={confirmDelete}
        title="删除画布项目"
        message={`确定要删除「${project?.title || "未命名画布"}」吗？`}
        detail="画布上的卡片、连线与位置记录会一并删除，此操作不可恢复；已生成的作品和上传素材仍保留在作品库。"
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={confirmDeleteProject}
        onCancel={() => setConfirmDelete(false)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteListId)}
        title="删除画布项目"
        message={`确定要删除「${projects.find((item) => item.id === confirmDeleteListId)?.title || "未命名画布"}」吗？`}
        detail="画布上的卡片、连线与位置记录会一并删除，此操作不可恢复；已生成的作品和上传素材仍保留在作品库。"
        confirmLabel="确认删除"
        cancelLabel="取消"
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
