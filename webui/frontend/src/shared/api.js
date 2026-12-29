import { readStorage } from "./storage.js";
const DEFAULT_TIMEOUT_MS = 15_000;

// Backend LLM / model scan / network routes may legitimately take minutes.
// Keep the 15s guard for normal UI calls, but exempt long-running endpoints
// so the frontend does not abort a request the server is still processing.
const LONG_TIMEOUT_ROUTES = [
  ["/api/drama/ai-storyboard", 300_000],
  ["/api/drama/ai-draft", 600_000],
  ["/api/drama/ai-episode", 300_000],
  ["/api/ai/test", 120_000],
  ["/api/ai/models", 120_000],
  ["/api/ai/scan", 60_000],
  ["/api/settings", 120_000],
  ["/api/bootstrap", 60_000],
  ["/api/engine/upgrade", 60_000],
  ["/api/prompt/skills/import", 60_000],
  ["/api/model-requirements/start", 60_000],
  ["/api/free-vram", 60_000],
];

function timeoutForPath(path, fallback) {
  if (fallback !== undefined) return fallback;
  const url = String(path || "").split("?", 1)[0];
  for (const [prefix, ms] of LONG_TIMEOUT_ROUTES) {
    if (url === prefix || url.startsWith(`${prefix}/`)) return ms;
  }
  return DEFAULT_TIMEOUT_MS;
}

export async function api(path, options = {}) {
  const { signal, timeout, ...rest } = options;
  const effectiveTimeout = timeoutForPath(path, timeout);
  const controller = new AbortController();
  let timedOut = false;
  const timer = effectiveTimeout > 0
    ? setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, effectiveTimeout)
    : null;
  const onExternalAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener("abort", onExternalAbort, { once: true });
  }
  try {
    const response = await fetch(path, { cache: "no-store", ...rest, signal: controller.signal });
    let payload;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    if (!response.ok) {
      const message = payload && payload.error
        ? payload.error
        : (toastEnglish() ? `Request failed (HTTP ${response.status})` : `请求失败（HTTP ${response.status}）`);
      const error = new Error(message);
      error.status = response.status;
      error.payload = payload;
      throw error;
    }
    return payload;
  } catch (error) {
    if (timedOut) {
      throw new Error(toastEnglish()
        ? `Request timed out after ${Math.round(effectiveTimeout / 1000)}s. Please retry.`
        : `请求超时（${Math.round(effectiveTimeout / 1000)} 秒），请重试。`, { cause: error });
    }
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onExternalAbort);
  }
}

export function postJson(path, body, options = {}) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
    ...options,
  });
}

export function thumbUrl(jobId, width = 360) {
  const id = String(jobId || "").trim();
  if (!id) return "";
  return `/api/thumb?job=${encodeURIComponent(id)}&w=${Number(width) || 360}`;
}

export function formatBytes(bytes) {
  const value = Number(bytes || 0);
  if (!value) return "";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let size = value;
  let unit = 0;
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024;
    unit += 1;
  }
  return `${size >= 100 ? size.toFixed(0) : size.toFixed(1)} ${units[unit]}`;
}

export function basename(path) {
  const normalized = String(path || "").replaceAll("\\", "/");
  const index = normalized.lastIndexOf("/");
  return index >= 0 ? normalized.slice(index + 1) : normalized;
}

