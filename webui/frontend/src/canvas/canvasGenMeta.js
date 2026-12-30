// 画布节点生成元数据与重试溯源：保存每次成功提交的完整快照，重试严格按快照重发，
// 并在发送前校验参考素材是否仍可访问，绝不因上游变化静默降级（如丢参考图变文生视频）。
import { canvasRefRole } from "./canvasModel.js";

export const GEN_META_MAX_INPUTS = 16;

export function snapshotInputsFromImages(assets, nodeIds, targetType, videoMode) {
  return (assets || []).slice(0, GEN_META_MAX_INPUTS).map((asset, index) => ({
    node_id: String(nodeIds?.[index] || ""),
    name: String(asset?.name || "") || basename(asset?.path || asset?.url || ""),
    url: String(asset?.url || ""),
    path: String(asset?.path || ""),
    role: canvasRefRole(index, targetType, videoMode),
  }));
}

function basename(value) {
  return String(value || "").split(/[\\/]/).pop() || "";
}

export function buildGenMeta({ payload, jobId, inputs = [], submittedAt = "" }) {
  return {
    schema: 1,
    job_id: String(jobId || ""),
    submitted_at: submittedAt || new Date().toISOString(),
    prompt: String(payload?.prompt || ""),
    mode: String(payload?.mode || ""),
    checkpoint: String(payload?.checkpoint || ""),
    width: Number(payload?.width) || 0,
    height: Number(payload?.height) || 0,
    steps: Number(payload?.steps) || 0,
    payload: JSON.parse(JSON.stringify(payload || {})),
    inputs: (inputs || []).slice(0, GEN_META_MAX_INPUTS).map((item) => ({ ...item })),
  };
}

/** 重试前逐个校验快照里的参考素材：必须有 path，且若有 url 时服务端 HEAD 返回 200。 */
export async function findMissingGenMetaInputs(meta, fetchImpl = globalThis.fetch) {
  const inputs = Array.isArray(meta?.inputs) ? meta.inputs : [];
  const results = await Promise.all(inputs.map(async (input) => {
    const label = input?.name || input?.url || input?.path || "未命名素材";
    if (!input?.path) return label;
    if (!input?.url || typeof fetchImpl !== "function") return "";
    try {
      const response = await fetchImpl(input.url, { method: "HEAD", cache: "no-store" });
      return response?.ok ? "" : label;
    } catch {
      return label;
    }
  }));
  return results.filter(Boolean);
}

/** 按快照原样重建提交载荷（深拷贝），seed 保持 -1 随机。 */
export function buildRetryPayload(meta, translate = (value) => value) {
  if (!meta || typeof meta !== "object" || !meta.payload || typeof meta.payload !== "object") {
    throw new Error(translate("这张卡片还没有可重试的生成记录。"));
  }
  const payload = JSON.parse(JSON.stringify(meta.payload));
  payload.seed = -1;
  return payload;
}

/** 当前上游图片与快照参考图是否一致（按 path 列表比较），用于面板提示。 */
export function isGenMetaInputsStale(meta, currentPaths = []) {
  if (!meta?.inputs) return false;
  const snapshotPaths = meta.inputs.map((item) => item.path).filter(Boolean);
  const current = (currentPaths || []).filter(Boolean);
  if (snapshotPaths.length !== current.length) return true;
  return snapshotPaths.some((value, index) => value !== current[index]);
}
