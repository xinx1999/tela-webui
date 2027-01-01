import { useEffect, useMemo } from "react";
import { FINAL_JOB_STATUSES } from "./canvasNodeStatus.js";

/** 把任务状态与产出收敛到节点（首次收敛与跟随二采任务共用同一套规则）。 */
function applyJobToNode(node, job, jobId) {
  if (job.status === "completed" && job.output_url) {
    const media = node.type === "video" ? "video" : "image";
    return {
      ...node,
      job_id: jobId,
      job_status: "completed",
      error: "",
      asset: {
        kind: "job",
        media,
        path: "",
        url: job.output_url,
        name: job.title || `${job.id}${job.output_extension || ""}`,
        source_job_id: job.id,
      },
    };
  }
  if (FINAL_JOB_STATUSES.has(job.status)) {
    return {
      ...node,
      job_id: jobId,
      job_status: job.status,
      error: job.error || (job.status === "canceled" ? "已取消" : "生成失败"),
    };
  }
  const nextStatus = job.status === "running" ? "running" : "queued";
  if (node.job_status === nextStatus && node.job_id === jobId) return node;
  return { ...node, job_id: jobId, job_status: nextStatus };
}

/** 把 SSE 推来的 jobs 收敛到画布节点状态与 jobById 查询表。 */
export function useCanvasJobsSync({ jobs, projectRef, project, mutateProject }) {
  const jobById = useMemo(() => {
    const map = new Map();
    for (const job of jobs || []) {
      if (job?.id) map.set(job.id, job);
    }
    return map;
  }, [jobs]);

  useEffect(() => {
    const current = projectRef.current;
    if (!current?.nodes?.length) return;
    let changed = false;
    const nodes = current.nodes.map((node) => {
      if (!node.job_id) return node;
      const job = jobById.get(node.job_id);
      if (!job) return node;
      // 一采预览在其它入口（作品库 / 创作台）被精修后，卡片改跟二采任务，自动切到精修成片。
      const refinedId = String(job.refined_job_id || "");
      if (job.preview_state === "refined" && refinedId && refinedId !== node.job_id) {
        const refined = jobById.get(refinedId);
        if (!refined) return node;
        const next = applyJobToNode(node, refined, refinedId);
        if (next !== node) changed = true;
        return next;
      }
      if (FINAL_JOB_STATUSES.has(node.job_status)) return node;
      if (FINAL_JOB_STATUSES.has(job.status)) {
        changed = true;
        return applyJobToNode(node, job, node.job_id);
      }
      const nextStatus = job.status === "running" ? "running" : "queued";
      if (node.job_status === nextStatus) return node;
      changed = true;
      return { ...node, job_status: nextStatus };
    });
    if (changed) mutateProject({ ...current, nodes }, { record: false });
  }, [jobById, mutateProject, project, projectRef]);

  return jobById;
}
