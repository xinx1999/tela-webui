import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "../shared/api.js";
import { usePagination } from "../ui/Pagination.jsx";
import {
  batchSetShotCharacters,
  batchSetShotChain,
  batchSetShotKeyframeFirst,
  batchSetShotReview,
  batchSetShotScene,
  batchSetShotSeconds,
  dramaStoryboardBusy,
  invalidateDramaFilm,
  removeShotsById,
} from "./dramaHelpers.js";
import { EMPTY_LIST, shotStage } from "./dramaParts.jsx";

/** D4：分镜 tab 的筛选、分页、多选、批量时长与批量删除状态归位。 */
export function useDramaShotSelection({ project, projectRef, setCurrentProject, setConfirmDialog, projectResetKey }) {
  const [shotFilter, setShotFilter] = useState("all");
  const [shotSelectMode, setShotSelectMode] = useState(false);
  const [selectedShotIds, setSelectedShotIds] = useState([]);
  const [batchShotSeconds, setBatchShotSeconds] = useState(5);
  const [batchShotCharacterIds, setBatchShotCharacterIds] = useState([]);
  const [batchShotCharacterMode, setBatchShotCharacterMode] = useState("add");
  const [batchShotSceneId, setBatchShotSceneId] = useState("");
  const [batchShotKeyframeFirst, setBatchShotKeyframeFirst] = useState(false);
  const [batchShotChain, setBatchShotChain] = useState(true);
  const [shotJumpValue, setShotJumpValue] = useState("");
  const pendingShotJumpRef = useRef(0);

  const shotList = project?.shots || EMPTY_LIST;

  const matchesShotFilter = (shot, filter) => {
    if (filter === "all") return true;
    if (filter === "needs_fix") return shot.review === "needs_fix";
    if (filter === "approved") return shot.review === "approved";
    if (filter === "unreviewed") return !shot.review;
    return shotStage(shot) === filter;
  };

  const shotFilterCounts = useMemo(() => {
    const base = { all: shotList.length, draft: 0, busy: 0, failed: 0, done: 0, needs_fix: 0, approved: 0, unreviewed: 0 };
    for (const shot of shotList) {
      const stage = shotStage(shot);
      if (base[stage] !== undefined) base[stage] += 1;
      if (shot.review === "needs_fix") base.needs_fix += 1;
      if (shot.review === "approved") base.approved += 1;
      if (!shot.review) base.unreviewed += 1;
    }
    return base;
  }, [shotList]);

  const shotEntries = useMemo(() => {
    const entries = shotList.map((shot, index) => ({ shot, index }));
    return entries.filter((entry) => matchesShotFilter(entry.shot, shotFilter));
  }, [shotList, shotFilter]);
  const shotPager = usePagination(shotEntries, {
    resetKey: `${projectResetKey}|${shotFilter}`,
    sizeResetKey: projectResetKey,
  });
  const shotPagerRef = useRef(shotPager);
  shotPagerRef.current = shotPager;

  // 分镜“跳到第 N 镜”：筛选切换后等列表刷新，再翻页并滚动定位。
  useEffect(() => {
    const target = pendingShotJumpRef.current;
    if (!target) return;
    const position = shotEntries.findIndex((entry) => entry.index === target - 1);
    if (position < 0) return;
    pendingShotJumpRef.current = 0;
    shotPagerRef.current.setPage(Math.floor(position / shotPagerRef.current.pageSize) + 1);
    window.requestAnimationFrame(() => {
      document.getElementById(`drama-shot-${shotEntries[position].shot.id}`)?.scrollIntoView({
        block: "center",
        behavior: "smooth",
      });
    });
  }, [shotEntries]);

  // 切换项目时清空分镜多选与筛选。
  useEffect(() => {
    pendingShotJumpRef.current = 0;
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

  const toggleSelectShot = useCallback((shotId) => {
    setSelectedShotIds((previous) => (
      previous.includes(shotId)
        ? previous.filter((id) => id !== shotId)
        : [...previous, shotId]
    ));
  }, []);

  const toggleSelectCurrentPage = useCallback(() => {
    const pageIds = shotPagerRef.current.pageItems.map((entry) => entry.shot.id);
    if (!pageIds.length) return;
    const allSelected = pageIds.every((id) => selectedShotIds.includes(id));
    setSelectedShotIds((previous) => (
      allSelected
        ? previous.filter((id) => !pageIds.includes(id))
        : [...new Set([...previous, ...pageIds])]
    ));
  }, [selectedShotIds]);

  const jumpToShot = useCallback(() => {
    const total = project?.shots?.length || 0;
    const target = Math.round(Number(shotJumpValue));
    if (!total || !Number.isFinite(target)) return;
    const clamped = Math.max(1, Math.min(total, target));
    setShotJumpValue("");
    const entries = shotEntries;
    const position = entries.findIndex((entry) => entry.index === clamped - 1);
    if (position < 0) {
      pendingShotJumpRef.current = clamped;
      setShotFilter("all");
      return;
    }
    shotPagerRef.current.setPage(Math.floor(position / shotPagerRef.current.pageSize) + 1);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.getElementById(`drama-shot-${entries[position].shot.id}`)?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
      });
    });
  }, [project?.shots?.length, shotEntries, shotJumpValue]);

  const jumpToShotIndex = useCallback((index) => {
    const total = project?.shots?.length || 0;
    if (!total) return;
    const clamped = Math.max(1, Math.min(total, index + 1));
    const entries = shotEntries;
    const position = entries.findIndex((entry) => entry.index === clamped - 1);
    if (position < 0) {
      pendingShotJumpRef.current = clamped;
      setShotFilter("all");
      return;
    }
    shotPagerRef.current.setPage(Math.floor(position / shotPagerRef.current.pageSize) + 1);
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        document.getElementById(`drama-shot-${entries[position].shot.id}`)?.scrollIntoView({
          block: "center",
          behavior: "smooth",
        });
      });
    });
  }, [project?.shots?.length, shotEntries]);

  const applyBatchShotSeconds = useCallback(() => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量修改。", "warning", 4600);
      return;
    }
    const seconds = Math.max(0.2, Math.min(120, Number(batchShotSeconds) || 5));
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotSeconds(current.shots, selectedShotIds, seconds),
    }));
    toast(`已把选中的 ${selectedShotIds.length} 个镜头时长设为 ${seconds} 秒。`, "success", 3600);
  }, [batchShotSeconds, projectRef, selectedShotIds, setCurrentProject]);

  const applyBatchShotCharacters = useCallback(() => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量修改。", "warning", 4600);
      return;
    }
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotCharacters(current.shots, selectedShotIds, batchShotCharacterIds, batchShotCharacterMode),
    }));
    const label = batchShotCharacterMode === "replace" ? "替换为" : "添加";
    toast(`已${label}选中 ${selectedShotIds.length} 个镜头的出场角色。`, "success", 4000);
  }, [batchShotCharacterIds, batchShotCharacterMode, projectRef, selectedShotIds, setCurrentProject]);

  const applyBatchShotScene = useCallback(() => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量修改。", "warning", 4600);
      return;
    }
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotScene(current.shots, selectedShotIds, batchShotSceneId),
    }));
    toast(`已把选中的 ${selectedShotIds.length} 个镜头场景设为「${batchShotSceneId || "不指定"}」。`, "success", 4000);
  }, [batchShotSceneId, projectRef, selectedShotIds, setCurrentProject]);

  const applyBatchShotKeyframeFirst = useCallback(() => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量修改。", "warning", 4600);
      return;
    }
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotKeyframeFirst(current.shots, selectedShotIds, batchShotKeyframeFirst),
    }));
    toast(`已把选中的 ${selectedShotIds.length} 个镜头的关键帧首帧设为${batchShotKeyframeFirst ? "开启" : "关闭"}。`, "success", 4000);
  }, [batchShotKeyframeFirst, projectRef, selectedShotIds, setCurrentProject]);

  const applyBatchShotChain = useCallback(() => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量修改。", "warning", 4600);
      return;
    }
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotChain(current.shots, selectedShotIds, batchShotChain),
    }));
    toast(`已把选中的 ${selectedShotIds.length} 个镜头的衔接设为${batchShotChain ? "承接上一镜" : "独立起拍"}。`, "success", 4000);
  }, [batchShotChain, projectRef, selectedShotIds, setCurrentProject]);

  const applyBatchShotReview = useCallback((review) => {
    const current = projectRef.current;
    if (!current || !selectedShotIds.length) return;
    if (dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再批量审片。", "warning", 4600);
      return;
    }
    setCurrentProject(invalidateDramaFilm({
      ...current,
      shots: batchSetShotReview(current.shots, selectedShotIds, review),
    }));
    const label = review === "approved" ? "已通过" : review === "needs_fix" ? "需修改" : "未审";
    toast(`已把选中的 ${selectedShotIds.length} 个镜头审片状态设为「${label}」。`, "success", 4000);
  }, [projectRef, selectedShotIds, setCurrentProject]);

  const requestBatchDeleteShots = useCallback(() => {
    if (!selectedShotIds.length) return;
    const current = projectRef.current;
    if (current && dramaStoryboardBusy(current)) {
      toast("分镜正在生成，请等待当前任务结束后再删除。", "warning", 4600);
      return;
    }
    const count = selectedShotIds.length;
    setConfirmDialog({
      title: "批量删除镜头",
      message: `确定要删除选中的 ${count} 个镜头吗？`,
      detail: "删除后无法恢复，剩余镜头会重新排列并刷新承接关系。",
      confirmLabel: "确认删除",
      cancelLabel: "取消",
      tone: "danger",
      onConfirm: () => {
        const current = projectRef.current;
        if (current && dramaStoryboardBusy(current)) {
          toast("分镜正在生成，请等待当前任务结束后再删除。", "warning", 4600);
          setConfirmDialog(null);
          return;
        }
        if (current) {
          setCurrentProject(invalidateDramaFilm({
            ...current,
            shots: removeShotsById(current.shots, selectedShotIds),
          }));
        }
        setSelectedShotIds([]);
        setConfirmDialog(null);
      },
    });
  }, [projectRef, selectedShotIds, setConfirmDialog, setCurrentProject]);

  return {
    shotFilter, setShotFilter,
    shotSelectMode, setShotSelectMode,
    selectedShotIds, setSelectedShotIds,
    batchShotSeconds, setBatchShotSeconds,
    batchShotCharacterIds, setBatchShotCharacterIds,
    batchShotCharacterMode, setBatchShotCharacterMode,
    batchShotSceneId, setBatchShotSceneId,
    batchShotKeyframeFirst, setBatchShotKeyframeFirst,
    batchShotChain, setBatchShotChain,
    shotJumpValue, setShotJumpValue,
    pendingShotJumpRef,
    shotEntries, shotPager, shotFilterCounts,
    toggleSelectShot, toggleSelectCurrentPage,
    jumpToShot, jumpToShotIndex, applyBatchShotSeconds, requestBatchDeleteShots,
    applyBatchShotCharacters, applyBatchShotScene, applyBatchShotKeyframeFirst, applyBatchShotChain, applyBatchShotReview,
  };
}
