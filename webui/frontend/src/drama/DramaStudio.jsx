import React, { useCallback, useEffect, useRef, useState } from "react";
import "../styles/styles.drama.css";
import { removeStorage } from "../shared/storage.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  api, postJson, toast, basename,
} from "../shared/api.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { requestPromptAssistant } from "../shared/promptAssistantClient.js";
import { DramaDetailPage } from "./DramaDetailPage.jsx";
import { DramaAssetsPage } from "./DramaAssetsPage.jsx";
import { useDramaWatchers } from "./useDramaWatchers.js";
import { useDramaAiAssist } from "./useDramaAiAssist.js";
import { useDramaRenderQueue } from "./useDramaRenderQueue.js";
import { useDramaPersistence } from "./useDramaPersistence.js";
import { useDramaShotSelection } from "./useDramaShotSelection.js";
import { useDramaDialogs } from "./useDramaDialogs.js";
import { defaultDramaTab, formatDramaRoute, isValidDramaTab, parseDramaRoute } from "../shared/dramaRoute.js";
import { usePagination } from "../ui/Pagination.jsx";
import { LibraryAssetPicker } from "../library/LibraryAssetPicker.jsx";
import {
  dramaModelLabel,
  dramaTotalFrames,
  buildAssetImagePayload,
  buildExtensionPayload,
  buildKeyframePayload,
  createDramaProject,
  createEpisodeFromProject,
  createExtension,
  createShot,
  dramaAssetReadiness,
  dramaStoryboardBusy,
  invalidateDramaFilm,
  projectFromExample,
  projectFromJob,
  dramaReviewStats,
  keyframeMissingShots,
  patchLookOnCharacter,
  quickVideoModel,
  recommendedDramaProfile,
  recomputeShotChain,
  reorderShot,
  resolveCharacterLook,
  splitScriptToShots,
} from "./dramaHelpers.js";

import {
  AiDramaDraftDialog,
  AssetPreviewModal,
  DramaEpisodes,
  DramaSeriesHome,
  EMPTY_LIST,
  NamePromptDialog,
  assetName,
  assetProgressKey,
  episodeNumber,
  groupDramaSeries,
  hydrateProjectFromSeries,
  mergeWatchers,
  mergeSharedAssets,
  nextEpisodeLabel,
  parseDramaTitle,
  projectWatchers,
  shotStage,
} from "./dramaParts.jsx";