export function uploadPreviewUrl(path, explicitUrl = "") {
  const url = String(explicitUrl || "").trim();
  if (url) return url;
  const normalized = String(path || "").replaceAll("\\", "/");
  if (!/(^|\/)uploads\//i.test(normalized)) return "";
  const name = basename(normalized);
  return name ? `/api/uploads/${encodeURIComponent(name)}` : "";
}

export function shortName(value, max = 30) {
  const full = basename(value);
  if (!full || full.length <= max) return full;
  const dot = full.lastIndexOf(".");
  const ext = dot > 0 ? full.slice(dot) : "";
  const stem = dot > 0 ? full.slice(0, dot) : full;
  const budget = Math.max(8, max - ext.length - 1);
  const head = Math.max(4, Math.ceil(budget * 0.58));
  const tail = Math.max(3, budget - head);
  return `${stem.slice(0, head)}…${stem.slice(-tail)}${ext}`;
}

export function parseAspect(value) {
  const parts = String(value || "9:16").split(":").map(Number);
  if (parts.length !== 2 || !parts[0] || !parts[1]) return 9 / 16;
  return parts[0] / parts[1];
}

export function alignedResolution(aspectValue, megapixels) {
  const ratio = parseAspect(aspectValue);
  const targetArea = Number(megapixels) * 1_000_000;
  const idealWidth = Math.sqrt(targetArea * ratio);
  let best = { width: 1056, height: 1888, area: 1056 * 1888 };
  const start = Math.max(2, Math.round((idealWidth - 384) / 32));
  const end = Math.round((idealWidth + 384) / 32);
  for (let index = start; index <= end; index += 1) {
    const width = index * 32;
    if (width < 64) continue;
    const height = Math.max(64, Math.round(width / ratio / 32) * 32);
    const area = width * height;
    const ratioError = Math.abs(width / height - ratio);
    const score = Math.abs(area - targetArea) + ratioError * targetArea * 0.85;
    const bestRatioError = Math.abs(best.width / best.height - ratio);
    const bestScore = Math.abs(best.area - targetArea) + bestRatioError * targetArea * 0.85;
    if (score < bestScore) best = { width, height, area };
  }
  return { width: best.width, height: best.height };
}

export function align32(value) {
  return Math.round(value / 32) * 32;
}

export function alignFramesUp(value) {
  const numeric = Math.max(1, Math.round(Number(value) || 1));
  if (numeric <= 5) return 5;
  return 17 * Math.ceil((numeric - 5) / 17) + 5;
}

export function nearestAlignedFrames(value) {
  const numeric = Math.max(5, Math.round(Number(value) || 5));
  const up = alignFramesUp(numeric);
  const down = Math.max(5, up - 17);
  return numeric - down <= up - numeric ? down : up;
}

export const H3_FPS = 24;
export const H3_MAX_SINGLE_PASS_FRAMES = 532;
export const H3_RECOMMENDED_WINDOW_FRAMES = 209;
export const H3_DEFAULT_WINDOW_OVERLAP = 39;

export function countPromptBeats(prompt) {
  const text = String(prompt || "");
  if (!text.includes("||")) return 1;
  return Math.max(1, text.split("||").filter((part) => part.trim()).length);
}

export function recommendedLongVideoBeats(frames) {
  const value = Number(frames) || 1;
  if (value <= H3_RECOMMENDED_WINDOW_FRAMES) return 1;
  const stride = H3_RECOMMENDED_WINDOW_FRAMES - H3_DEFAULT_WINDOW_OVERLAP;
  return Math.max(
    2,
    1 + Math.ceil((value - H3_RECOMMENDED_WINDOW_FRAMES) / stride)
  );
}

export const SAMPLERS = [
  ["lcm", "LCM · 快速"],
  ["euler", "Euler · 稳定"],
  ["piflow", "PiFlow · 蒸馏"],
  ["res_multistep", "Res Multistep"],
  ["res_2s", "Res 2S"],
  ["er_sde", "ER SDE"],
  ["euler_ancestral", "Euler Ancestral"],
  ["dpmpp_2m", "DPM++ 2M"],
  ["dpmpp_2m_sde", "DPM++ 2M SDE"],
  ["dpmpp_3m_sde", "DPM++ 3M SDE"],
];

export const UPSCALER_PRESETS = [
  {
    value: "relayvsr",
    label: "RelayVSR · 快速",
    hint: "低显存、速度快，适合 8 GB 显卡和批量视频。",
    family: "relayvsr",
  },
  {
    value: "seedvr2",
    label: "SeedVR2 3B · 细节",
    hint: "皮肤、织物与纹理更强，时间稳定性好。",
    family: "seedvr2",
  },
  {
    value: "seedvr2-7b",
    label: "SeedVR2 7B · 最高质量",
    hint: "质量最高但显存压力大；8 GB 显卡只建议短片段测试。",
    family: "seedvr2",
  },
];

export const ASPECTS = [
  ["9:16", "9:16 · 竖屏"],
  ["16:9", "16:9 · 横屏"],
  ["1:1", "1:1 · 方形"],
  ["4:3", "4:3 · 经典"],
  ["3:4", "3:4 · 竖版"],
  ["3:2", "3:2 · 摄影"],
  ["2:3", "2:3 · 人像"],
  ["21:9", "21:9 · 宽银幕"],
];

export const VIDEO_MEGAPIXELS = [
  ["1", "1.0 MP"],
  ["1.5", "1.5 MP"],
  ["2", "2.0 MP"],
  ["4", "4.0 MP"],
  ["8", "8.0 MP"],
  ["16", "16.0 MP"],
];

export const IMAGE_MEGAPIXELS = [
  ["2", "2.0 MP"],
  ["4", "4.0 MP"],
  ["6", "6.0 MP"],
  ["8", "8.0 MP"],
  ["16", "16.0 MP"],
];

export const DEFAULT_VIDEO_MEGAPIXELS = "1";
export const DEFAULT_IMAGE_MEGAPIXELS = "4";

export function megapixelOptionsForMode(mode) {
  return mode === "image" ? IMAGE_MEGAPIXELS : VIDEO_MEGAPIXELS;
}

export function defaultMegapixelsForMode(mode) {
  return mode === "image" ? DEFAULT_IMAGE_MEGAPIXELS : DEFAULT_VIDEO_MEGAPIXELS;
}

// 视频类模式默认使用最省资源的 INT8 视频 VAE 解码（与 Tela-H3-Studio 默认一致）。
// 图片创作不使用视频 VAE 解码，需剥离该项；显式指定的 vae-video-dec= 值优先保留。
export const DEFAULT_VIDEO_DECODE_QUANT = "vae-video-dec=int8";

export function withDefaultVideoDecodeQuant(quant, mode) {
  const parts = String(quant || "").split(/\s+/).filter(Boolean);
  const kept = parts.filter((item) => !item.toLowerCase().startsWith("vae-video-dec="));
  if (mode === "image") return kept.join(" ");
  const explicit = parts.find((item) => item.toLowerCase().startsWith("vae-video-dec="));
  return [...kept, explicit || DEFAULT_VIDEO_DECODE_QUANT].join(" ");
}

export function usesImageBuiltinSchedule(
  mode,
  steps,
  sampler = "euler",
  knots = "",
  shift = "",
) {
  return mode === "image"
    && Math.max(1, Math.round(Number(steps) || 6)) === 6
    && String(sampler || "euler") === "euler"
    && !String(knots || "").trim()
    && !String(shift || "").trim();
}

export function normalizeMegapixels(mode, value) {
  const options = megapixelOptionsForMode(mode);
  const text = String(value ?? "").trim();
  const numeric = Number(text);
  const matched = options.find(([option]) => (
    option === text || (Number.isFinite(numeric) && Number(option) === numeric)
  ));
  return matched ? matched[0] : defaultMegapixelsForMode(mode);
}

export const STATUS_LABELS = {
  queued: "排队",
  running: "生成中",
  completed: "完成",
  failed: "失败",
  canceled: "已取消",
  interrupted: "中断",
};

const TOAST_MAX_VISIBLE = 3;
const toastQueue = [];
let toastExpanded = false;

const TOAST_PREFIXES = {
  zh: { success: "成功", warning: "警告", error: "错误", info: "信息" },
  en: { success: "Success", warning: "Warning", error: "Error", info: "Info" },
};

function toastEnglish() {
  try {
    const saved = readStorage("tela.lang") || readStorage("tela.ui.language") || "";
    return saved.trim().toLowerCase() === "en" || saved.trim().toLowerCase().startsWith("en-");
  } catch {
    return false;
  }
}

function toastCopy(key) {
  const lang = toastEnglish() ? "en" : "zh";
  if (key === "close") return lang === "en" ? "Dismiss notification" : "关闭提示";
  if (key === "more") return (n) => (lang === "en" ? `${n} more notifications` : `还有 ${n} 条提示`);
  if (key === "showAll") return lang === "en" ? "Show all" : "展开全部";
  if (key === "collapse") return lang === "en" ? "Collapse" : "收起";
  return TOAST_PREFIXES[lang][key] || TOAST_PREFIXES[lang].info;
}

function getToastStack() {
  if (typeof document === "undefined") return null;
  let stack = document.getElementById("toastStack");
  if (!stack) {
    stack = document.createElement("div");
    stack.id = "toastStack";
    stack.className = "toast-stack";
    document.body.appendChild(stack);
  }
  return stack;
}

function stopToastTimer(entry) {
  if (entry.timer) {
    clearTimeout(entry.timer);
    entry.timer = null;
  }
  if (entry.startedAt && entry.remaining > 0) {
    entry.remaining = Math.max(400, entry.remaining - (Date.now() - entry.startedAt));
  }
  entry.startedAt = 0;
}

function startToastTimer(entry) {
  if (entry.duration <= 0 || entry.timer) return;
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => dismissToast(entry.id), entry.remaining);
}

