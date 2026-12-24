import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, basename, postJson, shortName, toast } from "./api.js";
import { CanvasHelpDialog } from "./CanvasHelpDialog.jsx";
import { CanvasImageLightbox } from "./CanvasImageLightbox.jsx";
import { CanvasPromptField } from "./CanvasPromptField.jsx";
import { ConfirmDialog } from "./ConfirmDialog.jsx";
import { LibraryAssetPicker } from "./LibraryAssetPicker.jsx";
import { PromptViewer } from "./PromptViewer.jsx";
import { formatUpdatedAt } from "./dramaParts.jsx";
import {
  CANVAS_ASPECTS,
  CANVAS_MINIMAP_HEIGHT,
  CANVAS_MINIMAP_WIDTH,
  CANVAS_NODE_DEFAULTS,
  addEdge,
  applyGroupExit,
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
  minimapToWorld,
  nodeAnchor,
  nodesInRect,
  normalizeRect,
  orderedUpstreamImageNodes,
  patchCanvasNode,
  removeNodes,
  screenToWorld,
  syncGroupGeometry,
  upstreamNodeIds,
  upstreamPrompt,
  viewportForCenter,
  viewportWorldRect,
  worldToMinimap,
  zoomViewportAt,
} from "./canvasModel.js";
import {
  canvasExportFilename,
  canvasExportPayload,
  parseCanvasImport,
} from "./canvasExport.js";
import {
  resolveCanvasMentions,
} from "./canvasMentions.js";
import {
  buildGenMeta,
  buildRetryPayload,
  findMissingGenMetaInputs,
  isGenMetaInputsStale,
  snapshotInputsFromImages,
} from "./canvasGenMeta.js";
import {
  CANVAS_DEFAULT_STEPS,
  CANVAS_MEGAPIXELS,
  CANVAS_VIDEO_MODES,
  CANVAS_VIDEO_REF_LIMIT,
  CANVAS_VIDEO_SECONDS,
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
const CANVAS_HISTORY_LIMIT = 60;
const CANVAS_RESIZE_MIN = 140;
const CANVAS_RESIZE_MAX = 4000;
const LAST_VISIT_KEY = "tela.canvas.lastVisit";
const MINIMAP_KEY = "tela.canvas.minimap";
const LAST_OPTIONS_KEY = "tela.canvas.lastOptions";
const FINAL_JOB_STATUSES = new Set(["completed", "failed", "canceled", "interrupted"]);
const JOB_STATUS_LABELS = {
  queued: "排队中",
  running: "生成中",
  pending: "等待中",
};

function readMinimapPref() {
  try {
    return localStorage.getItem(MINIMAP_KEY) !== "0";
  } catch {
    return true;
  }
}

function writeMinimapPref(visible) {
  try {
    localStorage.setItem(MINIMAP_KEY, visible ? "1" : "0");
  } catch {
    // 只记住小地图开关，浏览器存储不可用时忽略。
  }
}

function readLastOptions() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_OPTIONS_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

function writeLastOptions(options) {
  try {
    localStorage.setItem(LAST_OPTIONS_KEY, JSON.stringify(options || {}));
  } catch {
    // 只用于记住上次生成参数，浏览器存储不可用时忽略。
  }
}

function groupMembershipSignature(nodes) {
  return (nodes || [])
    .filter(isGroupNode)
    .map((group) => `${group.id}:${(group.group_members || []).join(",")}`)
    .sort()
    .join("|");
}

function readLastVisit() {
  try {
    return localStorage.getItem(LAST_VISIT_KEY) || "";
  } catch {
    return "";
  }
}

function writeLastVisit(projectId) {
  try {
    if (projectId) localStorage.setItem(LAST_VISIT_KEY, projectId);
    else localStorage.removeItem(LAST_VISIT_KEY);
  } catch {
    // 只用于记住上次进入的画布，浏览器存储不可用时忽略。
  }
}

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

function sourceJobIdOf(node) {
  if (!node) return "";
  if (node.job_id) return node.job_id;
  if (node.asset?.source_job_id) return node.asset.source_job_id;
  const match = String(node.asset?.url || "").match(/\/api\/jobs\/([^/]+)\/output/);
  return match ? decodeURIComponent(match[1]) : "";
}

function isJobActive(node, jobById) {
  if (!node?.job_id) return false;
  const status = jobById.get(node.job_id)?.status || node.job_status;
  return Boolean(status) && !FINAL_JOB_STATUSES.has(status);
}

/**
 * 单张卡片的纯展示组件：用 React.memo 隔离 SSE 进度刷新与拖动时的整页重渲染——
 * 只有节点对象、选中/忙碌状态、自己的任务进度或素材失败状态变化时才重渲染。
 * 事件处理函数统一从 actionsRef.current 取最新实现，保持 props 稳定。
 */
const CanvasNodeCard = React.memo(function CanvasNodeCard({
  node,
  selected,
  busy,
  jobLabel,
  jobPercent,
  failedUrl,
  renaming,
  renameDraft,
  actionsRef,
}) {
  const act = () => actionsRef.current || {};
  const preset = CANVAS_NODE_DEFAULTS[node.type] || CANVAS_NODE_DEFAULTS.text;
  const asset = node.asset || null;
  const assetUrl = node.type === "text" ? "" : (failedUrl ? "" : asset?.url || "");
  const running = Boolean(jobLabel);
  const isFailed = ["failed", "canceled", "interrupted"].includes(node.job_status);
  const displayTitle = node.title || asset?.name || `未命名${preset.label}`;
  const sourceJobId = sourceJobIdOf(node);
  const canUpscale = canUpscaleAsset(asset);
  const canReuse = Boolean(sourceJobId && act().reuseNodeJob);
  const editableText = node.type === "text";
  return (
    <section
      className={`canvas-node canvas-node-${node.type}${selected ? " selected" : ""}${running ? " busy" : ""}`}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
      data-node-id={node.id}
      onPointerDown={(event) => act().onNodePointerDown?.(event, node)}
      aria-label={`${preset.label}卡片：${displayTitle}`}
    >
      <header className="canvas-node-head">
        <span className={`canvas-node-badge badge-${node.type}`}>{preset.label}</span>
        {renaming ? (
          <input
            className="canvas-node-title-input"
            value={renameDraft}
            maxLength={120}
            aria-label="卡片名称"
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => act().changeRename?.(event.target.value)}
            onBlur={() => act().commitRename?.(node)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                act().cancelRename?.();
              }
            }}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          />
        ) : (
          <span
            className="canvas-node-title"
            title={`${displayTitle}（双击重命名）`}
            onDoubleClick={(event) => {
              event.stopPropagation();
              act().beginRename?.(node, displayTitle);
            }}
          >
            {displayTitle}
          </span>
        )}
        <div className="canvas-node-actions">
          {node.type !== "text" ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="打开生成面板"
              aria-label="生成"
              onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
            >
              ▷
            </button>
          ) : null}
          {String(node.prompt || "").trim() ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="查看这张卡片使用的完整提示词"
              aria-label="查看提示词"
              onClick={(event) => { event.stopPropagation(); act().viewPrompt?.(node.id); }}
            >
              文
            </button>
          ) : null}
          {canUpscale ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="超分 ×2（RelayVSR，新建派生卡片）"
              aria-label="超分"
              disabled={busy}
              onClick={(event) => { event.stopPropagation(); act().runUpscale?.(node.id); }}
            >
              ⤢
            </button>
          ) : null}
          {canReuse ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="带入创作台复用参数"
              aria-label="带入创作台"
              onClick={(event) => { event.stopPropagation(); act().reuseNodeJob?.(node); }}
            >
              ↺
            </button>
          ) : null}
          <button
            type="button"
            className="canvas-node-btn"
            title="复制卡片 (Ctrl+D)"
            aria-label="复制卡片"
            onClick={(event) => { event.stopPropagation(); act().duplicateNode?.(node); }}
          >
            ⧉
          </button>
          <button
            type="button"
            className="canvas-node-btn danger"
            title="删除卡片 (Delete)"
            aria-label="删除卡片"
            onClick={(event) => { event.stopPropagation(); act().deleteNode?.(node); }}
          >
            ✕
          </button>
        </div>
      </header>

      <div className="canvas-node-body">
        {editableText ? (
          <textarea
            className="canvas-node-textarea"
            value={node.text || ""}
            placeholder="写下提示词、想法或备注；连到右侧的卡片会自动读取这段文字。"
            spellCheck="false"
            onChange={(event) => act().changeText?.(node.id, event.target.value)}
            onFocus={() => act().beginTextEdit?.()}
            onBlur={() => act().endTextEdit?.()}
          />
        ) : assetUrl ? (
          asset.media === "video" ? (
            <video
              className="canvas-node-media"
              src={assetUrl}
              controls
              preload="metadata"
              playsInline
              onError={() => act().mediaError?.(asset.url)}
            />
          ) : (
            <img
              className="canvas-node-media canvas-node-media-previewable"
              src={assetUrl}
              alt={displayTitle}
              title="点击查看大图"
              draggable={false}
              loading="lazy"
              onError={() => act().mediaError?.(asset.url)}
              onClick={(event) => {
                event.stopPropagation();
                act().previewImage?.({ url: assetUrl, title: displayTitle, prompt: node.prompt || "" });
              }}
            />
          )
        ) : (
          <div className="canvas-node-empty">
            <span>
              {asset?.url && failedUrl
                ? "素材已不可用（可能作品已被删除）"
                : node.type === "image" ? "还没有图片" : "还没有视频"}
            </span>
            <div className="canvas-node-empty-actions">
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().pickAsset?.(node.type, node.id); }}
              >
                从作品库选择
              </button>
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().uploadToNode?.(node.id); }}
              >
                上传文件
              </button>
            </div>
            {!isFailed ? (
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
              >
                打开生成面板
              </button>
            ) : null}
          </div>
        )}

        {running ? (
          <div className="canvas-node-status" data-state="running">
            <span className="view-loading-spinner" aria-hidden="true" />
            <strong>{jobLabel}{jobPercent ? ` ${jobPercent}%` : ""}</strong>
            <button
              type="button"
              className="mini-button"
              onClick={(event) => { event.stopPropagation(); act().cancelNodeJob?.(node); }}
            >
              停止
            </button>
          </div>
        ) : null}
        {!running && isFailed ? (
          <div className="canvas-node-status" data-state="error" title={node.error || "生成失败"}>
            <strong>{node.error || "生成失败"}</strong>
            <button
              type="button"
              className="mini-button"
              title={node.gen_meta ? "按上次提交快照重试（沿用上次参考素材与参数）" : "打开生成面板重试"}
              onClick={(event) => {
                event.stopPropagation();
                if (node.gen_meta) act().retryNode?.(node);
                else act().openGeneration?.(node.id);
              }}
            >
              重试
            </button>
          </div>
        ) : null}
      </div>

      <span
        className="canvas-handle canvas-handle-in"
        data-side="input"
        title="输入"
        aria-hidden="true"
      />
      <span
        className="canvas-handle canvas-handle-out"
        data-side="output"
        title="拖动连线到另一张卡片"
        onPointerDown={(event) => act().onConnectPointerDown?.(event, node)}
      />
      <span
        className="canvas-resize"
        title="拖动调整卡片大小"
        onPointerDown={(event) => act().onResizePointerDown?.(event, node)}
      />
    </section>
  );
}, (previous, next) => (
  previous.node === next.node
  && previous.selected === next.selected
  && previous.busy === next.busy
  && previous.jobLabel === next.jobLabel
  && previous.jobPercent === next.jobPercent
  && previous.failedUrl === next.failedUrl
  && previous.renaming === next.renaming
  && previous.renameDraft === next.renameDraft
  && previous.actionsRef === next.actionsRef
));

