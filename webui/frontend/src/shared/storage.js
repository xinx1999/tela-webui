/**
 * 浏览器本地存储的安全封装：统一处理存储不可用（隐私模式 / 被禁用）与 JSON 解析失败。
 * 所有 key 保持原样，不改变已有用户的存储数据。
 */

function getStore(kind) {
  try {
    const name = kind === "session" ? "sessionStorage" : "localStorage";
    // 浏览器里 globalThis === window；node 测试里 globalThis 上可注入 storage 替身。
    if (typeof globalThis !== "undefined" && globalThis[name]) return globalThis[name];
    if (typeof window !== "undefined" && window[name]) return window[name];
    return null;
  } catch {
    return null;
  }
}

export function readStorage(key, fallback = "", kind = "local") {
  const store = getStore(kind);
  if (!store) return fallback;
  try {
    const value = store.getItem(key);
    return value === null ? fallback : value;
  } catch {
    return fallback;
  }
}

export function writeStorage(key, value, kind = "local") {
  const store = getStore(kind);
  if (!store) return false;
  try {
    store.setItem(key, String(value));
    return true;
  } catch {
    return false;
  }
}

export function removeStorage(key, kind = "local") {
  const store = getStore(kind);
  if (!store) return false;
  try {
    store.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function readJsonStorage(key, fallback, kind = "local") {
  const raw = readStorage(key, "", kind);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

export function writeJsonStorage(key, value, kind = "local") {
  return writeStorage(key, JSON.stringify(value), kind);
}

export function readSession(key, fallback = "") {
  return readStorage(key, fallback, "session");
}

export function writeSession(key, value) {
  return writeStorage(key, value, "session");
}

export function removeSession(key) {
  return removeStorage(key, "session");
}

export function readSessionJson(key, fallback) {
  return readJsonStorage(key, fallback, "session");
}

export function writeSessionJson(key, value) {
  return writeJsonStorage(key, value, "session");
}
