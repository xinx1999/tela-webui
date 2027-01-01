import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readStorage, writeStorage } from "./shared/storage.js";
import {
  api, postJson, toast,
} from "./shared/api.js";
import { Topbar } from "./layout/Topbar.jsx";
import { CreatorPanel } from "./creator/CreatorPanel.jsx";
import { useI18n } from "./i18n/i18n.jsx";
import { OutputPanel } from "./creator/OutputPanel.jsx";
import { RecentTasksPanel } from "./creator/RecentTasksPanel.jsx";
import { ConfirmDialog } from "./ui/ConfirmDialog.jsx";
import { ErrorBoundary } from "./ui/ErrorBoundary.jsx";
import { useJobMonitor } from "./shared/useJobMonitor.js";
import { useJobsRevision } from "./shared/jobStore.js";
import { useEngineUpgrade } from "./models/useEngineUpgrade.js";
import { useCreatorForm } from "./creator/useCreatorForm.js";
import { dramaProjectIdForJob, formatCacheBytes, useBootstrap } from "./shared/appHelpers.js";

// 路由级与弹窗级代码分割：首屏只加载创作台，作品库/短剧/示例与各类弹窗按需加载。
const loadLibraryPage = () => import("./library/LibraryPage.jsx");
const loadExamplePage = () => import("./examples/ExamplePage.jsx");
const loadDramaStudio = () => import("./drama/DramaStudio.jsx");
const loadCanvasPage = () => import("./canvas/CanvasPage.jsx");
const LibraryPage = lazy(() => loadLibraryPage().then((module) => ({ default: module.LibraryPage })));
const ExamplePage = lazy(() => loadExamplePage().then((module) => ({ default: module.ExamplePage })));
const DramaStudio = lazy(() => loadDramaStudio().then((module) => ({ default: module.DramaStudio })));
const CanvasPage = lazy(() => loadCanvasPage().then((module) => ({ default: module.CanvasPage })));
const SettingsModal = lazy(() => import("./settings/SettingsModal.jsx").then((module) => ({ default: module.SettingsModal })));
const AIConfigModal = lazy(() => import("./settings/AIConfigModal.jsx").then((module) => ({ default: module.AIConfigModal })));
const PromptSkillsModal = lazy(() => import("./settings/PromptSkillsModal.jsx").then((module) => ({ default: module.PromptSkillsModal })));
const EngineUpgradeModal = lazy(() => import("./models/EngineUpgradeModal.jsx").then((module) => ({ default: module.EngineUpgradeModal })));
const RefModManager = lazy(() => import("./models/RefModManager.jsx").then((module) => ({ default: module.RefModManager })));
const ModelDownloadModal = lazy(() => import("./models/ModelDownloadModal.jsx").then((module) => ({ default: module.ModelDownloadModal })));

const VALID_VIEWS = new Set(["create", "drama", "canvas", "library", "examples"]);

function parseHash(hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  const view = VALID_VIEWS.has(path) ? path : "create";
  const params = new URLSearchParams(query || "");
  const job = params.get("job") || "";
  return { view, job, params };
}

/** T1.2：短剧工作区的内部路由（series / project / tab），非 drama 视图返回 null。 */
function dramaRouteFrom(parsed) {
  if (!parsed || parsed.view !== "drama") return null;
  const get = (key) => String(parsed.params?.get?.(key) || "").trim();
  return { series: get("series"), project: get("project"), tab: get("tab") };
}

function hashFor(view, job = "") {
  return `#/${view}${job ? `?job=${encodeURIComponent(job)}` : ""}`;
}

function ViewLoading({ label = "正在加载工作区…" }) {
  const { t } = useI18n();
  return (
    <div className="view-loading" role="status" aria-live="polite">
      <span className="view-loading-spinner" aria-hidden="true" />
      <span>{t(label)}</span>
    </div>
  );
}

function ModalLoading({ label = "正在加载…" }) {
  const { t } = useI18n();
  return (
    <div className="modal-loading" role="status" aria-live="polite">
      <span className="view-loading-spinner" aria-hidden="true" />
      <span>{t(label)}</span>
    </div>
  );
}

