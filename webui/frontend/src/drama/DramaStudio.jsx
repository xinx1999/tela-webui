import React, { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import {
  api, postJson, toast, basename,
} from "../shared/api.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { requestPromptAssistant } from "../shared/promptAssistantClient.js";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import { DramaDetailPage } from "./DramaDetailPage.jsx";
import { useDramaWatchers } from "./useDramaWatchers.js";
import { useDramaShotSelection } from "./useDramaShotSelection.js";
import { useDramaDialogs } from "./useDramaDialogs.js";
import { usePagination } from "../ui/Pagination.jsx";
import { LibraryAssetPicker } from "../library/LibraryAssetPicker.jsx";
import {
  dramaModelLabel,
  dramaTotalFrames,
  buildAssetImagePayload,
  buildExtensionPayload,
  buildKeyframePayload,
  buildSingleShotPayload,
  createDramaProject,
  createEpisodeFromProject,
  createCharacter,
  createExtension,
  createScene,
  createShot,
  dramaAssetReadiness,
  dramaEpisodePlanScript,
  dramaJobLabel,
  dramaStoryboardBusy,
  dramaStoryboardInputChanged,
  invalidateDramaFilm,
  isDramaVideoModel,
  markStaleDramaShots,
  normalizeDramaDraftEpisodes,
  planDramaRender,
  prepareDramaJobBatch,
  prepareDramaMissingShotRetry,
  projectFromExample,
  projectFromJob,
  collectNeedsFixShots,
  dramaRerunImpact,
  dramaReviewStats,
  quickVideoModel,
  recomputeShotChain,
  shotFromAiBlueprint,
  splitScriptToShots,
  stripAiPreviewShotFields,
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
  formatEpisodeNumber,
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
  onImportHandled,
  onOpenJob,
}) {
  const { t } = useI18n();
  const [projects, setProjects] = useState([]);
  const [seriesLibrary, setSeriesLibrary] = useState([]);
  const seriesLibraryRef = useRef([]);
  const [project, setProject] = useState(null);
  const [activeTab, setActiveTab] = useState("script");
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
  const [aiSplitting, setAiSplitting] = useState(false);
  const [aiSplitPreview, setAiSplitPreview] = useState(null);
  const [aiEpisodeExpanding, setAiEpisodeExpanding] = useState(false);
  const [aiEpisodePreview, setAiEpisodePreview] = useState(null);
  const [aiDraftOpen, setAiDraftOpen] = useState(false);
  const [keyframing, setKeyframing] = useState(false);
  const [view, setView] = useState("list");
  const [activeSeries, setActiveSeries] = useState("");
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

  const syncSeriesFromProject = useCallback(async (saved, { quiet = true } = {}) => {
    if (!saved?.series_id) {
      seriesSyncErrorRef.current = "";
      lastSeriesSyncAlertRef.current = "";
      setSeriesSyncError("");
      return null;
    }
    try {
      const baseSeries = seriesLibraryRef.current.find((item) => item.id === saved.series_id) || null;
      const sharedFields = {
        characters: saved.characters,
        scenes: saved.scenes,
        style: saved.style,
        aspect: saved.aspect,
        megapixels: saved.megapixels,
        precision: saved.precision,
        audio: saved.audio,
        state_carry: saved.state_carry,
        model: saved.model,
      };
      const seriesSnapshot = baseSeries
        ? { ...baseSeries, ...sharedFields }
        : sharedFields;
      const seriesResult = await saveSnapshotWithMerge(
        `/api/drama/series/${encodeURIComponent(saved.series_id)}`,
        seriesSnapshot,
        baseSeries,
      );
      const updatedSeries = seriesResult.saved;
      if (seriesResult.conflicts.length) {
        toast(
          `系列资产也已被其他窗口修改，已合并 ${seriesResult.conflicts.length} 处同字段冲突。`,
          "warning",
          7200,
        );
      }
      const nextLibrary = seriesLibraryRef.current.map((item) => (
        item.id === updatedSeries.id ? updatedSeries : item
      ));
      seriesLibraryRef.current = nextLibrary;
      setSeriesLibrary(nextLibrary);
      setSeriesSyncError("");
      lastSeriesSyncAlertRef.current = "";
      return updatedSeries;
    } catch (error) {
      // 本集已落盘，但系列级资产没更新；必须告诉用户，否则其他分集看起来“改了没生效”。
      const message = error?.message || "未知错误";
      seriesSyncErrorRef.current = message;
      setSeriesSyncError(message);
      if (!quiet || lastSeriesSyncAlertRef.current !== message) {
        lastSeriesSyncAlertRef.current = message;
        toast(
          `本集已保存，但系列资产同步失败：${message}。其他分集暂时看不到本次修改，请再次保存重试。`,
          "error",
          8000
        );
      }
      return null;
    }
  }, []);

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

  // 角色 / 场景 / 分镜 / 续写列表分页：默认每页 20 条，切换项目自动回到第 1 页并重置为 20 条。
  const projectResetKey = project?.id || "";
  const characterPager = usePagination(project?.characters || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
  });
  const scenePager = usePagination(project?.scenes || EMPTY_LIST, {
    resetKey: projectResetKey,
    sizeResetKey: projectResetKey,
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
      window.localStorage.removeItem("tela.drama.tab");
    } catch {
      // 本地存储不可用时忽略。
    }
  }, []);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => () => {
    const snapshot = projectRef.current;
    if (!dirtyRef.current || !snapshot?.id) return;
    fetch(`/api/drama/projects/${encodeURIComponent(snapshot.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
      keepalive: true,
    }).catch(() => {});
  }, []);

  const setCurrentProject = useCallback((next, { markDirty = true } = {}) => {
    if (!next) return;
    const previous = projectRef.current;
    let resolved = next;
    const hasFilmState = Boolean(
      previous?.render_output_url
      || previous?.render_job_id
      || previous?.render_status
      || (previous?.render_queue || []).length
      || Object.keys(previous?.render_job_ids || {}).length
      || Object.keys(previous?.render_fingerprints || {}).length
    );
    const hasRenderedAssets = hasFilmState
      || (previous?.shots || []).some((shot) => Boolean(shot.output_url));
    if (
      markDirty
      && previous?.id === resolved.id
      && hasRenderedAssets
      && !dramaStoryboardBusy(previous)
      && dramaStoryboardInputChanged(previous, resolved)
    ) {
      resolved = markStaleDramaShots(resolved);
      if (hasFilmState) resolved = invalidateDramaFilm(resolved);
    }
    projectRef.current = resolved;
    setProject(resolved);
    setProjects((previous) => {
      const found = previous.some((item) => item.id === resolved.id);
      if (!found) return [resolved, ...previous];
      return previous.map((item) => (item.id === resolved.id ? resolved : item));
    });
    if (markDirty) {
      revisionRef.current += 1;
      setDirty(true);
    }
  }, []);

  // 模型列表就绪后，自动纠正分镜/续写主模型：空值或误选了图片/Ideogram 模型时
  // 换成视频模型；分集里用户手动指定的外部视频模型保持不动。
  useEffect(() => {
    const current = projectRef.current;
    if (!current || !Array.isArray(models?.checkpoints) || !models.checkpoints.length) return;
    const checkpoint = String(current.model?.checkpoint || "").trim();
    const matched = models.checkpoints.find((item) => (
      item.path === checkpoint || item.name === basename(checkpoint)
    ));
    if (checkpoint) {
      if (matched && isDramaVideoModel(matched)) return;
      if (!matched && !/image|ideogram/i.test(checkpoint)) return;
    }
    const model = quickVideoModel(
      models,
      current.precision || "int8",
      Number(current.model?.steps) || 6,
    );
    if (!model.checkpoint || model.checkpoint === checkpoint) return;
    setCurrentProject({ ...current, model: { ...current.model, ...model } });
  }, [models, project?.id, setCurrentProject]);

  const commitDramaSnapshot = useCallback((next, options = {}) => {
    if (!next) return;
    if (projectRef.current?.id === next.id) {
      setCurrentProject(next, options);
      return;
    }
    setProjects((previous) => (
      previous.some((item) => item.id === next.id)
        ? previous.map((item) => (item.id === next.id ? next : item))
        : [next, ...previous]
    ));
  }, [setCurrentProject]);

  const shotSelection = useDramaShotSelection({
    project, projectRef, setCurrentProject, setConfirmDialog, projectResetKey,
  });
  const {
    shotFilter, setShotFilter, shotSelectMode, setShotSelectMode,
    selectedShotIds, setSelectedShotIds, batchShotSeconds, setBatchShotSeconds,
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

  const persistNow = useCallback(async (snapshot = projectRef.current, { quiet = true } = {}) => {
    if (!snapshot?.id) return null;
    seriesSyncErrorRef.current = "";
    const revision = revisionRef.current;
    saveCountRef.current += 1;
    setSaving(true);
    try {
      const projectResult = await saveSnapshotWithMerge(
        `/api/drama/projects/${encodeURIComponent(snapshot.id)}`,
        snapshot,
        savedProjectSnapshotsRef.current.get(snapshot.id),
        {
          normalizeRemote: (remote) => hydrateProjectFromSeries(remote, seriesLibraryRef.current),
        },
      );
      const saved = projectResult.saved;
      savedProjectSnapshotsRef.current.set(saved.id, saved);
      if (projectResult.conflicts.length) {
        toast(
          `检测到另一窗口也修改了这个项目，已合并 ${projectResult.conflicts.length} 处同字段冲突并保存当前修改。`,
          "warning",
          7600,
        );
      }
      await syncSeriesFromProject(saved, { quiet });
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? saved : item
      )));
      if (projectRef.current?.id === saved.id) {
        const sameRevision = revisionRef.current === revision;
        // 保存期间若没有更新的本地编辑，服务端规范化结果（含冲突合并到的远端字段）
        // 可以安全回填；若有更新编辑，只更新 rev，留待下一轮保存。
        const merged = sameRevision
          ? {
              ...projectRef.current,
              ...(projectResult.conflicts.length ? projectResult.snapshot : {}),
              rev: saved.rev,
              updated_at: saved.updated_at,
              characters: Array.isArray(saved.characters) ? saved.characters : projectRef.current.characters,
              scenes: Array.isArray(saved.scenes) ? saved.scenes : projectRef.current.scenes,
            }
          : { ...projectRef.current, rev: saved.rev };
        projectRef.current = merged;
        setProject(merged);
        if (sameRevision) {
          setDirty(false);
          setSaveError("");
          lastAutosaveAlertRef.current = "";
        }
      }
      // 保存成功后用刚落盘的版本重检，避免预检面板停留在旧状态。
      checkProjectRef.current?.(saved);
      return saved;
    } catch (error) {
      setSaveError(error?.message || "保存失败，请重试。");
      if (!quiet) toast(error.message, "error", 6500);
      throw error;
    } finally {
      saveCountRef.current = Math.max(0, saveCountRef.current - 1);
      if (saveCountRef.current === 0) setSaving(false);
    }
  }, [syncSeriesFromProject]);

  useEffect(() => {
    if (!dirty || !project) return undefined;
    const timer = window.setTimeout(() => {
      persistNow(projectRef.current, { quiet: true }).catch((error) => {
        const message = error?.message || "未知错误";
        // 相同错误连续出现时只提示一次，避免持续故障下每 900ms 刷屏；chip 失败态始终可见。
        if (lastAutosaveAlertRef.current === message) return;
        lastAutosaveAlertRef.current = message;
        toast(
          `自动保存失败，修改尚未落盘：${message}。请点击「保存」重试，勿直接关闭页面。`,
          "error",
          8000
        );
      });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dirty, persistNow, project]);

  const loadProjects = useCallback(async () => {
    setLoading(true);
    try {
      const [projectPayload, seriesPayload] = await Promise.all([
        api("/api/drama/projects"),
        api("/api/drama/series"),
      ]);
      const series = Array.isArray(seriesPayload.series) ? seriesPayload.series : [];
      seriesLibraryRef.current = series;
      setSeriesLibrary(series);
      const items = (Array.isArray(projectPayload.projects) ? projectPayload.projects : [])
        .map((item) => hydrateProjectFromSeries(item, series));
      for (const item of items) savedProjectSnapshotsRef.current.set(item.id, item);
      setProjects(items);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setLoading(false);
    }
  }, []);

  // 每次进入短剧页重新拉项目与系列数据，并统一回到「剧本」页签；
  // 作品库任务由 SSE jobs 直接提供。
  useEffect(() => {
    setActiveTab("script");
    loadProjects();
  }, [loadProjects, refreshKey]);

  // 无论从列表、分集页、任务胶囊还是切换分集进入剧集，都先落在「剧本」页签。
  useEffect(() => {
    if (view === "detail") setActiveTab("script");
  }, [view]);

  const checkProject = useCallback(async (snapshot = projectRef.current, { full = false } = {}) => {
    if (!snapshot?.id) return null;
    try {
      // 把当前版本一起提交：刚改完还没落盘时，服务端校验的也是这一份，而不是磁盘里的旧版本。
      const payload = await postJson(
        `/api/drama/projects/${encodeURIComponent(snapshot.id)}/preflight`,
        { project: snapshot }
      );
      setPreflight(payload);
      if (!full) return payload;
      // 进一步用 /api/precheck 校验真正要提交的渲染 payload（逐镜 / 续写）。
      // B 方案下整集由逐镜任务 + 拼接组成，不再提交整集 --shots 载荷。
      const checks = [];
      if (Array.isArray(snapshot.shots) && snapshot.shots.length) {
        if (snapshot.shots.length <= 12) {
          for (const shot of snapshot.shots) {
            const name = shot.title || shot.name || `分镜 ${shot.number || snapshot.shots.indexOf(shot) + 1}`;
            try {
              checks.push({ label: name, payload: buildSingleShotPayload(snapshot, shot) });
            } catch (error) {
              checks.push({ label: name, error: error.message });
            }
          }
        }
      }
      for (const extension of snapshot.extensions || []) {
        const name = extension.title || extension.name || "视频续写";
        try {
          checks.push({ label: name, payload: buildExtensionPayload(snapshot, extension) });
        } catch (error) {
          checks.push({ label: name, error: error.message });
        }
      }
      if (!checks.length) {
        setRenderCheck({ loading: false, issues: [] });
        return payload;
      }
      setRenderCheck((previous) => ({ ...previous, loading: true }));
      const results = await Promise.all(checks.slice(0, 16).map(async (item) => {
        if (item.error) return item;
        try {
          const result = await postJson("/api/precheck", item.payload);
          return { ...item, result };
        } catch (error) {
          return { ...item, error: error.message };
        }
      }));
      const issues = [];
      const seen = new Set();
      for (const item of results) {
        if (item.error) {
          const key = `${item.label}:${item.error}`;
          if (!seen.has(key)) {
            seen.add(key);
            issues.push({ label: item.label, severity: "warning", message: `提交前检查失败：${item.error}` });
          }
          continue;
        }
        for (const conflict of item.result?.conflicts || []) {
          const key = `${item.label}:${conflict.code}:${conflict.message}`;
          if (seen.has(key)) continue;
          seen.add(key);
          issues.push({
            label: item.label,
            severity: conflict.severity === "error" ? "error" : "warning",
            message: conflict.message,
          });
        }
      }
      setRenderCheck({ loading: false, issues: issues.slice(0, 24) });
      return payload;
    } catch {
      setPreflight(null);
      setRenderCheck({ loading: false, issues: [] });
      return null;
    }
  }, []);

  // 完整检查（含渲染 payload 预检）：手动"重新检查"和切换项目时用。
  const runPreflight = useCallback(
    (snapshot = projectRef.current) => checkProject(snapshot, { full: true }),
    [checkProject]
  );
  // 保存后的轻量重检：只查项目本身，避免每次自动保存都跑一遍渲染预检。
  checkProjectRef.current = (snapshot) => checkProject(snapshot);

  useEffect(() => {
    if (project?.id) runPreflight(projectRef.current);
  }, [project?.id, runPreflight]);

  useEffect(() => {
    setAiSplitPreview(null);
    setAiEpisodePreview(null);
    splitPlanProjectRef.current = "";
  }, [project?.id]);

  useEffect(() => {
    const current = projectRef.current;
    if (!current?.id || splitPlanProjectRef.current === current.id) return;
    const seriesPlan = seriesLibraryRef.current.find((item) => item.id === current?.series_id);
    const plannedShots = Math.trunc(Number(seriesPlan?.shots_per_episode));
    if (!Number.isFinite(plannedShots) || plannedShots < 1 || plannedShots > 12) return;
    splitPlanProjectRef.current = current.id;
    setSplitCount(plannedShots);
  }, [project?.id, seriesLibrary]);

  useEffect(() => {
    if (activeTab !== "script") {
      setAiSplitPreview(null);
      setAiEpisodePreview(null);
    }
  }, [activeTab]);

  const updateScript = useCallback((script) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    setAiSplitPreview(null);
    setAiEpisodePreview(null);
    setCurrentProject({ ...current, script });
  }, [setCurrentProject]);

  const updateStateCarry = useCallback((state_carry) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    setAiEpisodePreview(null);
    setCurrentProject(invalidateDramaFilm({ ...current, state_carry }));
  }, [setCurrentProject]);

  const splitScript = useCallback((count) => {
    const current = projectRef.current;
    if (!current) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再拆解剧本。", "warning", 4600);
      return;
    }
    const nextShots = splitScriptToShots(current.script, count);
    if (!nextShots.length) {
      toast("剧本还没有可拆分的内容。", "warning", 3600);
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
    toast(`已从剧本拆分 ${nextShots.length} 个镜头。`, "success", 4200);
  }, [pendingShotJumpRef, setCurrentProject, setShotFilter]);

  const aiSplitScript = useCallback(async () => {
    const current = projectRef.current;
    if (!current || !String(current.script || "").trim() || aiSplitting) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再拆解剧本。", "warning", 4600);
      return;
    }
    setAiSplitting(true);
    setAiEpisodePreview(null);
    try {
      const payload = await postJson("/api/drama/ai-storyboard", {
        script: current.script,
        shot_count: splitCount,
        characters: current.characters || [],
        scenes: current.scenes || [],
        style: current.style || "",
      });
      const rawShots = Array.isArray(payload.shots) ? payload.shots : [];
      if (!rawShots.length) {
        toast("AI 没有返回可用分镜，请重试。", "warning", 4200);
        return;
      }
      const nextShots = rawShots.map((raw, index) => shotFromAiBlueprint(raw, index));
      const latest = projectRef.current;
      if (!latest || latest.id !== current.id) return;
      if (dramaStoryboardBusy(latest)) {
        toast("AI 拆解完成时项目已有新任务在生成，结果未写入，请稍后重试。", "warning", 5600);
        return;
      }
      setAiSplitPreview({
        projectId: current.id,
        shots: nextShots,
        originalShots: nextShots.map((shot) => ({ ...shot })),
        missingAssets: payload.missing_assets || { characters: [], scenes: [] },
        model: String(payload.model || ""),
      });
      toast(`AI 已生成 ${nextShots.length} 个镜头预览，请确认后再写入分镜。`, "success", 4600);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setAiSplitting(false);
    }
  }, [aiSplitting, splitCount]);

  const applyAiSplit = useCallback((mode = "append") => {
    const preview = aiSplitPreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再写入 AI 拆解结果。", "warning", 4600);
      return;
    }
    const incoming = preview.shots.map((shot, index) => (
      mode === "append" && index === 0 && current.shots.length
        ? { ...stripAiPreviewShotFields(shot), chain: true }
        : stripAiPreviewShotFields(shot)
    ));
    const shots = mode === "replace"
      ? incoming
      : [...current.shots, ...incoming];
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(shots),
    }));
    setAiSplitPreview(null);
    setShotFilter("all");
    pendingShotJumpRef.current = mode === "replace" ? 1 : current.shots.length + 1;
    setActiveTab("shots");
    toast(
      mode === "replace"
        ? `已用 AI 结果替换为 ${incoming.length} 个镜头。`
        : `已追加 ${incoming.length} 个 AI 镜头。`,
      "success",
      4200,
    );
  }, [aiSplitPreview, pendingShotJumpRef, setCurrentProject, setShotFilter]);

  const createMissingAiAssets = useCallback(async (mode = "split") => {
    const preview = mode === "split" ? aiSplitPreview : aiEpisodePreview;
    const setter = mode === "split" ? setAiSplitPreview : setAiEpisodePreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再创建缺失资产。", "warning", 4600);
      return;
    }
    const missing = preview.missingAssets || { characters: [], scenes: [] };
    const nextCharacters = [...(current.characters || [])];
    const nextScenes = [...(current.scenes || [])];
    for (const name of missing.characters || []) {
      const clean = String(name || "").trim();
      if (!clean || nextCharacters.some((item) => item.name === clean)) continue;
      nextCharacters.push(createCharacter(clean));
    }
    for (const name of missing.scenes || []) {
      const clean = String(name || "").trim();
      if (!clean || nextScenes.some((item) => item.name === clean)) continue;
      nextScenes.push(createScene(clean));
    }
    const characterMap = new Map(nextCharacters.map((item) => [item.name, item.id]));
    const sceneMap = new Map(nextScenes.map((item) => [item.name, item.id]));
    const updatedShots = (preview.shots || []).map((shot) => {
      const ids = [...(shot.character_ids || [])];
      for (const name of shot.character_names || []) {
        const id = characterMap.get(String(name).trim());
        if (id && !ids.includes(id)) ids.push(id);
      }
      const sceneName = String(shot.scene_name || "").trim();
      const sceneId = shot.scene_id || sceneMap.get(sceneName) || "";
      return { ...shot, character_ids: ids, scene_id: sceneId };
    });
    const nextProject = { ...current, characters: nextCharacters, scenes: nextScenes };
    projectRef.current = nextProject;
    setCurrentProject(nextProject);
    await persistNow(nextProject, { quiet: true });
    setter({
      ...preview,
      shots: updatedShots,
      missingAssets: { characters: [], scenes: [] },
      createdAssets: { characters: nextCharacters.length, scenes: nextScenes.length },
    });
    toast("已创建并绑定 AI 拆解中缺失的角色和场景，可继续调整。", "success", 5200);
  }, [aiEpisodePreview, aiSplitPreview, persistNow, setCurrentProject]);
  const updateAiPreviewShot = useCallback((mode, index, patch) => {
    const preview = mode === "split" ? aiSplitPreview : aiEpisodePreview;
    const setter = mode === "split" ? setAiSplitPreview : setAiEpisodePreview;
    if (!preview || !Array.isArray(preview.shots)) return;
    if (index < 0 || index >= preview.shots.length) return;
    const shots = preview.shots.slice();
    shots[index] = { ...shots[index], ...patch };
    setter({ ...preview, shots });
  }, [aiEpisodePreview, aiSplitPreview]);


  const replaceWithAiSplit = useCallback(() => {
    const current = projectRef.current;
    if (!aiSplitPreview || !current) return;
    if (!current.shots.length) {
      applyAiSplit("replace");
      return;
    }
    setConfirmDialog({
      title: "替换现有分镜",
      message: `要用 AI 结果替换现有的 ${current.shots.length} 个镜头吗？`,
      detail: "现有分镜及其已生成片段引用会被移除，磁盘文件保留。此操作可以在保存前继续编辑，但不会自动恢复旧分镜。",
      confirmLabel: "确认替换",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: () => applyAiSplit("replace"),
    });
  }, [aiSplitPreview, applyAiSplit, setConfirmDialog]);

  const cancelAiSplit = useCallback(() => {
    setAiSplitPreview(null);
  }, []);

  const aiExpandEpisode = useCallback(async () => {
    const current = projectRef.current;
    if (!current || aiEpisodeExpanding) return;
    const seriesPlan = seriesLibraryRef.current.find((item) => item.id === current.series_id);
    if (!seriesPlan || !Array.isArray(seriesPlan.episodes) || !seriesPlan.episodes.length) {
      toast("当前短剧缺少分集规划，请先使用「AI 帮我起稿」。", "warning", 4600);
      return;
    }
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再扩写本集。", "warning", 4600);
      return;
    }
    const currentEpisode = episodeNumber(parseDramaTitle(current.title).episode);
    if (currentEpisode < 1 || currentEpisode > seriesPlan.episodes.length) {
      toast("当前集数不在短剧规划范围内。", "warning", 4600);
      return;
    }
    setAiEpisodeExpanding(true);
    setAiSplitPreview(null);
    try {
      const payload = await postJson("/api/drama/ai-episode", {
        series_id: current.series_id,
        episode_number: currentEpisode,
        shot_count: splitCount,
        state_carry: current.state_carry || "",
        script: current.script || "",
      });
      const nextScript = String(payload.script || "").trim();
      const rawShots = Array.isArray(payload.shots) ? payload.shots : [];
      if (!nextScript || !rawShots.length) {
        toast("AI 没有返回可用的本集剧本或分镜，请重试。", "warning", 4200);
        return;
      }
      const nextShots = rawShots.map((raw, index) => shotFromAiBlueprint(raw, index));
      const latest = projectRef.current;
      if (!latest || latest.id !== current.id) return;
      if (dramaStoryboardBusy(latest)) {
        toast("AI 扩写完成时项目已有新任务在生成，结果未写入，请稍后重试。", "warning", 5600);
        return;
      }
      setAiEpisodePreview({
        projectId: current.id,
        episodeNumber: currentEpisode,
        script: nextScript,
        shots: nextShots,
        originalShots: nextShots.map((shot) => ({ ...shot })),
        missingAssets: payload.missing_assets || { characters: [], scenes: [] },
        title: String(payload.title || ""),
        model: String(payload.model || ""),
      });
      toast(`AI 已生成第 ${currentEpisode} 集剧本与 ${nextShots.length} 个镜头预览，请确认后再写入。`, "success", 5000);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setAiEpisodeExpanding(false);
    }
  }, [aiEpisodeExpanding, splitCount]);

  const applyAiEpisode = useCallback(() => {
    const preview = aiEpisodePreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再写入 AI 扩写结果。", "warning", 4600);
      return;
    }
    const shots = recomputeShotChain(preview.shots.map(stripAiPreviewShotFields));
    setCurrentProject(invalidateDramaFilm({
      ...current,
      script: preview.script,
      shots,
    }));
    setAiEpisodePreview(null);
    setAiSplitPreview(null);
    setShotFilter("all");
    pendingShotJumpRef.current = 1;
    setActiveTab("shots");
    toast(
      `已用 AI 扩写结果更新第 ${preview.episodeNumber} 集剧本和 ${shots.length} 个分镜。`,
      "success",
      4800,
    );
  }, [aiEpisodePreview, pendingShotJumpRef, setCurrentProject, setShotFilter]);

  const requestApplyAiEpisode = useCallback(() => {
    const current = projectRef.current;
    if (!aiEpisodePreview || !current) return;
    if (!current.shots.length) {
      applyAiEpisode();
      return;
    }
    setConfirmDialog({
      title: "替换本集剧本与分镜",
      message: `要用 AI 扩写结果替换本集现有剧本和 ${current.shots.length} 个分镜吗？`,
      detail: "现有分镜及其已生成片段引用会被移除，磁盘文件保留。此操作可以在保存前继续编辑，但不会自动恢复旧内容。",
      confirmLabel: "确认替换",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: applyAiEpisode,
    });
  }, [aiEpisodePreview, applyAiEpisode, setConfirmDialog]);

  const cancelAiEpisode = useCallback(() => {
    setAiEpisodePreview(null);
  }, []);

  const previewKeyframes = useCallback(async () => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再试拍关键帧。", "warning", 4600);
      return;
    }
    const shots = (current.shots || []).filter((shot) => String(shot.prompt || "").trim());
    if (!shots.length) {
      toast("请先拆分或填写分镜提示词。", "warning", 4200);
      return;
    }
    let payloads;
    try {
      payloads = shots.map((shot) => ({
        shot,
        payload: buildKeyframePayload(current, shot, models),
      }));
    } catch (error) {
      toast(error.message, "error", 7200);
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
                keyframe_url: "",
                keyframe_path: "",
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
      toast(`${watchItems.length} 个关键帧已加入生成队列，完成后会在分镜卡片显示。`, "success", 4600);
    } catch (error) {
      await Promise.all(submitted.map((jobId) => (
        postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}).catch(() => null)
      )));
      toast(error.message, "error", 7200);
    } finally {
      setKeyframing(false);
    }
  }, [addWatchers, commitDramaSnapshot, keyframing, models, persistNow]);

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
      toast(error.message, "error", 6500);
    } finally {
      const next = { ...busyRef.current };
      delete next[key];
      busyRef.current = next;
      setBusy(next);
    }
  }, []);

  const saveProjectNow = useCallback(() => runBusy("save-project", async () => {
    await persistNow(projectRef.current, { quiet: false });
    if (!seriesSyncErrorRef.current) {
      toast("短剧项目已保存。", "success", 3200);
    }
  }), [persistNow, runBusy]);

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
      toast("已存在同名短剧，请换一个名称。", "warning", 4200);
      return;
    }
    if (episodeMode) {
      if (series !== activeSeries) {
        toast("分集名称请写成「第二集」这样的格式。", "warning", 4200);
        return;
      }
      const sameEpisode = projects.some((item) => {
        const parsed = parseDramaTitle(item.title);
        return parsed.series === activeSeries && (parsed.episode || "正片") === name;
      });
      if (sameEpisode) {
        toast(`「${activeSeries}」里已经有「${name}」了。`, "warning", 4200);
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
        toast(`分集「${name}」已创建。`, "success", 4200);
      } else {
        // 新建短剧后先进入分集页面，由用户决定是否继续新建其他分集。
        setProject(null);
        projectRef.current = null;
        setView("episodes");
        toast(`短剧「${name}」已创建，已自动生成第一集。`, "success", 4600);
      }
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setNewProjectBusy(false);
    }
  }, [activeSeries, dirty, inheritAssets, inheritSource, models, newDialogMode, newProjectBusy, newProjectName, persistNow, projects, setNewProjectBusy, setNewProjectOpen]);

  const generateAiDramaDraft = useCallback((payload) => (
    postJson("/api/drama/ai-draft", payload)
  ), []);

  const createAiDramaDraft = useCallback(async ({ title, draft }) => {
    const seriesTitle = String(title || "").trim();
    if (!seriesTitle) throw new Error("请输入短剧名称。");
    if (projects.some((item) => parseDramaTitle(item.title).series === seriesTitle)) {
      throw new Error("已存在同名短剧，请换一个名称。");
    }
    const episodePlan = normalizeDramaDraftEpisodes(draft);
    const characters = Array.isArray(draft?.characters) ? draft.characters : [];
    const scenes = Array.isArray(draft?.scenes) ? draft.scenes : [];
    const shots = recomputeShotChain(
      (Array.isArray(draft?.shots) ? draft.shots : []).map((shot) => ({
        ...createShot(),
        ...shot,
      }))
    );
    if (!shots.length) throw new Error("AI 草稿里没有可用分镜，请重新生成。");
    const plannedShots = Math.min(
      12,
      Math.max(1, Math.trunc(Number(draft?.shots_per_episode) || shots.length))
    );

    const blank = createDramaProject({
      title: `${seriesTitle}·第${formatEpisodeNumber(episodePlan[0].number)}集`,
      script: String(draft?.script || ""),
      models,
      precision: projectRef.current?.precision || "int8",
    });
    blank.style = String(draft?.style || blank.style);
    blank.aspect = String(draft?.aspect || "9:16");
    blank.characters = characters;
    blank.scenes = scenes;
    blank.shots = shots;

    let createdSeries = null;
    const savedProjects = [];
    try {
      createdSeries = await postJson("/api/drama/series", {
        title: seriesTitle,
        logline: String(draft?.logline || ""),
        genre: String(draft?.genre || ""),
        style: blank.style,
        aspect: blank.aspect,
        episode_count: episodePlan.length,
        shots_per_episode: plannedShots,
        episode_seconds: Number(draft?.episode_seconds) || 0,
        episodes: episodePlan,
        megapixels: blank.megapixels,
        precision: blank.precision,
        audio: blank.audio,
        model: blank.model,
        characters,
        scenes,
      });
      for (const [index, episode] of episodePlan.entries()) {
        const episodeProject = index === 0
          ? blank
          : createDramaProject({
              title: `${seriesTitle}·第${formatEpisodeNumber(episode.number)}集`,
              script: dramaEpisodePlanScript(episode),
              models,
              precision: blank.precision,
            });
        episodeProject.series_id = createdSeries.id;
        episodeProject.style = blank.style;
        episodeProject.aspect = blank.aspect;
        episodeProject.characters = characters;
        episodeProject.scenes = scenes;
        episodeProject.shots = index === 0 ? shots : [];
        const saved = await postJson("/api/drama/projects", episodeProject);
        savedProjects.push(saved);
        savedProjectSnapshotsRef.current.set(saved.id, saved);
      }
      const nextLibrary = [createdSeries, ...seriesLibraryRef.current];
      seriesLibraryRef.current = nextLibrary;
      setSeriesLibrary(nextLibrary);
      setProjects((previous) => [...savedProjects, ...previous]);
      setActiveSeries(seriesTitle);
      const firstEpisode = savedProjects[0];
      projectRef.current = firstEpisode;
      setProject(firstEpisode);
      setDirty(false);
      setActiveTab("script");
      setView("detail");
      setAiDraftOpen(false);
      toast(
        `已创建「${seriesTitle}」共 ${savedProjects.length} 集，第一集剧本与分镜可以继续修改。`,
        "success",
        5200
      );
    } catch (error) {
      let cleanupFailed = 0;
      for (const saved of savedProjects.slice().reverse()) {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(saved.id)}`, { method: "DELETE" });
        } catch {
          cleanupFailed += 1;
        }
        savedProjectSnapshotsRef.current.delete(saved.id);
      }
      if (createdSeries?.id) {
        try {
          await api(`/api/drama/series/${encodeURIComponent(createdSeries.id)}`, { method: "DELETE" });
        } catch {
          cleanupFailed += 1;
        }
      }
      if (cleanupFailed) {
        const message = error instanceof Error ? error.message : String(error || "创建短剧失败。");
        throw new Error(
          `${message}；有 ${cleanupFailed} 项回滚失败，请刷新后在短剧列表中手动删除残留内容。`,
          { cause: error }
        );
      }
      throw error;
    }
  }, [models, projects]);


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
        toast("已导入短剧项目，可继续补充角色、场景与分镜。", "success", 5600);
        onImportHandled?.();
      } catch (error) {
        toast(error.message, "error", 6500);
      }
    };
    importProject();
  }, [initialImport, loading, models, onImportHandled, promptLanguage, setWatchers]);

  const openSeries = useCallback((series) => {
    setActiveSeries(series);
    setView("episodes");
  }, []);

  const switchProject = useCallback(async (projectId) => {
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
      setActiveTab("script");
      setWatchers((previous) => mergeWatchers(previous, projectWatchers(next)));
      setView("detail");
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  }, [dirty, persistNow, setWatchers, view]);

  // 角色与场景属于系列共享资产，切到对应页签时拉取最新数据；本地未保存内容先落盘，拉取期间有新输入则不覆盖。
  const handleTabChange = useCallback((nextTab) => {
    setActiveTab(nextTab);
    if (nextTab !== "characters" && nextTab !== "scenes") return;
    const current = projectRef.current;
    if (!current?.id) return;
    const projectId = current.id;
    const seq = tabSyncSeqRef.current + 1;
    tabSyncSeqRef.current = seq;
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
        const field = nextTab === "characters" ? "characters" : "scenes";
        if (!Array.isArray(source[field])) return;
        const localField = Array.isArray(projectRef.current?.[field]) ? projectRef.current[field] : [];
        const mergedField = mergeSharedAssets(localField, source[field]);
        const healedSeries = mergedField.some((item, index) => item !== source[field][index]);
        setCurrentProject(
          { ...projectRef.current, [field]: mergedField },
          { markDirty: false }
        );
        const baseSnapshot = savedProjectSnapshotsRef.current.get(projectId);
        if (baseSnapshot) {
          savedProjectSnapshotsRef.current.set(projectId, {
            ...baseSnapshot,
            [field]: mergedField,
          });
        }
        if (healedSeries && projectRef.current?.series_id) {
          // 任务完成时系列同步失败的旧数据：用分集里已就绪的参考图修复系列库。
          await syncSeriesFromProject(
            { ...projectRef.current, [field]: mergedField },
            { quiet: true },
          );
        }
      } catch (error) {
        toast(error?.message || "拉取最新数据失败，请稍后重试。", "error", 5000);
      }
    })();
  }, [persistNow, setCurrentProject, syncSeriesFromProject]);

  useEffect(() => {
    const projectId = String(initialTarget?.projectId || "").trim();
    if (!projectId) return;
    const token = String(initialTarget?.token || projectId);
    if (processedTargetRef.current === token) return;
    processedTargetRef.current = token;
    setActiveTab("script");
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
      title: "删除分集",
      message: `确定要删除「${target.title}」吗？`,
      detail: "这一集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等）会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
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
            toast("分集已删除。", "success", 3600);
          } else {
            setView("list");
            toast("分集已删除，该短剧已没有分集。", "success", 4200);
          }
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [projects, setWatchers, setConfirmDialog]);


  const uploadFile = useCallback(async (file) => {
    const response = await fetch(
      `/api/upload?filename=${encodeURIComponent(file.name)}`,
      { method: "POST", body: file }
    );
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload?.error || "上传失败");
    return payload;
  }, []);

  const updateAsset = useCallback((kind, id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    const key = kind === "scene" ? "scenes" : "characters";
    const next = {
      ...current,
      [key]: current[key].map((item) => {
        if (item.id !== id) return item;
        const merged = kind === "character" && Object.prototype.hasOwnProperty.call(patch, "ref_path")
          ? {
              ...patch,
              ref_views: {
                ...(item.ref_views || {}),
                front: {
                  path: patch.ref_path || "",
                  url: patch.ref_url || "",
                  job_id: "",
                },
              },
            }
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
        shots: current.shots.map((shot) => ({
          ...shot,
          character_ids: (shot.character_ids || []).filter((item) => item !== id),
        })),
      });
    }
  }, [setCurrentProject]);

  const uploadAssetImage = useCallback((kind, id, file) => {
    runBusy(`asset-upload-${id}`, async () => {
      const uploaded = await uploadFile(file);
      if (uploaded.kind !== "image") throw new Error("角色与场景参考只支持图片。");
      updateAsset(kind, id, {
        ref_path: uploaded.path,
        ref_url: uploaded.url,
        source_job_id: "",
        status: "ready",
      });
      await persistNow(projectRef.current, { quiet: true });
      toast(`${assetName(kind)}参考图已上传。`, "success", 3600);
    });
  }, [persistNow, runBusy, updateAsset, uploadFile]);

  const generateAssetImage = useCallback((kind, id) => {
    runBusy(`asset-generate-${id}`, async () => {
      const current = projectRef.current;
      const key = kind === "scene" ? "scenes" : "characters";
      const asset = current[key].find((item) => item.id === id);
      if (!asset) throw new Error("没有找到要生成的素材。");
      // 角色一次补齐三视角定妆：正面全身 + 45° 侧面 + 背面；场景仍是单张空镜。
      const views = kind === "character" ? ["front", "three_quarter", "back"] : ["front"];
      const progressKey = assetProgressKey(current.id, id);
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: { progress: 0, status: "submitting" },
      }));
      const jobs = [];
      try {
        for (const view of views) {
          const payload = buildAssetImagePayload(current, asset, kind, models, view);
          jobs.push({ view, job: await postJson("/api/jobs", payload) });
        }
      } catch (error) {
        setAssetProgress((previous) => {
          const next = { ...previous };
          delete next[progressKey];
          return next;
        });
        throw error;
      }
      const latest = projectRef.current;
      const existing = latest[key].find((item) => item.id === id);
      const refViews = { ...(existing?.ref_views || {}) };
      for (const { view, job } of jobs) {
        refViews[view] = {
          path: refViews[view]?.path || "",
          url: refViews[view]?.url || "",
          job_id: job.id,
        };
      }
      const frontJob = jobs.find((item) => item.view === "front")?.job;
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: {
          progress: 0,
          status: jobs.at(-1)?.job.status || "queued",
        },
      }));
      const next = {
        ...latest,
        [key]: latest[key].map((item) => (
          item.id === id
            ? {
                ...item,
                status: "generating",
                generation_job_id: frontJob?.id || item.generation_job_id,
                ...(kind === "character" ? { ref_views: refViews } : {}),
              }
            : item
        )),
      };
      setCurrentProject(next);
      addWatchers(jobs.map(({ view, job }) => ({
        key: `${job.id}:asset:${id}:${view}`,
        jobId: job.id,
        projectId: latest.id,
        type: "asset",
        assetKind: kind,
        assetView: view,
        targetId: id,
      })));
      await persistNow(next, { quiet: true });
      toast(kind === "character"
        ? "角色三视图定妆已加入生成队列（正面 + 45° 侧面 + 背面）。"
        : `${assetName(kind)}图已加入生成队列。`, "success", 4200);
    });
  }, [addWatchers, models, persistNow, runBusy, setAssetProgress, setCurrentProject]);

  const adoptLibraryAsset = useCallback(async (items) => {
    const target = assetLibraryTarget;
    const adopted = Array.isArray(items) ? items[0] : null;
    if (!target || !adopted?.path || !adopted?.url) return;

    const activeWatchers = watchersRef.current.filter((watch) => (
      watch.type === "asset"
      && watch.projectId === projectRef.current?.id
      && watch.assetKind === target.kind
      && watch.targetId === target.id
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

    updateAsset(target.kind, target.id, {
      ref_path: adopted.path,
      ref_url: adopted.url,
      source_job_id: adopted.source_job_id || "",
      generation_job_id: "",
      status: "ready",
    });
    const progressKey = assetProgressKey(projectRef.current?.id, target.id);
    setAssetProgress((previous) => {
      const next = { ...previous };
      delete next[progressKey];
      return next;
    });
    try {
      await persistNow(projectRef.current, { quiet: true });
    } catch (error) {
      toast(`作品图片已采用，但保存失败：${error.message}`, "error", 6500);
    }
  }, [assetLibraryTarget, persistNow, setAssetProgress, setWatchers, updateAsset, watchersRef]);

  const updateShot = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    const clearKeyframe = ["prompt", "character_ids", "scene_id", "seed", "wardrobe"].some((key) => (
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
    if (!shot) throw new Error("找不到该镜头。");
    const source = String(shot.prompt || "").trim();
    if (!source) throw new Error("请先填写本镜描述或一句话创意。");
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
  }, []);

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

  const deleteShot = useCallback((id) => {
    const current = projectRef.current;
    if (!current || dramaStoryboardBusy(current)) return;
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: recomputeShotChain(current.shots.filter((shot) => shot.id !== id)),
    }));
  }, [setCurrentProject]);

  /**
   * B 方案逐镜队列：整集镜头在 submitStoryboard 里一次性按分镜顺序提交，
   * 服务端单 worker FIFO 严格逐镜执行，chain 镜头的首帧由服务端在本镜真正
   * 开始前从上一镜成片抽取，衔接不会因排队错乱。这里只负责队空后拼接成片，
   * 以及为刷新/中断的旧项目补提交缺失的队首镜头。
   * 已生成且指纹一致的镜头不会进入队列。
   */
  const continueDramaQueue = useCallback(async (snapshot) => {
    const current = snapshot || projectRef.current;
    if (!current?.id) return;
    const queue = Array.isArray(current.render_queue) ? current.render_queue : [];
    // 队列清空后拼成整集；整集 URL 只写项目级字段，不覆盖任何单镜片段。
    if (!queue.length) {
      const plan = planDramaRender(current);
      if (plan.pending.length) {
        const stopped = {
          ...current,
          render_status: "draft",
          render_queue: [],
          render_job_ids: {},
          render_fingerprints: {},
        };
        commitDramaSnapshot(stopped, { markDirty: false });
        await persistNow(stopped, { quiet: true });
        toast("生成期间分镜或项目设定有改动，已跳过旧成片拼接；请重新生成。", "warning", 7200);
        return;
      }
      assembleResumeRef.current = `${current.id}:assembling`;
      let finished = { ...current, render_status: "assembling", render_queue: [] };
      commitDramaSnapshot(finished, { markDirty: false });
      try {
        await persistNow(finished, { quiet: true });
        const result = await postJson(
          `/api/drama/projects/${encodeURIComponent(current.id)}/assemble`,
          {}
        );
        if (result.status === "missing" && Array.isArray(result.missing) && result.missing.length) {
          // 成片文件被清理或 adopt 产物丢失：只把缺失镜头重新入队，不重跑已存在的片段。
          const retry = prepareDramaMissingShotRetry(finished, result.missing);
          commitDramaSnapshot(retry, { markDirty: false });
          await persistNow(retry, { quiet: true });
          toast(result.detail || "部分镜头成片缺失，正在自动补齐。", "warning", 6200);
          await continueDramaQueue(retry);
          return;
        }
        finished = {
          ...finished,
          render_output_url: result.url || "",
          render_job_id: "",
          render_status: "completed",
          render_queue: [],
          render_job_ids: {},
          render_fingerprints: {},
        };
        toast("短剧成片已生成，可在项目成片处预览和下载。", "success", 5200);
      } catch (error) {
        finished = {
          ...finished,
          render_status: "failed",
          render_queue: [],
          render_fingerprints: {},
        };
        toast(`成片拼接失败：${error.message}`, "error", 7200);
      }
      commitDramaSnapshot(finished, { markDirty: false });
      await persistNow(finished, { quiet: true });
      return;
    }
    const shotId = queue[0];
    const jobMap = current.render_job_ids || {};
    // 整集一次性入队后队首已有任务，等 watcher 推进即可，绝不重复提交，
    // 也就不会出现「生成一个再排下一个」导致插队或衔接错乱。
    if (jobMap[shotId]) return;
    const index = (current.shots || []).findIndex((item) => item.id === shotId);
    const shot = index >= 0 ? current.shots[index] : null;
    if (!shot) {
      const skipped = { ...current, render_queue: queue.slice(1) };
      commitDramaSnapshot(skipped, { markDirty: false });
      await persistNow(skipped, { quiet: true });
      await continueDramaQueue(skipped);
      return;
    }
    // 兼容刷新/提交中断的旧项目：只补提交队首这一个镜头，其余沿用原映射。
    const previous = index > 0 ? current.shots[index - 1] : null;
    let firstFrameFromJob = "";
    if (shot.chain !== false && previous) {
      firstFrameFromJob = jobMap[previous.id] || String(previous.source_job_id || "");
    }
    queueResumeRef.current = `${current.id}:${shotId}`;
    const payload = buildSingleShotPayload(current, shot, {
      dramaLabel: dramaJobLabel(current).label,
      shotIndex: index + 1,
      shotTotal: current.shots.length,
      firstFrameFromJob,
    });
    const expectedFingerprint = planDramaRender(current).entries[index]?.fingerprint || "";
    let job;
    try {
      job = await postJson("/api/jobs", payload);
    } catch (error) {
      await Promise.all(Object.values(jobMap).map((jobId) => (
        postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}).catch(() => null)
      )));
      const failed = {
        ...current,
        render_status: "failed",
        render_queue: [],
        render_job_ids: {},
        render_fingerprints: {},
      };
      queueResumeRef.current = "";
      commitDramaSnapshot(failed, { markDirty: false });
      await persistNow(failed, { quiet: true }).catch(() => null);
      toast(`镜头 ${index + 1} 补提交失败：${error.message}`, "error", 7200);
      return;
    }
    const next = {
      ...current,
      render_job_id: job.id,
      render_job_ids: { ...jobMap, [shotId]: job.id },
      render_fingerprints: {
        ...(current.render_fingerprints || {}),
        [shotId]: expectedFingerprint,
      },
      render_status: "running",
      shots: current.shots.map((item) => (
        item.id === shotId ? { ...item, status: "queued", job_id: job.id } : item
      )),
    };
    commitDramaSnapshot(next, { markDirty: false });
    addWatchers([{
      key: `${job.id}:shot:${shotId}`,
      jobId: job.id,
      projectId: current.id,
      type: "shot",
      targetId: shotId,
      expectedFingerprint,
    }]);
    await persistNow(next, { quiet: true });
    toast(`镜头 ${index + 1} 已补入生成队列（${queue.length} 镜待生成）。`, "success", 4200);
  }, [addWatchers, commitDramaSnapshot, persistNow]);

  continueQueueRef.current = continueDramaQueue;

  // 刷新或中断正好落在拼接阶段 / 队首提交前时，自动续上逐镜队列。
  useEffect(() => {
    const current = projectRef.current;
    if (!current?.id || current.render_output_url) return;
    const queue = current.render_queue || [];
    if (!["queued", "running", "assembling"].includes(current.render_status)) return;
    if (!queue.length) {
      if (current.render_status !== "assembling") return;
      const key = `${current.id}:assembling`;
      if (assembleResumeRef.current === key) return;
      assembleResumeRef.current = key;
      continueQueueRef.current?.(current);
      return;
    }
    const head = queue[0];
    const jobMap = current.render_job_ids || {};
    // 一次性入队模式：任务已全部在服务端队列里，刷新后只需把 watcher 补齐，
    // 绝不再提交任务，顺序与衔接完全交给服务端 FIFO 保证。
    if (jobMap[head]) {
      const missing = queue
        .filter((id) => jobMap[id])
        .map((id) => ({
          key: `${jobMap[id]}:shot:${id}`,
          jobId: jobMap[id],
          projectId: current.id,
          type: "shot",
          targetId: id,
        }))
        .filter((item) => !watchersRef.current.some((watch) => watch.key === item.key));
      if (missing.length) addWatchers(missing);
      return;
    }
    // 队首还没有任务 id，说明上一次提交在入队后被打断。
    if ((current.shots || []).find((item) => item.id === head)?.job_id) return;
    const key = `${current.id}:${head}`;
    if (queueResumeRef.current === key) return;
    queueResumeRef.current = key;
    continueQueueRef.current?.(current);
  }, [addWatchers, project?.id, project?.render_status, project?.render_queue, project?.render_output_url, watchersRef]);

  const submitStoryboard = useCallback((snapshot = null) => {
    runBusy("storyboard-render", async () => {
      const current = snapshot?.id && Array.isArray(snapshot.shots)
        ? snapshot
        : projectRef.current;
      if (dramaStoryboardBusy(current)) {
        toast("分镜任务正在生成，请等待当前任务结束后再提交。", "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
      }
      const plan = planDramaRender(current);
      if (!plan.total) throw new Error("至少添加一个分镜后才能生成。");
      const impact = dramaRerunImpact(current);
      // 所有待生成镜头都先完成载荷校验，避免中途报错后留下无项目记录的任务。
      const batch = prepareDramaJobBatch(current, plan);
      // 按分镜顺序一次性全部提交：服务端是单 worker FIFO 队列，提交顺序即执行顺序。
      const jobIds = {};
      const watches = [];
      try {
        for (const entry of batch) {
          const upstream = entry.chainFrom?.pendingShotId
            ? jobIds[entry.chainFrom.pendingShotId] || ""
            : "";
          const payload = upstream
            ? { ...entry.payload, first_frame_from_job: upstream }
            : entry.payload;
          const job = await postJson("/api/jobs", payload);
          jobIds[entry.shotId] = job.id;
          watches.push({
            key: `${job.id}:shot:${entry.shotId}`,
            jobId: job.id,
            projectId: current.id,
            type: "shot",
            targetId: entry.shotId,
            expectedFingerprint: entry.expectedFingerprint,
          });
        }
      } catch (error) {
        await Promise.all(Object.values(jobIds).map((jobId) => (
          postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {}).catch(() => null)
        )));
        throw new Error(`提交分镜任务失败：${error.message}`, { cause: error });
      }
      const pendingSet = new Set(plan.pending);
      const next = {
        ...current,
        render_queue: plan.pending,
        render_job_ids: jobIds,
        render_fingerprints: Object.fromEntries(batch.map((entry) => (
          [entry.shotId, entry.expectedFingerprint]
        ))),
        render_job_id: batch.length ? jobIds[batch[0].shotId] : current.render_job_id,
        render_status: "running",
        render_output_url: "",
        shots: current.shots.map((shot) => (
          pendingSet.has(shot.id) ? { ...shot, status: "queued", job_id: jobIds[shot.id] || "" } : shot
        )),
      };
      queueResumeRef.current = "";
      commitDramaSnapshot(next, { markDirty: false });
      addWatchers(watches);
      await persistNow(next, { quiet: true });
      if (!batch.length) {
        toast(`全部 ${plan.reusableCount} 个镜头均已成片，直接拼接整集。`, "success", 5200);
        await continueDramaQueue(next);
        return;
      }
      const first = batch[0].shotIndex;
      const last = batch[batch.length - 1].shotIndex;
      toast(
        `${batch[0].label}：已按镜头顺序一次性排入 ${batch.length} 个任务（第 ${first}~${last}/${next.shots.length} 镜），`
        + `服务端严格逐个执行，衔接镜头自动取上一镜尾帧；本次预计重新生成 ${impact.pendingCount} 镜。`,
        "success", 7200
      );
    });
  }, [addWatchers, checkProject, commitDramaSnapshot, continueDramaQueue, persistNow, runBusy, settings?.tela_exists]);

  const redrawAllShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error("没有可重绘的镜头。");
      if (dramaStoryboardBusy(current)) {
        toast("分镜任务正在生成，请等待当前任务结束后再全部重绘。", "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const next = {
        ...invalidateDramaFilm(current),
        shots: current.shots.map((shot) => ({
          ...shot,
          status: "draft",
          job_id: "",
          output_url: "",
          output_path: "",
          output_name: "",
          output_fingerprint: "",
          source_job_id: "",
        })),
      };
      prepareDramaJobBatch(next);
      const finalCheck = await checkProject(next);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast("已清空全部镜头成片，将全部重新生成。", "success", 4200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, runBusy, settings?.tela_exists, submitStoryboard]);

  /** 只清空标记为「需修改」的镜头成片并重新生成，其余镜头按指纹复用。 */
  const rerunNeedsFixShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error("没有可重跑的镜头。");
      const needsFix = collectNeedsFixShots(current.shots);
      if (!needsFix.length) {
        toast("没有标记为「需修改」的镜头。", "warning", 4200);
        return;
      }
      if (dramaStoryboardBusy(current)) {
        toast("分镜任务正在生成，请等待当前任务结束后再重跑。", "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const needsFixIds = new Set(needsFix.map((shot) => shot.id));
      const next = {
        ...invalidateDramaFilm(current),
        shots: current.shots.map((shot) => (
          needsFixIds.has(shot.id) ? {
            ...shot,
            status: "draft",
            job_id: "",
            output_url: "",
            output_path: "",
            output_name: "",
            output_fingerprint: "",
            source_job_id: "",
            review: "",
            rerun_count: (Number(shot.rerun_count) || 0) + 1,
          } : shot
        )),
      };
      prepareDramaJobBatch(next);
      const finalCheck = await checkProject(next);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast(`已清空 ${needsFix.length} 个需修改镜头的成片，将重新生成，其余镜头自动复用。`, "success", 5200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, runBusy, settings?.tela_exists, submitStoryboard]);

  /** 只清项目级成片引用，不动各镜头片段，也不删磁盘文件。 */
  const clearRenderOutput = useCallback(() => {
    const current = projectRef.current;
    if (!current?.render_output_url) return;
    if (current.render_queue?.length
      || ["submitting", "queued", "running", "assembling"].includes(current.render_status)) {
      toast("正在生成短剧成片，请等任务结束后再移除。", "warning");
      return;
    }
    setConfirmDialog({
      title: "移除项目成片",
      message: "确定要移除项目成片引用吗？",
      detail: "只清除项目级的成片 URL 与任务记录，磁盘文件和各镜头片段都保留；之后可重新点「生成短剧成片」拼接。",
      confirmLabel: "确认移除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          const next = invalidateDramaFilm(current);
          commitDramaSnapshot(next, { markDirty: false });
          await persistNow(next, { quiet: true });
          toast("已移除项目成片引用，镜头片段保持不变。", "success", 4200);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [commitDramaSnapshot, persistNow, setConfirmDialog]);


  /** 清掉单镜引用；后续 chain 镜头上游已变，指纹一并失效以便规划自动补跑。 */
  const clearShotOutput = useCallback((shotId) => {
    const current = projectRef.current;
    const index = current?.shots.findIndex((item) => item.id === shotId) ?? -1;
    if (!current || index < 0 || !current.shots[index].output_url) return;
    if (dramaStoryboardBusy(current)) {
      toast("这一镜正在生成中，请等任务结束后再移除。", "warning");
      return;
    }
    setConfirmDialog({
      title: "移除本镜成片",
      message: `确定要移除镜头 ${index + 1} 的成片引用吗？`,
      detail: "只清除项目里的引用与生成指纹，磁盘上的视频文件保留；后续衔接镜头会因此失效并在下次生成时自动补跑。",
      confirmLabel: "确认移除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          const next = {
            ...invalidateDramaFilm(current),
            shots: current.shots.map((item, itemIndex) => {
              if (item.id === shotId) {
                return {
                  ...item,
                  status: "draft",
                  job_id: "",
                  output_url: "",
                  output_path: "",
                  output_name: "",
                  output_fingerprint: "",
                  source_job_id: "",
                };
              }
              if (itemIndex > index && item.chain !== false && item.output_url) {
                return { ...item, status: "draft", output_fingerprint: "" };
              }
              return item;
            }),
          };
          commitDramaSnapshot(next, { markDirty: false });
          await persistNow(next, { quiet: true });
          toast("已移除本镜成片，下次生成短剧成片会补跑这一镜。", "success", 4800);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [commitDramaSnapshot, persistNow, setConfirmDialog]);


  const renderShot = useCallback((shotId) => {
    runBusy(`shot-render-${shotId}`, async () => {
      const current = projectRef.current;
      if (dramaStoryboardBusy(current)) {
        toast("分镜任务正在生成，请等待当前任务结束后再试拍。", "warning", 4600);
        return;
      }
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const shot = current.shots.find((item) => item.id === shotId);
      if (!shot) throw new Error("没有找到要试拍的镜头。");
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
      }
      const index = current.shots.findIndex((item) => item.id === shotId);
      const previous = index > 0 ? current.shots[index - 1] : null;
      let firstFramePath = "";
      if (shot.keyframe_first && shot.keyframe_path) {
        firstFramePath = shot.keyframe_path;
      } else if (shot.chain !== false && previous?.source_job_id) {
        try {
          const frame = await postJson(
            `/api/jobs/${encodeURIComponent(previous.source_job_id)}/frame?position=last`,
            {}
          );
          firstFramePath = frame.path || "";
        } catch {
          // 取不到尾帧时降级为独立生成，不阻塞单镜重做。
        }
      }
      const payload = buildSingleShotPayload(current, shot, {
        firstFramePath,
        dramaLabel: dramaJobLabel(current).label,
        shotIndex: index + 1,
        shotTotal: current.shots.length,
      });
      const expectedFingerprint = planDramaRender(current).entries[index]?.fingerprint || "";
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current?.id === current.id ? projectRef.current : current;
      // 本镜重画后，后续 chain 镜头的上游指纹已变，清掉指纹让规划自动把它们排队补跑。
      let downstream = 0;
      const next = {
        ...invalidateDramaFilm(latest),
        render_fingerprints: {
          [shotId]: expectedFingerprint,
        },
        shots: latest.shots.map((item, itemIndex) => {
          if (item.id === shotId) return {
            ...item,
            status: "queued",
            job_id: job.id,
            ...(item.review === "needs_fix"
              ? { review: "", rerun_count: (Number(item.rerun_count) || 0) + 1 }
              : {}),
          };
          if (itemIndex > index && item.chain !== false && item.output_url) {
            downstream += 1;
            return { ...item, status: "draft", output_fingerprint: "" };
          }
          return item;
        }),
      };
      commitDramaSnapshot(next);
      addWatchers([{
        key: `${job.id}:shot:${shotId}`,
        jobId: job.id,
        projectId: latest.id,
        type: "shot",
        targetId: shotId,
        expectedFingerprint,
      }]);
      await persistNow(next, { quiet: true });
      toast(
        `镜头 ${index + 1} 试拍任务 ${job.id} 已加入队列。${downstream ? `另有 ${downstream} 个后续镜头需要重新生成，点「生成短剧成片」会自动补齐。` : ""}`,
        "success", 6200
      );
    });
  }, [addWatchers, checkProject, commitDramaSnapshot, persistNow, runBusy, settings?.tela_exists]);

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
      if (uploaded.kind !== "video") throw new Error("续写源素材必须是视频。");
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
      toast("已添加续写源视频。", "success", 3600);
    });
  }, [persistNow, runBusy, updateExtension, uploadFile]);

  const submitExtension = useCallback((id) => {
    runBusy(`extension-render-${id}`, async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const extension = current.extensions.find((item) => item.id === id);
      if (!extension) throw new Error("没有找到续写片段。");
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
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
      toast(`续写任务 ${job.id} 已加入队列。`, "success", 5200);
    });
  }, [addWatchers, checkProject, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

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
    toast("已新建续写段，源视频使用上一段成片。", "success", 3600);
  }, [setCurrentProject]);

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
      title: "删除分集",
      message: `确定要删除「${target.title}」吗？`,
      detail: totalEpisodes <= 1
        ? "这一集的角色、场景、分镜、续写记录及关联文件会一并删除；它是这部短剧的最后一集，删除后整部短剧及其共享素材也会一并删除。此操作不可恢复。"
        : "这一集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等）会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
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
            toast("分集已删除，该短剧已没有分集。", "success", 4200);
          } else {
            toast("分集已删除。", "success", 3600);
          }
        } catch (error) {
          toast(error.message, "error", 6500);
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
      toast("该短剧还有任务在排队或运行，请先等待完成或到任务日志停止后再删除。", "warning", 6500);
      return;
    }
    const names = episodes.map((item) => item.episodeLabel).join("、");
    setConfirmDialog({
      title: "删除短剧",
      message: `确定要删除短剧「${series.name}」吗？`,
      detail: `会一并删除这部短剧的全部 ${episodes.length} 集（${names}），包含各集的角色、场景、分镜、续写记录及关联文件（分镜片段、成片、上传素材等），此操作不可恢复。`,
      confirmLabel: "确认删除",
      cancelLabel: "取消",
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
              `短剧「${series.name}」的分集已删除，但短剧分组清理失败，请刷新后重试。`,
              "warning",
              6500
            );
          } else {
            toast(`短剧「${series.name}」已删除。`, "success", 3600);
          }
        } catch (error) {
          toast(error.message, "error", 6500);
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
          title="新建短剧"
          eyebrow="DRAMA STUDIO"
          label="短剧名称"
          placeholder="例如：雨夜追凶"
          lead="新建后会进入分集页面，并自动生成第一集，可继续添加其他分集。"
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => (
            value && seriesList.some((item) => item.name === value) ? "已存在同名短剧，请换一个名称。" : ""
          )}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel="创建短剧"
          busy={newProjectBusy}
        />
        <AiDramaDraftDialog
          open={aiDraftOpen}
          onClose={() => setAiDraftOpen(false)}
          onGenerate={generateAiDramaDraft}
          onCreate={createAiDramaDraft}
          validateTitle={(value) => (
            seriesList.some((item) => item.name === value) ? "已存在同名短剧，请换一个名称。" : ""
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
          title={`新建分集 · ${activeSeries}`}
          eyebrow="EPISODES"
          label="分集名称"
          placeholder="例如：第二集"
          lead="新建后会直接进入这一集的创作详情，可继续添加角色、场景与分镜。"
          value={newProjectName}
          onChange={setNewProjectName}
          validate={(value) => {
            if (!value) return "";
            if (parseDramaTitle(`${activeSeries}·${value}`).series !== activeSeries) {
              return "分集名称请写成「第二集」这样的格式。";
            }
            const taken = episodes.some((item) => item.episodeLabel === value);
            return taken ? "已存在同名分集，请换一个名称。" : "";
          }}
          onConfirm={submitNewProject}
          onCancel={() => setNewProjectOpen(false)}
          confirmLabel="创建分集"
          busy={newProjectBusy}
          inherit={inheritAssets}
          onInheritChange={setInheritAssets}
          inheritLabel={newDialogMode === "episode" && inheritSource
            ? `将复制「${inheritSource.title}」的角色、场景、风格与模型配置，分镜从空开始。`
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
      toast("分镜任务正在生成，请等待当前任务结束后再添加镜头。", "warning", 4600);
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
        {...{ activeSeries, activeTab, addShot, aiEpisodeExpanding, aiEpisodePreview, aiExpandEpisode, aiSplitPreview, aiSplitScript, aiSplitting, applyAiEpisode, applyAiSplit, applyBatchShotCharacters, applyBatchShotKeyframeFirst, applyBatchShotChain, applyBatchShotReview, applyBatchShotScene, applyBatchShotSeconds, applyVideoPreset, assetProgress, backToEpisodes, batchShotCharacterIds, batchShotCharacterMode, batchShotChain, batchShotKeyframeFirst, batchShotSceneId, batchShotSeconds, busy, canExpandEpisode, cancelAiEpisode, cancelAiSplit, changePrecision, characterPager, clearRenderOutput, clearShotOutput, continueExtension, createMissingAiAssets, deleteAsset, deleteProject, deleteShot, dirty, extensionPager, generateAssetImage, jumpToShot, jumpToShotIndex, keyframing, modelLabel, models, moveShot, onOpenJob, onUpdateAiPreviewShot: updateAiPreviewShot, openNewEpisodeDialog, preflight, previewKeyframes, project, projectRef, projects, readiness, redrawAllShots, rerunNeedsFixShots, refmods, renderCheck, renderShot, replaceWithAiSplit, requestApplyAiEpisode, requestBatchDeleteShots, runBusy, runPreflight, saveError, saveProjectNow, saving, scenePager, selectedShotIds, seriesSyncError, setActiveTab: handleTabChange, setAssetLibraryTarget, setAssetPreview, setBatchShotCharacterIds, setBatchShotCharacterMode, setBatchShotChain, setBatchShotKeyframeFirst, setBatchShotSceneId, setBatchShotSeconds, setCurrentProject, setSelectedShotIds, setSettingsOpen, setShotFilter, setShotJumpValue, setShotSelectMode, settingsOpen, shotEntries, shotFilter, shotJumpValue, shotPager, shotSelectMode, shotFilterCounts, shotStats, splitCount, splitScript, submitExtension, submitStoryboard, switchProject, toggleSelectCurrentPage, toggleSelectShot, totalFrames, optimizeShotPrompt, updateAsset, updateExtension, updateScript, updateShot, updateSplitCount, updateStateCarry, uploadAssetImage, uploadExtensionSource }}
      />
      {assetPreview ? (
        <AssetPreviewModal preview={assetPreview} onClose={closeAssetPreview} />
      ) : null}
      <LibraryAssetPicker
        open={Boolean(assetLibraryTarget)}
        jobs={jobs}
        kinds={["image"]}
        multiple={false}
        title={`从作品库选择${assetLibraryTarget ? assetName(assetLibraryTarget.kind) : "角色"}参考图`}
        eyebrow="DRAMA ASSET LIBRARY"
        description="选择已完成的图片作品，采用后会保存为当前角色或场景的参考图。"
        emptyTitle="作品库里还没有可用图片"
        emptyHint="先完成一次图片生成，再回来选择。"
        footHint="选中的图片将用作当前参考图，不会从作品库移除。"
        confirmLabel="用作参考图"
        successMessage="作品图片已设置为参考图。"
        onClose={() => setAssetLibraryTarget(null)}
        onAdopted={adoptLibraryAsset}
      />
      <NamePromptDialog
        open={newProjectOpen}
        title={newDialogMode === "episode" ? `新建分集 · ${activeSeries}` : "新建短剧"}
        eyebrow={newDialogMode === "episode" ? "EPISODES" : "DRAMA STUDIO"}
        label={newDialogMode === "episode" ? "分集名称" : "短剧名称"}
        placeholder={newDialogMode === "episode" ? "例如：第二集" : "例如：雨夜追凶"}
        value={newProjectName}
        onChange={setNewProjectName}
        onConfirm={submitNewProject}
        onCancel={() => setNewProjectOpen(false)}
        confirmLabel={newDialogMode === "episode" ? "创建分集" : "创建短剧"}
        busy={newProjectBusy}
        inherit={inheritAssets}
        onInheritChange={setInheritAssets}
        inheritLabel={newDialogMode === "episode" && inheritSource
          ? `将复制「${inheritSource.title}」的角色、场景、风格与模型配置，分镜从空开始。`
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
