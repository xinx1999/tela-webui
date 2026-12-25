// 创作台 / 画布 / 短剧共用的 AI 提示词助手请求层与画布 @ 引用保护。

const MENTION_TOKEN_PATTERN = /[@＠](?:图|文)\d{1,3}(?!\d)/g;

export function extractMentionTokens(text) {
  const tokens = [];
  for (const match of String(text || "").matchAll(MENTION_TOKEN_PATTERN)) {
    if (!tokens.includes(match[0])) tokens.push(match[0]);
  }
  return tokens;
}

/**
 * 保证 AI 输出中的画布 @ 引用 token 与原文完全一致（写法、顺序、数量）。
 * 原位改写（而非按字符偏移插回），避免把 token 塞进句子空缺产生「以 为参考」；
 * 数量不足时按原顺序补到末尾。
 */
export function protectCanvasMentions(original, optimized) {
  const tokens = extractMentionTokens(original);
  if (!tokens.length) return String(optimized || "").trim();
  const text = String(optimized || "").trim();
  const matches = [...text.matchAll(MENTION_TOKEN_PATTERN)];
  if (!matches.length) return `${tokens.join(" ")} ${text}`.trim();
  let result = "";
  let cursor = 0;
  for (let index = 0; index < matches.length; index += 1) {
    const match = matches[index];
    result += text.slice(cursor, match.index);
    if (index < tokens.length) result += tokens[index];
    cursor = match.index + match[0].length;
  }
  result += text.slice(cursor);
  if (matches.length < tokens.length) {
    result = `${result.trim()} ${tokens.slice(matches.length).join(" ")}`.trim();
  }
  return result.replace(/[ \t]{2,}/g, " ").trim();
}

export async function requestPromptAssistant(payload, { signal } = {}) {
  let response;
  try {
    response = await fetch("/api/prompt/assistant", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload || {}),
      signal,
    });
  } catch (error) {
    if (error?.name === "AbortError") throw error;
    throw new Error("AI 模型接口不可用，请先在顶栏「AI 模型」中配置并启动接口。", { cause: error });
  }
  let data;
  try {
    data = await response.json();
  } catch {
    data = undefined;
  }
  if (!response.ok) {
    throw new Error(data?.error || `AI 请求失败（HTTP ${response.status}）`);
  }
  const prompt = String(data?.prompt || "").trim();
  if (!prompt) throw new Error("AI 返回了空提示词，请重试或更换模型。");
  return {
    prompt,
    skills: Array.isArray(data?.skills) ? data.skills : [],
    skill_version: String(data?.skill_version || ""),
  };
}