function dismissToast(id) {
  const index = toastQueue.findIndex((entry) => entry.id === id);
  if (index < 0) return;
  const [entry] = toastQueue.splice(index, 1);
  stopToastTimer(entry);
  renderToasts();
}

function renderToasts() {
  const stack = getToastStack();
  if (!stack) return;
  stack.replaceChildren();
  const visible = toastExpanded ? toastQueue : toastQueue.slice(0, TOAST_MAX_VISIBLE);
  const hiddenCount = toastQueue.length - visible.length;

  visible.forEach((entry, index) => {
    const item = document.createElement("div");
    item.className = "toast";
    item.dataset.kind = entry.kind;
    if (entry.kind === "error") item.setAttribute("role", "alert");
    else     item.setAttribute("aria-live", "polite");

    const prefix = document.createElement("strong");
    prefix.className = "toast-kind";
    prefix.textContent = `${toastCopy(entry.kind)} · `;
    item.appendChild(prefix);

    const text = document.createElement("span");
    text.className = "toast-message";
    text.textContent = entry.message;
    item.appendChild(text);

    const close = document.createElement("button");
    close.type = "button";
    close.className = "toast-close";
    close.setAttribute("aria-label", toastCopy("close"));
    close.textContent = "✕";
    close.addEventListener("click", () => dismissToast(entry.id));
    item.appendChild(close);

    const pause = () => {
      stopToastTimer(entry);
      item.style.opacity = "1";
    };
    const resume = () => startToastTimer(entry);
    item.addEventListener("mouseenter", pause);
    item.addEventListener("mouseleave", resume);
    item.addEventListener("focusin", pause);
    item.addEventListener("focusout", resume);
    stack.appendChild(item);
  });

  // All queued toasts auto-dismiss, including ones folded into "还有 N 条提示".
  toastQueue.forEach(startToastTimer);

  if (hiddenCount > 0) {
    const summary = document.createElement("button");
    summary.type = "button";
    summary.className = "toast-collapse";
    summary.textContent = toastCopy("more")(hiddenCount);
    summary.title = toastCopy("showAll");
    summary.addEventListener("click", () => {
      toastExpanded = !toastExpanded;
      renderToasts();
    });
    stack.appendChild(summary);
  } else if (toastExpanded && toastQueue.length > TOAST_MAX_VISIBLE) {
    const collapse = document.createElement("button");
    collapse.type = "button";
    collapse.className = "toast-collapse";
    collapse.textContent = toastCopy("collapse");
    collapse.addEventListener("click", () => {
      toastExpanded = false;
      renderToasts();
    });
    stack.appendChild(collapse);
  }
}

