import { useCallback, useState } from "react";
import { api, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  createCharacter,
  createDramaProject,
  createScene,
  createShot,
  dramaEpisodePlanScript,
  dramaShotSeconds,
  dramaStoryboardBusy,
  invalidateDramaFilm,
  normalizeDramaDraftEpisodes,
  recomputeShotChain,
  stripAiPreviewShotFields,
} from "./dramaHelpers.js";
import { episodeNumber, formatEpisodeNumber, parseDramaTitle } from "./dramaParts.jsx";

/**
 * 短剧 AI 拆分 / 扩写流程：发起请求、维护预览态、应用到项目。
 *
 * 从 ``DramaStudio`` 抽出的自包含逻辑块，只通过参数接收宿主状态，
 * 不直接读写宿主的其它 state。
 */
export function useDramaAiAssist({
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
}) {
  const { t } = useI18n();
  const [aiSplitting, setAiSplitting] = useState(false);
  const [aiSplitPreview, setAiSplitPreview] = useState(null);
  const [aiEpisodeExpanding, setAiEpisodeExpanding] = useState(false);
  const [aiEpisodePreview, setAiEpisodePreview] = useState(null);
  const [aiDraftOpen, setAiDraftOpen] = useState(false);

  const aiSplitScript = useCallback(async () => {
    const current = projectRef.current;
    if (!current || !String(current.script || "").trim() || aiSplitting) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再拆解剧本。"), "warning", 4600);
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
        toast(t("AI 没有返回可用分镜，请重试。"), "warning", 4200);
        return;
      }
      const nextShots = rawShots.map((raw, index) => ({
        ...createShot(index > 0 ? { seconds: raw.seconds } : null),
        prompt: String(raw.prompt || "").slice(0, 4000),
        seconds: dramaShotSeconds({ seconds: raw.seconds }),
        character_ids: Array.isArray(raw.character_ids) ? raw.character_ids : [],
        scene_id: String(raw.scene_id || ""),
        character_names: Array.isArray(raw.character_names) ? raw.character_names : [],
        scene_name: String(raw.scene_name || ""),
      }));
      const latest = projectRef.current;
      if (!latest || latest.id !== current.id) return;
      if (dramaStoryboardBusy(latest)) {
        toast(t("AI 拆解完成时项目已有新任务在生成，结果未写入，请稍后重试。"), "warning", 5600);
        return;
      }
      setAiSplitPreview({
        projectId: current.id,
        shots: nextShots,
        originalShots: nextShots.map((shot) => ({ ...shot })),
        missingAssets: payload.missing_assets || { characters: [], scenes: [] },
        model: String(payload.model || ""),
      });
      toast(t("AI 已生成 {n} 个镜头预览，请确认后再写入分镜。", { n: nextShots.length }), "success", 4600);
    } catch (error) {
      toast(t(error.message), "error", 7200);
    } finally {
      setAiSplitting(false);
    }
  }, [aiSplitting, projectRef, splitCount, t]);

  const applyAiSplit = useCallback((mode = "append") => {
    const preview = aiSplitPreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再写入 AI 拆解结果。"), "warning", 4600);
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
        ? t("已用 AI 结果替换为 {n} 个镜头。", { n: incoming.length })
        : t("已追加 {n} 个 AI 镜头。", { n: incoming.length }),
      "success",
      4200,
    );
  }, [aiSplitPreview, pendingShotJumpRef, projectRef, setActiveTab, setCurrentProject, setShotFilter, t]);

  const createMissingAiAssets = useCallback(async (mode = "split") => {
    const preview = mode === "split" ? aiSplitPreview : aiEpisodePreview;
    const setter = mode === "split" ? setAiSplitPreview : setAiEpisodePreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再创建缺失资产。"), "warning", 4600);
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
    toast(t("已创建并绑定 AI 拆解中缺失的角色和场景，可继续调整。"), "success", 5200);
  }, [aiEpisodePreview, aiSplitPreview, persistNow, projectRef, setCurrentProject, t]);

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
      title: t("替换现有分镜"),
      message: t("要用 AI 结果替换现有的 {n} 个镜头吗？", { n: current.shots.length }),
      detail: t("现有分镜及其已生成片段引用会被移除，磁盘文件保留。此操作可以在保存前继续编辑，但不会自动恢复旧分镜。"),
      confirmLabel: t("确认替换"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: () => applyAiSplit("replace"),
    });
  }, [aiSplitPreview, applyAiSplit, projectRef, setConfirmDialog, t]);

  const cancelAiSplit = useCallback(() => {
    setAiSplitPreview(null);
  }, []);

  const aiExpandEpisode = useCallback(async () => {
    const current = projectRef.current;
    if (!current || aiEpisodeExpanding) return;
    const seriesPlan = seriesLibraryRef.current.find((item) => item.id === current.series_id);
    if (!seriesPlan || !Array.isArray(seriesPlan.episodes) || !seriesPlan.episodes.length) {
      toast(t("当前短剧缺少分集规划，请先使用「AI 帮我起稿」。"), "warning", 4600);
      return;
    }
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再扩写本集。"), "warning", 4600);
      return;
    }
    const currentEpisode = episodeNumber(parseDramaTitle(current.title).episode);
    if (currentEpisode < 1 || currentEpisode > seriesPlan.episodes.length) {
      toast(t("当前集数不在短剧规划范围内。"), "warning", 4600);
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
        toast(t("AI 没有返回可用的本集剧本或分镜，请重试。"), "warning", 4200);
        return;
      }
      const nextShots = rawShots.map((raw, index) => ({
        ...createShot(index > 0 ? { seconds: raw.seconds } : null),
        prompt: String(raw.prompt || "").slice(0, 4000),
        seconds: dramaShotSeconds({ seconds: raw.seconds }),
        character_ids: Array.isArray(raw.character_ids) ? raw.character_ids : [],
        scene_id: String(raw.scene_id || ""),
        character_names: Array.isArray(raw.character_names) ? raw.character_names : [],
        scene_name: String(raw.scene_name || ""),
      }));
      const latest = projectRef.current;
      if (!latest || latest.id !== current.id) return;
      if (dramaStoryboardBusy(latest)) {
        toast(t("AI 扩写完成时项目已有新任务在生成，结果未写入，请稍后重试。"), "warning", 5600);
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
      toast(t("AI 已生成第 {episode} 集剧本与 {n} 个镜头预览，请确认后再写入。", {
        episode: currentEpisode,
        n: nextShots.length,
      }), "success", 5000);
    } catch (error) {
      toast(t(error.message), "error", 7200);
    } finally {
      setAiEpisodeExpanding(false);
    }
  }, [aiEpisodeExpanding, projectRef, seriesLibraryRef, splitCount, t]);

  const applyAiEpisode = useCallback(() => {
    const preview = aiEpisodePreview;
    const current = projectRef.current;
    if (!preview || !current || preview.projectId !== current.id) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜正在生成，请等待当前任务结束后再写入 AI 扩写结果。"), "warning", 4600);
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
      t("已用 AI 扩写结果更新第 {episode} 集剧本和 {n} 个分镜。", {
        episode: preview.episodeNumber,
        n: shots.length,
      }),
      "success",
      4800,
    );
  }, [aiEpisodePreview, pendingShotJumpRef, projectRef, setActiveTab, setCurrentProject, setShotFilter, t]);

  const requestApplyAiEpisode = useCallback(() => {
    const current = projectRef.current;
    if (!aiEpisodePreview || !current) return;
    if (!current.shots.length) {
      applyAiEpisode();
      return;
    }
    setConfirmDialog({
      title: t("替换本集剧本与分镜"),
      message: t("要用 AI 扩写结果替换本集现有剧本和 {n} 个分镜吗？", { n: current.shots.length }),
      detail: t("现有分镜及其已生成片段引用会被移除，磁盘文件保留。此操作可以在保存前继续编辑，但不会自动恢复旧内容。"),
      confirmLabel: t("确认替换"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: applyAiEpisode,
    });
  }, [aiEpisodePreview, applyAiEpisode, projectRef, setConfirmDialog, t]);

  const cancelAiEpisode = useCallback(() => {
    setAiEpisodePreview(null);
  }, []);

  const createAiDramaDraft = useCallback(async ({ title, draft }) => {
    const seriesTitle = String(title || "").trim();
    if (!seriesTitle) throw new Error(t("请输入短剧名称。"));
    if (projects.some((item) => parseDramaTitle(item.title).series === seriesTitle)) {
      throw new Error(t("已存在同名短剧，请换一个名称。"));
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
    if (!shots.length) throw new Error(t("AI 草稿里没有可用分镜，请重新生成。"));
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
      setActiveTab("shots");
      setView("detail");
      setAiDraftOpen(false);
      toast(
        t("已创建「{series}」共 {n} 集，第一集分镜可以继续修改。", {
          series: seriesTitle,
          n: savedProjects.length,
        }),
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
        const message = error instanceof Error ? error.message : String(error || t("创建短剧失败。"));
        throw new Error(
          t("{message}；有 {n} 项回滚失败，请刷新后在短剧列表中手动删除残留内容。", {
            message,
            n: cleanupFailed,
          }),
          { cause: error }
        );
      }
      throw error;
    }
  }, [
    models,
    projectRef,
    projects,
    savedProjectSnapshotsRef,
    seriesLibraryRef,
    setActiveSeries,
    setActiveTab,
    setAiDraftOpen,
    setDirty,
    setProject,
    setProjects,
    setSeriesLibrary,
    setView,
    t,
  ]);

  return {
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
  };
}
