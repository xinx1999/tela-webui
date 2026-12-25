import { useEffect, useMemo } from "react";
import { FINAL_JOB_STATUSES } from "./canvasNodeStatus.js";

/** 把 SSE 推来的 jobs 收敛到画布节点状态与 jobById 查询表。 */
export function useCanvasJobsSync({ jobs, projectRef, mutateProject }) {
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
      if (!node.job_id || FINAL_JOB_STATUSES.has(node.job_status)) return node;
      const job = jobById.get(node.job_id);
      if (!job) return node;
      if (FINAL_JOB_STATUSES.has(job.status)) {
        changed = true;
        if (job.status === "completed" && job.output_url) {
          const media = node.type === "video" ? "video" : "image";
          return {
            ...node,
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
        return {
          ...node,
          job_status: job.status,
          error: job.error || (job.status === "canceled" ? "已取消" : "生成失败"),
        };
      }
      const nextStatus = job.status === "running" ? "running" : "queued";
      if (node.job_status === nextStatus) return node;
      changed = true;
      return { ...node, job_status: nextStatus };
    });
    if (changed) mutateProject({ ...current, nodes }, { record: false });
  }, [jobById, mutateProject, projectRef]);

  return jobById;
}
