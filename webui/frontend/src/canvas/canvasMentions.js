// 画布生成提示词的 @ 引用：token（如 @图1 / @文1）与上游节点 id 绑定，
// 提交时解析为引擎可理解的自然短语与有序参考图，避免依赖易漂移的静态编号。
import { upstreamNodeIds } from "./canvasModel.js";

export const MENTION_LIMIT = 16;
const TOKEN_PREFIX = { image: "@图", text: "@文" };

function escapeRegExp(value) {
  return String(value || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** 在光标前查找尚未闭合的 @ 片段；email（如 foo@bar）不触发。 */
export function findAtTrigger(text, caret) {
  const value = String(text || "");
  const pos = Number.isFinite(caret) ? Math.max(0, Math.min(value.length, caret)) : value.length;
  const head = value.slice(0, pos);
  const match = /([@＠])([^\s@＠，。、,.!?！？:：;；()（）]{0,12})$/.exec(head);
  if (!match) return null;
  const start = pos - match[0].length;
  const prev = start > 0 ? head[start - 1] : "";
  if (/[A-Za-z0-9]/.test(prev)) return null;
  return { start, end: pos, query: match[2] || "" };
}

function hasToken(prompt, token) {
  if (!token) return false;
  return new RegExp(`${escapeRegExp(token)}(?![0-9])`).test(String(prompt || ""));
}

/** 清理 prompt 中已经不存在的 token 绑定，并保证同一 token 只绑定一次。 */
export function pruneMentions(prompt, mentions) {
  const seen = new Set();
  const result = [];
  for (const item of Array.isArray(mentions) ? mentions : []) {
    if (!item || !item.token || !item.nodeId || seen.has(item.token)) continue;
    if (!hasToken(prompt, item.token)) continue;
    seen.add(item.token);
    result.push({
      token: String(item.token).slice(0, 24),
      nodeId: String(item.nodeId).slice(0, 80),
      kind: item.kind === "text" ? "text" : "image",
    });
    if (result.length >= MENTION_LIMIT) break;
  }
  return result;
}

/** 为节点分配一个当前未占用的短 token（同一节点已有效绑定时复用原 token）。 */
export function assignMentionToken(kind, nodeId, prompt, mentions) {
  const existing = (mentions || []).find((item) => item.nodeId === nodeId && item.kind === kind);
  if (existing && hasToken(prompt, existing.token)) return existing.token;
  const prefix = TOKEN_PREFIX[kind] || TOKEN_PREFIX.image;
  for (let index = 1; index <= 999; index += 1) {
    const candidate = `${prefix}${index}`;
    if ((mentions || []).some((item) => item.token === candidate)) continue;
    if (hasToken(prompt, candidate)) continue;
    return candidate;
  }
  return `${prefix}${Date.now() % 1000}`;
}

/** 把光标处的 @query 替换为 token，返回新文本与新光标位置。 */
export function insertMentionAt(text, caret, token) {
  const value = String(text || "");
  const pos = Number.isFinite(caret) ? Math.max(0, Math.min(value.length, caret)) : value.length;
  const trigger = findAtTrigger(value, pos);
  const start = trigger ? trigger.start : pos;
  const end = trigger ? trigger.end : pos;
  const after = value.slice(end);
  const needsSpace = after && /^\s/.test(after) ? "" : " ";
  const inserted = `${token}${needsSpace}`;
  const next = value.slice(0, start) + inserted + value.slice(end);
  return { text: next, caret: start + inserted.length };
}

/** 候选菜单过滤：query 为空返回全部；支持按名称或序号数字过滤。 */
export function filterAtCandidates(items, query) {
  const q = String(query || "").trim().toLowerCase();
  if (!q) return items;
  return items.filter((item) => (
    String(item.label || "").toLowerCase().includes(q)
    || String(item.hint || "").toLowerCase().includes(q)
    || String(item.token || "").toLowerCase().includes(q)
  ));
}

/**
 * 解析提示词中的 @ 引用：
 * - 有效图片引用非空时 → imageNodes 为显式引用的有序节点列表（未引用的其他上游图不混入）；
 * - 文本引用替换为上游文本正文；图片引用替换为首帧/尾帧/参考图 N；
 * - 失效引用（断连、删卡、无素材、空文本）从文本中剔除并记入 ignoredTokens。
 */
export function resolveCanvasMentions({
  prompt,
  mentions = [],
  nodes = [],
  edges = [],
  nodeId,
  targetType = "image",
  videoMode = "t2va",
}) {
  const byId = new Map((nodes || []).map((node) => [node.id, node]));
  const upstreamSet = new Set(upstreamNodeIds(edges || [], nodeId, nodes));
  const active = pruneMentions(prompt, mentions);

  const positioned = [];
  for (const item of active) {
    const match = new RegExp(`${escapeRegExp(item.token)}(?![0-9])`).exec(String(prompt || ""));
    if (match) positioned.push({ ...item, at: match.index });
  }
  positioned.sort((a, b) => a.at - b.at);

  const resolvedImages = [];
  const seenImageIds = new Set();
  const resolvedTexts = [];
  const ignoredTokens = [];
  const replacements = [];

  for (const item of positioned) {
    const node = byId.get(item.nodeId);
    if (!node || !upstreamSet.has(node.id)) {
      ignoredTokens.push({ token: item.token, reason: "卡片已删除或断开连线" });
      replacements.push({ token: item.token, text: "" });
      continue;
    }
    if (item.kind === "text" || node.type === "text") {
      const text = String(node.text || "").trim();
      if (node.type !== "text" || !text) {
        ignoredTokens.push({ token: item.token, reason: "文本卡片内容为空" });
        replacements.push({ token: item.token, text: "" });
        continue;
      }
      resolvedTexts.push(node);
      replacements.push({ token: item.token, text });
      continue;
    }
    const usable = node.type === "image" && node.asset?.media === "image" && Boolean(node.asset?.url);
    if (!usable) {
      ignoredTokens.push({ token: item.token, reason: "图片卡片还没有可用素材" });
      replacements.push({ token: item.token, text: "" });
      continue;
    }
    if (!seenImageIds.has(node.id)) {
      seenImageIds.add(node.id);
      resolvedImages.push(node);
    }
  }

  const hasExplicitImages = resolvedImages.length > 0;
  let nextVideoMode = videoMode;
  let upgradedMode = false;
  if (targetType === "video" && hasExplicitImages && videoMode === "t2va") {
    nextVideoMode = "fl2va";
    upgradedMode = true;
  }

  // 依据图片在最终提交序列中的位置决定自然短语。
  for (const item of positioned) {
    if (!resolvedImages.includes(byId.get(item.nodeId))) continue;
    const node = byId.get(item.nodeId);
    const index = resolvedImages.indexOf(node);
    let label;
    if (targetType === "video" && nextVideoMode === "fl2va") {
      if (index >= 2) {
        label = "";
        ignoredTokens.push({ token: item.token, reason: "首尾帧模式只采用前 2 张图，该图未参与生成" });
      } else {
        label = index === 0 ? "首帧" : "尾帧";
      }
    } else {
      label = `参考图${index + 1}`;
    }
    replacements.push({ token: item.token, text: label });
  }

  let nextPrompt = String(prompt || "");
  for (const replacement of replacements) {
    nextPrompt = nextPrompt.replace(new RegExp(`${escapeRegExp(replacement.token)}(?![0-9])`, "g"), replacement.text);
  }

  return {
    prompt: nextPrompt.trim(),
    hasExplicitImages,
    imageNodes: hasExplicitImages ? resolvedImages : [],
    ignoredTokens,
    videoMode: nextVideoMode,
    upgradedMode,
  };
}
