import { useCallback, useEffect } from "react";
import { api, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import { mergeSnapshots } from "../shared/snapshotMerge.js";
import { syncGroupGeometry } from "./canvasModel.js";
import { readLastVisit, writeLastVisit } from "./canvasStorage.js";

const CANVAS_SAVE_DELAY_MS = 700;

/**
 * 画布项目持久化：保存队列、离开页面落盘、项目选择/加载与 700ms 防抖自动保存。
 *
 * 从 CanvasPage 抽出的逻辑与副作用；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasPersistence({
  refreshKey = 0,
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
}) {
  const { t } = useI18n();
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
                t("画布也已在其他窗口被修改，已合并 {n} 处同字段冲突并保存当前修改。", { n: result.conflicts.length }),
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
            toast(t("画布保存失败：{error}", { error: t(error.message) }), "error", 6500);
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
  }, [projectRef, queuedProjectRef, saveWaitersRef, savedSnapshotRef, savingRef, setProject, setProjects, setSaveState, t]);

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
  }, [persistProject, projectRef, queuedProjectRef, savedSnapshotRef, savingRef]);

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
  }, [persistProject, projectRef, queuedProjectRef, savedSnapshotRef, savingRef]);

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
    setTitleDraft(target.title || t("未命名画布"));
    setSaveState({ status: "saved", error: "" });
    writeLastVisit(target.id);
    setMode("detail");
  }, [listRenameDraftRef, projectRef, renameDraftRef, resetHistory, savedSnapshotRef, selectedEdgeIdRef, selectedIdsRef, setBusyNodeId, setConnecting, setFailedMedia, setGenNodeId, setListRenameDraft, setMarquee, setMode, setPicker, setProject, setProjectId, setRenameDraft, setRenamingListId, setRenamingNodeId, setSaveState, setSelectedEdgeId, setSelectedIds, setTitleDraft, skipSaveRef, t, textBaselineRef]);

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
        setTitleDraft(target.title || t("未命名画布"));
      } else if (target) {
        selectProject(target);
      } else {
        selectProject(null, { clearVisit: false });
      }
    } catch (error) {
      toast(t("加载画布项目失败：{error}", { error: t(error.message) }), "error", 6500);
    } finally {
      setLoading(false);
    }
  }, [projectRef, savedSnapshotRef, selectProject, setFailedMedia, setLoading, setProject, setProjects, setTitleDraft, skipSaveRef, t]);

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
  }, [initializedRef, loadProjects, flushPendingSave, refreshKey]);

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
  }, [project, persistProject, setSaveState, skipSaveRef]);

  return {
    persistProject,
    flushPendingSave,
    selectProject,
    loadProjects,
  };
}
