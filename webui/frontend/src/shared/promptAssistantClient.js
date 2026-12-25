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
 * 保证 AI 输出中的画布 @ 引用 token 与原文完全一致（写法、顺序、数量），
 * 并尽量保持它们在文本中的相对位置；先剥离 AI 改写过的 token，再按原骨架插回。
 */
export function protectCanvasMentions(original, optimized) {
  const source = String(original || "");
  const tokens = extractMentionTokens(source);
  if (!tokens.length) return String(optimized || "").trim();

  const markers = [];
  let cursor = 0;
  let plainBefore = 0;
  for (const match of source.matchAll(MENTION_TOKEN_PATTERN)) {
    plainBefore += source.slice(cursor, match.index).length;
    const token = match[0];
    if (!markers.some((item) => item.token === token)) {
      markers.push({ token, before: plainBefore });
    }
    cursor = match.index + token.length;
  }
  const totalPlain = Math.max(1, plainBefore + source.slice(cursor).length);
  const cleaned = String(optimized || "")
    .replace(MENTION_TOKEN_PATTERN, " ")
    .replace(/[ \t]{2,}/g, " ")
    .trim();

  let cutFrom = 0;
  let result = "";
  for (const { token, before } of markers) {
    const cut = Math.min(cleaned.length, Math.floor((before / totalPlain) * cleaned.length));
    const segment = cleaned.slice(cutFrom, cut).trim();
    result = `${result}${result && segment ? " " : ""}${segment}${result || segment ? " " : ""}${token} `;
    cutFrom = cut;
  }
  return `${result}${cleaned.slice(cutFrom)}`.replace(/[ \t]{2,}/g, " ").trim();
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
