import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  api, postJson, toast, basename,
} from "../shared/api.js";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { requestPromptAssistant } from "../shared/promptAssistantClient.js";
import { DramaDetailPage } from "./DramaDetailPage.jsx";
import { usePagination } from "../ui/Pagination.jsx";
import { LibraryAssetPicker } from "../library/LibraryAssetPicker.jsx";
import {
  DRAMA_TABS,
  batchSetShotSeconds,
  dramaModelLabel,
  dramaTotalFrames,
  removeShotsById,
  buildAssetImagePayload,
  buildExtensionPayload,
  buildKeyframePayload,
  buildSingleShotPayload,
  createDramaProject,
  createEpisodeFromProject,
  createExtension,
  createShot,
  dramaAssetReadiness,
  dramaJobLabel,
  patchDramaProjectForJob,
  planDramaJobBatch,
  planDramaRender,
  projectFromExample,
  projectFromJob,
  quickVideoModel,
  recomputeShotChain,
  splitScriptToShots,
} from "./dramaHelpers.js";

import {
  AssetPreviewModal,
  DramaEpisodes,
  DramaSeriesHome,
  EMPTY_LIST,
  NamePromptDialog,
  assetName,
  assetProgressKey,
  episodeNumber,
  forgetDramaTabs,
  groupDramaSeries,
  hydrateProjectFromSeries,
  mergeWatchers,
  nextEpisodeLabel,
  parseDramaTitle,
  projectWatchers,
  readDramaTabMemory,
  readSettingsOpen,
  rememberDramaTab,
  shotStage,
  statusText,
} from "./dramaParts.jsx";

