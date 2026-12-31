import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import { jobStore } from "../shared/jobStore.js";
import { saveSnapshotWithMerge } from "../shared/optimisticSave.js";
import { patchDramaProjectForJob, planDramaRender } from "./dramaHelpers.js";
import {
  assetProgressKey,
  assetName,
  mergeWatchers,
  statusText,
} from "./dramaParts.jsx";

const FINAL_STATUSES = ["completed", "failed", "canceled", "interrupted"];

/**
 * D4：短剧 watcher 直接消费 App 通过 SSE 推来的 jobs 快照，
 * 不再维护 local libraryJobs 拷贝，也不起 4s setInterval 本地轮询。
 * 仅当某个 watcher 的 jobId 不在 SSE jobs 里时，按 id 单次兜底查询。
 */
export function useDramaWatchers({
  jobs = [],
  projectRef,
  setProject,
  setProjects,
  setDirty,
  handlingRef,
  revisionRef,
  savedProjectSnapshotsRef,
  continueQueueRef,
  syncSeriesFromProject,
}) {
  const { t } = useI18n();
  const [watchers, setWatchers] = useState([]);
  const [assetProgress, setAssetProgress] = useState({});
  const watchersRef = useRef([]);
  watchersRef.current = watchers;

  const addWatchers = useCallback((items) => {
    setWatchers((previous) => mergeWatchers(previous, (items || []).filter(Boolean)));
  }, []);

  const finishWatcher = useCallback(async (watch, job) => {
    const finalStatus = FINAL_STATUSES.includes(job.status);
    if (!finalStatus || handlingRef.current.has(watch.key)) return;
    const progressKey = watch.type === "asset"
      ? assetProgressKey(watch.projectId, watch.targetId, watch.lookId || "")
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
        const view = watch.assetKind === "character" && !watch.lookId ? (watch.assetView || "front") : "";
        const trackedAsset = base[key].find((item) => item.id === watch.targetId);
        const trackedLook = watch.lookId
          ? (trackedAsset?.looks || []).find((look) => look.id === watch.lookId)
          : null;
        const trackedJobId = trackedLook
          ? trackedLook.generation_job_id
          : view
            ? (trackedAsset?.ref_views?.[view]?.job_id || (view === "front" ? trackedAsset?.generation_job_id : ""))
            : trackedAsset?.generation_job_id;
        if (!trackedAsset || trackedJobId !== job.id) {
          setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
          return;
        }
      }
      let next = patchDramaProjectForJob(base, watch, job, adopted);
      const queue = Array.isArray(next.render_queue) ? next.render_queue : [];
      const inQueue = watch.type === "shot" && queue.includes(watch.targetId);
      const advance = inQueue && job.status === "completed";
      // 逐镜试拍不经过 render_queue：当它补齐最后一镜、全部镜头指纹都可复用
      // 且项目还没有可用成片时，直接走收尾拼接，不必再点一次「生成短剧成片」。
      const auditionReady = (() => {
        if (watch.type !== "shot" || job.status !== "completed" || inQueue) return false;
        if (next.render_output_url || next.render_status === "assembling") return false;
        const plan = planDramaRender(next);
        return plan.total > 0 && plan.pending.length === 0;
      })();
      if (inQueue) {
        next = {
          ...next,
          render_queue: advance ? queue.filter((id) => id !== watch.targetId) : [],
          ...(advance ? {} : { render_status: job.status }),
        };
        if (!advance) {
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
      const saveResult = await saveSnapshotWithMerge(
        `/api/drama/projects/${encodeURIComponent(watch.projectId)}`,
        next,
        savedProjectSnapshotsRef?.current?.get(watch.projectId),
      );
      const saved = saveResult.saved;
      savedProjectSnapshotsRef?.current?.set(saved.id, saved);
      if (saveResult.conflicts.length) {
        toast(
          t("任务结果写回时发现项目也在其他窗口被修改，已合并 {n} 处冲突。", { n: saveResult.conflicts.length }),
          "warning",
          7600,
        );
      }
      let landed = saved;
      if (projectRef.current?.id === watch.projectId) {
        // 服务端会剔除引用已删除作品/失效文件的参考图；把清理结果写回当前项目，
        // 否则卡片会继续显示旧的「已就绪」徽标。
        landed = {
          ...projectRef.current,
          ...(saveResult.conflicts.length ? saveResult.snapshot : {}),
          rev: saved.rev,
          updated_at: saved.updated_at,
          characters: Array.isArray(saved.characters) ? saved.characters : next.characters,
          scenes: Array.isArray(saved.scenes) ? saved.scenes : next.scenes,
        };
        projectRef.current = landed;
        setProject(landed);
      }
      setProjects((previous) => previous.map((item) => (
        item.id === saved.id ? landed : item
      )));
      if (watch.type === "asset") {
        // 角色/场景是系列共享资产：任务结果只写回分集会让系列库停留在 generating，
        // 下次切到角色页时旧状态会把刚生成好的参考图覆盖掉。
        await syncSeriesFromProject?.(saved, { quiet: true });
      }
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
        // T3.5：整集队列中的镜头完成不逐镜弹 toast——收尾拼接完成时会弹「短剧成片已生成。」，
        // 生成期间由分镜台的整集进度行展示进度；失败/中断仍逐条提示，方便定位镜头。
        if (!inQueue) {
          const shotIndex = watch.type === "shot"
            ? projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1
            : 0;
          const label = watch.type === "asset"
            ? t("{kind}参考图已生成。", { kind: t(assetName(watch.assetKind)) })
            : watch.type === "keyframe" ? t("镜头 {n} 关键帧已生成。", {
              n: projectRef.current?.shots.findIndex((item) => item.id === watch.targetId) + 1,
            })
            : watch.type === "extension" ? t("续写片段已完成。")
            : watch.type === "shot" ? t("镜头 {n} 已生成。", { n: shotIndex })
            : t("短剧成片已生成。");
          toast(label, "success", 5200);
        }
      } else {
        const stage2Failed = job.status === "failed"
          && job.stage1_output_available
          && job.stage2_retry_available;
        if (stage2Failed) {
          toast(
            t("第二阶段超分失败，第一阶段成片已保留；可在任务日志里点「只重跑阶段 2」。{error}", {
              error: job.error ? t("（{error}）", { error: job.error }) : "",
            }),
            "error",
            9000
          );
        } else {
          const recovery = watch.type === "shot"
            ? t("可在分镜页点「重试失败镜」或「跳过并继续」。")
            : "";
          toast(t("短剧任务{status}：{detail}", {
            status: t(statusText(job.status)),
            detail: job.error || job.id,
          }) + recovery, "error", 7000);
        }
      }
      if (advance || auditionReady) {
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
          const view = watch.assetKind === "character" && !watch.lookId ? (watch.assetView || "front") : "";
          const next = {
            ...base,
            [key]: base[key].map((item) => {
              if (item.id !== watch.targetId) return item;
              // 额外造型失败：只回滚该造型的生成任务与状态，保留已有旧图。
              if (watch.lookId) {
                const looks = (Array.isArray(item.looks) ? item.looks : []).map((look) => {
                  if (!look || look.id !== watch.lookId) return look;
                  return {
                    ...look,
                    status: look.ref_path ? "ready" : "failed",
                    generation_job_id: "",
                  };
                });
                return { ...item, looks };
              }
              const refViews = view ? { ...(item.ref_views || {}) } : null;
              // 单张设定图没有 ref_views，失败时不要把空视图写回去。
              if (refViews && refViews[view]) {
                refViews[view] = { ...(refViews[view] || {}), job_id: "" };
              }
              const hasReadyImage = item.ref_path || Object.values(refViews || {})
                .some((entry) => entry?.path);
              return {
                ...item,
                status: hasReadyImage ? "ready" : "failed",
                generation_job_id: !view || view === "front" ? "" : item.generation_job_id,
                ...(refViews ? { ref_views: refViews } : {}),
              };
            }),
            updated_at: new Date().toISOString(),
          };
          if (projectRef.current?.id === watch.projectId) {
            projectRef.current = next;
            setProject(next);
            setProjects((previous) => previous.map((item) => (
              item.id === next.id ? next : item
            )));
          }
          const saveResult = await saveSnapshotWithMerge(
            `/api/drama/projects/${encodeURIComponent(watch.projectId)}`,
            next,
            savedProjectSnapshotsRef?.current?.get(watch.projectId),
          );
          savedProjectSnapshotsRef?.current?.set(saveResult.saved.id, saveResult.saved);
          await syncSeriesFromProject?.(saveResult.saved, { quiet: true });
          if (projectRef.current?.id === watch.projectId) {
            const current = {
              ...projectRef.current,
              rev: saveResult.saved.rev,
            };
            projectRef.current = current;
            setProject(current);
          }
        } catch {
          // The watcher still ends so the card cannot remain in a permanent loading state.
        }
      }
      setWatchers((previous) => previous.filter((item) => item.key !== watch.key));
      toast(t(error.message), "error", 6500);
    } finally {
      handlingRef.current.delete(watch.key);
    }
  }, [
    continueQueueRef,
    handlingRef,
    projectRef,
    revisionRef,
    savedProjectSnapshotsRef,
    setDirty,
    setProject,
    setProjects,
    syncSeriesFromProject,
    t,
  ]);

  const jobById = useMemo(() => {
    const map = new Map();
    for (const job of jobs || []) {
      if (job?.id) map.set(job.id, job);
    }
    return map;
  }, [jobs]);

  // SSE 每推一帧 jobs 就收敛 watcher；没有 watcher 时零开销。
  useEffect(() => {
    if (!watchers.length) return undefined;
    let stopped = false;
    let ticking = false;
    const tick = async () => {
      if (ticking || stopped) return;
      ticking = true;
      try {
        const liveProgress = jobStore.getProgressMap();
        for (const watch of watchersRef.current) {
          const live = liveProgress.get(watch.jobId);
          let job = jobById.get(watch.jobId);
          // SSE progress 帧只就地更新 progressMap，不改变 jobs 数组引用；
          // 这里合并最新进度/状态，角色与场景卡片的百分比才能实时前进。
          if (job && live) job = { ...job, ...live };
          if (!job) {
            try {
              job = await api(`/api/jobs/${encodeURIComponent(watch.jobId)}`);
            } catch (error) {
              if (error.message !== "任务不存在。") continue;
              job = {
                id: watch.jobId,
                status: "interrupted",
                progress: 0,
                error: t("生成任务记录已不存在，请重新生成或从作品库选择图片。"),
              };
            }
          }
          if (stopped) return;
          if (watch.type === "asset") {
            const key = assetProgressKey(watch.projectId, watch.targetId, watch.lookId || "");
            const nextProgress = Math.max(0, Math.min(100, Number(job.progress) || 0));
            const nextStatus = job.status || "running";
            setAssetProgress((previous) => {
              if (
                FINAL_STATUSES.includes(previous[key]?.status)
                && !FINAL_STATUSES.includes(nextStatus)
              ) {
                return previous;
              }
              if (
                previous[key]?.progress === nextProgress
                && previous[key]?.status === nextStatus
              ) {
                return previous;
              }
              return {
                ...previous,
                [key]: {
                  ...previous[key],
                  progress: nextProgress,
                  status: nextStatus,
                },
              };
            });
          }
          await finishWatcher(watch, job);
        }
      } catch {
        // SSE 帧驱动会在下一帧继续收敛；不额外起轮询。
      } finally {
        ticking = false;
      }
    };
    tick();
    const unsubscribeProgress = jobStore.subscribe("progress")(() => {
      tick();
    });
    return () => {
      stopped = true;
      unsubscribeProgress();
    };
  }, [jobById, watchers.length, finishWatcher, t]);

  useEffect(() => {
    const finishedKeys = Object.entries(assetProgress)
      .filter(([, item]) => FINAL_STATUSES.includes(item?.status))
      .map(([key]) => key);
    if (!finishedKeys.length) return undefined;
    const timer = window.setTimeout(() => {
      setAssetProgress((previous) => {
        const next = { ...previous };
        let changed = false;
        for (const key of finishedKeys) {
          if (FINAL_STATUSES.includes(next[key]?.status)) {
            delete next[key];
            changed = true;
          }
        }
        return changed ? next : previous;
      });
    }, 6000);
    return () => window.clearTimeout(timer);
  }, [assetProgress]);

  return { watchers, setWatchers, watchersRef, addWatchers, assetProgress, setAssetProgress };
}
