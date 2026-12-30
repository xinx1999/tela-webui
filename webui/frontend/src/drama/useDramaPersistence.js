import { useCallback, useEffect } from "react";
import { api, basename, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import {
  buildExtensionPayload,
  buildSingleShotPayload,
  dramaStoryboardBusy,
  dramaStoryboardInputChanged,
  invalidateDramaFilm,
  isDramaVideoModel,
  markStaleDramaShots,
  quickVideoModel,
} from "./dramaHelpers.js";
import { hydrateProjectFromSeries } from "./dramaParts.jsx";

/**
 * 短剧项目持久化：项目/系列数据加载、合并保存、自动保存、预检与模型纠正。
 *
 * 从 DramaStudio 抽出的逻辑与副作用；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useDramaPersistence({
  refreshKey = 0,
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
}) {
  const { t } = useI18n();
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
          t("系列资产也已被其他窗口修改，已合并 {n} 处同字段冲突。", { n: seriesResult.conflicts.length }),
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
      const message = error?.message || t("未知错误");
      seriesSyncErrorRef.current = message;
      setSeriesSyncError(message);
      if (!quiet || lastSeriesSyncAlertRef.current !== message) {
        lastSeriesSyncAlertRef.current = message;
        toast(
          t("本集已保存，但系列资产同步失败：{message}。其他分集暂时看不到本次修改，请再次保存重试。", { message }),
          "error",
          8000
        );
      }
      return null;
    }
  }, [lastSeriesSyncAlertRef, seriesLibraryRef, seriesSyncErrorRef, setSeriesLibrary, setSeriesSyncError, t]);

  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty, dirtyRef]);

  useEffect(() => () => {
    const snapshot = projectRef.current;
    if (!dirtyRef.current || !snapshot?.id) return;
    fetch(`/api/drama/projects/${encodeURIComponent(snapshot.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(snapshot),
      keepalive: true,
    }).catch(() => {});
  }, [dirtyRef, projectRef]);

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
  }, [projectRef, revisionRef, setDirty, setProject, setProjects]);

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
  }, [models, project?.id, projectRef, setCurrentProject]);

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
  }, [projectRef, setCurrentProject, setProjects]);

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
          t("检测到另一窗口也修改了这个项目，已合并 {n} 处同字段冲突并保存当前修改。", { n: projectResult.conflicts.length }),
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
      setSaveError(error?.message || t("保存失败，请重试。"));
      if (!quiet) toast(t(error.message), "error", 6500);
      throw error;
    } finally {
      saveCountRef.current = Math.max(0, saveCountRef.current - 1);
      if (saveCountRef.current === 0) setSaving(false);
    }
  }, [checkProjectRef, lastAutosaveAlertRef, projectRef, revisionRef, saveCountRef, savedProjectSnapshotsRef, seriesLibraryRef, seriesSyncErrorRef, setDirty, setProject, setProjects, setSaveError, setSaving, syncSeriesFromProject, t]);

  useEffect(() => {
    if (!dirty || !project) return undefined;
    const timer = window.setTimeout(() => {
      persistNow(projectRef.current, { quiet: true }).catch((error) => {
        const message = error?.message || t("未知错误");
        // 相同错误连续出现时只提示一次，避免持续故障下每 900ms 刷屏；chip 失败态始终可见。
        if (lastAutosaveAlertRef.current === message) return;
        lastAutosaveAlertRef.current = message;
        toast(
          t("自动保存失败，修改尚未落盘：{message}。请点击「保存」重试，勿直接关闭页面。", { message }),
          "error",
          8000
        );
      });
    }, 900);
    return () => window.clearTimeout(timer);
  }, [dirty, lastAutosaveAlertRef, persistNow, project, projectRef, t]);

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
      toast(t(error.message), "error", 6500);
    } finally {
      setLoading(false);
    }
  }, [savedProjectSnapshotsRef, seriesLibraryRef, setLoading, setProjects, setSeriesLibrary, t]);

  // 每次进入短剧页重新拉项目与系列数据；作品库任务由 SSE jobs 直接提供。
  useEffect(() => {
    loadProjects();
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
            const name = shot.title || shot.name || t("分镜 {n}", { n: shot.number || snapshot.shots.indexOf(shot) + 1 });
            try {
              checks.push({ label: name, payload: buildSingleShotPayload(snapshot, shot) });
            } catch (error) {
              checks.push({ label: name, error: error.message });
            }
          }
        }
      }
      for (const extension of snapshot.extensions || []) {
        const name = extension.title || extension.name || t("视频续写");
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
            issues.push({ label: item.label, severity: "warning", message: t("提交前检查失败：{error}", { error: item.error }) });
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
  }, [projectRef, setPreflight, setRenderCheck, t]);

  // 完整检查（含渲染 payload 预检）：手动"重新检查"和切换项目时用。
  const runPreflight = useCallback(
    (snapshot = projectRef.current) => checkProject(snapshot, { full: true }),
    [checkProject, projectRef]
  );

  // 保存后的轻量重检：只查项目本身，避免每次自动保存都跑一遍渲染预检。
  checkProjectRef.current = (snapshot) => checkProject(snapshot);

  useEffect(() => {
    if (project?.id) runPreflight(projectRef.current);
  }, [project?.id, projectRef, runPreflight]);

  return {
    syncSeriesFromProject,
    setCurrentProject,
    commitDramaSnapshot,
    persistNow,
    loadProjects,
    checkProject,
    runPreflight,
  };
}