export function DramaStudio({
  refreshKey = 0,
  models = { checkpoints: [], loras: [], text_encoders: [] },
  refmods = EMPTY_LIST,
  jobs = EMPTY_LIST,
  settings = {},
  promptLanguage = "zh",
  initialImport = null,
  onImportHandled,
  onOpenJob,
}) {
  const [projects, setProjects] = useState([]);
  const [, setSeriesLibrary] = useState([]);
  const seriesLibraryRef = useRef([]);
  const [project, setProject] = useState(null);
  const [activeTab, setActiveTab] = useState("characters");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [seriesSyncError, setSeriesSyncError] = useState("");
  const seriesSyncErrorRef = useRef("");
  const lastSeriesSyncAlertRef = useRef("");
  const lastAutosaveAlertRef = useRef("");
  const [watchers, setWatchers] = useState([]);
  const [busy, setBusy] = useState({});
  const [preflight, setPreflight] = useState(null);
  const [renderCheck, setRenderCheck] = useState({ loading: false, issues: [] });
  const [splitCount, setSplitCount] = useState(4);
  const [aiSplitting, setAiSplitting] = useState(false);
  const [keyframing, setKeyframing] = useState(false);
  const [newProjectOpen, setNewProjectOpen] = useState(false);
  const [newProjectName, setNewProjectName] = useState("");
  const [newProjectBusy, setNewProjectBusy] = useState(false);
  const [inheritAssets, setInheritAssets] = useState(true);
  const [inheritSource, setInheritSource] = useState(null);
  const [assetPreview, setAssetPreview] = useState(null);
  const [assetProgress, setAssetProgress] = useState({});
  const [assetLibraryTarget, setAssetLibraryTarget] = useState(null);
  const [libraryJobs, setLibraryJobs] = useState(jobs);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [view, setView] = useState("list");
  const [activeSeries, setActiveSeries] = useState("");
  const [newDialogMode, setNewDialogMode] = useState("series");
  const [shotFilter, setShotFilter] = useState("all");
  const [shotSelectMode, setShotSelectMode] = useState(false);
  const [selectedShotIds, setSelectedShotIds] = useState([]);
  const [batchShotSeconds, setBatchShotSeconds] = useState(5);
  const [shotJumpValue, setShotJumpValue] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(readSettingsOpen);
  const projectRef = useRef(null);
  const tabMemoryRef = useRef(readDramaTabMemory());
  const watchersRef = useRef([]);
  const jobsSnapshotRef = useRef(jobs);
  const libraryJobsRef = useRef(libraryJobs);
  const busyRef = useRef({});
  const revisionRef = useRef(0);
  const saveCountRef = useRef(0);
  const checkProjectRef = useRef(null);
  const handlingRef = useRef(new Set());
  const continueQueueRef = useRef(null);
  const assembleResumeRef = useRef("");
  const queueResumeRef = useRef("");
  const processedImportRef = useRef("");
  const dirtyRef = useRef(false);
  const pageRef = useRef(null);
  const scrollMemoryRef = useRef({});
  const scrollKeyRef = useRef("");
  const pendingShotJumpRef = useRef(0);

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
  const shotList = project?.shots || EMPTY_LIST;
  const shotEntries = useMemo(() => {
    const entries = shotList.map((shot, index) => ({ shot, index }));
    if (shotFilter === "all") return entries;
    return entries.filter((entry) => shotStage(entry.shot) === shotFilter);
  }, [shotList, shotFilter]);
  const shotPager = usePagination(shotEntries, {
    resetKey: `${projectResetKey}|${shotFilter}`,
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

  // 分镜“跳到第 N 镜”：筛选切换后等列表刷新，再翻页并滚动定位。
  useEffect(() => {
    const target = pendingShotJumpRef.current;
    if (!target) return;
    const position = shotEntries.findIndex((entry) => entry.index === target - 1);
    if (position < 0) return;
    pendingShotJumpRef.current = 0;
    shotPager.setPage(Math.floor(position / shotPager.pageSize) + 1);
    window.requestAnimationFrame(() => {
      document.getElementById(`drama-shot-${shotEntries[position].shot.id}`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  }, [shotEntries, shotPager.pageSize]);

  // 切换项目时清空分镜多选与筛选。
  useEffect(() => {
    setSelectedShotIds([]);
    setShotSelectMode(false);
    setShotFilter("all");
    setShotJumpValue("");
  }, [projectResetKey]);

  // 镜头被删除后，把已选列表里不存在的 id 清理掉。
  useEffect(() => {
    setSelectedShotIds((previous) => {
      if (!previous.length) return previous;
      const ids = new Set(shotList.map((shot) => shot.id));
      const next = previous.filter((id) => ids.has(id));
      return next.length === previous.length ? previous : next;
    });
  }, [shotList]);

  const handlePageScroll = (event) => {
    scrollMemoryRef.current[scrollKeyRef.current] = event.currentTarget.scrollTop;
  };

  const closeAssetPreview = useCallback(() => {
    setAssetPreview(null);
  }, []);

  useEffect(() => {
    const currentId = projectRef.current?.id;
    if (!currentId || currentId !== project?.id || !activeTab) return;
    tabMemoryRef.current[currentId] = activeTab;
    rememberDramaTab(currentId, activeTab);
  }, [project?.id, activeTab]);

  useEffect(() => {
    watchersRef.current = watchers;
  }, [watchers]);

  useEffect(() => {
    setLibraryJobs(Array.isArray(jobs) ? jobs : []);
  }, [jobs]);

  useEffect(() => {
    if (!assetLibraryTarget) return undefined;
    let cancelled = false;
    api("/api/jobs")
      .then((payload) => {
        if (!cancelled) setLibraryJobs(Array.isArray(payload.jobs) ? payload.jobs : []);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [assetLibraryTarget]);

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
    projectRef.current = next;
    setProject(next);
    setProjects((previous) => {
      const found = previous.some((item) => item.id === next.id);
      if (!found) return [next, ...previous];
      return previous.map((item) => (item.id === next.id ? next : item));
    });
    if (markDirty) {
      revisionRef.current += 1;
      setDirty(true);
    }
  }, []);

  const persistNow = useCallback(async (snapshot = projectRef.current, { quiet = true } = {}) => {
    if (!snapshot?.id) return null;
    seriesSyncErrorRef.current = "";
    const revision = revisionRef.current;
    saveCountRef.current += 1;
    setSaving(true);
    try {
      const saved = await postJson(
        `/api/drama/projects/${encodeURIComponent(snapshot.id)}`,
        snapshot
      );
      if (saved.series_id) {
        try {
          const updatedSeries = await postJson(
            `/api/drama/series/${encodeURIComponent(saved.series_id)}`,
            {
              characters: saved.characters,
              scenes: saved.scenes,
              style: saved.style,
              aspect: saved.aspect,
              megapixels: saved.megapixels,
              precision: saved.precision,
              audio: saved.audio,
              state_carry: saved.state_carry,
              model: saved.model,
            }
          );
          const nextLibrary = seriesLibraryRef.current.map((item) => (
            item.id === updatedSeries.id ? updatedSeries : item
          ));
          seriesLibraryRef.current = nextLibrary;
          setSeriesLibrary(nextLibrary);
          setSeriesSyncError("");
          lastSeriesSyncAlertRef.current = "";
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
        }
      } else {
        setSeriesSyncError("");
        lastSeriesSyncAlertRef.current = "";
      }
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? saved : item
      )));
      if (projectRef.current?.id === saved.id && revisionRef.current === revision) {
        const merged = { ...projectRef.current, updated_at: saved.updated_at };
        projectRef.current = merged;
        setProject(merged);
        setDirty(false);
        setSaveError("");
        lastAutosaveAlertRef.current = "";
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
  }, []);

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
      setProjects(items);
    } catch (error) {
      toast(error.message, "error", 6500);
    } finally {
      setLoading(false);
    }
  }, []);

  // 每次进入短剧页都重新拉项目、系列与作品库任务，避免作品库删除后仍显示旧图片。
  useEffect(() => {
    let cancelled = false;
    loadProjects();
    api("/api/jobs")
      .then((payload) => {
        if (!cancelled && Array.isArray(payload.jobs)) setLibraryJobs(payload.jobs);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [loadProjects, refreshKey]);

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

  const updateScript = useCallback((script) => {
    setCurrentProject({ ...projectRef.current, script });
  }, [setCurrentProject]);

  const updateStateCarry = useCallback((state_carry) => {
    setCurrentProject({ ...projectRef.current, state_carry });
  }, [setCurrentProject]);

  const splitScript = useCallback((count) => {
    const current = projectRef.current;
    if (!current) return;
    const nextShots = splitScriptToShots(current.script, count);
    if (!nextShots.length) {
      toast("剧本还没有可拆分的内容。", "warning", 3600);
      return;
    }
    setCurrentProject({
      ...current,
      shots: recomputeShotChain([...current.shots, ...nextShots]),
    });
    setActiveTab("shots");
    toast(`已从剧本拆分 ${nextShots.length} 个镜头。`, "success", 4200);
  }, [setCurrentProject]);

  const aiSplitScript = useCallback(async () => {
    const current = projectRef.current;
    if (!current || !String(current.script || "").trim() || aiSplitting) return;
    setAiSplitting(true);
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
      const nextShots = rawShots.map((raw, index) => ({
        ...createShot(index > 0 ? { seconds: raw.seconds } : null),
        prompt: String(raw.prompt || "").slice(0, 4000),
        seconds: Math.max(0.2, Number(raw.seconds) || 5),
        character_ids: Array.isArray(raw.character_ids) ? raw.character_ids : [],
        scene_id: String(raw.scene_id || ""),
      }));
      setCurrentProject({
        ...current,
        shots: recomputeShotChain([...current.shots, ...nextShots]),
      });
      setActiveTab("shots");
      toast(`AI 已拆解 ${nextShots.length} 个镜头（模型 ${payload.model || ""}）。`, "success", 4600);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setAiSplitting(false);
    }
  }, [aiSplitting, setCurrentProject, splitCount]);

  const addWatchers = useCallback((items) => {
    setWatchers((previous) => {
      return mergeWatchers(previous, items.filter(Boolean));
    });
  }, []);

  const previewKeyframes = useCallback(async () => {
    const current = projectRef.current;
    if (!current || keyframing) return;
    const shots = (current.shots || []).filter((shot) => String(shot.prompt || "").trim());
    if (!shots.length) {
      toast("请先拆分或填写分镜提示词。", "warning", 4200);
      return;
    }
    setKeyframing(true);
    try {
      const watchItems = [];
      let updatedShots = [...current.shots];
      for (const shot of shots) {
        const payload = buildKeyframePayload(current, shot, models);
        const job = await postJson("/api/jobs", payload);
        updatedShots = updatedShots.map((item) => (
          item.id === shot.id ? { ...item, keyframe_status: "generating", keyframe_job_id: job.id } : item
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
      setCurrentProject(next);
      addWatchers(watchItems);
      await persistNow(next, { quiet: true });
      toast(`${watchItems.length} 个关键帧已加入生成队列，完成后会在分镜卡片显示。`, "success", 4600);
    } catch (error) {
      toast(error.message, "error", 7200);
    } finally {
      setKeyframing(false);
    }
  }, [addWatchers, keyframing, models, persistNow, setCurrentProject]);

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

  const finishWatcher = useCallback(async (watch, job) => {
    const finalStatus = ["completed", "failed", "canceled", "interrupted"].includes(job.status);
    if (!finalStatus || handlingRef.current.has(watch.key)) return;
    const progressKey = watch.type === "asset"
      ? assetProgressKey(watch.projectId, watch.targetId)
      : "";
    handlingRef.current.add(watch.key);
    try {
      const adopted = job.status === "completed"
        ? await postJson(`/api/jobs/${encodeURIComponent(job.id)}/adopt`, {})
        : null;
      const base = projectRef.current?.id === watch.projectId
        ? projectRef.current
        : await api(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`);
      if (watch.type === "asset") {
        const key = watch.assetKind === "scene" ? "scenes" : "characters";
        const trackedAsset = base[key].find((item) => item.id === watch.targetId);
        if (!trackedAsset || trackedAsset.generation_job_id !== job.id) {
          setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
          return;
        }
      }
      let next = patchDramaProjectForJob(base, watch, job, adopted);
      // 逐镜渲染队列：完成一个镜头就出队并推进下一个；失败/取消则终止队列，
      // 已完成的镜头片段与指纹都保留，下次点「生成短剧成片」会自动只补缺失镜头。
      const queue = Array.isArray(next.render_queue) ? next.render_queue : [];
      const inQueue = watch.type === "shot" && queue.includes(watch.targetId);
      const advance = inQueue && job.status === "completed";
      if (inQueue) {
        next = {
          ...next,
          render_queue: advance ? queue.filter((id) => id !== watch.targetId) : [],
          ...(advance ? {} : { render_status: job.status }),
        };
        if (!advance) {
          // 整集一次性入队后，某镜失败要把后面还在排队/运行的任务一并停掉，
          // 避免它们继续跑（chain 依赖已断）或白占显存。
          const jobMap = next.render_job_ids || {};
          const rest = queue.filter((id) => id !== watch.targetId && jobMap[id]);
          if (rest.length) {
            await Promise.all(rest.map((id) => postJson(
              `/api/jobs/${encodeURIComponent(jobMap[id])}/cancel`, {}
            ).catch(() => null)));
          }
        }
      }
      const revision = revisionRef.current;
      if (projectRef.current?.id === watch.projectId) {
        projectRef.current = next;
        setProject(next);
        setProjects((previous) => previous.map((item) => (
          item.id === next.id ? next : item
        )));
      }
      const saved = await postJson(
        `/api/drama/projects/${encodeURIComponent(watch.projectId)}`,
        next
      );
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? saved : item
      )));
      if (projectRef.current?.id === watch.projectId && revisionRef.current === revision) {
        setDirty(false);
      }
      if (progressKey) {
        setAssetProgress((previous) => ({
          ...previous,
          [progressKey]: {
            ...previous[progressKey],
            progress: job.status === "completed" ? 100 : Number(job.progress) || 0,
            status: job.status,
          },
        }));
      }
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      if (job.status === "completed") {
        const shotIndex = watch.type === "shot"
          ? projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1
          : 0;
        const label = watch.type === "asset"
          ? `${assetName(watch.assetKind)}参考图已生成。`
          : watch.type === "keyframe" ? `镜头 ${projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1} 关键帧已生成。`
          : watch.type === "extension" ? "续写片段已完成。"
          : watch.type === "shot" ? `镜头 ${shotIndex} 试拍片段已完成。`
          : "短剧成片已生成。";
        toast(label, "success", 5200);
      } else {
        const stage2Failed = job.status === "failed"
          && job.stage1_output_available
          && job.stage2_retry_available;
        if (stage2Failed) {
          toast(
            `第二阶段超分失败，第一阶段成片已保留；可在任务日志里点「只重跑阶段 2」。${job.error ? `（${job.error}）` : ""}`,
            "error",
            9000
          );
        } else {
          toast(`短剧任务${statusText(job.status)}：${job.error || job.id}`, "error", 7000);
        }
      }
      // 队列推进放在 watcher 收尾之后，避免旧 watcher 的移除影响新任务监听。
      if (advance) {
        await continueQueueRef.current?.(next);
      }
    } catch (error) {
      if (progressKey) {
        setAssetProgress((previous) => ({
          ...previous,
          [progressKey]: {
            ...previous[progressKey],
            progress: Number(job.progress) || 0,
            status: "failed",
          },
        }));
      }
      if (watch.type === "asset") {
        try {
          const base = projectRef.current?.id === watch.projectId
            ? projectRef.current
            : await api(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`);
          const key = watch.assetKind === "scene" ? "scenes" : "characters";
          const next = {
            ...base,
            [key]: base[key].map((item) => (
              item.id === watch.targetId
                ? {
                    ...item,
                    status: item.ref_path ? "ready" : "failed",
                    generation_job_id: "",
                  }
                : item
            )),
            updated_at: new Date().toISOString(),
          };
          if (projectRef.current?.id === watch.projectId) {
            projectRef.current = next;
            setProject(next);
            setProjects((previous) => previous.map((item) => (
              item.id === next.id ? next : item
            )));
          }
          await postJson(`/api/drama/projects/${encodeURIComponent(watch.projectId)}`, next);
        } catch {
          // The watcher still ends so the card cannot remain in a permanent loading state.
        }
      }
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      toast(error.message, "error", 6500);
    } finally {
      handlingRef.current.delete(watch.key);
    }
  }, []);

  useEffect(() => {
    jobsSnapshotRef.current = jobs;
  }, [jobs]);

  useEffect(() => {
    libraryJobsRef.current = libraryJobs;
  }, [libraryJobs]);

  useEffect(() => {
    if (!watchers.length) return undefined;
    let stopped = false;
    let ticking = false;
    const watchJobs = () => {
      const byId = new Map();
      for (const job of [...(jobsSnapshotRef.current || []), ...(libraryJobsRef.current || [])]) {
        if (job && job.id) byId.set(job.id, job);
      }
      return byId;
    };
    const tick = async () => {
      if (ticking || stopped) return;
      ticking = true;
      try {
        // 优先复用 App 通过 SSE 推送的任务快照，避免短剧工作区再单独轮询 /api/jobs。
        let known = watchJobs();
        if (!known.size || watchersRef.current.some((watch) => !known.has(watch.jobId))) {
          const payload = await api("/api/jobs");
          const fetched = Array.isArray(payload.jobs) ? payload.jobs : [];
          setLibraryJobs(fetched);
          known = watchJobs();
        }
        for (const watch of watchersRef.current) {
          let job = known.get(watch.jobId);
          if (!job) {
            try {
              job = await api(`/api/jobs/${encodeURIComponent(watch.jobId)}`);
            } catch (error) {
              if (error.message !== "任务不存在。") continue;
              job = {
                id: watch.jobId,
                status: "interrupted",
                progress: 0,
                error: "生成任务记录已不存在，请重新生成或从作品库选择图片。",
              };
            }
          }
          if (watch.type === "asset") {
            const key = assetProgressKey(watch.projectId, watch.targetId);
            setAssetProgress((previous) => {
              const finalStatuses = ["completed", "failed", "canceled", "interrupted"];
              if (
                finalStatuses.includes(previous[key]?.status)
                && !finalStatuses.includes(job.status)
              ) {
                return previous;
              }
              return {
                ...previous,
                [key]: {
                  ...previous[key],
                  progress: Math.max(0, Math.min(100, Number(job.progress) || 0)),
                  status: job.status || "running",
                },
              };
            });
          }
          await finishWatcher(watch, job);
        }
      } catch {
        // 网络短暂不可用时下一轮继续轮询
      } finally {
        ticking = false;
      }
    };
    tick();
    const timer = window.setInterval(tick, 4000);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [watchers.length, finishWatcher]);

  useEffect(() => {
    const finishedStatuses = ["completed", "failed", "canceled", "interrupted"];
    const finishedKeys = Object.entries(assetProgress)
      .filter(([, item]) => finishedStatuses.includes(item?.status))
      .map(([key]) => key);
    if (!finishedKeys.length) return undefined;
    const timer = window.setTimeout(() => {
      setAssetProgress((previous) => {
        const next = { ...previous };
        let changed = false;
        for (const key of finishedKeys) {
          if (finishedStatuses.includes(next[key]?.status)) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [assetProgress]);

  const openNewSeriesDialog = useCallback(() => {
    setNewDialogMode("series");
    setNewProjectName(`未命名短剧 ${groupDramaSeries(projects).length + 1}`);
    setInheritSource(null);
    setNewProjectOpen(true);
  }, [projects]);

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
  }, [activeSeries, projects]);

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
            precision: projectRef.current?.precision || "int4",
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
      setProjects((previous) => [saved, ...previous]);
      setNewProjectOpen(false);
      setActiveSeries(series);
      if (episodeMode) {
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab("characters");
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
  }, [activeSeries, dirty, inheritAssets, inheritSource, models, newDialogMode, newProjectBusy, newProjectName, persistNow, projects]);

  useEffect(() => {
    if (!initialImport || loading) return;
    const token = String(initialImport.token || initialImport.kind || "");
    if (!token || processedImportRef.current === token) return;
    processedImportRef.current = token;
    const importProject = async () => {
      try {
        const imported = initialImport.kind === "job"
          ? projectFromJob(initialImport.job, models, projectRef.current?.precision || "int4")
          : projectFromExample(initialImport.example, models, projectRef.current?.precision || "int4", promptLanguage);
        const saved = await postJson("/api/drama/projects", imported.project);
        setProjects((previous) => [saved, ...previous]);
        projectRef.current = saved;
        setProject(saved);
        setDirty(false);
        setActiveTab(imported.tab);
        setView("detail");
        setWatchers((previous) => mergeWatchers(previous, projectWatchers(saved)));
        toast("已导入短剧项目，可继续补充角色、场景与分镜。", "success", 5600);
        onImportHandled?.();
      } catch (error) {
        toast(error.message, "error", 6500);
      }
    };
    importProject();
  }, [initialImport, loading, models, onImportHandled, promptLanguage]);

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
      const next = hydrateProjectFromSeries(
        await api(`/api/drama/projects/${encodeURIComponent(projectId)}`),
        seriesLibraryRef.current
      );
      projectRef.current = next;
      setProject(next);
      setProjects((previous) => previous.map((item) => (
        item.id === next.id ? next : item
      )));
      setActiveSeries(parseDramaTitle(next.title).series);
      setDirty(false);
      const rememberedTab = tabMemoryRef.current[next.id];
      const nextTab = DRAMA_TABS.some(([id]) => id === rememberedTab)
        ? rememberedTab
        : ((next.shots || []).length ? "shots" : "characters");
      setActiveTab(nextTab);
      setWatchers((previous) => mergeWatchers(previous, projectWatchers(next)));
      setView("detail");
    } catch (error) {
      toast(error.message, "error", 6500);
    }
  }, [dirty, persistNow, view]);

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
      detail: "这一集的角色、场景、分镜和续写记录会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          const remaining = projects.filter((item) => item.id !== target.id);
          setProjects(remaining);
          setDirty(false);
          forgetDramaTabs([target.id]);
          delete tabMemoryRef.current[target.id];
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
  }, [projects]);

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
      [key]: current[key].map((item) => (item.id === id ? { ...item, ...patch } : item)),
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
      const payload = buildAssetImagePayload(current, asset, kind, models);
      const progressKey = assetProgressKey(current.id, id);
      setAssetProgress((previous) => ({
        ...previous,
        [progressKey]: { progress: 0, status: "submitting" },
      }));
      let job;
      try {
        job = await postJson("/api/jobs", payload);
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
        [progressKey]: {
          progress: 0,
          status: job.status || "queued",
        },
      }));
      const next = {
        ...latest,
        [key]: latest[key].map((item) => (
          item.id === id
            ? { ...item, status: "generating", generation_job_id: job.id }
            : item
        )),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:asset:${id}`,
        jobId: job.id,
        projectId: latest.id,
        type: "asset",
        assetKind: kind,
        targetId: id,
      }]);
      await persistNow(next, { quiet: true });
      toast(`${assetName(kind)}图已加入生成队列。`, "success", 4200);
    });
  }, [addWatchers, models, persistNow, runBusy, setCurrentProject]);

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
  }, [assetLibraryTarget, persistNow, updateAsset]);

  const updateShot = useCallback((id, patch) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      shots: current.shots.map((shot) => (
        shot.id === id ? { ...shot, ...patch, status: "draft" } : shot
      )),
    });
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
    if (!current) return;
    const index = current.shots.findIndex((shot) => shot.id === id);
    const destination = index + direction;
    if (index < 0 || destination < 0 || destination >= current.shots.length) return;
    const shots = [...current.shots];
    [shots[index], shots[destination]] = [shots[destination], shots[index]];
    setCurrentProject({ ...current, shots });
  }, [setCurrentProject]);

  const deleteShot = useCallback((id) => {
    const current = projectRef.current;
    if (!current) return;
    setCurrentProject({
      ...current,
      shots: current.shots.filter((shot) => shot.id !== id),
    });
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
      assembleResumeRef.current = `${current.id}:assembling`;
      let finished = { ...current, render_status: "assembling", render_queue: [] };
      setCurrentProject(finished, { markDirty: false });
      await persistNow(finished, { quiet: true });
      try {
        const result = await postJson(
          `/api/drama/projects/${encodeURIComponent(current.id)}/assemble`,
          {}
        );
        if (result.status === "missing" && Array.isArray(result.missing) && result.missing.length) {
          // 成片文件被清理或 adopt 产物丢失：只把缺失镜头重新入队，不重跑已存在的片段。
          const retry = {
            ...finished,
            render_output_url: "",
            render_status: "queued",
            render_queue: result.missing,
          };
          setCurrentProject(retry, { markDirty: false });
          await persistNow(retry, { quiet: true });
          toast(result.detail || "部分镜头成片缺失，正在自动补齐。", "warning", 6200);
          await continueDramaQueue(retry);
          return;
        }
        finished = {
          ...finished,
          render_output_url: result.url || "",
          render_status: "completed",
          render_queue: [],
        };
        toast("短剧成片已生成，可在项目成片处预览和下载。", "success", 5200);
      } catch (error) {
        finished = { ...finished, render_status: "failed", render_queue: [] };
        toast(`成片拼接失败：${error.message}`, "error", 7200);
      }
      setCurrentProject(finished, { markDirty: false });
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
      setCurrentProject(skipped, { markDirty: false });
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
    const job = await postJson("/api/jobs", payload);
    const next = {
      ...current,
      render_job_id: job.id,
      render_job_ids: { ...jobMap, [shotId]: job.id },
      render_status: "running",
      shots: current.shots.map((item) => (
        item.id === shotId ? { ...item, status: "queued", job_id: job.id } : item
      )),
    };
    setCurrentProject(next, { markDirty: false });
    addWatchers([{
      key: `${job.id}:shot:${shotId}`,
      jobId: job.id,
      projectId: current.id,
      type: "shot",
      targetId: shotId,
    }]);
    await persistNow(next, { quiet: true });
    toast(`镜头 ${index + 1} 已补入生成队列（${queue.length} 镜待生成）。`, "success", 4200);
  }, [addWatchers, persistNow, setCurrentProject]);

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
  }, [addWatchers, project?.id, project?.render_status, project?.render_queue, project?.render_output_url]);

  const submitStoryboard = useCallback(() => {
    runBusy("storyboard-render", async () => {
      const current = projectRef.current;
      if (!settings?.tela_exists) throw new Error("找不到 Tela 可执行文件，请先检查模型路径设置。");
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(`提交前检查未通过：${(finalCheck.errors || []).slice(0, 3).join(" ")}`);
      }
      const plan = planDramaRender(current);
      if (!plan.total) throw new Error("至少添加一个分镜后才能生成。");
      const batch = planDramaJobBatch(current, plan);
      // 先校验一次单镜载荷，参数问题在入队前就暴露，而不是排队到该镜才失败。
      if (batch.length) {
        buildSingleShotPayload(current, batch[0].shot, {
          dramaLabel: batch[0].label,
          shotIndex: batch[0].shotIndex,
          shotTotal: batch[0].shotTotal,
        });
      }
      // 按分镜顺序一次性全部提交：服务端是单 worker FIFO 队列，提交顺序即执行顺序。
      const jobIds = {};
      const watches = [];
      for (const entry of batch) {
        const upstream = entry.chainFrom
          ? (entry.chainFrom.pendingShotId
            ? jobIds[entry.chainFrom.pendingShotId] || ""
            : entry.chainFrom.jobId)
          : "";
        const payload = buildSingleShotPayload(current, entry.shot, {
          dramaLabel: entry.label,
          shotIndex: entry.shotIndex,
          shotTotal: entry.shotTotal,
          firstFrameFromJob: upstream,
        });
        const job = await postJson("/api/jobs", payload);
        jobIds[entry.shotId] = job.id;
        watches.push({
          key: `${job.id}:shot:${entry.shotId}`,
          jobId: job.id,
          projectId: current.id,
          type: "shot",
          targetId: entry.shotId,
        });
      }
      const pendingSet = new Set(plan.pending);
      const next = {
        ...current,
        render_queue: plan.pending,
        render_job_ids: jobIds,
        render_job_id: batch.length ? jobIds[batch[0].shotId] : current.render_job_id,
        render_status: "running",
        render_output_url: "",
        shots: current.shots.map((shot) => (
          pendingSet.has(shot.id) ? { ...shot, status: "queued", job_id: jobIds[shot.id] || "" } : shot
        )),
      };
      queueResumeRef.current = "";
      setCurrentProject(next, { markDirty: false });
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
        + "服务端严格逐个执行，衔接镜头自动取上一镜尾帧。",
        "success", 7200
      );
    });
  }, [addWatchers, checkProject, continueDramaQueue, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

  const redrawAllShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error("没有可重绘的镜头。");
      const next = {
        ...current,
        render_output_url: "",
        render_status: "",
        render_queue: [],
        render_job_ids: {},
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
      setCurrentProject(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast("已清空全部镜头成片，将全部重新生成。", "success", 4200);
      await submitStoryboard();
    });
  }, [persistNow, runBusy, setCurrentProject, submitStoryboard]);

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
          const next = {
            ...current,
            render_output_url: "",
            render_job_id: "",
            render_status: "",
            render_queue: [],
          };
          setCurrentProject(next, { markDirty: false });
          await persistNow(next, { quiet: true });
          toast("已移除项目成片引用，镜头片段保持不变。", "success", 4200);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [persistNow, setCurrentProject]);

  /** 清掉单镜引用；后续 chain 镜头上游已变，指纹一并失效以便规划自动补跑。 */
  const clearShotOutput = useCallback((shotId) => {
    const current = projectRef.current;
    const index = current?.shots.findIndex((item) => item.id === shotId) ?? -1;
    if (!current || index < 0 || !current.shots[index].output_url) return;
    if (current.render_queue?.includes(shotId)) {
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
            ...current,
            render_output_url: "",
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
              if (itemIndex > index && item.chain !== false && item.output_fingerprint) {
                return { ...item, output_fingerprint: "" };
              }
              return item;
            }),
          };
          setCurrentProject(next, { markDirty: false });
          await persistNow(next, { quiet: true });
          toast("已移除本镜成片，下次生成短剧成片会补跑这一镜。", "success", 4800);
        } catch (error) {
          toast(error.message, "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [persistNow, setCurrentProject]);

  const renderShot = useCallback((shotId) => {
    runBusy(`shot-render-${shotId}`, async () => {
      const current = projectRef.current;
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
      if (shot.chain !== false && previous?.source_job_id) {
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
      const payload = buildSingleShotPayload(current, shot, { firstFramePath });
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      // 本镜重画后，后续 chain 镜头的上游指纹已变，清掉指纹让规划自动把它们排队补跑。
      let downstream = 0;
      const next = {
        ...latest,
        render_output_url: "",
        shots: latest.shots.map((item, itemIndex) => {
          if (item.id === shotId) return { ...item, status: "queued", job_id: job.id };
          if (itemIndex > index && item.chain !== false && item.output_fingerprint) {
            downstream += 1;
            return { ...item, output_fingerprint: "" };
          }
          return item;
        }),
      };
      setCurrentProject(next);
      addWatchers([{
        key: `${job.id}:shot:${shotId}`,
        jobId: job.id,
        projectId: latest.id,
        type: "shot",
        targetId: shotId,
      }]);
      await persistNow(next, { quiet: true });
      toast(
        `镜头 ${index + 1} 试拍任务 ${job.id} 已加入队列。${downstream ? `另有 ${downstream} 个后续镜头需要重新生成，点「生成短剧成片」会自动补齐。` : ""}`,
        "success", 6200
      );
    });
  }, [addWatchers, checkProject, persistNow, runBusy, settings?.tela_exists, setCurrentProject]);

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
      <div className="drama-page drama-loading-page" aria-busy="true" aria-label="正在加载短剧项目">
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
        ? "这一集的角色、场景、分镜和续写记录会一并删除；它是这部短剧的最后一集，删除后整部短剧会从「我的短剧」里移除。此操作不可恢复。"
        : "这一集的角色、场景、分镜和续写记录会一并删除，此操作不可恢复。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: async () => {
        try {
          await api(`/api/drama/projects/${encodeURIComponent(target.id)}`, { method: "DELETE" });
          setProjects((previous) => previous.filter((item) => item.id !== target.id));
          forgetDramaTabs([target.id]);
          delete tabMemoryRef.current[target.id];
          if (projectRef.current?.id === target.id) {
            projectRef.current = null;
            setProject(null);
          }
          toast("分集已删除。", "success", 3600);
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
    const names = episodes.map((item) => item.episodeLabel).join("、");
    setConfirmDialog({
      title: "删除短剧",
      message: `确定要删除短剧「${series.name}」吗？`,
      detail: `会一并删除这部短剧的全部 ${episodes.length} 集（${names}），包含各集的角色、场景、分镜和续写记录，此操作不可恢复。`,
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
          forgetDramaTabs(ids);
          ids.forEach((id) => { delete tabMemoryRef.current[id]; });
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
  const shotStats = (project.shots || []).reduce((acc, shot) => {
    acc.total += 1;
    acc[shotStage(shot)] += 1;
    return acc;
  }, { total: 0, done: 0, busy: 0, failed: 0, draft: 0 });

  const toggleSelectShot = (shotId) => {
    setSelectedShotIds((previous) => (
      previous.includes(shotId)
        ? previous.filter((id) => id !== shotId)
        : [...previous, shotId]
    ));
  };

  const toggleSelectCurrentPage = () => {
    const pageIds = shotPager.pageItems.map((entry) => entry.shot.id);
    if (!pageIds.length) return;
    const allSelected = pageIds.every((id) => selectedShotIds.includes(id));
    setSelectedShotIds((previous) => (
      allSelected
        ? previous.filter((id) => !pageIds.includes(id))
        : [...new Set([...previous, ...pageIds])]
    ));
  };

  const addShot = () => {
    const last = project.shots[project.shots.length - 1];
    setCurrentProject({ ...project, shots: [...project.shots, createShot(last)] });
    setShotFilter("all");
    pendingShotJumpRef.current = project.shots.length + 1;
  };

  const jumpToShot = () => {
    const total = project.shots.length;
    const target = Math.round(Number(shotJumpValue));
    if (!total || !Number.isFinite(target)) return;
    const clamped = Math.max(1, Math.min(total, target));
    setShotJumpValue("");
    const position = shotEntries.findIndex((entry) => entry.index === clamped - 1);
    if (position < 0) {
      pendingShotJumpRef.current = clamped;
      setShotFilter("all");
      return;
    }
    shotPager.setPage(Math.floor(position / shotPager.pageSize) + 1);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.getElementById(`drama-shot-${shotEntries[position].shot.id}`)?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
      });
    });
  };

  const applyBatchShotSeconds = () => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    const seconds = Math.max(0.2, Math.min(120, Number(batchShotSeconds) || 5));
    const selectedSet = new Set(selectedShotIds);
    setCurrentProject({
      ...current,
      shots: batchSetShotSeconds(current.shots, selectedShotIds, seconds),
    });
    toast(`已把选中的 ${selectedSet.size} 个镜头时长设为 ${seconds} 秒。`, "success", 3600);
  };

  const requestBatchDeleteShots = () => {
    if (!selectedShotIds.length) return;
    const selectedSet = new Set(selectedShotIds);
    setConfirmDialog({
      title: "批量删除镜头",
      message: `确定要删除选中的 ${selectedSet.size} 个镜头吗？`,
      detail: "删除后无法恢复，剩余镜头会重新排列并刷新承接关系。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: () => {
        const current = projectRef.current;
        if (current) {
          setCurrentProject({
            ...current,
            shots: removeShotsById(current.shots, selectedShotIds),
          });
        }
        setSelectedShotIds([]);
        setConfirmDialog(null);
      },
    });
  };

  return (
    <div className="drama-page" ref={pageRef} onScroll={handlePageScroll}>
      <DramaDetailPage
        {...{ activeSeries, activeTab, addShot, aiSplitScript, aiSplitting, applyBatchShotSeconds, applyVideoPreset, assetProgress, backToEpisodes, batchShotSeconds, busy, changePrecision, characterPager, clearRenderOutput, clearShotOutput, continueExtension, deleteAsset, deleteProject, deleteShot, dirty, extensionPager, generateAssetImage, jumpToShot, keyframing, modelLabel, models, moveShot, onOpenJob, openNewEpisodeDialog, preflight, previewKeyframes, project, projectRef, projects, readiness, redrawAllShots, refmods, renderCheck, renderShot, requestBatchDeleteShots, runBusy, runPreflight, saveError, saveProjectNow, saving, scenePager, selectedShotIds, seriesSyncError, setActiveTab, setAssetLibraryTarget, setAssetPreview, setBatchShotSeconds, setCurrentProject, setSelectedShotIds, setSettingsOpen, setShotFilter, setShotJumpValue, setShotSelectMode, settingsOpen, shotEntries, shotFilter, shotJumpValue, shotPager, shotSelectMode, shotStats, splitCount, splitScript, submitExtension, submitStoryboard, switchProject, toggleSelectCurrentPage, toggleSelectShot, totalFrames, optimizeShotPrompt, updateAsset, updateExtension, updateScript, updateShot, updateSplitCount, updateStateCarry, uploadAssetImage, uploadExtensionSource }}
      />
      {assetPreview ? (
        <AssetPreviewModal preview={assetPreview} onClose={closeAssetPreview} />
      ) : null}
      <LibraryAssetPicker
        open={Boolean(assetLibraryTarget)}
        jobs={libraryJobs}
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