export default function App() {
  const { t } = useI18n();
  const { data, loading, refresh, setData } = useBootstrap();
  const settings = data?.settings || null;
  const system = useMemo(
    () => ({ ...(data?.system || {}), fieldMeta: data?.field_meta || null }),
    [data]
  );
  const models = useMemo(() => data?.models || { checkpoints: [], loras: [], text_encoders: [], vaes: [], upscalers: [], latent_upscalers: [], controlnet: [] }, [data]);
  const invalidModels = data?.invalid_models || [];
  const modelReadiness = data?.model_readiness || {};
  const refmods = data?.refmods || [];

  // location.hash 是视图真源；初始化从 hash 读，切页写 hash，hashchange 同步（P0-3）。
  const initialHashRef = useRef(null);
  if (!initialHashRef.current) {
    initialHashRef.current = parseHash(typeof window !== "undefined" ? window.location.hash : "");
  }
  const [view, setView] = useState(initialHashRef.current.view);
  const [dramaRoute, setDramaRoute] = useState(() => dramaRouteFrom(initialHashRef.current));
  const [visitedViews, setVisitedViews] = useState(() => new Set(["create", initialHashRef.current.view]));
  const [viewRefresh, setViewRefresh] = useState({ drama: 0, canvas: 0 });
  const [recentCollapsed, setRecentCollapsed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [scanSummary, setScanSummary] = useState(null);
  const [modelsModalOpen, setModelsModalOpen] = useState(false);
  const [aiConfigOpen, setAiConfigOpen] = useState(false);
  const [promptSkillsOpen, setPromptSkillsOpen] = useState(false);
  const [refModManagerOpen, setRefModManagerOpen] = useState(false);
  const [dramaImport, setDramaImport] = useState(null);
  const [dramaTarget, setDramaTarget] = useState(null);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [promptLanguage, setPromptLanguage] = useState(() => {
    try {
      return readStorage("tela.promptLanguage") === "en" ? "en" : "zh";
    } catch {
      return "zh";
    }
  });

  const selectJobRef = useRef(null);
  const dramaTargetSeqRef = useRef(0);
  const navigate = useCallback((target, job = "") => {
    const next = VALID_VIEWS.has(target) ? target : "create";
    const nextHash = hashFor(next, job);
    if (typeof window !== "undefined" && window.location.hash !== nextHash) {
      window.location.hash = nextHash;
    }
    setView(next);
    setDramaRoute(next === "drama" ? dramaRouteFrom(parseHash(nextHash)) : null);
    if (job) selectJobRef.current?.(job);
    if (next === "drama" || next === "canvas") {
      setViewRefresh((previous) => ({ ...previous, [next]: previous[next] + 1 }));
    }
  }, []);

  const openDramaJob = useCallback((job) => {
    const projectId = dramaProjectIdForJob(job);
    if (!projectId) {
      toast(t("该任务没有关联可打开的短剧分集。"), "warning");
      return;
    }
    dramaTargetSeqRef.current += 1;
    setDramaTarget({
      projectId,
      token: `${job?.id || "drama"}:${dramaTargetSeqRef.current}`,
    });
    navigate("drama");
  }, [navigate, t]);

  useEffect(() => {
    setVisitedViews((previous) => {
      if (previous.has(view)) return previous;
      const next = new Set(previous);
      next.add(view);
      return next;
    });
  }, [view]);

  // 首屏渲染完成后空闲时预取懒加载工作区，切换视图时无需等待下载。
  useEffect(() => {
    let idleId = null;
    let timer = null;
    const preload = () => {
      loadLibraryPage().catch(() => {});
      loadDramaStudio().catch(() => {});
      loadExamplePage().catch(() => {});
      loadCanvasPage().catch(() => {});
    };
    if (typeof window.requestIdleCallback === "function") {
      idleId = window.requestIdleCallback(preload, { timeout: 2600 });
    } else {
      timer = window.setTimeout(preload, 1600);
    }
    return () => {
      if (idleId !== null && typeof window.cancelIdleCallback === "function") window.cancelIdleCallback(idleId);
      if (timer !== null) window.clearTimeout(timer);
    };
  }, []);

  const {
    jobs, setJobs, jobTotal, selectedJobId, setSelectedJobId, selectedJobRef,
    logRef, onLogScroll, stickLogsToBottom, sseConnected,
    refreshJobs, loadLogs, selectJob, onRetry, onRetryStage2,
    onCancel, onDeleteJob, shutdownInfo, shutdownNow, cancelShutdown,
  } = useJobMonitor({
    settings,
    setView: navigate,
    setConfirmDialog,
    initialSelectedJobId: initialHashRef.current.job,
  });
  const jobsRevision = useJobsRevision();

  const onRefinePreview = useCallback(async (job) => {
    if (!job?.id) return null;
    try {
      const created = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/refine`, { action: "refine" });
      await refreshJobs();
      toast(t("已提交二采精修任务。"), "success", 3200);
      if (created?.id) selectJob(created.id);
      return created;
    } catch (error) {
      toast(t(error.message), "error", 5000);
      return null;
    }
  }, [refreshJobs, selectJob, t]);

  const onDiscardPreview = useCallback(async (job) => {
    if (!job?.id) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(job.id)}/refine`, { action: "discard" });
      await refreshJobs();
      toast(t("已丢弃预览，一采潜变量已清理。"), "success", 3200);
    } catch (error) {
      toast(t(error.message), "error", 5000);
    }
  }, [refreshJobs, t]);

  useEffect(() => {
    selectJobRef.current = selectJob;
  }, [selectJob]);

  useEffect(() => {
    const onHashChange = () => {
      const parsed = parseHash(window.location.hash);
      setView(parsed.view);
      setDramaRoute(dramaRouteFrom(parsed));
      if (parsed.job) {
        selectJob(parsed.job);
      }
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, [selectJob]);

  const {
    creative, set, loras, setLoras, refs, setRefs,
    firstFrame, setFirstFrame, lastFrame, setLastFrame, step, setStep,
    fileInputRef, resolution, effectiveFrames,
    collectPayload, validate, hardwarePayload,
    previewState, precheckState, setPrecheckState,
    applyPrecheckFix, applyModeDefault, applyWorkflow, confirmWorkflowSwitch, applyExample,
    reuseJob, applyRefmod, clearDraft, recipes, saveRecipe, applyRecipe, importRecipes, deleteRecipe,
  } = useCreatorForm({
    settings,
    models,
    navigate,
    setDramaImport,
  });

  // 全局快捷键：Ctrl/Cmd+S 保存短剧、/ 聚焦作品库搜索、1-5 切换主视图。
  // E9：语义判定覆盖自绘 combobox / listbox / dialog / data-overlay，保留旧 backdrop 类名兜底。
  useEffect(() => {
    const onKeyDown = (event) => {
      const target = event.target;
      const inEditable = target instanceof Element && (
        ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName)
        || target.isContentEditable
        || Boolean(target.closest("[role=listbox],[role=combobox],[role=dialog],[data-overlay]"))
      );
      if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === "s") {
        if (view === "drama") {
          event.preventDefault();
          window.dispatchEvent(new CustomEvent("tela:drama-save"));
        }
        return;
      }
      if (inEditable || event.ctrlKey || event.metaKey || event.altKey) return;
      if (document.querySelector(
        ".library-modal-backdrop, .asset-picker-backdrop, .modal-backdrop, "
        + ".examples-modal-backdrop, .compare-backdrop, .confirm-backdrop, "
        + ".drama-asset-preview-backdrop, .picker-backdrop, .prompt-viewer-backdrop"
      )) return;
      if (event.key === "/" && view === "library") {
        const input = document.querySelector(".library-search input");
        if (input instanceof HTMLInputElement) {
          event.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }
      if (["1", "2", "3", "4", "5"].includes(event.key)) {
        const targetView = { "1": "create", "2": "drama", "3": "library", "4": "examples", "5": "canvas" }[event.key];
        if (targetView) {
          event.preventDefault();
          navigate(targetView);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [view, navigate]);

  const changePromptLanguage = (value) => {
    const next = value === "en" ? "en" : "zh";
    setPromptLanguage(next);
    try {
      writeStorage("tela.promptLanguage", next);
    } catch {
      // 本地存储不可用时只保留当前会话设置
    }
  };

  const refreshRefmods = useCallback(async () => {
    try {
      const payload = await api("/api/refmods");
      setData((previous) => (previous ? { ...previous, ...payload } : previous));
    } catch (error) {
      toast(t(error.message), "error", 5000);
    }
  }, [setData, t]);

  const freeVram = async () => {
    try {
      const result = await postJson("/api/free-vram", {});
      const parts = [];
      if (result?.serve_free) {
        parts.push(result.serve_free.ok === false
          ? t("常驻引擎释放失败：{error}", { error: result.serve_free.error || t("未知错误") })
          : t("常驻引擎显存已释放（服务仍在运行）"));
      }
      const llm = result?.llm_free;
      if (llm) {
        if (llm.unloaded_count) parts.push(t("已卸载 {n} 个本地 LLM 模型", { n: llm.unloaded_count }));
        else if (llm.ok === false) parts.push(t(llm.message || "本地 LLM 卸载失败"));
      }
      toast(parts.length ? parts.join(t("；")) : t("当前没有可释放的常驻显存。"), "success", 4500);
    } catch (error) {
      toast(t(error.message), "error", 6000);
    }
  };

  const cleanupUploads = async () => {
    try {
      const stats = await api("/api/uploads/stats");
      const unused = Number(stats?.unused_count) || 0;
      if (!unused) {
        toast(t("没有可清理的未引用素材。"), "success", 3200);
        return;
      }
      const CATEGORY_LABELS = { studio: "创作台", drama: "短剧", canvas: "画布", uploads: "上传素材" };
      const breakdown = Object.entries(stats?.categories || {})
        .sort((a, b) => b[1].count - a[1].count)
        .map(([key, value]) => t("{category} {n} 个", { category: t(CATEGORY_LABELS[key] || key), n: value.count }))
        .join(t("、"));
      setConfirmDialog({
        title: t("清理素材缓存"),
        message: t("确定清理 {n} 个未引用素材吗？", { n: unused }),
        detail: t("可释放约 {size}{breakdown}。仅清理采纳的片段/首尾帧/成片与手动上传素材，正在被作品或项目引用的文件、任务输出与日志都会保留。此操作不可恢复。", {
          size: formatCacheBytes(stats?.unused_bytes),
          breakdown: breakdown ? t("（{breakdown}）", { breakdown }) : "",
        }),
        confirmLabel: t("确认清理"),
        cancelLabel: t("取消"),
        tone: "danger",
        onConfirm: async () => {
          try {
            const result = await postJson("/api/uploads/cleanup", {});
            setConfirmDialog(null);
            toast(t("已清理 {n} 个未引用素材，释放 {size}。", {
              n: result.removed.length,
              size: formatCacheBytes(result.bytes),
            }), "success", 5000);
          } catch (error) {
            toast(t(error.message), "error", 6000);
          }
        },
      });
    } catch (error) {
      toast(t(error.message), "error", 5000);
    }
  };

  const {
    upgradeOpen, setUpgradeOpen, upgradeInfo, setUpgradeInfo,
    loadUpgrade, startUpgrade,
  } = useEngineUpgrade();

  const onPrecheckJump = useCallback(() => {
    const target = document.querySelector("[data-preflight-error]") || document.querySelector(".preflight-item.error");
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
    }
  }, []);

  const changeRamAutoClean = useCallback(async (enabled) => {
    try {
      const payload = await postJson("/api/settings", { ram_auto_clean: Boolean(enabled) });
      if (payload && payload.settings) setData(payload);
      toast(
        enabled
          ? t("已开启低内存实时清理：渲染前检查余量，渲染中实时守护并自动释放可清理的内存。")
          : t("已关闭低内存实时清理：渲染前余量不足时只等待，不自动清理。"),
        "success",
        3600
      );
    } catch (error) {
      toast(t(error.message), "error", 5000);
    }
  }, [setData, t]);

  const onSubmit = async () => {
    if (submitting) return;
    const payload = collectPayload();
    setSubmitting(true);
    try {
      const precheck = await postJson("/api/precheck", payload);
      setPrecheckState({
        ok: Boolean(precheck.ok),
        errors: precheck.errors || [],
        warnings: precheck.warnings || [],
        conflicts: precheck.conflicts || [],
        loading: false,
        stale: false,
      });
      if (!precheck.ok) {
        const count = (precheck.errors || []).length;
        toast(t("提交前发现 {n} 项参数冲突，请在「运行前检查」中点击一键修复或调整参数。", { n: count }), "warning", 6500);
        onPrecheckJump();
        return;
      }
      try { validate(); } catch (error) { toast(t(error.message), "warning"); return; }
      const job = await postJson("/api/jobs", payload);
      clearDraft();
      setSelectedJobId(job.id);
      selectedJobRef.current = job.id;
      if (Number(job.batch_total) > 1) {
        toast(t("已创建 {total} 个批量任务（组 {group}），首个任务 {id} 已入队。", {
          total: job.batch_total,
          group: job.batch_group,
          id: job.id,
        }), "success");
      } else {
        toast(t("任务 {id} 已加入队列。", { id: job.id }), "success");
      }
      // 提交成功后立即释放页面；刷新列表与日志放到后台，避免阻塞按钮和遮罩。
      refreshJobs().catch(() => {});
      loadLogs(job.id).catch(() => {});
    } catch (error) {
      toast(t(error.message), "error", 6500);
    } finally {
      setSubmitting(false);
    }
  };

  const handleUseRefmod = (name) => applyRefmod(name, setRefModManagerOpen);
  const selectedJob = jobs.find((j) => j.id === selectedJobId) || null;
  const createViewActive = view !== "library" && view !== "examples" && view !== "drama" && view !== "canvas";

  return (
    <div className="app-shell">
      {shutdownInfo ? (
        <div className="shutdown-banner" role="status">
          <span className="shutdown-banner-icon" aria-hidden="true">⏻</span>
          <span>
            {t("任务队列已结束，将在")}
            <strong>{Math.max(0, Math.round(Number(shutdownInfo.scheduled_at || 0) - shutdownNow))}</strong>
            {t("秒后自动关机")}
          </span>
          <button type="button" className="mini-button accent-outline" onClick={cancelShutdown}>{t("取消关机")}</button>
        </div>
      ) : null}
      <Topbar system={system} models={models} settings={settings} view={view} onNavigate={navigate} jobCount={jobTotal}
        renderPayload={hardwarePayload}
        onRefresh={() => refresh(true)} onOpenSettings={() => { setScanSummary(null); setSettingsOpen(true); }}
        onOpenAIConfig={() => setAiConfigOpen(true)} onOpenPromptSkills={() => setPromptSkillsOpen(true)} onCleanupUploads={cleanupUploads}
        onFreeVram={freeVram}
        onUpgrade={() => { setUpgradeInfo(null); setUpgradeOpen(true); }}
        updateAvailable={Boolean(upgradeInfo?.update_available)} loading={loading} />
      {/* 主视图首次访问才挂载，之后常驻保活，切回时保留筛选、页码与滚动位置。 */}
      <div className="view-stack">
        {(visitedViews.has("library") || view === "library") ? (
        <div
          className={`view-layer${view === "library" ? " is-active" : ""}`}
          aria-hidden={view !== "library"}
          inert={view !== "library"}
        >
          <ErrorBoundary>
          <Suspense fallback={<ViewLoading label={t("正在加载作品库…")} />}>
          <LibraryPage
            jobs={jobs}
            jobsRevision={jobsRevision}
            selectedJobId={selectedJobId}
            onOpen={(job) => {
              if (!job) { navigate("create"); return; }
              setSelectedJobId(job.id);
              selectedJobRef.current = job.id;
              // 作品库分页后可能打开不在最近任务列表里的旧作品，先并入当前列表以便预览与操作。
              setJobs((previous) => (
                previous.some((item) => item.id === job.id) ? previous : [job, ...previous]
              ));
              loadLogs(job.id).catch(() => {});
              navigate("create");
            }}
            onReuse={reuseJob}
            onOpenDrama={openDramaJob}
            onDelete={onDeleteJob}
            onCancel={onCancel}
            onRetry={onRetry}
            onRefinePreview={onRefinePreview}
            onDiscardPreview={onDiscardPreview}
            onRefresh={() => refreshJobs().catch(() => {})}
          />
          </Suspense>
          </ErrorBoundary>
        </div>
        ) : null}
        {(visitedViews.has("examples") || view === "examples") ? (
        <div
          className={`view-layer${view === "examples" ? " is-active" : ""}`}
          aria-hidden={view !== "examples"}
          inert={view !== "examples"}
        >
          <ErrorBoundary>
          <Suspense fallback={<ViewLoading label={t("正在加载示例库…")} />}>
            <ExamplePage onApply={(example) => applyExample(example, promptLanguage)} />
          </Suspense>
          </ErrorBoundary>
        </div>
        ) : null}
        {(visitedViews.has("drama") || view === "drama") ? (
        <div
          className={`view-layer${view === "drama" ? " is-active" : ""}`}
          aria-hidden={view !== "drama"}
          inert={view !== "drama"}
        >
          <ErrorBoundary>
          <Suspense fallback={<ViewLoading label={t("正在加载短剧工作区…")} />}>
          <DramaStudio
            route={dramaRoute}
            refreshKey={viewRefresh.drama}
            models={models}
            refmods={refmods}
            jobs={jobs}
            settings={settings}
            promptLanguage={promptLanguage}
            initialImport={dramaImport}
            initialTarget={dramaTarget}
            onImportHandled={() => setDramaImport(null)}
            onOpenJob={(jobId) => {
              setSelectedJobId(jobId);
              selectedJobRef.current = jobId;
              loadLogs(jobId).catch(() => {});
              navigate("library", jobId);
            }}
          />
          </Suspense>
          </ErrorBoundary>
        </div>
        ) : null}
        {(visitedViews.has("canvas") || view === "canvas") ? (
        <div
          className={`view-layer${view === "canvas" ? " is-active" : ""}`}
          aria-hidden={view !== "canvas"}
          inert={view !== "canvas"}
        >
          <ErrorBoundary>
          <Suspense fallback={<ViewLoading label={t("正在加载画布…")} />}>
          <CanvasPage
            refreshKey={viewRefresh.canvas}
            jobs={jobs}
            models={models}
            onReuseJob={reuseJob}
            onRefreshJobs={refreshJobs}
            active={view === "canvas"}
          />
          </Suspense>
          </ErrorBoundary>
        </div>
        ) : null}
        {(visitedViews.has("create") || createViewActive) ? (
        <div
          className={`view-layer${createViewActive ? " is-active" : ""}`}
          aria-hidden={!createViewActive}
          inert={!createViewActive}
        >
          <ErrorBoundary>
          <div className={`main-grid wizard-grid${recentCollapsed ? " recent-collapsed" : ""}${selectedJob ? "" : " preview-compact"}`}>
            <CreatorPanel creative={creative} set={set} resolution={resolution} alignedFrames={effectiveFrames}
              models={models} loras={loras} setLoras={setLoras} refs={refs} setRefs={setRefs}
              firstFrame={firstFrame} setFirstFrame={setFirstFrame} lastFrame={lastFrame} setLastFrame={setLastFrame}
              fileInputRef={fileInputRef} preview={previewState.command} previewMeta={previewState}
              precheck={precheckState} onApplyFix={applyPrecheckFix} onPrecheckJump={onPrecheckJump}
              modelReadiness={modelReadiness} invalidModels={invalidModels}
              onSubmit={onSubmit} submitting={submitting} jobs={jobs}
              onCancel={onCancel} settings={settings} system={system} onOpenSettings={() => { setScanSummary(null); setSettingsOpen(true); }}
              onRamAutoCleanChange={changeRamAutoClean}
              refmods={refmods}
              onOpenRefModManager={() => setRefModManagerOpen(true)}
              onUseRefmod={handleUseRefmod}
              onModeChange={(mode) => applyModeDefault(mode, { notify: true })}
              onWorkflowChange={applyWorkflow}
              onConfirmWorkflow={confirmWorkflowSwitch}
              recipes={recipes}
              onSaveRecipe={saveRecipe}
              onApplyRecipe={applyRecipe}
              onDeleteRecipe={deleteRecipe}
              onImportRecipes={importRecipes}
              loading={loading}
              promptLanguage={promptLanguage}
              onPromptLanguageChange={changePromptLanguage}
              onOpenAIConfig={() => setAiConfigOpen(true)}
              step={step} setStep={setStep} />
            <OutputPanel selectedJobId={selectedJobId} setSelectedJobId={selectJob}
              logRef={logRef} onLogScroll={onLogScroll} stickLogsToBottom={stickLogsToBottom}
              selectedJob={selectedJob} sseConnected={sseConnected} setConfirmDialog={setConfirmDialog}
              onCancel={onCancel} onReuse={reuseJob} onOpenDrama={openDramaJob} onDelete={onDeleteJob} onRetry={onRetry}
              onRetryStage2={onRetryStage2} onRefinePreview={onRefinePreview} onDiscardPreview={onDiscardPreview} />
            <RecentTasksPanel jobs={jobs} total={jobTotal} selectedJobId={selectedJobId} onSelect={selectJob} onNavigate={navigate}
              collapsed={recentCollapsed} onToggleCollapsed={() => setRecentCollapsed((value) => !value)} />
          </div>
          </ErrorBoundary>
        </div>
        ) : null}
      </div>
      {settingsOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载设置…")} />}>
        <SettingsModal settings={settings} system={system} models={models} scanSummary={scanSummary}
          onClose={() => setSettingsOpen(false)}
          onOpenModels={() => setModelsModalOpen(true)}
          onSaved={(payload) => { refresh(true); setScanSummary(payload); toast(t("配置已保存，模型扫描完成。")); }} />
        </Suspense>
        </ErrorBoundary>
      )}
      {modelsModalOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载模型下载…")} />}>
        <ModelDownloadModal open modelsDir={settings?.models_dir || ""} settings={settings}
          onClose={() => setModelsModalOpen(false)}
          onRefresh={() => refresh(true)} />
        </Suspense>
        </ErrorBoundary>
      )}
      {aiConfigOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载 AI 配置…")} />}>
        <AIConfigModal
          settings={settings}
          onClose={() => setAiConfigOpen(false)}
          onSaved={(nextSettings) => {
            setData((previous) => (previous ? { ...previous, settings: nextSettings } : previous));
            setAiConfigOpen(false);
          }}
        />
        </Suspense>
        </ErrorBoundary>
      )}
      {promptSkillsOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载提示词技能…")} />}>
        <PromptSkillsModal onClose={() => setPromptSkillsOpen(false)} />
        </Suspense>
        </ErrorBoundary>
      )}
      {refModManagerOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载 RefMod 管理器…")} />}>
        <RefModManager
          modelsDir={settings?.models_dir || ""}
          jobs={jobs}
          onClose={() => setRefModManagerOpen(false)}
          onChanged={refreshRefmods}
          onUse={handleUseRefmod}
        />
        </Suspense>
        </ErrorBoundary>
      )}
      {upgradeOpen && (
        <ErrorBoundary>
        <Suspense fallback={<ModalLoading label={t("正在加载引擎升级…")} />}>
        <EngineUpgradeModal
          open
          info={upgradeInfo}
          onClose={() => setUpgradeOpen(false)}
          onRefresh={loadUpgrade}
          onStart={startUpgrade}
        />
        </Suspense>
        </ErrorBoundary>
      )}
      <ConfirmDialog
        open={Boolean(confirmDialog)}
        title={confirmDialog?.title}
        message={confirmDialog?.message}
        detail={confirmDialog?.detail}
        confirmLabel={confirmDialog?.confirmLabel}
        cancelLabel={confirmDialog?.cancelLabel}
        tone={confirmDialog?.tone}
        onConfirm={confirmDialog?.onConfirm}
        onCancel={() => setConfirmDialog(null)}
      />
      <div className="toast-stack" id="toastStack" aria-live="polite" />
    </div>
  );
}
