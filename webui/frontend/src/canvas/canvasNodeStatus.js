export const FINAL_JOB_STATUSES = new Set(["completed", "failed", "canceled", "interrupted"]);
export const JOB_STATUS_LABELS = {
  queued: "排队中",
  running: "生成中",
  pending: "等待中",
};

export function sourceJobIdOf(node) {
  if (!node) return "";
  if (node.job_id) return node.job_id;
  if (node.asset?.source_job_id) return node.asset.source_job_id;
  const match = String(node.asset?.url || "").match(/\/api\/jobs\/([^/]+)\/output/);
  return match ? decodeURIComponent(match[1]) : "";
}

export function isJobActive(node, jobById) {
  if (!node?.job_id) return false;
  const status = jobById.get(node.job_id)?.status || node.job_status;
  return Boolean(status) && !FINAL_JOB_STATUSES.has(status);
}