export function DramaStudio({
  refreshKey = 0,
  models = { checkpoints: [], loras: [], text_encoders: [] },
  refmods = EMPTY_LIST,
  jobs = EMPTY_LIST,
  settings = {},
  promptLanguage = "zh",
  initialImport = null,
  initialTarget = null,
  route = null,
  onImportHandled,
  onOpenJob,
}) {
  const { t } = useI18n();
  const [projects, setProjects] = useState([]);
  const [seriesLibrary, setSeriesLibrary] = useState([]);
  const seriesLibraryRef = useRef([]);
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [seriesSyncError, setSeriesSyncError] = useState("");
  const seriesSyncErrorRef = useRef("");
  const lastSeriesSyncAlertRef = useRef("");
  const lastAutosaveAlertRef = useRef("");
  const [busy, setBusy] = useState({});
  const [preflight, setPreflight] = useState(null);
  const [renderCheck, setRenderCheck] = useState({ loading: false, issues: [] });
  const [splitCount, setSplitCount] = useState(4);
  const [keyframing, setKeyframing] = useState(false);
  // T0.4：单镜删除后的 8 秒撤销缓冲区（仅内存，不持久化）。
  const [undoDelete, setUndoDelete] = useState(null);
  const undoDeleteTimerRef = useRef(null);
  // T1.2：初始视图/页签来自 #hash 路由（#/drama?series=… / #/drama?project=…&tab=…）。
  const initialRoute = route || {};
  const [view, setView] = useState(() => (
    initialRoute.project ? "detail" : initialRoute.series ? "episodes" : "list"
  ));
  const [activeSeries, setActiveSeries] = useState(initialRoute.series || "");
  const [activeTab, setActiveTab] = useState(() => (isValidDramaTab(initialRoute.tab) ? initialRoute.tab : "script"));
  // T3.7：剧本页「去编辑」跳到 系列资产·剧情状态 子页的令牌。
  const [assetsJump, setAssetsJump] = useState({ sub: "", seq: 0 });
  const projectRef = useRef(null);
  const busyRef = useRef({});
  const revisionRef = useRef(0);
  const saveCountRef = useRef(0);
  const checkProjectRef = useRef(null);
  const handlingRef = useRef(new Set());
  const continueQueueRef = useRef(null);
  const assembleResumeRef = useRef("");
  const queueResumeRef = useRef("");
  const processedImportRef = useRef("");
  const processedTargetRef = useRef("");
  const dirtyRef = useRef(false);
  const savedProjectSnapshotsRef = useRef(new Map());
  const splitPlanProjectRef = useRef("");
  const tabSyncSeqRef = useRef(0);
  const pageRef = useRef(null);
  const scrollMemoryRef = useRef({});
  const scrollKeyRef = useRef("");

  const {
    syncSeriesFromProject,
    setCurrentProject,
    commitDramaSnapshot,
    persistNow,
    loadProjects,
    checkProject,
    runPreflight,
  } = useDramaPersistence({
    refreshKey,
    models,
    projects,
    setProjects,
    seriesLibrary,
    setSeriesLibrary,
    seriesLibraryRef,
    project,
    setProject,
    projectRef,
    setLoading,
    setSaving,
    dirty,
    setDirty,
    setSaveError,
    setSeriesSyncError,
    seriesSyncErrorRef,
    lastSeriesSyncAlertRef,
    lastAutosaveAlertRef,
    setPreflight,
    setRenderCheck,
    revisionRef,
    saveCountRef,
    checkProjectRef,
    dirtyRef,
    savedProjectSnapshotsRef,
  });


  const { setWatchers, watchersRef, addWatchers, assetProgress, setAssetProgress } = useDramaWatchers({
    jobs,
    projectRef,
    setProject,
    setProjects,
    setDirty,
    handlingRef,
    revisionRef,
    savedProjectSnapshotsRef,
    continueQueueRef,
    syncSeriesFromProject,
  });

  const dialogs = useDramaDialogs();
  const {
    newProjectOpen, setNewProjectOpen, newProjectName, setNewProjectName,
    newProjectBusy, setNewProjectBusy, inheritAssets, setInheritAssets,
    inheritSource, setInheritSource, newDialogMode, setNewDialogMode,
    confirmDialog, setConfirmDialog, settingsOpen, setSettingsOpen,
    assetPreview, setAssetPreview, assetLibraryTarget, setAssetLibraryTarget,
  } = dialogs;

  // 角色 / 场景 / 分镜 / 续写列表分页：角色与场景卡片较大，默认每页 10 条；
  // 切换项目自动回到第 1 页并重置默认条数。
  const projectResetKey = project?.id || "";
  const characterPager = usePagination(project?.characters || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
    defaultSize: 10,
  });
  const scenePager = usePagination(project?.scenes || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
    defaultSize: 10,
  });
  const extensionPager = usePagination(project?.extensions || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
  });

  const scrollKey = `${view}|${view === "episodes"
    ? activeSeries
    : view === "detail"
      ? `${project?.id || ""}|${activeTab}`
      : ""}`;

  // 记住各内部视图的滚动位置；切项目或首次进入某个视图时回到顶部。
  useEffect(() => {
    scrollKeyRef.current = scrollKey;
    const saved = scrollMemoryRef.current[scrollKey] || 0;
    const restore = () => {
      if (pageRef.current) pageRef.current.scrollTop = saved;
    };
    const frame = window.requestAnimationFrame(() => {
      restore();
      window.requestAnimationFrame(restore);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [scrollKey]);

  const handlePageScroll = (event) => {
    scrollMemoryRef.current[scrollKeyRef.current] = event.currentTarget.scrollTop;
  };

  const closeAssetPreview = useCallback(() => {
    setAssetPreview(null);
  }, [setAssetPreview]);


  useEffect(() => {
    try {
      removeStorage("tela.drama.tab");
    } catch {
      // 本地存储不可用时忽略。
    }
  }, []);






  const shotSelection = useDramaShotSelection({
    project, projectRef, setCurrentProject, setConfirmDialog, projectResetKey,
  });
  const {
    shotFilter, setShotFilter, shotSelectMode, setShotSelectMode,
    selectedShotIds, setSelectedShotIds, batchShotSeconds, batchShotSecondsValid, setBatchShotSeconds,
    shotJumpValue, setShotJumpValue, pendingShotJumpRef,
    shotEntries, shotPager, shotFilterCounts, toggleSelectShot, toggleSelectCurrentPage,
    jumpToShot, jumpToShotIndex, applyBatchShotSeconds, requestBatchDeleteShots,
    batchShotCharacterIds, setBatchShotCharacterIds,
    batchShotCharacterMode, setBatchShotCharacterMode,
    batchShotSceneId, setBatchShotSceneId,
    batchShotKeyframeFirst, setBatchShotKeyframeFirst,
    batchShotChain, setBatchShotChain,
    applyBatchShotCharacters, applyBatchShotScene, applyBatchShotKeyframeFirst, applyBatchShotChain, applyBatchShotReview,
  } = shotSelection;





  const {
    aiDraftOpen,
    setAiDraftOpen,
    createAiDramaDraft,
    aiSplitting,
    aiSplitPreview,
    setAiSplitPreview,
    aiEpisodeExpanding,
    aiEpisodePreview,
    setAiEpisodePreview,
    aiSplitScript,
    applyAiSplit,
    createMissingAiAssets,
    updateAiPreviewShot,
    replaceWithAiSplit,
    cancelAiSplit,
    aiExpandEpisode,
    applyAiEpisode,
    requestApplyAiEpisode,
    cancelAiEpisode,
  } = useDramaAiAssist({
    projectRef,
    seriesLibraryRef,
    pendingShotJumpRef,
    splitCount,
    setCurrentProject,
    persistNow,
    setConfirmDialog,
    setShotFilter,
    setActiveTab,
    projects,
    setProjects,
    setSeriesLibrary,
    setProject,
    setDirty,
    setActiveSeries,
    setView,
    savedProjectSnapshotsRef,
    models,
  });




  useEffect(() => {
    setAiSplitPreview(null);
    setAiEpisodePreview(null);
    splitPlanProjectRef.current = "";
  }, [project?.id, setAiEpisodePreview, setAiSplitPreview]);

  useEffect(() => {
    const current = projectRef.current;
    if (!current?.id || splitPlanProjectRef.current === current.id) return;
    const seriesPlan = seriesLibraryRef.current.find((item) => item.id === current?.series_id);
    const plannedShots = Math.trunc(Number(seriesPlan?.shots_per_episode));
    if (!Number.isFinite(plannedShots) || plannedShots < 1 || plannedShots > 12) return;
    splitPlanProjectRef.current = current.id;
    setSplitCount(plannedShots);
  }, [project?.id, seriesLibrary, setAiEpisodePreview, setAiSplitPreview]);

  // T1.2：进入短剧页仍由 useDramaPersistence 按 refreshKey 重新拉项目与系列数据；
  // 页签改由路由与项目状态决定，不再强制回到「剧本」页（刷新/后退/软刷新都保留当前页签）。

  const updateScript = useCallback((script) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    setAiSplitPreview(null);
    setAiEpisodePreview(null);
    setCurrentProject({ ...current, script });
  }, [setAiEpisodePreview, setAiSplitPreview, setCurrentProject]);

  const updateStateCarry = useCallback((state_carry) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    setAiEpisodePreview(null);
    setCurrentProject(invalidateDramaFilm({ ...current, state_carry }));
  }, [setAiEpisodePreview, setCurrentProject]);

  const splitScript = useCallback((count) => {
    const current = projectRef.current;
    if (!current) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再拆解剧本。"), "warning", 4600);
      return;
    }
    const nextShots = splitScriptToShots(current.script, count);
    if (!nextShots.length) {
      toast(t("剧本还没有可拆分的内容。"), "warning", 3600);
      return;
    }
    const appended = nextShots.map((shot, index) => (
      index === 0 && current.shots.length ? { ...shot, chain: true } : shot
    ));
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain([...current.shots, ...appended]),
    }));
    setShotFilter("all");
    pendingShotJumpRef.current = current.shots.length + 1;
    setActiveTab("shots");
    toast(t("已从剧本拆分 {n} 个镜头。", { n: nextShots.length }), "success", 4200);
  }, [pendingShotJumpRef, setCurrentProject, setShotFilter, t]);


  /**
   * T0.2：关键帧试拍只提交传入的镜头，且提交时不先清空已有 keyframe_url；
   * 新图成功采纳后才替换旧图，失败也会保留旧图（见 patchDramaProjectForJob）。
   */
  const submitKeyframePreview = useCallback(async (shotsToPreview) => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再试拍关键帧。"), "warning", 4600);
      return;
    }
    const shots = (Array.isArray(shotsToPreview) ? shotsToPreview : [])
      .filter((shot) => String(shot.prompt || "").trim());
    if (!shots.length) {
      toast(t("请先拆分或填写分镜提示词。"), "warning", 4200);
      return;
    }
    let payloads;
    try {
      payloads = shots.map((shot) => ({
        shot,
        payload: buildKeyframePayload(current, shot, models),
      }));
    } catch (error) {
      toast(t(error.message), "error", 7200);
      return;
    }
    setKeyframing(true);
    const submitted = [];
    try {
      const watchItems = [];
      let updatedShots = [...current.shots];
      for (const { shot, payload } of payloads) {
        const job = await postJson("/api/jobs", payload);
        submitted.push(job.id);
        updatedShots = updatedShots.map((item) => (
          item.id === shot.id
            ? {
                ...item,
                keyframe_status: "generating",
                keyframe_job_id: job.id,
              }
            : item
        ));
        watchItems.push({
          key: `${job.id}:keyframe:${shot.id}`,
          jobId: job.id,
          projectId: current.id,
          type: "keyframe",
          targetId: shot.id,
        });
      }
      const next = { ...current, shots: updatedShots };
      commitDramaSnapshot(next);
      addWatchers(watchItems);
      await persistNow(next, { quiet: true });
      toast(t("{n} 个关键帧已加入生成队列，完成后会在分镜卡片显示。", { n: watchItems.length }), "success", 4600);
    } catch (error) {
      await Promise.all(submitted.map((jobId) => (
        postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}).catch(() => null)
      )));
      toast(t(error.message), "error", 7200);
    } finally {
      setKeyframing(false);
    }
  }, [addWatchers, commitDramaSnapshot, keyframing, models, persistNow, projectRef, t]);

  /** 默认入口：只给还没有关键帧（且非生成中）的分镜补拍。 */
  const previewMissingKeyframes = useCallback(() => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再试拍关键帧。"), "warning", 4600);
      return;
    }
    const missing = keyframeMissingShots(current.shots);
    if (!missing.length) {
      toast(t("所有分镜都有关键帧，无需补拍；如需重拍请用「重拍全部关键帧」。"), "info", 4200);
      return;
    }
    return submitKeyframePreview(missing);
  }, [keyframing, projectRef, submitKeyframePreview, t]);

  /** 全量重拍：已有任何关键帧时先确认；新图成功前不替换旧图。 */
  const requestPreviewAllKeyframes = useCallback(() => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再试拍关键帧。"), "warning", 4600);
      return;
    }
    const shots = (current.shots || []).filter((shot) => String(shot.prompt || "").trim());
    if (!shots.length) {
      toast(t("请先拆分或填写分镜提示词。"), "warning", 4200);
      return;
    }
    const existing = shots.filter((shot) => Boolean(shot.keyframe_url)).length;
    if (!existing) {
      submitKeyframePreview(shots);
      return;
    }
    setConfirmDialog({
      title: t("重拍全部关键帧"),
      message: t("将重新试拍全部 {n} 个镜头的关键帧。", { n: shots.length }),
      detail: t("其中 {m} 镜已有关键帧：新图生成成功前不会替换旧图，失败也会保留旧图。", { m: existing }),
      confirmLabel: t("全部重拍"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: () => {
        setConfirmDialog(null);
        submitKeyframePreview(shots);
      },
    });
  }, [keyframing, projectRef, setConfirmDialog, submitKeyframePreview, t]);

  const updateSplitCount = useCallback((count) => {
    setSplitCount(Math.max(1, Math.min(12, Math.round(count) || 1)));
  }, []);

  const runBusy = useCallback(async (key, task) => {
    if (busyRef.current[key]) return;
    busyRef.current = { ...busyRef.current, [key]: true };
    setBusy(busyRef.current);
    try {
      await task();
    } catch (error) {
      toast(t(error.message), "error", 6500);
    } finally {
      const next = { ...busyRef.current };
      delete next[key];
      busyRef.current = next;
      setBusy(next);
    }
  }, [t]);

  const saveProjectNow = useCallback(() => runBusy("save-project", async () => {
    await persistNow(projectRef.current, { quiet: false });
    if (!seriesSyncErrorRef.current) {
      toast(t("短剧项目已保存。"), "success", 3200);
    }
  }), [persistNow, runBusy, t]);

  // Ctrl/Cmd+S 保存当前短剧项目（由 App 统一派发事件）。
  useEffect(() => {
    const onSaveShortcut = () => {
      if (view !== "detail" || !projectRef.current) return;
      saveProjectNow();
    };
    window.addEventListener("tela:drama-save", onSaveShortcut);
    return () => window.removeEventListener("tela:drama-save", onSaveShortcut);
  }, [saveProjectNow, view]);

  const openNewSeriesDialog = useCallback(() => {
    setNewDialogMode("series");
    setNewProjectName(`未命名短剧 ${groupDramaSeries(projects).length + 1}`);
    setInheritSource(null);
    setNewProjectOpen(true);
  }, [projects, setInheritSource, setNewDialogMode, setNewProjectName, setNewProjectOpen]);


  const openNewEpisodeDialog = useCallback((series) => {
    const name = series || activeSeries;
    const existing = groupDramaSeries(projects).find((item) => item.name === name)?.episodes || [];
    // Prefer the episode with the richest reusable assets (old series may keep
    // characters only in the first episode); break ties by highest episode number.
    const assetScore = (item) => (item.characters?.length || 0) + (item.scenes?.length || 0);
    const source = existing.reduce((best, item) => {
      if (!best) return item;
      const score = assetScore(item);
      const bestScore = assetScore(best);
      if (score > bestScore) return item;
      if (score === bestScore && episodeNumber(item.episodeLabel) > episodeNumber(best.episodeLabel)) return item;
      return best;
    }, null);
    setNewDialogMode("episode");
    setNewProjectName(nextEpisodeLabel(existing));
    setInheritSource(source || null);
    setInheritAssets(Boolean(source));
    setActiveSeries(name);
    setNewProjectOpen(true);
  }, [activeSeries, projects, setInheritAssets, setInheritSource, setNewDialogMode, setNewProjectName, setNewProjectOpen]);


  const submitNewProject = useCallback(async () => {
    const name = newProjectName.trim();
    if (!name || newProjectBusy) return;
    const episodeMode = newDialogMode === "episode" && Boolean(activeSeries);
    const title = episodeMode ? `${activeSeries}·${name}` : `${name}·第一集`;
    const series = parseDramaTitle(title).series;
    if (!episodeMode && projects.some((item) => parseDramaTitle(item.title).series === name)) {
      toast(t("已存在同名短剧，请换一个名称。"), "warning", 4200);
      return;
    }
    if (episodeMode) {
      if (series !== activeSeries) {
        toast(t("分集名称请写成「第二集」这样的格式。"), "warning", 4200);
        return;
      }
      const sameEpisode = projects.some((item) => {
        const parsed = parseDramaTitle(item.title);
        return parsed.series === activeSeries && (parsed.episode || "正片") === name;
      });
      if (sameEpisode) {
        toast(t("「{series}」里已经有「{name}」了。", { series: activeSeries, name }), "warning", 4200);
        return;
      }
    }
    setNewProjectBusy(true);
    try {
      if (dirty && projectRef.current) {
        await persistNow(projectRef.current, { quiet: false });
      }
      const shouldInherit = episodeMode && inheritAssets && inheritSource;
      const blank = shouldInherit
        ? createEpisodeFromProject(inheritSource, title)
        : createDramaProject({
            title,
            models,
            precision: projectRef.current?.precision || "int8",
          });

      let seriesId = "";
      if (episodeMode) {
        const matched = seriesLibraryRef.current.find((item) => item.title === activeSeries);
        if (matched) seriesId = matched.id;
      } else {
        const createdSeries = await postJson("/api/drama/series", {
          title: series,
          style: blank.style,
          aspect: blank.aspect,
          megapixels: blank.megapixels,
          precision: blank.precision,
          audio: blank.audio,
          model: blank.model,
          characters: [],
          scenes: [],
        });
        seriesId = createdSeries.id;
        const nextLibrary = [createdSeries, ...seriesLibraryRef.current];
        seriesLibraryRef.current = nextLibrary;
        setSeriesLibrary(nextLibrary);
      }
      blank.series_id = seriesId;
      const saved = await postJson("/api/drama/projects", blank);
      savedProjectSnapshotsRef.current.set(saved.id, saved);
      setProjects((previous) => [saved, ...previous]);
      setNewProjectOpen(false);
      setActiveSeries(series);
      if (episodeMode) {
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab("script");
        setView("detail");
        toast(t("分集「{name}」已创建。", { name }), "success", 4200);
      } else {
        // T1.3：新建空白短剧直接进入第一集开始创作，不再停在分集页。
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab("script");
        setView("detail");
        toast(t("短剧「{name}」已创建，已进入第一集。", { name }), "success", 4600);
      }
    } catch (error) {
      toast(t(error.message), "error", 6500);
    } finally {
      setNewProjectBusy(false);
    }
  }, [activeSeries, dirty, inheritAssets, inheritSource, models, newDialogMode, newProjectBusy, newProjectName, persistNow, projects, setNewProjectBusy, setNewProjectOpen, t]);

  const generateAiDramaDraft = useCallback((payload) => (
    postJson("/api/drama/ai-draft", payload)
  ), []);



  useEffect(() => {
    if (!initialImport || loading) return;
    const token = String(initialImport.token || initialImport.kind || "");
    if (!token || processedImportRef.current === token) return;
    processedImportRef.current = token;
    const importProject = async () => {
      try {
        const imported = initialImport.kind === "job"
          ? projectFromJob(initialImport.job, models, projectRef.current?.precision || "int8")
          : projectFromExample(initialImport.example, models, projectRef.current?.precision || "int8", promptLanguage);
        const saved = await postJson("/api/drama/projects", imported.project);
        savedProjectSnapshotsRef.current.set(saved.id, saved);
        setProjects((previous) => [saved, ...previous]);
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab("script");
        setView("detail");
        setWatchers((previous) => mergeWatchers(previous, projectWatchers(saved)));
        toast(t("已导入短剧项目，可继续补充角色、场景与分镜。"), "success", 5600);
        onImportHandled?.();
      } catch (error) {
        toast(t(error.message), "error", 6500);
      }
    };
    importProject();
  }, [initialImport, loading, models, onImportHandled, promptLanguage, setWatchers, t]);

  const openSeries = useCallback((series) => {
    setActiveSeries(series);
    setView("episodes");
  }, []);

  const switchProject = useCallback(async (projectId, { tab = "" } = {}) => {
    if (!projectId) return;
    if (view === "detail" && projectId === projectRef.current?.id) return;
    try {
      if (dirty && projectRef.current) {
        await persistNow(projectRef.current, { quiet: false });
      }
      const rawNext = await api(`/api/drama/projects/${encodeURIComponent(projectId)}`);
      let activeSeriesList = seriesLibraryRef.current;
      if (rawNext.series_id) {
        try {
          const freshSeries = await api(`/api/drama/series/${encodeURIComponent(rawNext.series_id)}`);
          if (freshSeries?.id) {
            activeSeriesList = [
              ...seriesLibraryRef.current.filter((item) => item.id !== freshSeries.id),
              freshSeries,
            ];
            seriesLibraryRef.current = activeSeriesList;
            setSeriesLibrary(activeSeriesList);
          }
        } catch {
          // 单系列刷新失败时退回已有缓存，不阻塞进入剧集。
        }
      }
      const next = hydrateProjectFromSeries(rawNext, activeSeriesList);
      savedProjectSnapshotsRef.current.set(next.id, next);
      projectRef.current = next;
      setProject(next);
      setProjects((previous) => previous.map((item) => (
        item.id === next.id ? next : item
      )));
      setActiveSeries(parseDramaTitle(next.title).series);
      setDirty(false);
      // T1.2：进入分集的默认页签按项目状态决定（有分镜 → 分镜台，否则剧本页）。
      setActiveTab(isValidDramaTab(tab) ? tab : defaultDramaTab(next));
      setWatchers((previous) => mergeWatchers(previous, projectWatchers(next)));
      setView("detail");
    } catch (error) {
      toast(t(error.message), "error", 6500);
      // 路由指向的分集不存在时回到列表，避免停在加载不出来的详情页。
      if (!projectRef.current) setView("list");
    }
  }, [dirty, persistNow, setWatchers, view, t]);

  // 系列资产是详情页的第一个页签；切入时拉取最新系列角色与场景，本地未保存内容先落盘，拉取期间有新输入则不覆盖。
  const openAssets = useCallback(() => {
    const current = projectRef.current;
    if (!current?.id) return;
    const projectId = current.id;
    const seq = tabSyncSeqRef.current + 1;
    tabSyncSeqRef.current = seq;
    setActiveTab("assets");
    (async () => {
      try {
        if (dirtyRef.current) {
          await persistNow(projectRef.current, { quiet: true });
        }
        if (projectRef.current?.id !== projectId || tabSyncSeqRef.current !== seq) return;
        const revisionAtFetch = revisionRef.current;
        const seriesId = projectRef.current?.series_id;
        let source = null;
        if (seriesId) {
          const freshSeries = await api(`/api/drama/series/${encodeURIComponent(seriesId)}`);
          if (!freshSeries?.id) return;
          source = freshSeries;
          const nextLibrary = [
            ...seriesLibraryRef.current.filter((item) => item.id !== freshSeries.id),
            freshSeries,
          ];
          seriesLibraryRef.current = nextLibrary;
          setSeriesLibrary(nextLibrary);
        } else {
          const freshProject = await api(`/api/drama/projects/${encodeURIComponent(projectId)}`);
          if (!freshProject?.id) return;
          source = freshProject;
        }
        if (
          tabSyncSeqRef.current !== seq
          || projectRef.current?.id !== projectId
          || revisionRef.current !== revisionAtFetch
        ) return;
        const localCharacters = Array.isArray(projectRef.current?.characters) ? projectRef.current.characters : [];
        const localScenes = Array.isArray(projectRef.current?.scenes) ? projectRef.current.scenes : [];
        const mergedCharacters = Array.isArray(source.characters)
          ? mergeSharedAssets(localCharacters, source.characters)
          : localCharacters;
        const mergedScenes = Array.isArray(source.scenes)
          ? mergeSharedAssets(localScenes, source.scenes)
          : localScenes;
        const healed = (
          (Array.isArray(source.characters)
            && mergedCharacters.some((item, index) => item !== source.characters[index]))
          || (Array.isArray(source.scenes)
            && mergedScenes.some((item, index) => item !== source.scenes[index]))
        );
        setCurrentProject(
          { ...projectRef.current, characters: mergedCharacters, scenes: mergedScenes },
          { markDirty: false }
        );
        const baseSnapshot = savedProjectSnapshotsRef.current.get(projectId);
        if (baseSnapshot) {
          savedProjectSnapshotsRef.current.set(projectId, {
            ...baseSnapshot,
            characters: mergedCharacters,
            scenes: mergedScenes,
          });
        }
        if (healed && projectRef.current?.series_id) {
          // 任务完成时系列同步失败的旧数据：用分集里已就绪的参考图修复系列库。
          await syncSeriesFromProject(
            { ...projectRef.current, characters: mergedCharacters, scenes: mergedScenes },
            { quiet: true },
          );
        }
      } catch (error) {
        toast(error?.message || t("拉取最新数据失败，请稍后重试。"), "error", 5000);
      }
    })();
  }, [persistNow, setCurrentProject, syncSeriesFromProject, t]);

  const handleTabChange = useCallback((nextTab) => {
    if (nextTab === "assets") {
      openAssets();
      return;
    }
    tabSyncSeqRef.current += 1;
    setActiveTab(nextTab);
  }, [openAssets]);

  // T3.7：剧本页「去编辑」→ 系列资产 · 剧情状态子页。
  const goAssetsCarry = useCallback(() => {
    setAssetsJump((previous) => ({ sub: "carry", seq: previous.seq + 1 }));
    openAssets();
  }, [openAssets]);
  const seriesEpisodeCount = projects.filter((item) => parseDramaTitle(item.title).series === activeSeries).length;

  // T1.2：外部路由（浏览器后退 / 直接粘贴链接）驱动内部视图；project 优先，其次 series，最后回列表。
  useEffect(() => {
    if (!route) return;
    if (route.project) {
      if (projectRef.current?.id === route.project) {
        if (isValidDramaTab(route.tab) && route.tab !== activeTab) {
          handleTabChange(route.tab);
        }
        return;
      }
      switchProject(route.project, { tab: route.tab });
      return;
    }
    if (route.series) {
      if (view !== "episodes") setView("episodes");
      if (route.series !== activeSeries) setActiveSeries(route.series);
      return;
    }
    if (view !== "list") setView("list");
    // 依赖仅 route：activeSeries/activeTab/view 取当次渲染值即可，route 变化才响应。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [route]);

  // T1.2：内部状态变化回写 hash；仅同一分集内切页签用 replaceState，视图切换保留后退栈。
  const lastRouteHashRef = useRef(typeof window !== "undefined" ? window.location.hash : "");
  useEffect(() => {
    if (typeof window === "undefined" || !window.history) return;
    if (view === "detail" && !project?.id) return;
    const next = formatDramaRoute(
      view === "episodes"
        ? { series: activeSeries }
        : view === "detail"
          ? { project: project.id, tab: activeTab }
          : {}
    );
    const previous = lastRouteHashRef.current;
    lastRouteHashRef.current = next;
    if (window.location.hash === next) return;
    const prevRoute = parseDramaRoute(previous) || { series: "", project: "", tab: "" };
    const nextRoute = parseDramaRoute(next) || { series: "", project: "", tab: "" };
    const onlyTabChanged = Boolean(prevRoute.project)
      && prevRoute.project === nextRoute.project
      && prevRoute.series === nextRoute.series;
    if (onlyTabChanged || (!previous && next === "#/drama")) {
      window.history.replaceState(null, "", next);
      return;
    }
    window.location.hash = next;
  }, [view, activeSeries, activeTab, project?.id]);

  useEffect(() => {
    const projectId = String(initialTarget?.projectId || "").trim();
    if (!projectId) return;
    const token = String(initialTarget?.token || projectId);
    if (processedTargetRef.current === token) return;
    processedTargetRef.current = token;
    setView("detail");
    switchProject(projectId);
  }, [initialTarget, switchProject]);

  const backToEpisodes = useCallback(async () => {
    if (dirty && projectRef.current) {
      await persistNow(projectRef.current, { quiet: false });
    }
    setView("episodes");
  }, [dirty, persistNow]);

  const backToList = useCallback(async () => {
    if (dirty && projectRef.current) {
      await persistNow(projectRef.current, { quiet: false });
    }
    setView("list");
  }, [dirty, persistNow]);

  const deleteProject = useCallback(async () => {
    const target = projectRef.current;
    if (!target) return;
    setConfirmDialog({
      title: t("删除分集"),
      message: t("确定要删除「{title}」吗？", { title: target.title }),
      detail: t("这一集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等）会一并删除，此操作不可恢复。"),
      confirmLabel: t("确认删除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          const remaining = projects.filter((item) => item.id !== target.id);
          setProjects(remaining);
          setDirty(false);
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => item.projectId !== target.id)
          ));
          projectRef.current = null;
          setProject(null);
          const series = parseDramaTitle(target.title).series;
          const hasMore = remaining.some((item) => parseDramaTitle(item.title).series === series);
          if (hasMore) {
            setActiveSeries(series);
            setView("episodes");
            toast(t("分集已删除。"), "success", 3600);
          } else {
            setView("list");
            toast(t("分集已删除，该短剧已没有分集。"), "success", 4200);
          }
        } catch (error) {
          toast(t(error.message), "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [projects, setWatchers, setConfirmDialog, t]);


  const uploadFile = useCallback(async (file) => {
    const response = await fetch(
      `/api/upload?filename=${encodeURIComponent(file.name)}`,
      { method: "POST", body: file }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error || t("上传失败"));
    return payload;
  }, [t]);

  const updateAsset = useCallback((kind, id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    const key = kind === "scene" ? "scenes" : "characters";
    const next = {
      ...current,
      [key]: current[key].map((item) => {
        if (item.id !== id) return item;
        // 角色参考统一为单张图（定妆设定图或手动上传的单图）：主参考只存 ref_path/ref_url，
        // 换图时清空旧 ref_views，避免旧的三视图继续被卡片或分镜引用。
        const merged = kind === "character" && Object.prototype.hasOwnProperty.call(patch, "ref_path")
          ? { ...patch, ref_views: {} }
          : patch;
        return { ...item, ...merged };
      }),
    };
    setCurrentProject(next);
  }, [setCurrentProject]);

  const deleteAsset = useCallback((kind, id) => {
    const current = projectRef.current;
    if (!current) return;
    if (kind === "scene") {
      setCurrentProject({
        ...current,
        scenes: current.scenes.filter((item) => item.id !== id),
        shots: current.shots.map((shot) => (
          shot.scene_id === id ? { ...shot, scene_id: "" } : shot
        )),
      });
    } else {
      setCurrentProject({
        ...current,
        characters: current.characters.filter((item) => item.id !== id),
        shots: current.shots.map((shot) => {
          const looks = { ...(shot.looks || {}) };
          delete looks[id];
          return {
            ...shot,
            character_ids: (shot.character_ids || []).filter((item) => item !== id),
            ...(Object.keys(looks).length || shot.looks ? { looks } : {}),
          };
        }),
      });
    }
  }, [setCurrentProject]);

  // 删除角色/场景前先确认，避免误触直接丢失设定与参考图。
  const requestDeleteAsset = useCallback((kind, id) => {
    const current = projectRef.current;
    if (!current) return;
    const pool = kind === "scene" ? (current.scenes || []) : (current.characters || []);
    const asset = pool.find((item) => item.id === id);
    if (!asset) return;
    const kindLabel = kind === "scene" ? "场景" : "角色";
    const name = String(asset.name || "").trim() || t(kindLabel);
    const usedBy = (current.shots || []).filter((shot) => (
      kind === "scene" ? shot.scene_id === id : (shot.character_ids || []).includes(id)
    )).length;
    setConfirmDialog({
      title: kind === "scene" ? t("删除场景") : t("删除角色"),
      message: t("确定删除「{name}」吗？", { name }),
      detail: usedBy
        ? t("有 {n} 个分镜正在使用它，删除后这些分镜会解除引用（已生成的成片不受影响）。", { n: usedBy })
        : t("删除后需要重新添加并生成参考图。"),
      confirmLabel: t("确认删除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: () => {
        setConfirmDialog(null);
        deleteAsset(kind, id);
      },
    });
  }, [deleteAsset, setConfirmDialog, t]);

  const uploadAssetImage = useCallback((kind, id, file, lookId = "", target = "") => {
    runBusy(`asset-upload-${id}`, async () => {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== "image") throw new Error(t("角色与场景参考只支持图片。"));
      // target="wardrobe" 上传服装参考图；target="identity" 上传形象参考图。
      // 两者都只作为生成参考，不影响造型参考图状态。
      const refPatch = target === "wardrobe"
        ? { wardrobe_ref_path: uploaded.path, wardrobe_ref_url: uploaded.url }
        : target === "identity"
          ? { identity_ref_path: uploaded.path, identity_ref_url: uploaded.url }
          : null;
      const patch = refPatch || {
        ref_path: uploaded.path,
        ref_url: uploaded.url,
        source_job_id: "",
        status: "ready",
      };
      if (kind === "character" && lookId) {
        const character = projectRef.current?.characters?.find((item) => item.id === id);
        updateAsset(kind, id, patchLookOnCharacter(character, lookId, patch));
      } else {
        updateAsset(kind, id, patch);
      }
      await persistNow(projectRef.current, { quiet: true });
      toast(target === "wardrobe"
        ? t("服装参考图已上传。")
        : target === "identity"
          ? t("形象参考图已上传。")
          : t("{kind}参考图已上传。", { kind: t(assetName(kind)) }), "success", 3600);
    });
  }, [persistNow, runBusy, t, updateAsset, uploadFile]);

  const generateAssetImage = useCallback((kind, id, lookId = "") => {
    runBusy(`asset-generate-${id}`, async () => {
      const current = projectRef.current;
      const key = kind === "scene" ? "scenes" : "characters";
      const asset = current[key].find((item) => item.id === id);
      if (!asset) throw new Error(t("没有找到要生成的素材。"));
      const look = kind === "character" && lookId ? resolveCharacterLook(asset, lookId) : null;
      if (kind === "character" && lookId && look?.id !== lookId) {
        throw new Error(t("没有找到要生成的造型。"));
      }
      // 角色默认造型与每套额外造型各生成一张定妆设定图（面部特写 + 三视图）；场景仍是单张空镜。
      const progressKey = assetProgressKey(current.id, id, lookId || "");
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: { progress: 0, status: "submitting" },
      }));
      let job;
      try {
        job = await postJson("/api/jobs", buildAssetImagePayload(current, asset, kind, models, lookId || ""));
      } catch (error) {
        setAssetProgress((previous) => {
          const next = { ...previous };
          delete next[progressKey];
          return next;
        });
        throw error;
      }
      const latest = projectRef.current;
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: { progress: 0, status: job.status || "queued" },
      }));
      const next = {
        ...latest,
        [key]: latest[key].map((item) => {
          if (item.id !== id) return item;
          // 额外造型：只把该造型置为生成中，旧图保留到新图完成后再覆盖。
          if (kind === "character" && lookId) {
            return {
              ...item,
              looks: (Array.isArray(item.looks) ? item.looks : []).map((entry) => (
                entry && entry.id === lookId
                  ? { ...entry, status: "generating", generation_job_id: job.id }
                  : entry
              )),
            };
          }
          return {
            ...item,
            status: "generating",
            generation_job_id: job.id,
            // 新设定图是单张多视图合图，清空旧的多视图引用，避免旧的侧/背面继续被分镜引用。
            ...(kind === "character" ? { ref_views: {} } : {}),
          };
        }),
      };
      setCurrentProject(next);
      addWatchers([{
        key: kind === "character" && lookId
          ? `${job.id}:asset:${id}:look:${lookId}`
          : `${job.id}:asset:${id}:front`,
        jobId: job.id,
        projectId: latest.id,
        type: "asset",
        assetKind: kind,
        assetView: "front",
        ...(lookId ? { lookId } : {}),
        targetId: id,
      }]);
      await persistNow(next, { quiet: true });
      toast(kind === "character"
        ? (lookId
          ? t("造型「{name}」定妆设定图已加入生成队列。", { name: look?.name || "" })
          : t("角色定妆设定图已加入生成队列（单张：面部特写 + 三视图）。"))
        : t("{kind}图已加入生成队列。", { kind: t(assetName(kind)) }), "success", 4200);
    });
  }, [addWatchers, models, persistNow, runBusy, setAssetProgress, setCurrentProject, t]);

  const adoptLibraryAsset = useCallback(async (items) => {
    const target = assetLibraryTarget;
    const adopted = Array.isArray(items) ? items[0] : null;
    if (!target || !adopted?.path || !adopted?.url) return;

    const activeWatchers = watchersRef.current.filter((watch) => (
      watch.type === "asset"
      && watch.projectId === projectRef.current?.id
      && watch.assetKind === target.kind
      && watch.targetId === target.id
      && (watch.lookId || "") === (target.lookId || "")
    ));
    if (activeWatchers.length) {
      const activeKeys = new Set(activeWatchers.map((watch) => watch.key));
      const remaining = watchersRef.current.filter((watch) => !activeKeys.has(watch.key));
      watchersRef.current = remaining;
      setWatchers(remaining);
      await Promise.all(activeWatchers.map((watch) => (
        postJson(`/api/jobs/${encodeURIComponent(watch.jobId)}/cancel`, {}).catch(() => null)
      )));
    }

    // field="wardrobe" 选中的图片作为服装参考图；field="identity" 作为形象参考图；
    // 两者都不动造型参考图与状态。
    const patch = target.field === "wardrobe"
      ? { wardrobe_ref_path: adopted.path, wardrobe_ref_url: adopted.url }
      : target.field === "identity"
        ? { identity_ref_path: adopted.path, identity_ref_url: adopted.url }
        : {
          ref_path: adopted.path,
          ref_url: adopted.url,
          source_job_id: adopted.source_job_id || "",
          generation_job_id: "",
          status: "ready",
        };
    if (target.kind === "character" && target.lookId) {
      const character = projectRef.current?.characters?.find((item) => item.id === target.id);
      updateAsset(target.kind, target.id, patchLookOnCharacter(character, target.lookId, patch));
    } else {
      updateAsset(target.kind, target.id, patch);
    }
    const progressKey = assetProgressKey(projectRef.current?.id, target.id, target.lookId || "");
    setAssetProgress((previous) => {
      const next = { ...previous };
      delete next[progressKey];
      return next;
    });
    try {
      await persistNow(projectRef.current, { quiet: true });
    } catch (error) {
      toast(t("作品图片已采用，但保存失败：{error}", { error: error.message }), "error", 6500);
    }
  }, [assetLibraryTarget, persistNow, setAssetProgress, setWatchers, t, updateAsset, watchersRef]);

  const updateShot = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    const clearKeyframe = ["prompt", "character_ids", "scene_id", "seed", "wardrobe", "looks"].some((key) => (
      Object.prototype.hasOwnProperty.call(patch, key)
    ));
    const shots = current.shots.map((shot) => (
      shot.id === id
        ? {
            ...shot,
            ...patch,
            status: "draft",
            ...(clearKeyframe ? {
              keyframe_url: "",
              keyframe_path: "",
              keyframe_job_id: "",
              keyframe_status: "",
            } : {}),
          }
        : shot
    ));
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: Object.prototype.hasOwnProperty.call(patch, "wardrobe")
        || Object.prototype.hasOwnProperty.call(patch, "looks")
        ? recomputeShotChain(shots)
        : shots,
    }));
  }, [setCurrentProject]);

  // 只读写本镜手写 prompt，绝不把 composeShotPrompt 拼装后的完整提示词回传，
  // 否则每优化一次就会重复累积角色/场景/风格/状态承接前缀。
  const optimizeShotPrompt = useCallback(async (shotId, mode = "optimize") => {
    const current = projectRef.current;
    const shots = current?.shots || [];
    const shotIndex = shots.findIndex((item) => item.id === shotId);
    const shot = shotIndex >= 0 ? shots[shotIndex] : null;
    if (!shot) throw new Error(t("找不到该镜头。"));
    const source = String(shot.prompt || "").trim();
    if (!source) throw new Error(t("请先填写本镜描述或一句话创意。"));
    const characters = (current.characters || [])
      .filter((item) => (shot.character_ids || []).includes(item.id))
      .map((item) => item.name);
    const scenes = (current.scenes || [])
      .filter((item) => item.id === shot.scene_id)
      .map((item) => item.name);
    const data = await requestPromptAssistant({
      mode,
      prompt: mode === "optimize" ? shot.prompt : "",
      instruction: mode === "generate" ? source : "",
      language: "zh",
      workflow: "text",
      context: {
        drama_shot_only: true,
        shot_index: shotIndex + 1,
        shot_total: shots.length,
        seconds: shot.seconds,
        drama_characters: characters,
        drama_scenes: scenes,
        style: current.style || "",
        state_carry: current.state_carry || "",
        prev_shot_prompt: shotIndex > 0 ? String(shots[shotIndex - 1].prompt || "").slice(-300) : "",
        next_shot_prompt: shotIndex + 1 < shots.length ? String(shots[shotIndex + 1].prompt || "").slice(0, 300) : "",
      },
    });
    return data.prompt;
  }, [t]);

  const moveShot = useCallback((id, direction) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    const index = current.shots.findIndex((shot) => shot.id === id);
    const destination = index + direction;
    if (index < 0 || destination < 0 || destination >= current.shots.length) return;
    const shots = [...current.shots];
    [shots[index], shots[destination]] = [shots[destination], shots[index]];
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(shots),
    }));
  }, [setCurrentProject]);

  // T3.4：时间线拖拽调序——移动到目标位置并重算衔接，成片引用失效。
  const reorderShotTo = useCallback((id, toIndex) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    const from = current.shots.findIndex((shot) => shot.id === id);
    if (from < 0 || toIndex < 0 || toIndex >= current.shots.length || from === toIndex) return;
    const shots = reorderShot(current.shots, from, toIndex);
    if (shots === current.shots) return;
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(shots),
    }));
  }, [setCurrentProject]);

  const clearUndoDelete = useCallback(() => {
    if (undoDeleteTimerRef.current) {
      window.clearTimeout(undoDeleteTimerRef.current);
      undoDeleteTimerRef.current = null;
    }
    setUndoDelete(null);
  }, []);

  // 切换项目 / 视图 / 页签后，旧的删除撤销机会作废；卸载时清掉定时器。
  useEffect(() => {
    clearUndoDelete();
  }, [project?.id, view, activeTab, clearUndoDelete]);

  useEffect(() => () => {
    if (undoDeleteTimerRef.current) {
      window.clearTimeout(undoDeleteTimerRef.current);
      undoDeleteTimerRef.current = null;
    }
  }, []);

  const deleteShot = useCallback((id) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    const index = current.shots.findIndex((shot) => shot.id === id);
    if (index < 0) return;
    const removed = current.shots[index];
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(current.shots.filter((shot) => shot.id !== id)),
    }));
    if (undoDeleteTimerRef.current) window.clearTimeout(undoDeleteTimerRef.current);
    setUndoDelete({ shot: removed, index, projectId: current.id });
    undoDeleteTimerRef.current = window.setTimeout(() => {
      undoDeleteTimerRef.current = null;
      setUndoDelete(null);
    }, 8000);
  }, [setCurrentProject]);

  /** 撤销单镜删除：只把被删镜头按原位置插回并重算衔接，不整表回滚其它编辑。 */
  const undoDeleteShot = useCallback(() => {
    const pending = undoDelete;
    if (!pending) return;
    const current = projectRef.current;
    if (!current || pending.projectId !== current.id) {
      clearUndoDelete();
      return;
    }
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再撤销。"), "warning", 4600);
      return;
    }
    clearUndoDelete();
    if ((current.shots || []).some((shot) => shot.id === pending.shot.id)) return;
    const shots = [...(current.shots || [])];
    const index = Math.max(0, Math.min(Number(pending.index) || 0, shots.length));
    shots.splice(index, 0, pending.shot);
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(shots),
    }));
  }, [clearUndoDelete, projectRef, setCurrentProject, t, undoDelete]);

  const {
    submitStoryboard,
    requestRedrawAllShots,
    requestStopDramaQueue,
    rerunNeedsFixShots,
    clearRenderOutput,
    clearShotOutput,
    renderShot,
    retryFailedShots,
    skipFailedShots,
    unskipShot,
  } = useDramaRenderQueue({
    projectRef,
    project,
    settings,
    commitDramaSnapshot,
    persistNow,
    addWatchers,
    runBusy,
    checkProject,
    setConfirmDialog,
    assembleResumeRef,
    queueResumeRef,
    continueQueueRef,
    watchersRef,
  });

  const updateExtension = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      extensions: current.extensions.map((item) => (
        item.id === id ? { ...item, ...patch } : item
      )),
    });
  }, [setCurrentProject]);

  const uploadExtensionSource = useCallback((id, file) => {
    runBusy(`extension-upload-${id}`, async () => {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== "video") throw new Error(t("续写源素材必须是视频。"));
      updateExtension(id, {
        source_path: uploaded.path,
        source_name: file.name,
        source_url: uploaded.url,
        status: "draft",
        output_url: "",
        output_path: "",
        output_name: "",
      });
      await persistNow(projectRef.current, { quiet: true });
      toast(t("已添加续写源视频。"), "success", 3600);
    });
  }, [persistNow, runBusy, t, updateExtension, uploadFile]);

  const submitExtension = useCallback((id) => {
    runBusy(`extension-render-${id}`, async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
      const extension = current.extensions.find((item) => item.id === id);
      if (!extension) throw new Error(t("没有找到续写片段。"));
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      const payload = buildExtensionPayload(current, extension);
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const next = {
        ...latest,
        extensions: latest.extensions.map((item) => (
          item.id === id
            ? { ...item, status: "queued", job_id: job.id, output_url: "" }
            : item
        )),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:extension:${id}`,
        jobId: job.id,
        projectId: latest.id,
        type: "extension",
        targetId: id,
      }]);
      await persistNow(next, { quiet: true });
      toast(t("续写任务 {id} 已加入队列。", { id: job.id }), "success", 5200);
    });
  }, [addWatchers, checkProject, persistNow, runBusy, settings?.tela_exists, setCurrentProject, t]);

  const continueExtension = useCallback((extension) => {
    const current = projectRef.current;
    if (!current || !extension.output_path) return;
    const next = createExtension({
      path: extension.output_path,
      name: extension.output_name || basename(extension.output_path),
      url: extension.output_url,
    });
    next.seconds = extension.seconds;
    setCurrentProject({
      ...current,
      extensions: [...current.extensions, next],
    });
    toast(t("已新建续写段，源视频使用上一段成片。"), "success", 3600);
  }, [setCurrentProject, t]);

  const applyVideoPreset = useCallback((steps) => {
    const current = projectRef.current;
    if (!current) return;
    const model = quickVideoModel(models, current.precision, steps);
    const prequant = /int4|w4a4|nvfp4/i.test(basename(model.checkpoint || ""));
    setCurrentProject({
      ...current,
      precision: prequant ? "int4" : "int8",
      model: {
        ...current.model,
        ...model,
      },
    });
  }, [models, setCurrentProject]);

  const applyRecommendedProfile = useCallback(() => {
    const current = projectRef.current;
    if (!current) return;
    const next = recommendedDramaProfile(current, models);
    if (next === current) {
      toast(t("尚未扫描到可用的视频主模型，请先在设置里检查模型路径。"), "warning", 6000);
      return;
    }
    setCurrentProject(next);
    toast(
      t("已套用推荐档：6 步均衡 · {model} · {precision}，画幅与超分设置保持不变。", {
        model: basename(next.model?.checkpoint || "") || t("推荐模型"),
        precision: next.precision === "int4" ? "INT4" : "INT8",
      }),
      "success",
      6200
    );
  }, [models, setCurrentProject, t]);

  const changePrecision = useCallback((precision) => {
    const current = projectRef.current;
    if (!current) return;
    const model = quickVideoModel(models, precision, Number(current.model.steps) || 6);
    const prequant = /int4|w4a4|nvfp4/i.test(basename(model.checkpoint || ""));
    setCurrentProject({
      ...current,
      precision: prequant ? "int4" : "int8",
      model: {
        ...current.model,
        ...model,
      },
    });
  }, [models, setCurrentProject]);

  if (loading) {
    return (
      <div className="drama-page drama-loading-page" aria-busy="true" aria-label={t("正在加载短剧项目")}>
        <div className="drama-skeleton-head">
          <span className="drama-skeleton-line shimmer w-20" />
          <span className="drama-skeleton-line shimmer w-45 tall" />
          <span className="drama-skeleton-line shimmer w-35" />
        </div>
        <div className="drama-skeleton-grid">
          {Array.from({ length: 6 }).map((_, index) => (
            <div className="drama-skeleton-card" key={index}>
              <div className="drama-skeleton-cover shimmer" />
              <div className="drama-skeleton-body">
                <span className="drama-skeleton-line shimmer w-70" />
                <span className="drama-skeleton-line shimmer w-45" />
              </div>
            </div>
          ))}
        </div>
      </div>
    );
  }

  const confirmDeleteProject = (target, totalEpisodes = 1) => {
    setConfirmDialog({
      title: t("删除分集"),
      message: t("确定要删除「{title}」吗？", { title: target.title }),
      detail: totalEpisodes <= 1
        ? t("这一集的角色、场景、分镜、续写记录及关联文件会一并删除；它是这部短剧的最后一集，删除后整部短剧及其共享素材也会一并删除。此操作不可恢复。")
        : t("这一集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等）会一并删除，此操作不可恢复。"),
      confirmLabel: t("确认删除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          setProjects((previous) => previous.filter((item) => item.id !== target.id));
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => item.projectId !== target.id)
          ));
          if (projectRef.current?.id === target.id) {
            projectRef.current = null;
            setProject(null);
          }
          if (totalEpisodes <= 1) {
            setView("list");
            toast(t("分集已删除，该短剧已没有分集。"), "success", 4200);
          } else {
            toast(t("分集已删除。"), "success", 3600);
          }
        } catch (error) {
          toast(t(error.message), "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  };

  const confirmDeleteSeries = (series) => {
    const episodes = series?.episodes || [];
    if (!episodes.length) return;
    const busyEpisode = episodes.find((episode) => (
      (episode.render_queue || []).length > 0
      || ["submitting", "queued", "running", "assembling"].includes(episode.render_status || "")
      || (episode.shots || []).some((shot) => (
        ["queued", "running", "generating", "submitting"].includes(shot.status)
        || shot.keyframe_status === "generating"
      ))
      || (episode.extensions || []).some((item) => (
        ["queued", "running", "generating", "submitting"].includes(item.status)
      ))
    ));
    if (busyEpisode) {
      toast(t("该短剧还有任务在排队或运行，请先等待完成或到任务日志停止后再删除。"), "warning", 6500);
      return;
    }
    const names = episodes.map((item) => item.episodeLabel).join("、");
    setConfirmDialog({
      title: t("删除短剧"),
      message: t("确定要删除短剧「{name}」吗？", { name: series.name }),
      detail: t("会一并删除这部短剧的全部 {count} 集（{names}），包含各集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等），此操作不可恢复。", {
        count: episodes.length,
        names,
      }),
      confirmLabel: t("确认删除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        let seriesCleanupFailed = false;
        try {
          const ids = [];
          for (const episode of episodes) {
            await api(`/api/drama/projects/${encodeURIComponent(episode.id)}`, { method: "DELETE" });
            ids.push(episode.id);
          }
          const seriesId = episodes.find((item) => item.series_id)?.series_id;
          if (seriesId) {
            try {
              await api(`/api/drama/series/${encodeURIComponent(seriesId)}`, { method: "DELETE" });
              const nextLibrary = seriesLibraryRef.current.filter((item) => item.id !== seriesId);
              seriesLibraryRef.current = nextLibrary;
              setSeriesLibrary(nextLibrary);
            } catch (error) {
              // 分集已删掉；系列清理失败只影响分组记录，提示用户刷新重试而不是静默吞掉。
              seriesCleanupFailed = true;
              console.warn("短剧分组清理失败：", error);
            }
          }
          const idSet = new Set(ids);
          setProjects((previous) => previous.filter((item) => !idSet.has(item.id)));
          setWatchers((previous) => mergeWatchers(
            previous.filter((item) => !idSet.has(item.projectId))
          ));
          if (projectRef.current && idSet.has(projectRef.current.id)) {
            projectRef.current = null;
            setProject(null);
          }
          if (seriesCleanupFailed) {
            toast(
              t("短剧「{name}」的分集已删除，但短剧分组清理失败，请刷新后重试。", { name: series.name }),
              "warning",
              6500
            );
          } else {
            toast(t("短剧「{name}」已删除。", { name: series.name }), "success", 3600);
          }
        } catch (error) {
          toast(t(error.message), "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  };

  if (view === "list" || (!project && view !== "episodes")) {
    const seriesList = groupDramaSeries(projects);
    return (
      <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
        <DramaSeriesHome
          series={seriesList}
          onCreate={openNewSeriesDialog}
          onAiCreate={() => setAiDraftOpen(true)}
          onOpen={openSeries}
          onDelete={confirmDeleteSeries}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title={t("新建短剧")}
          eyebrow="DRAMA STUDIO"
          label={t("短剧名称")}
          placeholder={t("例如：雨夜追凶")}
          lead={t("新建后会进入分集页面，并自动生成第一集，可继续添加其他分集。")}
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => (
            value && seriesList.some((item) => item.name === value) ? t("已存在同名短剧，请换一个名称。") : ""
          )}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel={t("创建短剧")}
          busy={newProjectBusy}
        />
        <AiDramaDraftDialog
          open={aiDraftOpen}
          onClose={() => setAiDraftOpen(false)}
          onGenerate={generateAiDramaDraft}
          onCreate={createAiDramaDraft}
          validateTitle={(value) => (
            seriesList.some((item) => item.name === value) ? t("已存在同名短剧，请换一个名称。") : ""
          )}
        />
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
      </div>
    );
  }

  if (view === "episodes") {
    const group = groupDramaSeries(projects).find((item) => item.name === activeSeries);
    const episodes = group ? group.episodes : [];
    return (
      <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
        <DramaEpisodes
          seriesName={activeSeries}
          episodes={episodes}
          onOpen={switchProject}
          onBack={backToList}
          onCreateEpisode={() => openNewEpisodeDialog(activeSeries)}
          onDelete={(target) => confirmDeleteProject(target, episodes.length)}
          onRefresh={loadProjects}
          refreshing={loading}
        />
        <NamePromptDialog
          open={newProjectOpen}
          title={t("新建分集 · {series}", { series: activeSeries })}
          eyebrow="EPISODES"
          label={t("分集名称")}
          placeholder={t("例如：第二集")}
          lead={t("新建后会直接进入这一集的创作详情，可继续添加角色、场景与分镜。")}
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => {
            if (!value) return "";
            if (parseDramaTitle(`${activeSeries}·${value}`).series !== activeSeries) {
              return t("分集名称请写成「第二集」这样的格式。");
            }
            const taken = episodes.some((item) => item.episodeLabel === value);
            return taken ? t("已存在同名分集，请换一个名称。") : "";
          }}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel={t("创建分集")}
          busy={newProjectBusy}
          inherit={inheritAssets}
          onInheritChange={setInheritAssets}
          inheritLabel={newDialogMode === "episode" && inheritSource
            ? t("将复制「{title}」的角色、场景、风格与模型配置，分镜从空开始。", { title: inheritSource.title })
            : ""}
        />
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
      </div>
    );
  }

  const totalFrames = dramaTotalFrames(project.shots);
  const readiness = dramaAssetReadiness(project);
  const modelLabel = dramaModelLabel(project);
  const shotStats = { ...(project.shots || []).reduce((acc, shot) => {
    acc.total += 1;
    acc[shotStage(shot)] += 1;
    return acc;
  }, { total: 0, done: 0, busy: 0, failed: 0, draft: 0 }), ...dramaReviewStats(project.shots) };

  const addShot = () => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) {
      toast(t("分镜任务正在生成，请等待当前任务结束后再添加镜头。"), "warning", 4600);
      return;
    }
    const last = current.shots[current.shots.length - 1];
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain([...current.shots, createShot(last)]),
    }));
    setShotFilter("all");
    pendingShotJumpRef.current = current.shots.length + 1;
  };

  const activeSeriesPlan = seriesLibrary.find((item) => item.id === project?.series_id) || null;
  const canExpandEpisode = Boolean(
    project?.series_id
    && Array.isArray(activeSeriesPlan?.episodes)
    && activeSeriesPlan.episodes.length
  );

  return (
    <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
      <DramaDetailPage
        assetsSlot={(
          <DramaAssetsPage
            embedded
            project={project}
            setCurrentProject={setCurrentProject}
            characterPager={characterPager}
            scenePager={scenePager}
            refmods={refmods}
            busy={busy}
            assetProgress={assetProgress}
            updateAsset={updateAsset}
            deleteAsset={requestDeleteAsset}
            uploadAssetImage={uploadAssetImage}
            generateAssetImage={generateAssetImage}
            setAssetPreview={setAssetPreview}
            setAssetLibraryTarget={setAssetLibraryTarget}
            stateCarry={project.state_carry || ""}
            onChangeStateCarry={updateStateCarry}
            seriesEpisodeCount={seriesEpisodeCount}
            jumpSub={assetsJump}
          />
        )}
        {...{ activeSeries, activeTab, addShot, aiEpisodeExpanding, aiEpisodePreview, aiExpandEpisode, aiSplitPreview, aiSplitScript, aiSplitting, applyAiEpisode, applyAiSplit, applyBatchShotCharacters, applyBatchShotKeyframeFirst, applyBatchShotChain, applyBatchShotReview, applyBatchShotScene, applyBatchShotSeconds, batchShotSecondsValid, applyVideoPreset, applyRecommendedProfile, backToEpisodes, batchShotCharacterIds, batchShotCharacterMode, batchShotChain, batchShotKeyframeFirst, batchShotSceneId, batchShotSeconds, busy, canExpandEpisode, cancelAiEpisode, cancelAiSplit, changePrecision, clearRenderOutput, clearShotOutput, continueExtension, createMissingAiAssets, deleteProject, deleteShot, dirty, extensionPager, jumpToShot, jumpToShotIndex, keyframing, modelLabel, models, moveShot, onOpenJob, onUpdateAiPreviewShot: updateAiPreviewShot, reorderShotTo, openNewEpisodeDialog, preflight, previewMissingKeyframes, requestPreviewAllKeyframes, project, projectRef, projects, readiness, requestRedrawAllShots, requestStopDramaQueue, rerunNeedsFixShots, renderCheck, renderShot, retryFailedShots, skipFailedShots, unskipShot, replaceWithAiSplit, requestApplyAiEpisode, requestBatchDeleteShots, runBusy, runPreflight, saveError, saveProjectNow, saving, selectedShotIds, seriesSyncError, setActiveTab: handleTabChange, setBatchShotCharacterIds, setBatchShotCharacterMode, setBatchShotChain, setBatchShotKeyframeFirst, setBatchShotSceneId, setBatchShotSeconds, setCurrentProject, setSelectedShotIds, setSettingsOpen, setShotFilter, setShotJumpValue, setShotSelectMode, settingsOpen, shotEntries, shotFilter, shotJumpValue, shotPager, shotSelectMode, shotFilterCounts, shotStats, splitCount, splitScript, submitExtension, submitStoryboard, switchProject, toggleSelectCurrentPage, toggleSelectShot, totalFrames, optimizeShotPrompt, updateExtension, updateScript, updateShot, updateSplitCount, onEditStateCarry: goAssetsCarry, uploadExtensionSource, undoDelete, onUndoDelete: undoDeleteShot, onDismissUndoDelete: clearUndoDelete }}
      />
      {assetPreview ? (
        <AssetPreviewModal preview={assetPreview} onClose={closeAssetPreview} />
      ) : null}
      <LibraryAssetPicker
        open={Boolean(assetLibraryTarget)}
        jobs={jobs}
        kinds={["image"]}
        multiple={false}
        title={t("从作品库选择{kind}参考图", {
          kind: assetLibraryTarget ? t(assetName(assetLibraryTarget.kind)) : t("角色"),
        })}
        eyebrow="DRAMA ASSET LIBRARY"
        description={t("选择已完成的图片作品，采用后会保存为当前角色或场景的参考图。")}
        emptyTitle={t("作品库里还没有可用图片")}
        emptyHint={t("先完成一次图片生成，再回来选择。")}
        footHint={t("选中的图片将用作当前参考图，不会从作品库移除。")}
        confirmLabel={t("用作参考图")}
        successMessage={t("作品图片已设置为参考图。")}
        onClose={() => setAssetLibraryTarget(null)}
        onAdopted={adoptLibraryAsset}
      />
      <NamePromptDialog
        open={newProjectOpen}
        title={newDialogMode === "episode" ? t("新建分集 · {series}", { series: activeSeries }) : t("新建短剧")}
        eyebrow={newDialogMode === "episode" ? "EPISODES" : "DRAMA STUDIO"}
        label={newDialogMode === "episode" ? t("分集名称") : t("短剧名称")}
        placeholder={newDialogMode === "episode" ? t("例如：第二集") : t("例如：雨夜追凶")}
        value={newProjectName}
        onChange={setNewProjectName}
        onConfirm={submitNewProject}
        onCancel={() => setNewProjectOpen(false)}
        confirmLabel={newDialogMode === "episode" ? t("创建分集") : t("创建短剧")}
        busy={newProjectBusy}
        inherit={inheritAssets}
        onInheritChange={setInheritAssets}
        inheritLabel={newDialogMode === "episode" && inheritSource
          ? t("将复制「{title}」的角色、场景、风格与模型配置，分镜从空开始。", { title: inheritSource.title })
          : ""}
      />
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
    </div>
  );
}