export function CanvasPage({
  jobs = [],
  models = {},
  onReuseJob,
  active = false,
}) {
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
  const [, setHistoryTick] = useState(0);
  const [failedMedia, setFailedMedia] = useState({});
  const [helpOpen, setHelpOpen] = useState(false);

  const projectRef = useRef(null);
  const savedSnapshotRef = useRef(null);
  const skipSaveRef = useRef(true);
  const historyRef = useRef({ past: [], future: [] });
  const dragRef = useRef(null);
  const canvasRef = useRef(null);
  const minimapRef = useRef(null);
  const fileInputRef = useRef(null);
  const importInputRef = useRef(null);
  const uploadTargetRef = useRef("");
  const textBaselineRef = useRef(null);
  const wheelBaselineRef = useRef(null);
  const wheelTimerRef = useRef(null);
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

  const jobById = useMemo(() => {
    const map = new Map();
    for (const job of jobs || []) {
      if (job?.id) map.set(job.id, job);
    }
    return map;
  }, [jobs]);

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
  }, []);

  const mutateProject = useCallback((updater, { record = true } = {}) => {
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
    const syncedNodes = next.nodes ? syncGroupGeometry(next.nodes) : next.nodes;
    const finalNext = syncedNodes === next.nodes ? next : { ...next, nodes: syncedNodes };
    projectRef.current = finalNext;
    setProject(finalNext);
    return finalNext;
  }, []);

  const pushHistorySnapshot = useCallback((snapshot) => {
    if (!snapshot || snapshot === projectRef.current) return;
    const history = historyRef.current;
    history.past.push(snapshot);
    if (history.past.length > CANVAS_HISTORY_LIMIT) history.past.shift();
    history.future = [];
    setHistoryTick((value) => value + 1);
  }, []);

  const undo = useCallback(() => {
    const history = historyRef.current;
    const current = projectRef.current;
    if (!current || !history.past.length) return;
    const previous = history.past.pop();
    history.future.push(current);
    applySnapshot(previous);
    setHistoryTick((value) => value + 1);
  }, [applySnapshot]);

  const redo = useCallback(() => {
    const history = historyRef.current;
    const current = projectRef.current;
    if (!current || !history.future.length) return;
    const next = history.future.pop();
    history.past.push(current);
    applySnapshot(next);
    setHistoryTick((value) => value + 1);
  }, [applySnapshot]);

  // ---------- 服务端保存 ----------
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
          const next = queuedProjectRef.current;
          queuedProjectRef.current = null;
          setSaveState({ status: "saving", error: "" });
          try {
            const saved = await postJson(`/api/canvas/projects/${encodeURIComponent(next.id)}`, next);
            savedSnapshotRef.current = next;
            setProjects((previous) => {
              const others = previous.filter((item) => item.id !== saved.id);
              return [saved, ...others].sort((a, b) => (
                String(b.updated_at || "").localeCompare(String(a.updated_at || ""))
              ));
            });
            if (!queuedProjectRef.current && projectRef.current === next) {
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
    historyRef.current = { past: [], future: [] };
    setHistoryTick((value) => value + 1);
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
    wheelBaselineRef.current = null;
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
  }, []);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await api("/api/canvas/projects");
      const list = Array.isArray(payload?.projects) ? payload.projects : [];
      setProjects(list);
      // 最近使用过的画布还在列表里 → 直接进详情；否则先显示列表。
      const lastId = readLastVisit();
      const target = list.find((item) => item.id === lastId) || null;
      if (target) {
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

  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;
    loadProjects();
  }, [loadProjects]);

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

  // ---------- 画布交互：指针 ----------
  const handleWindowPointerMove = useCallback((event) => {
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
      mutateProject((previous) => (previous ? {
        ...previous,
        viewport: {
          ...previous.viewport,
          x: Math.round((drag.origin.x + dx) * 100) / 100,
          y: Math.round((drag.origin.y + dy) * 100) / 100,
        },
      } : previous), { record: false });
    } else if (drag.kind === "marquee") {
      const cursor = screenToWorld(event.clientX, event.clientY, rect, viewport);
      setMarquee(normalizeRect(drag.start, cursor));
    } else if (drag.kind === "nodes") {
      const zoom = viewport.zoom || 1;
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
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
      } : previous), { record: false });
    } else if (drag.kind === "resize") {
      const zoom = viewport.zoom || 1;
      const dx = (event.clientX - drag.startX) / zoom;
      const dy = (event.clientY - drag.startY) / zoom;
      if (Math.abs(dx) + Math.abs(dy) > 1) drag.moved = true;
      const width = clampNumber(drag.width + dx, CANVAS_RESIZE_MIN, CANVAS_RESIZE_MAX, drag.width);
      const height = clampNumber(drag.height + dy, CANVAS_RESIZE_MIN, CANVAS_RESIZE_MAX, drag.height);
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: previous.nodes.map((node) => (
          node.id === drag.nodeId
            ? { ...node, width: Math.round(width), height: Math.round(height) }
            : node
        )),
      } : previous), { record: false });
    } else if (drag.kind === "connect") {
      const cursor = screenToWorld(event.clientX, event.clientY, rect, viewport);
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const hoverId = hit instanceof Element
        ? hit.closest("[data-node-id]")?.getAttribute("data-node-id") || ""
        : "";
      setConnecting({
        fromId: drag.fromId,
        start: drag.start,
        cursor,
        hoverId: hoverId && hoverId !== drag.fromId ? hoverId : "",
      });
    } else if (drag.kind === "minimap") {
      const mapEl = minimapRef.current;
      if (!mapEl) return;
      const mapRect = mapEl.getBoundingClientRect();
      const world = minimapToWorld(event.clientX - mapRect.left, event.clientY - mapRect.top, drag.layout);
      const next = viewportForCenter(world, drag.stage.width, drag.stage.height, viewport.zoom || 1);
      drag.moved = true;
      mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous), { record: false });
    }
  }, [mutateProject]);

  const handleWindowPointerUp = useCallback((event) => {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag) return;
    const el = canvasRef.current;
    if (drag.kind === "pan") {
      setIsPanning(false);
      if (drag.moved) pushHistorySnapshot(drag.baseline);
      else {
        setSelectedIds([]);
        selectedIdsRef.current = [];
        setSelectedEdgeId("");
        selectedEdgeIdRef.current = "";
      }
    } else if (drag.kind === "marquee") {
      setMarquee(null);
      if (!el) return;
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
        pushHistorySnapshot(drag.baseline);
        // 拖的是单张/多张卡片（不是分组整体）时，检查是否被拖出了所属分组。
        if (!drag.fromGroup) {
          const movedCardIds = new Set(drag.positions.keys());
          const before = projectRef.current;
          if (before) {
            const next = applyGroupExit(before, movedCardIds, drag.baseline);
            if (next !== before) {
              const membershipChanged = groupMembershipSignature(before.nodes) !== groupMembershipSignature(next.nodes);
              mutateProject(next, { record: false });
              if (membershipChanged) toast("卡片已移出分组。", "success", 2600);
            }
          }
        }
      }
    } else if (drag.kind === "resize") {
      if (drag.moved) pushHistorySnapshot(drag.baseline);
    } else if (drag.kind === "minimap") {
      if (drag.moved) pushHistorySnapshot(drag.baseline);
    } else if (drag.kind === "connect") {
      setConnecting(null);
      const hit = document.elementFromPoint(event.clientX, event.clientY);
      const targetId = hit instanceof Element
        ? hit.closest("[data-node-id]")?.getAttribute("data-node-id") || ""
        : "";
      if (!targetId || targetId === drag.fromId) return;
      const current = projectRef.current;
      if (!current) return;
      const fromNode = current.nodes.find((node) => node.id === drag.fromId);
      const toNode = current.nodes.find((node) => node.id === targetId);
      if (!fromNode || !toNode) return;
      if (isGroupNode(toNode)) {
        toast("分组框只能作为输入连出，不能作为生成目标；请连到具体的图片或视频卡片。", "warning", 3600);
        return;
      }
      if (!isEffectiveEdge({ from: fromNode.id, to: toNode.id }, new Map([[fromNode.id, fromNode], [toNode.id, toNode]]))) {
        toast("这样连不会参与生成：文本/图片/分组可连到图片或视频卡片（文本作提示词，图片作参考图或首帧，分组一次性带入组内卡片），视频卡片暂不支持作为上游。", "warning", 5600);
        return;
      }
      const nextEdges = addEdge(current.edges, drag.fromId, targetId);
      if (nextEdges) {
        mutateProject({ ...current, edges: nextEdges });
      } else {
        toast("这两张卡片之间已有连线，或这样连会形成环路。", "warning", 3200);
      }
    }
  }, [mutateProject, pushHistorySnapshot]);

  useEffect(() => {
    window.addEventListener("pointermove", handleWindowPointerMove);
    window.addEventListener("pointerup", handleWindowPointerUp);
    window.addEventListener("pointercancel", handleWindowPointerUp);
    return () => {
      window.removeEventListener("pointermove", handleWindowPointerMove);
      window.removeEventListener("pointerup", handleWindowPointerUp);
      window.removeEventListener("pointercancel", handleWindowPointerUp);
    };
  }, [handleWindowPointerMove, handleWindowPointerUp]);

  // ---------- 滚轮缩放（需要 non-passive 才能阻止页面滚动） ----------
  // 画布容器在选中项目后才挂载，用 projectId 变化重新绑定滚轮监听。
  const hasViewport = Boolean(projectId);
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      if (!projectRef.current) return;
      // 输入框 / 浮层上滚轮交给浏览器自己处理（滚动文本、滚面板），不抢来缩放画布。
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
  }, [hasViewport, mutateProject, pushHistorySnapshot]);

  // 画布容器尺寸：小地图绘制视口框、点击小地图居中都要用。
  useEffect(() => {
    const el = canvasRef.current;
    if (!el) return undefined;
    const measure = () => {
      setStageSize({ width: el.clientWidth, height: el.clientHeight });
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [hasViewport]);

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
  }, [genNodeId]);

  const onCanvasPointerDown = (event) => {
    if (!projectRef.current) return;
    if (event.button !== 0 && event.button !== 1) return;
    // 浮层（生成面板/工具栏/选择栏等）与输入控件不接管：否则 preventDefault 会阻止
    // textarea / input 聚焦（表现为「点进去打不了字」），也会误触发画布平移。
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
      dragRef.current = { kind: "marquee", start, additive: event.shiftKey };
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
    dragRef.current = {
      kind: "nodes",
      startX: event.clientX,
      startY: event.clientY,
      positions,
      baseline: current,
      moved: false,
      fromGroup: false,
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
    };
  };

  const onConnectPointerDown = (event, node) => {
    if (event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const anchor = nodeAnchor(node, "output");
    dragRef.current = { kind: "connect", fromId: node.id, start: anchor, moved: false };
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
    dragRef.current = {
      kind: "nodes",
      startX: event.clientX,
      startY: event.clientY,
      positions,
      baseline: current,
      moved: false,
      fromGroup: true,
    };
  };

  const onMinimapPointerDown = (event) => {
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
      width: stageSize.width || stageRect.width || 1,
      height: stageSize.height || stageRect.height || 1,
    };
    const layout = minimap.layout;
    const world = minimapToWorld(event.clientX - mapRect.left, event.clientY - mapRect.top, layout);
    const next = viewportForCenter(world, stage.width, stage.height, current.viewport?.zoom || 1);
    mutateProject((previous) => (previous ? { ...previous, viewport: next } : previous), { record: false });
    dragRef.current = { kind: "minimap", layout, stage, baseline: current, moved: false };
  };

  const toggleMinimap = () => {
    setShowMinimap((previous) => {
      const next = !previous;
      writeMinimapPref(next);
      return next;
    });
  };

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
      const updated = await postJson(`/api/canvas/projects/${encodeURIComponent(item.id)}`, {
        ...item,
        title: value,
      });
      setProjects((previous) => previous.map((entry) => (entry.id === item.id ? updated : entry)));
      if (projectRef.current?.id === item.id) {
        const next = { ...projectRef.current, title: value };
        projectRef.current = next;
        savedSnapshotRef.current = next;
        setProject(next);
        setTitleDraft(value);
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
  const viewport = project?.viewport || { x: 0, y: 0, zoom: 1 };
  const nodes = project?.nodes || [];
  const edges = project?.edges || [];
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
    if (!genNode || !project) return { images: [], imageNodes: [], textNodes: [], textCount: 0 };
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
    return {
      images: imageNodes.map((node) => node.asset),
      imageNodes,
      textNodes,
      textCount: textNodes.length,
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
                  aria-label="切换画布项目"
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
                  aria-label="画布名称"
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
                            aria-label="画布名称"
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
                        aria-label="解散分组"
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

            <div className="canvas-zoom-controls" data-canvas-no-zoom>
              <button type="button" className="canvas-zoom-btn" onClick={() => zoomBy(1 / 1.2)} aria-label="缩小" title="缩小">−</button>
              <span className="canvas-zoom-value" title="当前缩放">{formatZoom(zoom)}</span>
              <button type="button" className="canvas-zoom-btn" onClick={() => zoomBy(1.2)} aria-label="放大" title="放大">＋</button>
              <span className="canvas-zoom-divider" aria-hidden="true" />
              <button
                type="button"
                className={`canvas-zoom-btn canvas-map-toggle${showMinimap ? " active" : ""}`}
                onClick={toggleMinimap}
                aria-label={showMinimap ? "隐藏小地图" : "显示小地图"}
                aria-pressed={showMinimap}
                title={showMinimap ? "隐藏小地图" : "显示小地图"}
              >
                ▣
              </button>
            </div>

            {showMinimap && minimap ? (
              <div
                className="canvas-minimap"
                data-canvas-no-zoom
                ref={minimapRef}
                aria-label="小地图"
                onPointerDown={onMinimapPointerDown}
              >
                <div className="canvas-minimap-inner">
                  {cardNodes.map((node) => {
                    const point = worldToMinimap(node.x, node.y, minimap.layout);
                    return (
                      <span
                        key={node.id}
                        className={`canvas-minimap-node map-${node.type}${selectedSet.has(node.id) ? " selected" : ""}`}
                        style={{
                          left: point.x,
                          top: point.y,
                          width: Math.max(3, node.width * minimap.layout.scale),
                          height: Math.max(3, node.height * minimap.layout.scale),
                        }}
                      />
                    );
                  })}
                  {cardNodes.length && stageSize.width > 0 ? (
                    <span
                      className="canvas-minimap-view"
                      style={{
                        left: minimap.layout.offsetX + minimap.viewRect.x * minimap.layout.scale,
                        top: minimap.layout.offsetY + minimap.viewRect.y * minimap.layout.scale,
                        width: Math.max(4, minimap.viewRect.width * minimap.layout.scale),
                        height: Math.max(4, minimap.viewRect.height * minimap.layout.scale),
                      }}
                    />
                  ) : null}
                </div>
              </div>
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
              <div
                className="canvas-gen-panel"
                data-canvas-no-zoom
                role="dialog"
                aria-label="卡片生成面板"
                ref={genPanelRef}
                style={genPanelPos ? { left: genPanelPos.left, top: genPanelPos.top, width: genPanelPos.width } : undefined}
              >
                <div className="canvas-gen-head">
                  <div>
                    <span className="eyebrow">
                      生成 · {genNode.type === "image" ? "图片" : "视频卡片"}
                      {genMeta?.modeLabel ? ` · ${genMeta.modeLabel}` : ""}
                    </span>
                    <strong>{genNode.title || (genNode.type === "image" ? "未命名图片" : "未命名视频")}</strong>
                  </div>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label="关闭生成面板"
                    onClick={() => setGenNodeId("")}
                  >
                    ✕
                  </button>
                </div>
                <div className="canvas-gen-prompt-head">
                  <span>提示词</span>
                  <PromptViewer
                    label="生成提示词"
                    value={genNode.prompt || ""}
                    placeholder={genNode.type === "image"
                      ? "描述要生成的图片；也可以连接上游文本卡片自动带入。"
                      : "描述镜头、动作、对白与环境声；连接上游 1 张图作首帧、2 张图作首尾帧。"}
                    onChange={(value) => updateGenPrompt(genNode.id, value)}
                  />
                </div>
                <CanvasPromptField
                  value={genNode.prompt || ""}
                  mentions={genNode.options?.mentions || []}
                  nodes={nodes}
                  imageNodes={genUpstream.imageNodes}
                  textNodes={genUpstream.textNodes}
                  targetType={genNode.type}
                  placeholder={genNode.type === "image"
                    ? "描述要生成的图片；连接上游卡片带入文本，或输入 @ 引用指定上游卡片。"
                    : "描述镜头、动作、对白与环境声；可连接上游图片或输入 @ 引用指定首帧/参考图。"}
                  onChange={(value, nextMentions) => updateGenPrompt(genNode.id, value, nextMentions)}
                  onFocus={beginTextEdit}
                  onBlur={endTextEdit}
                />
                <div className="canvas-gen-hint">
                  {genMeta?.error ? (
                    <span className="canvas-gen-error">{genMeta.error}</span>
                  ) : (
                    <>
                      <span>
                        使用模型：<strong title={genMeta?.fullLabel || undefined}>{genMeta?.label || "…"}</strong>
                        {genMeta?.precision ? (
                          <em className="canvas-gen-tag">{String(genMeta.precision).toUpperCase()} · {genMeta.steps} 步</em>
                        ) : null}
                      </span>
                      {genMeta?.summary ? (
                        <span className="canvas-gen-config" title={genMeta.summary.detail}>
                          {genMeta.summary.main} · {genMeta.summary.detail}
                          {genMeta.summary.encoder ? ` · ${genMeta.summary.encoder}` : ""}
                        </span>
                      ) : null}
                      {genMeta?.summary?.manualNote ? (
                        <span className="canvas-gen-manual-note">
                          {genMeta.summary.manualNote}
                          <button
                            type="button"
                            className="canvas-gen-reset-model"
                            onClick={() => updateGenOption(genNode.id, { checkpoint: "" })}
                          >
                            切回自动
                          </button>
                        </span>
                      ) : null}
                      {genMentionInfo.explicitCount ? (
                        <span className="canvas-gen-upstream">
                          {`已用 @ 指定 ${genMentionInfo.explicitCount} 张图片：按引用顺序参与生成，其余上游图片不发送`}
                        </span>
                      ) : genUpstream.textCount || genUpstream.images.length ? (
                        <span className="canvas-gen-upstream">
                          {genUpstream.textCount ? "上游文本会带入提示词" : ""}
                          {genUpstream.images.length
                            ? `${genUpstream.textCount ? " · " : ""}${
                                genNode.type === "video" && genVideoMode === "ref2va"
                                  ? `上游图片 ${genUpstream.images.length} 张：全部作为多图参考（--ref）`
                                  : genNode.type === "video" && genVideoMode === "t2va"
                                    ? `文生视频模式，上游 ${genUpstream.images.length} 张图片不使用`
                                    : genNode.type === "video" && genUpstream.images.length >= 2
                                      ? `上游图片 ${genUpstream.images.length} 张：第 1 张作首帧、第 2 张作尾帧（其余忽略）`
                                      : genNode.type === "video"
                                        ? `上游图片 ${genUpstream.images.length} 张：第 1 张作首帧`
                                        : `上游图片 ${genUpstream.images.length} 张作为参考图`
                              }`
                            : ""}
                        </span>
                      ) : (
                        <span className="canvas-gen-upstream">
                          {genNode.type === "video"
                            ? genVideoMode === "ref2va"
                              ? "多图参考模式需要连接至少一张上游图片"
                              : "未连接上游图片，将文生视频；可再连第 2 张图作为尾帧"
                            : "未连接上游卡片"}
                        </span>
                      )}
                      {genNode.type === "video" && genVideoMode === "ref2va" && !genUpstream.images.length && !genMentionInfo.explicitCount ? (
                        <span className="canvas-gen-error">尚无参考图，请连接至少一张图片卡片</span>
                      ) : null}
                      {genMentionInfo.ignoredTokens.length ? (
                        <span className="canvas-gen-error">
                          {`有 @ 引用未生效（${genMentionInfo.ignoredTokens.map((item) => `${item.token}：${item.reason}`).join("；")}）`}
                        </span>
                      ) : null}
                    </>
                  )}
                </div>
                {genNode.type === "video" ? (
                  <div className="canvas-gen-row canvas-gen-mode-row">
                    <label>
                      生成模式
                      <select
                        value={genNode.options?.gen_mode || ""}
                        onChange={(event) => updateGenOption(genNode.id, { gen_mode: event.target.value })}
                        aria-label="视频生成模式"
                      >
                        {CANVAS_VIDEO_MODES.map((item) => (
                          <option key={item.value} value={item.value}>{item.label}</option>
                        ))}
                      </select>
                    </label>
                    <span className="canvas-gen-mode-hint">
                      {genVideoMode === "ref2va"
                        ? "上游图片全部作为参考图，走 Ref2VA 主模型"
                        : genVideoMode === "fl2va"
                          ? "上游图片作首帧 / 首尾帧"
                          : "仅用提示词生成"}
                    </span>
                  </div>
                ) : null}
                {genUpstream.imageNodes.length >= 2 ? (
                  <div className="canvas-gen-ref-order">
                    <div className="canvas-gen-ref-order-head">
                      <span>参考顺序</span>
                      <span className="canvas-gen-ref-order-source">
                        {Array.isArray(genNode.options?.ref_order) && genNode.options.ref_order.length
                          ? "已手动调整"
                          : "按连线顺序"}
                      </span>
                      <button
                        type="button"
                        className="canvas-gen-reset-model"
                        onClick={() => setRefOrder(genNode.id, [])}
                        disabled={!Array.isArray(genNode.options?.ref_order)
                          || !genNode.options.ref_order.length}
                      >
                        按连线重置
                      </button>
                    </div>
                    <div className="canvas-gen-ref-list">
                      {genUpstream.imageNodes.map((node, index) => (
                        <div className="canvas-gen-ref-item" key={node.id}>
                          <span className="canvas-gen-ref-index">{index + 1}</span>
                          {node.asset?.url ? (
                            <img className="canvas-gen-ref-thumb" src={node.asset.url} alt="" />
                          ) : null}
                          <span
                            className="canvas-gen-ref-name"
                            title={node.title || node.asset?.name || ""}
                          >
                            {node.title || node.asset?.name
                              || basename(node.asset?.path || "") || `图片 ${index + 1}`}
                          </span>
                          <span className="canvas-gen-ref-role">
                            {canvasRefRole(index, genNode.type, genVideoMode)}
                          </span>
                          <div className="canvas-gen-ref-actions">
                            <button
                              type="button"
                              aria-label={`将第 ${index + 1} 张${genNode.type === "video" && genVideoMode === "fl2va" ? "设为首帧" : "排到第一"}`}
                              title={genNode.type === "video" && genVideoMode === "fl2va" ? "设为首帧" : "排到第一"}
                              onClick={() => setFirstRefImage(node.id)}
                              disabled={index === 0}
                            >⇤</button>
                            <button
                              type="button"
                              aria-label={`上移第 ${index + 1} 张`}
                              title="上移"
                              onClick={() => moveRefImage(node.id, -1)}
                              disabled={index === 0}
                            >↑</button>
                            <button
                              type="button"
                              aria-label={`下移第 ${index + 1} 张`}
                              title="下移"
                              onClick={() => moveRefImage(node.id, 1)}
                              disabled={index === genUpstream.imageNodes.length - 1}
                            >↓</button>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
                {genNode.gen_meta ? (
                  <div className="canvas-gen-meta">
                    <div className="canvas-gen-meta-head">
                      <span className="canvas-gen-meta-title">
                        上次提交 · {genNode.gen_meta.width}×{genNode.gen_meta.height} · {genNode.gen_meta.steps} 步
                      </span>
                      <span className="canvas-gen-spacer" />
                      <button
                        type="button"
                        className="canvas-gen-reset-model"
                        onClick={() => setPromptPreview(genNode.gen_meta.prompt || "")}
                      >
                        查看提示词
                      </button>
                      <button
                        type="button"
                        className="mini-button accent-outline"
                        disabled={busyNodeId === genNode.id || Boolean(genJobState)}
                        onClick={() => retryGeneration(genNode)}
                        title="按上次提交的快照重新生成，沿用当时的参考素材与参数"
                      >
                        按上次重试
                      </button>
                    </div>
                    {genNode.gen_meta.inputs?.length ? (
                      <div className="canvas-gen-meta-inputs">
                        {genNode.gen_meta.inputs.map((input, index) => (
                          <span className="canvas-gen-meta-input" key={`${input.node_id || input.path}-${index}`}>
                            {input.url ? <img className="canvas-gen-ref-thumb" src={input.url} alt="" /> : null}
                            <em>{input.role || `图 ${index + 1}`}</em>
                            <span title={input.name}>{input.name || `素材 ${index + 1}`}</span>
                          </span>
                        ))}
                      </div>
                    ) : null}
                    {isGenMetaInputsStale(
                      genNode.gen_meta,
                      genUpstream.imageNodes.slice(0, 8).map((node) => node.asset?.path || "")
                    ) ? (
                      <span className="canvas-gen-meta-stale">
                        当前连线/上游素材与上次不同；重试将沿用上次快照的参考素材，不受连线变动影响。
                      </span>
                    ) : null}
                  </div>
                ) : null}
                <div className="canvas-gen-row canvas-gen-model-row">
                  <label className="canvas-gen-model-field">
                    模型
                    <select
                      value={genNode.options?.checkpoint || ""}
                      onChange={(event) => updateGenOption(genNode.id, { checkpoint: event.target.value })}
                      aria-label="生成模型"
                    >
                      <option value="" title={genAutoModel.fullPath}>自动 · {genAutoModel.label}</option>
                      {genCheckpointGroups.map((group) => (
                        <optgroup key={group.label} label={group.label}>
                          {group.items.map((item) => (
                            <option key={item.value || item.text} value={item.value} title={item.title}>
                              {item.text}
                            </option>
                          ))}
                        </optgroup>
                      ))}
                      {genCheckpointMismatch ? (
                        <option
                          value={genNode.options?.checkpoint || ""}
                          title={genNode.options?.checkpoint || ""}
                        >
                          {shortName(genNode.options?.checkpoint || "", 30)}（不适用于当前模式）
                        </option>
                      ) : null}
                    </select>
                  </label>
                  <label>
                    步数
                    <input
                      type="number"
                      min="1"
                      max="50"
                      step="1"
                      value={String(genNode.options?.steps ?? CANVAS_DEFAULT_STEPS)}
                      onChange={(event) => updateGenOption(genNode.id, { steps: event.target.value })}
                      aria-label="生成步数"
                      title="可直接输入 1–50 步，默认 6 步"
                    />
                  </label>
                  <span className="canvas-gen-spacer" />
                </div>
                <div className="canvas-gen-row">
                  <label>
                    画幅
                    <select
                      value={genNode.options?.aspect || (genNode.type === "image" ? "1:1" : "16:9")}
                      onChange={(event) => updateGenOption(genNode.id, { aspect: event.target.value })}
                      aria-label="画幅"
                    >
                      {CANVAS_ASPECTS.map((aspect) => (
                        <option key={aspect} value={aspect}>{aspect}</option>
                      ))}
                    </select>
                  </label>
                  <label>
                    输出像素
                    <select
                      value={normalizeCanvasMegapixels(genNode.type, genNode.options?.megapixels)}
                      onChange={(event) => updateGenOption(genNode.id, { megapixels: event.target.value })}
                      aria-label="输出像素"
                    >
                      {CANVAS_MEGAPIXELS[genNode.type === "image" ? "image" : "video"].map((mp) => (
                        <option key={mp} value={mp}>{mp} MP</option>
                      ))}
                    </select>
                  </label>
                  {genNode.type === "video" ? (
                    <label>
                      时长
                      <select
                        value={genNode.options?.seconds || 5}
                        onChange={(event) => updateGenOption(genNode.id, { seconds: Number(event.target.value) || 5 })}
                        aria-label="时长"
                      >
                        {CANVAS_VIDEO_SECONDS.map((seconds) => (
                          <option key={seconds} value={seconds}>{seconds} 秒</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <span className="canvas-gen-spacer" />
                  {genJobState ? (
                    <button
                      type="button"
                      className="mini-button"
                      onClick={() => cancelNodeJob(genNode)}
                    >
                      停止
                    </button>
                  ) : null}
                  <button
                    type="button"
                    className="mini-button accent-button"
                    onClick={() => submitGeneration(genNode.id)}
                    disabled={busyNodeId === genNode.id || Boolean(genJobState) || !String(genNode.prompt || "").trim() || Boolean(genMeta?.error)}
                    title={genJobState ? "当前任务运行中，可先停止或等完成后再生成" : "提交生成任务"}
                  >
                    {busyNodeId === genNode.id ? "提交中…" : genJobState ? "生成中…" : "生成"}
                  </button>
                </div>
              </div>
            ) : null}

            <div className="canvas-toolbar" data-canvas-no-zoom>
              <button type="button" className="canvas-tool-btn" onClick={() => addBlankNode("text")}>＋ 文本</button>
              <button type="button" className="canvas-tool-btn" onClick={() => addBlankNode("image")}>＋ 图片</button>
              <button type="button" className="canvas-tool-btn" onClick={() => addBlankNode("video")}>＋ 视频</button>
              <button
                type="button"
                className="canvas-tool-btn"
                onClick={() => { uploadTargetRef.current = ""; fileInputRef.current?.click(); }}
              >
                上传文件
              </button>
              <span className="canvas-tool-divider" aria-hidden="true" />
              <button type="button" className="canvas-tool-btn" onClick={undo} disabled={!canUndo}>撤销</button>
              <button type="button" className="canvas-tool-btn" onClick={redo} disabled={!canRedo}>重做</button>
              <button type="button" className="canvas-tool-btn" onClick={pasteClipboard} disabled={!clipboardSize} title="粘贴已复制的卡片与连线 (Ctrl+V)">粘贴</button>
              <button type="button" className="canvas-tool-btn" onClick={fitAll}>适应</button>
              <button type="button" className="canvas-tool-btn" onClick={resetView}>重置视图</button>
              <span className="canvas-tool-divider" aria-hidden="true" />
              <button type="button" className="canvas-tool-btn" onClick={exportCanvas} title="导出当前画布为 JSON 备份">导出</button>
              <button
                type="button"
                className="canvas-tool-btn"
                onClick={() => importInputRef.current?.click()}
                disabled={creating}
                title="从 JSON 备份导入为新画布"
              >
                导入
              </button>
              <span className="canvas-tool-divider" aria-hidden="true" />
              <button
                type="button"
                className="canvas-tool-btn"
                onClick={() => setHelpOpen(true)}
                title="快捷键与节点手册 (?)"
              >
                ? 帮助
              </button>
            </div>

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