let toastSeq = 0;

export function toast(message, kind = "success", duration) {
  const text = String(message ?? "").trim();
  if (!text || typeof document === "undefined") return;
  const safeKind = ["success", "warning", "error", "info"].includes(kind) ? kind : "info";
  const ms = Number(duration);
  const resolvedDuration = Number.isFinite(ms) && ms > 0
    ? ms
    : (safeKind === "error" ? 4500 : 2400);
  // Same message again: refresh the existing toast instead of stacking duplicates.
  const existing = toastQueue.find((entry) => entry.kind === safeKind && entry.message === text);
  if (existing) {
    stopToastTimer(existing);
    existing.duration = resolvedDuration;
    existing.remaining = resolvedDuration;
    startToastTimer(existing);
    renderToasts();
    return;
  }
  const entry = {
    id: ++toastSeq,
    message: text,
    kind: safeKind,
    duration: resolvedDuration,
    remaining: resolvedDuration,
    startedAt: 0,
    timer: null,
  };
  toastQueue.push(entry);
  if (toastQueue.length > 24) {
    const dropped = toastQueue.shift();
    stopToastTimer(dropped);
  }
  renderToasts();
}

/** Merge multiple batch results into a single toast instead of spamming the stack. */
export function toastMerge(items, kind = "success") {
  const messages = (Array.isArray(items) ? items : [items])
    .map((item) => (typeof item === "string" ? item : item?.message))
    .filter(Boolean);
  if (!messages.length) return;
  if (messages.length === 1) return toast(messages[0], kind);
  const en = toastEnglish();
  const head = en ? `${messages.length} items: ` : `已完成 ${messages.length} 项：`;
  const preview = messages.slice(0, 3).join(en ? "; " : "；");
  return toast(`${head}${preview}${messages.length > 3 ? "…" : ""}`, kind);
}

/** One toast for a batch of successes/failures. */
export function toastBatch(count, failures = []) {
  const failed = Array.isArray(failures) ? failures.length : 0;
  const total = Math.max(0, Number(count) || 0);
  const ok = Math.max(0, total - failed);
  const en = toastEnglish();
  if (failed > 0) {
    const head = en ? `${ok} succeeded, ${failed} failed` : `成功 ${ok} 项，失败 ${failed} 项`;
    const detail = Array.isArray(failures) && failures.length
      ? `：${failures.slice(0, 2).map((f) => (typeof f === "string" ? f : f?.message)).filter(Boolean).join(en ? "; " : "；")}`
      : "";
    return toast(`${head}${detail}`, "error", 6000);
  }
  return toast(en ? `Completed ${total} items.` : `已完成 ${total} 项。`, "success");
}
