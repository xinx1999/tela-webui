export const CREATOR_DRAFT_KEY = ["tela", "creator", "draft", "v2"].join(".");
export const CREATOR_DRAFT_DELAY_MS = 650;

const DRAFT_VERSION = 2;
const MAX_DRAFT_BYTES = 2_000_000;
const MAX_REFS = 64;
const MAX_LORAS = 256;

function storage() {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function sanitizeUpload(value) {
  if (!value || typeof value !== "object" || typeof value.path !== "string" || !value.path.trim()) return null;
  const url = typeof value.url === "string" && !value.url.startsWith("blob:") ? value.url : "";
  return {
    path: value.path,
    url,
    name: typeof value.name === "string" ? value.name : "",
    kind: typeof value.kind === "string" ? value.kind : "image",
    ...(Number.isFinite(Number(value.width)) && Number(value.width) > 0 ? { width: Number(value.width) } : {}),
    ...(Number.isFinite(Number(value.height)) && Number(value.height) > 0 ? { height: Number(value.height) } : {}),
    ...(Number.isFinite(Number(value.duration)) && Number(value.duration) >= 0 ? { duration: Number(value.duration) } : {}),
  };
}

export function readCreatorDraft(defaults) {
  const store = storage();
  if (!store) return null;
  try {
    const raw = store.getItem(CREATOR_DRAFT_KEY);
    if (!raw || raw.length > MAX_DRAFT_BYTES) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== DRAFT_VERSION || !parsed.creative || typeof parsed.creative !== "object") return null;

    const creative = {};
    for (const key of Object.keys(defaults)) {
      if (Object.prototype.hasOwnProperty.call(parsed.creative, key)) {
        creative[key] = parsed.creative[key];
      }
    }
    const loras = Array.isArray(parsed.loras)
      ? parsed.loras
        .filter((entry) => Array.isArray(entry) && typeof entry[0] === "string" && entry[1] && typeof entry[1] === "object")
        .slice(0, MAX_LORAS)
        .map(([path, value]) => [path, {
          checked: Boolean(value.checked),
          strength: Number.isFinite(Number(value.strength)) ? Number(value.strength) : 1,
          modifier: typeof value.modifier === "string" ? value.modifier : "",
        }])
      : [];
    const refs = Array.isArray(parsed.refs)
      ? parsed.refs.map(sanitizeUpload).filter(Boolean).slice(0, MAX_REFS)
      : [];
    const step = Math.min(5, Math.max(1, Math.round(Number(parsed.step) || 1)));
    return {
      creative,
      loras,
      refs,
      firstFrame: sanitizeUpload(parsed.firstFrame),
      lastFrame: sanitizeUpload(parsed.lastFrame),
      step,
    };
  } catch {
    return null;
  }
}

export function serializeCreatorDraft({ creative, loras, refs, firstFrame, lastFrame, step }) {
  const safeCreative = {};
  for (const [key, value] of Object.entries(creative || {})) {
    if (typeof value === "function" || typeof value === "symbol") continue;
    safeCreative[key] = value;
  }
  try {
    return JSON.stringify({
      version: DRAFT_VERSION,
      creative: safeCreative,
      loras: Array.from(loras || []).slice(0, MAX_LORAS),
      refs: (Array.isArray(refs) ? refs : []).map(sanitizeUpload).filter(Boolean).slice(0, MAX_REFS),
      firstFrame: sanitizeUpload(firstFrame),
      lastFrame: sanitizeUpload(lastFrame),
      step: Math.min(5, Math.max(1, Math.round(Number(step) || 1))),
    });
  } catch {
    return "";
  }
}

export function writeCreatorDraft(snapshot) {
  if (!snapshot || snapshot.length > MAX_DRAFT_BYTES) return false;
  try {
    storage()?.setItem(CREATOR_DRAFT_KEY, snapshot);
    return true;
  } catch {
    return false;
  }
}

export function clearCreatorDraft() {
  try {
    storage()?.removeItem(CREATOR_DRAFT_KEY);
  } catch {
    // 隐私模式或存储被禁用时保持纯内存表单。
  }
}
