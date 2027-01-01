import { api, basename, postJson, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  addEdge,
  createCanvasNode,
  orderedUpstreamImageNodes,
  patchCanvasNode,
  upstreamPrompt,
} from "./canvasModel.js";
import { resolveCanvasMentions } from "./canvasMentions.js";
import {
  buildGenMeta,
  buildRetryPayload,
  findMissingGenMetaInputs,
  snapshotInputsFromImages,
} from "./canvasGenMeta.js";
import {
  CANVAS_DEFAULT_STEPS,
  CANVAS_VIDEO_REF_LIMIT,
  buildCanvasImagePayload,
  buildCanvasUpscalePayload,
  buildCanvasVideoPayload,
  canUpscaleAsset,
  canvasJobDisplayTitle,
  normalizeCanvasMegapixels,
  resolveCanvasVideoMode,
} from "./canvasPayload.js";
import { isJobActive, sourceJobIdOf } from "./canvasNodeStatus.js";
import { writeLastOptions } from "./canvasStorage.js";

/**
 * 画布节点生成：打开生成面板、图片/视频提交、按快照重试、超分、取消与复用任务。
 *
 * 从 CanvasPage 抽出的逻辑块；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasGeneration({
  projectRef,
  selectedIdsRef,
  selectedEdgeIdRef,
  submittingRef,
  lastOptionsRef,
  setGenNodeId,
  setSelectedIds,
  setSelectedEdgeId,
  setBusyNodeId,
  jobById,
  mutateProject,
  flushPendingSave,
  models,
  onReuseJob,
  onRefreshJobs,
  defaultNodeOptions,
}) {
  const { t } = useI18n();
  const rememberOptions = (type, options) => {
    if (type !== "image" && type !== "video") return;
    const stored = lastOptionsRef.current || {};
    const next = {
      ...stored,
      [type]: {
        checkpoint: options?.checkpoint || "",
        steps: options?.steps || "",
        aspect: options?.aspect || "",
        megapixels: options?.megapixels || "",
        seconds: options?.seconds || 5,
        gen_mode: options?.gen_mode || "",
      },
    };
    lastOptionsRef.current = next;
    writeLastOptions(next);
  };

  const openGeneration = (nodeId) => {
    const current = projectRef.current;
    if (!current) return;
    const node = current.nodes.find((item) => item.id === nodeId);
    if (!node) return;
    setGenNodeId(nodeId);
    setSelectedIds([nodeId]);
    selectedIdsRef.current = [nodeId];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    if (!String(node.prompt || "").trim()) {
      const inherited = upstreamPrompt(current.nodes, current.edges, nodeId);
      if (inherited) {
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { prompt: inherited }),
        } : previous), { record: false });
      }
    }
  };

  const ensureUploadAsset = async (asset, nodeId) => {
    if (asset?.kind === "upload" && asset.path && /(^|[\\/])uploads[\\/]/i.test(asset.path)) {
      return { asset, nodeId, adopted: false };
    }
    const jobId = asset?.source_job_id
      || String(asset?.url || "").match(/\/api\/jobs\/([^/]+)\/output/)?.[1]
      || "";
    if (!jobId) throw new Error(t("上游素材缺少可采用的源文件。"));
    const adopted = await postJson(`/api/jobs/${encodeURIComponent(jobId)}/adopt`, {});
    const next = {
      kind: "upload",
      media: asset?.media === "video" ? "video" : "image",
      path: adopted.path || "",
      url: adopted.url || asset?.url || "",
      name: adopted.name || asset?.name || basename(adopted.path || ""),
      source_job_id: jobId,
    };
    if (!next.path) throw new Error(t("采用上游素材失败：服务端没有返回文件路径。"));
    if (nodeId) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: previous.nodes.map((node) => (
          node.id === nodeId ? { ...node, asset: next } : node
        )),
      } : previous), { record: false });
    }
    return { asset: next, nodeId, adopted: true };
  };

  const updateGenPrompt = (nodeId, value, nextMentions) => {
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: patchCanvasNode(previous.nodes, nodeId, (node) => ({
        prompt: value,
        ...(nextMentions !== undefined ? {
          options: { ...(node.options || {}), mentions: nextMentions },
        } : {}),
      })),
    } : previous), { record: false });
  };

  const updateGenOption = (nodeId, patch) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (target && (target.type === "image" || target.type === "video")) {
      rememberOptions(target.type, { ...(target.options || {}), ...patch });
    }
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: patchCanvasNode(previous.nodes, nodeId, (node) => ({
        options: { ...(node.options || {}), ...patch },
      })),
    } : previous));
  };

  const resolveImageAssetsForNodes = async (imageNodes, limit = 8) => {
    const assets = [];
    const nodeIds = [];
    for (const node of (imageNodes || []).slice(0, limit)) {
      const upgraded = await ensureUploadAsset(node.asset, node.id);
      assets.push(upgraded.asset);
      nodeIds.push(node.id);
    }
    return { assets, nodeIds };
  };

  const submitGeneration = async (nodeId) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (!current || !target || submittingRef.current) return;
    if (isJobActive(target, jobById)) {
      toast(t("这张卡片的任务还在运行中，完成或停止后再生成。"), "warning", 3600);
      return;
    }
    const upstreamImageNodes = orderedUpstreamImageNodes(
      current.nodes,
      current.edges,
      nodeId,
      target.options?.ref_order
    );
    const rawGenMode = target.options?.gen_mode || "";
    const baseVideoMode = resolveCanvasVideoMode(rawGenMode, upstreamImageNodes.length);
    const mentionResult = resolveCanvasMentions({
      prompt: String(target.prompt || ""),
      mentions: target.options?.mentions,
      nodes: current.nodes,
      edges: current.edges,
      nodeId,
      targetType: target.type,
      videoMode: baseVideoMode,
    });
    const promptText = mentionResult.prompt || upstreamPrompt(current.nodes, current.edges, nodeId);
    if (!promptText) {
      toast(t("请先填写提示词，或连接一个上游文本卡片。"), "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const groupTitle = current.nodes.find(
        (node) => node.type === "group" && (node.group_members || []).includes(nodeId)
      )?.title || "";
      const displayTitle = canvasJobDisplayTitle(current.title, target.title, {
        groupTitle,
        nodeType: target.type,
      });
      if (mentionResult.ignoredTokens.length) {
        const detail = mentionResult.ignoredTokens
          .slice(0, 3)
          .map((item) => t("{token}（{reason}）", { token: item.token, reason: t(item.reason) }))
          .join(t("、"));
        toast(t("部分 @ 引用未参与本次生成，已忽略：{detail}", { detail }), "warning", 5200);
      }
      if (target.type === "image") {
        const imageNodes = mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes;
        const { assets: images, nodeIds } = await resolveImageAssetsForNodes(imageNodes, 8);
        const refs = images.map((asset) => ({
          path: asset.path,
          name: asset.name || basename(asset.path),
          kind: "image",
        }));
        const payload = buildCanvasImagePayload({
          models,
          prompt: promptText,
          displayTitle,
          refs,
          aspect: target.options?.aspect || "1:1",
          megapixels: normalizeCanvasMegapixels("image", target.options?.megapixels),
          checkpoint: target.options?.checkpoint || "",
          steps: target.options?.steps || CANVAS_DEFAULT_STEPS,
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { prompt: promptText, error: "" }),
        } : previous), { record: false });
        const job = await postJson("/api/jobs", payload);
        const genMeta = buildGenMeta({
          payload,
          jobId: job.id,
          inputs: snapshotInputsFromImages(images, nodeIds, "image", payload.mode),
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            job_id: job.id,
            job_status: job.status || "queued",
            error: "",
            gen_meta: genMeta,
          }),
        } : previous), { record: false });
        toast(t("图片任务 {id} 已加入队列。", { id: job.id }), "success", 4200);
      } else if (target.type === "video") {
        const effectiveGenMode = mentionResult.hasExplicitImages ? mentionResult.videoMode : rawGenMode;
        // 多图参考收集全部参与图片作 --ref；其余模式沿用首帧/首尾帧（只需前两张）。
        const limit = effectiveGenMode === "ref2va" ? CANVAS_VIDEO_REF_LIMIT : 2;
        const imageNodes = mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes;
        const { assets: images, nodeIds } = await resolveImageAssetsForNodes(imageNodes, limit);
        const firstFrame = images[0]?.path || "";
        const lastFrame = images[1]?.path || "";
        const refs = effectiveGenMode === "ref2va"
          ? images.map((asset) => ({ path: asset.path, name: asset.name || basename(asset.path), kind: "image" }))
          : [];
        const payload = buildCanvasVideoPayload({
          models,
          prompt: promptText,
          displayTitle,
          firstFrame,
          lastFrame,
          refs,
          genMode: effectiveGenMode,
          aspect: target.options?.aspect || "16:9",
          megapixels: normalizeCanvasMegapixels("video", target.options?.megapixels),
          seconds: target.options?.seconds || 5,
          checkpoint: target.options?.checkpoint || "",
          steps: target.options?.steps || CANVAS_DEFAULT_STEPS,
          previewRefine: Boolean(target.options?.preview_refine),
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            prompt: promptText,
            error: "",
            options: {
              ...(previous.nodes.find((item) => item.id === nodeId)?.options || {}),
              video_mode: payload.mode,
            },
            auto_upscale_spawned: false,
          }),
        } : previous), { record: false });
        const job = await postJson("/api/jobs", payload);
        const genMeta = buildGenMeta({
          payload,
          jobId: job.id,
          inputs: snapshotInputsFromImages(images, nodeIds, "video", payload.mode),
        });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, {
            job_id: job.id,
            job_status: job.status || "queued",
            error: "",
            gen_meta: genMeta,
          }),
        } : previous), { record: false });
        toast(t("视频任务 {id} 已加入队列。", { id: job.id }), "success", 4200);
      }
    } catch (error) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, { error: error.message }),
      } : previous), { record: false });
      toast(t("提交失败：{error}", { error: t(error.message) }), "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  // 按上次提交快照重试：参考素材逐一确认仍可访问，绝不因当前连线变化而静默降级。
  const retryGeneration = async (nodeOrId) => {
    const current = projectRef.current;
    const nodeId = typeof nodeOrId === "string" ? nodeOrId : nodeOrId?.id;
    const target = current?.nodes.find((node) => node.id === nodeId);
    const meta = target?.gen_meta;
    if (!current || !target || !meta || submittingRef.current) {
      if (target && !meta) toast(t("这张卡片还没有可重试的生成记录，请先正常生成一次。"), "warning", 3200);
      return;
    }
    if (isJobActive(target, jobById)) {
      toast(t("这张卡片的任务还在运行中，完成或停止后再重试。"), "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const missing = await findMissingGenMetaInputs(meta);
      if (missing.length) {
        const detail = missing.slice(0, 3).map((name) => t(name)).join(t("、"))
          + (missing.length > 3 ? t(" 等 {n} 项", { n: missing.length }) : "");
        const message = t("无法按上次快照重试：以下参考素材已丢失或不可用（{detail}）。请重新上传或连线后再生成。", { detail });
        mutateProject((previous) => (previous ? {
          ...previous,
          nodes: patchCanvasNode(previous.nodes, nodeId, { error: message }),
        } : previous), { record: false });
        toast(message, "error", 7000);
        return;
      }
      const payload = buildRetryPayload(meta, t);
      const job = await postJson("/api/jobs", payload);
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, {
          job_id: job.id,
          job_status: job.status || "queued",
          error: "",
          auto_upscale_spawned: false,
          gen_meta: { ...meta, job_id: job.id, submitted_at: new Date().toISOString() },
        }),
      } : previous), { record: false });
      toast(t("已按上次提交快照重试，任务 {id} 已加入队列。", { id: job.id }), "success", 4200);
    } catch (error) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, { error: error.message }),
      } : previous), { record: false });
      toast(t("重试提交失败：{error}", { error: t(error.message) }), "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  const runUpscale = async (nodeId, { allowAuto = false } = {}) => {
    const current = projectRef.current;
    const target = current?.nodes.find((node) => node.id === nodeId);
    if (!current || !target || (!allowAuto && submittingRef.current)) return;
    if (!canUpscaleAsset(target.asset)) {
      if (!allowAuto) toast(t("这张卡片还没有可超分的图片或视频。"), "warning", 3600);
      return;
    }
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const upgraded = await ensureUploadAsset(target.asset, target.id);
      const payload = buildCanvasUpscalePayload({
        source: upgraded.asset.path,
        sourceName: upgraded.asset.name || basename(upgraded.asset.path),
        sourceUrl: upgraded.asset.url,
      });
      const job = await postJson("/api/jobs", payload);
      const latest = projectRef.current;
      const source = latest?.nodes.find((node) => node.id === nodeId) || target;
      const media = source.type === "video" || source.asset?.media === "video" ? "video" : "image";
      const child = createCanvasNode(
        media,
        Math.round(source.x + source.width + 90),
        Math.round(source.y),
        {
          title: t("超分 · {title}", { title: source.title || upgraded.asset.name || t("素材") }),
          job_id: job.id,
          job_status: job.status || "queued",
          options: {
            ...defaultNodeOptions(media),
            aspect: source.options?.aspect || (media === "image" ? "1:1" : "16:9"),
            seconds: source.options?.seconds || 5,
            video_mode: "t2va",
          },
        }
      );
      mutateProject((previous) => {
        if (!previous) return previous;
        const edges = addEdge(previous.edges, nodeId, child.id) || previous.edges;
        return { ...previous, nodes: [...previous.nodes, child], edges };
      });
      setSelectedIds([child.id]);
      selectedIdsRef.current = [child.id];
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
      setGenNodeId("");
      toast(t("超分任务 {id} 已加入队列，完成后会在新卡片显示结果。", { id: job.id }), "success", 4400);
    } catch (error) {
      toast(t("超分提交失败：{error}", { error: t(error.message) }), "error", 7000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  const cancelNodeJob = async (node) => {
    const jobId = node.job_id;
    if (!jobId) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, {});
      toast(t("已发送停止请求。"), "warning", 3000);
    } catch (error) {
      toast(t("停止失败：{error}", { error: t(error.message) }), "error", 6000);
    }
  };

  const reuseNodeJob = async (node) => {
    const jobId = sourceJobIdOf(node);
    if (!jobId) {
      toast(t("这张卡片没有关联的生成任务。"), "warning", 3200);
      return;
    }
    try {
      const job = jobById.get(jobId) || await api(`/api/jobs/${encodeURIComponent(jobId)}`);
      if (!job?.params) throw new Error(t("该任务没有可复用的参数快照。"));
      await flushPendingSave();
      onReuseJob?.(job);
    } catch (error) {
      toast(t("无法带入创作台：{error}", { error: t(error.message) }), "error", 6500);
    }
  };

  // 一采预览完成后的二采精修与丢弃：精修成功后卡片立即改跟新任务，成片由任务同步回填。
  const refinePreview = async (node) => {
    const nodeId = typeof node === "string" ? node : node?.id;
    const target = projectRef.current?.nodes?.find((item) => item.id === nodeId);
    const jobId = target?.job_id;
    if (!target || !jobId || submittingRef.current) return;
    submittingRef.current = true;
    setBusyNodeId(nodeId);
    try {
      const created = await postJson(`/api/jobs/${encodeURIComponent(jobId)}/refine`, { action: "refine" });
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, nodeId, {
          job_id: created.id,
          job_status: created.status || "queued",
          error: "",
          auto_upscale_spawned: false,
        }),
      } : previous), { record: false });
      toast(t("已提交二采精修任务。"), "success", 3200);
      onRefreshJobs?.();
    } catch (error) {
      toast(t(error.message), "error", 6000);
    } finally {
      submittingRef.current = false;
      setBusyNodeId("");
    }
  };

  const discardPreview = async (node) => {
    const nodeId = typeof node === "string" ? node : node?.id;
    const target = projectRef.current?.nodes?.find((item) => item.id === nodeId);
    const jobId = target?.job_id;
    if (!target || !jobId) return;
    try {
      await postJson(`/api/jobs/${encodeURIComponent(jobId)}/refine`, { action: "discard" });
      toast(t("已丢弃预览，一采潜变量已清理。"), "success", 3200);
      onRefreshJobs?.();
    } catch (error) {
      toast(t(error.message), "error", 6000);
    }
  };

  return {
    openGeneration,
    ensureUploadAsset,
    updateGenPrompt,
    updateGenOption,
    resolveImageAssetsForNodes,
    submitGeneration,
    retryGeneration,
    runUpscale,
    refinePreview,
    discardPreview,
    cancelNodeJob,
    reuseNodeJob,
  };
}
