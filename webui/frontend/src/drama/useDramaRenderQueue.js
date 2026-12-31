import { useCallback, useEffect } from "react";
import { postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  buildSingleShotPayload,
  collectNeedsFixShots,
  dramaJobLabel,
  dramaQcGate,
  dramaRerunImpact,
  dramaStoryboardBusy,
  invalidateDramaFilm,
  planDramaRender,
  prepareDramaJobBatch,
  prepareDramaMissingShotRetry,
} from "./dramaHelpers.js";
import { SHOT_FAILED_STATUSES } from "./dramaUtils.js";

/**
 * 短剧渲染队列：逐镜提交、队空后拼接成片、刷新/中断续跑、整集/单镜重绘与成片引用清理。
 *
 * 从 DramaStudio 抽出的逻辑块，通过参数接收宿主状态与回调。
 */
export function useDramaRenderQueue({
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
}) {
  const { t } = useI18n();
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
        toast(t("生成期间分镜或项目设定有改动，已跳过旧成片拼接；请重新生成。"), "warning", 7200);
        return;
      }
      assembleResumeRef.current = `${current.id}:assembling`;
      let finished = { ...current, render_status: "assembling", render_queue: [] };
      commitDramaSnapshot(finished, { markDirty: false });
      try {
        await persistNow(finished, { quiet: true });
        // 主动跳过的镜头不参与拼接：在后端 assemble 里按 id 排除，
        // 但缺少其它镜头成片时仍会返回 missing 触发自动补齐。
        const skipShotIds = (current.shots || [])
          .filter((shot) => shot.skipped)
          .map((shot) => shot.id);
        const result = await postJson(
          `/api/drama/projects/${encodeURIComponent(current.id)}/assemble`,
          skipShotIds.length ? { skip_shot_ids: skipShotIds } : {}
        );
        if (result.status === "missing" && Array.isArray(result.missing) && result.missing.length) {
          // 成片文件被清理或 adopt 产物丢失：只把缺失镜头重新入队，不重跑已存在的片段。
          const retry = prepareDramaMissingShotRetry(finished, result.missing);
          commitDramaSnapshot(retry, { markDirty: false });
          await persistNow(retry, { quiet: true });
          toast(result.detail ? t(result.detail) : t("部分镜头成片缺失，正在自动补齐。"), "warning", 6200);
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
        toast(t("短剧成片已生成，可在项目成片处预览和下载。"), "success", 5200);
      } catch (error) {
        finished = {
          ...finished,
          render_status: "failed",
          render_queue: [],
          render_fingerprints: {},
        };
        toast(t("成片拼接失败：{error}", { error: error.message }), "error", 7200);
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
      toast(t("镜头 {n} 补提交失败：{error}", { n: index + 1, error: error.message }), "error", 7200);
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
    toast(t("镜头 {n} 已补入生成队列（{count} 镜待生成）。", { n: index + 1, count: queue.length }), "success", 4200);
  }, [addWatchers, assembleResumeRef, commitDramaSnapshot, persistNow, projectRef, queueResumeRef, t]);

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
  }, [addWatchers, assembleResumeRef, continueQueueRef, project?.id, project?.render_status, project?.render_queue, project?.render_output_url, projectRef, queueResumeRef, watchersRef]);

  const submitStoryboard = useCallback((snapshot = null) => {
    runBusy("storyboard-render", async () => {
      const current = snapshot?.id && Array.isArray(snapshot.shots)
        ? snapshot
        : projectRef.current;
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等待当前任务结束后再提交。"), "warning", 4800);
        return;
      }
      const qcGate = dramaQcGate(current);
      if (!qcGate.ok) {
        const reasons = [
          ...(qcGate.needsFix.length ? [t("第 {list} 镜标记为「需修改」，请先重跑并通过审片。", { list: qcGate.needsFix.join("、") })] : []),
          ...(qcGate.keyframePending.length ? [t("第 {list} 镜还没试拍关键帧，请先试拍并点「通过」。", { list: qcGate.keyframePending.join("、") })] : []),
        ];
        toast(t("还不能生成整集：{reason}", { reason: reasons.join(" ") }), "warning", 7200);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      const plan = planDramaRender(current);
      if (!plan.total) throw new Error(t("至少添加一个分镜后才能生成。"));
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
        throw new Error(t("提交分镜任务失败：{error}", { error: error.message }), { cause: error });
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
        toast(t("全部 {n} 个镜头均已成片，直接拼接整集。", { n: plan.reusableCount }), "success", 5200);
        await continueDramaQueue(next);
        return;
      }
      const first = batch[0].shotIndex;
      const last = batch[batch.length - 1].shotIndex;
      toast(
        t("{label}：已按镜头顺序一次性排入 {count} 个任务（第 {first}~{last}/{total} 镜），服务端严格逐个执行，衔接镜头自动取上一镜尾帧；本次预计重新生成 {pending} 镜。", {
          label: batch[0].label,
          count: batch.length,
          first,
          last,
          total: next.shots.length,
          pending: impact.pendingCount,
        }),
        "success", 7200
      );
    });
  }, [addWatchers, checkProject, commitDramaSnapshot, continueDramaQueue, persistNow, projectRef, queueResumeRef, runBusy, settings?.tela_exists, t]);

  const performRedrawAllShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error(t("没有可重绘的镜头。"));
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等待当前任务结束后再全部重新生成。"), "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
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
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast(t("已清空全部镜头成片，将全部重新生成。"), "success", 4200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, projectRef, runBusy, settings?.tela_exists, submitStoryboard, t]);

  /**
   * T0.1：清空全部成片并全部重新生成属于高成本操作，先确认再执行。
   * 没有任何成片时与「生成短剧成片」等价，不必二次确认。
   */
  const requestRedrawAllShots = useCallback(() => {
    const current = projectRef.current;
    if (!current?.shots?.length) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("分镜任务正在生成，请等待当前任务结束后再全部重新生成。"), "warning", 4800);
      return;
    }
    const rendered = current.shots.filter((shot) => Boolean(shot.output_url));
    if (!rendered.length) {
      performRedrawAllShots();
      return;
    }
    const approved = rendered.filter((shot) => shot.review === "approved").length;
    setConfirmDialog({
      title: t("全部重新生成"),
      message: t("将清空全部 {n} 个镜头的成片并重新生成。", { n: current.shots.length }),
      detail: t("其中 {m} 镜已有成片（含已通过 {k} 镜）会被重新生成；项目成片也会失效，磁盘文件保留。", {
        m: rendered.length,
        k: approved,
      }),
      confirmLabel: t("清空并重新生成"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: () => {
        setConfirmDialog(null);
        performRedrawAllShots();
      },
    });
  }, [performRedrawAllShots, projectRef, setConfirmDialog, t]);

  /**
   * T2.4：停止整集——确认后取消 render_queue 中全部未完成任务，
   * 清空队列并复位续跑标记；已完成镜头保留，可重新生成补齐。
   */
  const requestStopDramaQueue = useCallback(() => {
    const current = projectRef.current;
    if (!current) return;
    const queue = Array.isArray(current.render_queue) ? current.render_queue : [];
    const active = ["submitting", "queued", "running", "assembling"].includes(current.render_status || "");
    if (!queue.length && !active) return;
    const done = (current.shots || []).filter((shot) => Boolean(shot.output_url)).length;
    setConfirmDialog({
      title: t("停止整集生成"),
      message: t("已完成的 {done} 镜会保留，将取消剩余 {n} 个排队/运行中的任务。", {
        done,
        n: queue.length || 1,
      }),
      detail: t("停止后可随时重新点「生成短剧成片」，只补缺失镜头。"),
      confirmLabel: t("停止整集"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        setConfirmDialog(null);
        try {
          const jobMap = current.render_job_ids || {};
          await Promise.all(queue.map((shotId) => (
            jobMap[shotId]
              ? postJson(`/api/jobs/${encodeURIComponent(jobMap[shotId])}/cancel`, {}).catch(() => null)
              : Promise.resolve(null)
          )));
          const stopped = {
            ...invalidateDramaFilm(current),
            shots: current.shots.map((shot) => (
              queue.includes(shot.id) && !shot.output_url && !shot.skipped
                ? { ...shot, status: "canceled" }
                : shot
            )),
          };
          queueResumeRef.current = "";
          assembleResumeRef.current = "";
          commitDramaSnapshot(stopped, { markDirty: false });
          await persistNow(stopped, { quiet: true });
          toast(t("已停止整集生成；已完成的 {done} 镜保留，可重新点「生成短剧成片」补齐。", { done }), "warning", 5600);
        } catch (error) {
          toast(t(error.message), "error", 6500);
        }
      },
    });
  }, [assembleResumeRef, commitDramaSnapshot, persistNow, projectRef, queueResumeRef, setConfirmDialog, t]);

  /** 只清空标记为「需修改」的镜头成片并重新生成，其余镜头按指纹复用。 */
  const rerunNeedsFixShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error(t("没有可重跑的镜头。"));
      const needsFix = collectNeedsFixShots(current.shots);
      if (!needsFix.length) {
        toast(t("没有标记为「需修改」的镜头。"), "warning", 4200);
        return;
      }
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等待当前任务结束后再重跑。"), "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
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
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast(t("已清空 {n} 个需修改镜头的成片，将重新生成，其余镜头自动复用。", { n: needsFix.length }), "success", 5200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, projectRef, runBusy, settings?.tela_exists, submitStoryboard, t]);

  /** 只清项目级成片引用，不动各镜头片段，也不删磁盘文件。 */
  const clearRenderOutput = useCallback(() => {
    const current = projectRef.current;
    if (!current?.render_output_url) return;
    if (current.render_queue?.length
      || ["submitting", "queued", "running", "assembling"].includes(current.render_status)) {
      toast(t("正在生成短剧成片，请等任务结束后再移除。"), "warning");
      return;
    }
    setConfirmDialog({
      title: t("移除项目成片"),
      message: t("确定要移除项目成片引用吗？"),
      detail: t("只清除项目级的成片 URL 与任务记录，磁盘文件和各镜头片段都保留；之后可重新点「生成短剧成片」拼接。"),
      confirmLabel: t("确认移除"),
      cancelLabel: t("取消"),
      tone: "danger",
      onConfirm: async () => {
        try {
          const next = invalidateDramaFilm(current);
          commitDramaSnapshot(next, { markDirty: false });
          await persistNow(next, { quiet: true });
          toast(t("已移除项目成片引用，镜头片段保持不变。"), "success", 4200);
        } catch (error) {
          toast(t(error.message), "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [commitDramaSnapshot, persistNow, projectRef, setConfirmDialog, t]);


  /** 清掉单镜引用；后续 chain 镜头上游已变，指纹一并失效以便规划自动补跑。 */
  const clearShotOutput = useCallback((shotId) => {
    const current = projectRef.current;
    const index = current?.shots.findIndex((item) => item.id === shotId) ?? -1;
    if (!current || index < 0 || !current.shots[index].output_url) return;
    if (dramaStoryboardBusy(current)) {
      toast(t("这一镜正在生成中，请等任务结束后再移除。"), "warning");
      return;
    }
    setConfirmDialog({
      title: t("移除本镜成片"),
      message: t("确定要移除镜头 {n} 的成片引用吗？", { n: index + 1 }),
      detail: t("只清除项目里的成片引用与生成记录，磁盘上的视频文件保留；后续衔接镜头会在下次生成时自动补跑。"),
      confirmLabel: t("确认移除"),
      cancelLabel: t("取消"),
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
          toast(t("已移除本镜成片，下次生成短剧成片会补跑这一镜。"), "success", 4800);
        } catch (error) {
          toast(t(error.message), "error", 6500);
        } finally {
          setConfirmDialog(null);
        }
      },
    });
  }, [commitDramaSnapshot, persistNow, projectRef, setConfirmDialog, t]);


  const renderShot = useCallback((shotId) => {
    runBusy(`shot-render-${shotId}`, async () => {
      const current = projectRef.current;
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等待当前任务结束后再生成。"), "warning", 4600);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
      const shot = current.shots.find((item) => item.id === shotId);
      if (!shot) throw new Error(t("没有找到要生成的镜头。"));
      const finalCheck = await checkProject(current);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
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
        t("镜头 {n} 试拍任务 {id} 已加入队列。{downstream}", {
          n: index + 1,
          id: job.id,
          downstream: downstream
            ? t("另有 {n} 个后续镜头需要重新生成，点「生成短剧成片」会自动补齐。", { n: downstream })
            : "",
        }),
        "success", 6200
      );
    });
  }, [addWatchers, checkProject, commitDramaSnapshot, persistNow, projectRef, runBusy, settings?.tela_exists, t]);

  /**
   * 失败镜单点重试：只清掉失败/中断镜头的状态，其余已成片镜头按指纹复用，
   * 受上游影响的衔接镜会由指纹规划自动一并补跑（不重跑无关的镜头）。
   */
  const retryFailedShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error(t("没有可重试的镜头。"));
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等任务结束后再重试。"), "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
      const failedIds = new Set(
        current.shots
          .filter((shot) => SHOT_FAILED_STATUSES.includes(shot.status || ""))
          .map((shot) => shot.id)
      );
      if (!failedIds.size) {
        toast(t("没有失败或中断的镜头需要重试。"), "warning", 4200);
        return;
      }
      const next = {
        ...invalidateDramaFilm(current),
        shots: current.shots.map((shot) => (
          failedIds.has(shot.id)
            ? { ...shot, status: "draft", job_id: "", review: "" }
            : shot
        )),
      };
      prepareDramaJobBatch(next);
      const finalCheck = await checkProject(next);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast(t("将重试 {n} 个失败镜头；已完成的镜头自动复用，受影响的衔接镜会一并补跑。", {
        n: failedIds.size,
      }), "success", 6200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, projectRef, runBusy, settings?.tela_exists, submitStoryboard, t]);

  /**
   * 跳过失败镜并继续：把失败/中断镜头标记为「已跳过」，随后按现有规划重新入队，
   * 生成剩余镜头；跳过镜不参与拼接，它后面的衔接镜自动改为独立生成。
   */
  const skipFailedShots = useCallback(() => {
    runBusy("storyboard-redraw", async () => {
      const current = projectRef.current;
      if (!current?.shots?.length) throw new Error(t("没有可操作的镜头。"));
      if (dramaStoryboardBusy(current)) {
        toast(t("分镜任务正在生成，请等任务结束后再跳过。"), "warning", 4800);
        return;
      }
      if (!settings?.tela_exists) throw new Error(t("找不到 Tela 可执行文件，请先检查模型路径设置。"));
      const failed = current.shots
        .map((shot, index) => ({ shot, index }))
        .filter(({ shot }) => SHOT_FAILED_STATUSES.includes(shot.status || ""));
      if (!failed.length) {
        toast(t("没有失败或中断的镜头可跳过。"), "warning", 4200);
        return;
      }
      const failedIds = new Set(failed.map(({ shot }) => shot.id));
      const next = {
        ...invalidateDramaFilm(current),
        shots: current.shots.map((shot) => (
          failedIds.has(shot.id)
            ? {
                ...shot,
                skipped: true,
                status: "skipped",
                job_id: "",
                output_url: "",
                output_path: "",
                output_name: "",
                output_fingerprint: "",
                source_job_id: "",
                review: "",
              }
            : shot
        )),
      };
      prepareDramaJobBatch(next);
      const finalCheck = await checkProject(next);
      if (finalCheck && !finalCheck.ok) {
        throw new Error(t("提交前检查未通过：{errors}", {
          errors: (finalCheck.errors || []).slice(0, 3).join(" "),
        }));
      }
      commitDramaSnapshot(next, { markDirty: false });
      await persistNow(next, { quiet: true });
      toast(t("已跳过第 {list} 镜继续生成：跳过镜不进入成片，其后衔接镜改为独立生成，之后可在分镜里恢复。", {
        list: failed.map(({ index }) => index + 1).join("、"),
      }), "warning", 8200);
      await submitStoryboard(next);
    });
  }, [checkProject, commitDramaSnapshot, persistNow, projectRef, runBusy, settings?.tela_exists, submitStoryboard, t]);

  /** 取消某一镜的「已跳过」标记，恢复成待生成；不会自动提交。 */
  const unskipShot = useCallback((shotId) => {
    const current = projectRef.current;
    const index = current?.shots?.findIndex((shot) => shot.id === shotId) ?? -1;
    if (!current || index < 0 || !current.shots[index].skipped) return;
    const next = {
      ...invalidateDramaFilm(current),
      shots: current.shots.map((shot) => (
        shot.id === shotId ? { ...shot, skipped: false, status: "draft" } : shot
      )),
    };
    commitDramaSnapshot(next);
    toast(t("已恢复第 {n} 镜；点「生成短剧成片」即可补生成。", { n: index + 1 }), "success", 5600);
  }, [commitDramaSnapshot, projectRef, t]);

  return {
    continueDramaQueue,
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
  };
}
