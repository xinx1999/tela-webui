export async function api(path, options = {}) {
  const response = await fetch(path, { cache: "no-store", ...options });
  let payload;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const message = payload && payload.error ? payload.error : `请求失败（HTTP ${response.status}）`;
    throw new Error(message);
  }
  return payload;
}

export function postJson(path, body) {
  return api(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body ?? {}),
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

export function toast(message, kind = "success", duration = 4200) {
  const stack = document.getElementById("toastStack");
  if (!stack) return;
  const item = document.createElement("div");
  item.className = "toast";
  item.textContent = message;
  item.dataset.kind = kind;
  stack.appendChild(item);
  window.setTimeout(() => {
    item.style.opacity = "0";
    item.style.transform = "translateY(6px)";
    item.style.transition = "opacity .2s ease, transform .2s ease";
    window.setTimeout(() => item.remove(), 220);
  }, duration);
}
