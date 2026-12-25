export const LANGUAGE_STORAGE_KEY = "tela.ui.language";
export const SUPPORTED_LANGUAGES = ["zh-CN", "en"];
export const DEFAULT_LANGUAGE = "zh-CN";

let EN_MESSAGES = null;
let translateDynamicLabel = () => "";
let translateDynamicMessage = () => "";
let englishPromise = null;

// 开发/测试环境：顶层 await 让英文字典在模块求值时同步就绪，兼容既有的同步 translate() 断言。
// 生产构建中 import.meta.env.DEV 为 false，整个分支（含 await 与动态 import 的静态依赖）
// 被 tree-shake，英文字典仅在用户切到英文时按需加载，中文首屏直接省掉 ~154KB raw（A5）。
if (import.meta.env?.DEV) {
  const [en, messages] = await Promise.all([
    import("./locales/en.js"),
    import("./locales/messageEn.js"),
  ]);
  EN_MESSAGES = en.EN_MESSAGES;
  translateDynamicLabel = messages.translateDynamicLabel;
  translateDynamicMessage = messages.translateDynamicMessage;
}

export function isEnglishReady() {
  return Boolean(EN_MESSAGES);
}

export function loadEnglishMessages() {
  if (EN_MESSAGES) return Promise.resolve(true);
  if (!englishPromise) {
    englishPromise = Promise.all([
      import("./locales/en.js"),
      import("./locales/messageEn.js"),
    ]).then(([en, messages]) => {
      EN_MESSAGES = en.EN_MESSAGES;
      translateDynamicLabel = messages.translateDynamicLabel;
      translateDynamicMessage = messages.translateDynamicMessage;
      return true;
    });
  }
  return englishPromise;
}

export function normalizeLanguage(value) {
  const raw = String(value || "").trim().toLowerCase();
  if (raw === "en" || raw.startsWith("en-")) return "en";
  if (raw === "zh-cn" || raw === "zh" || raw.startsWith("zh-cn-")) return "zh-CN";
  return DEFAULT_LANGUAGE;
}

export function readStoredLanguage(storage) {
  const store = storage || (typeof localStorage !== "undefined" ? localStorage : null);
  if (!store) return DEFAULT_LANGUAGE;
  try {
    const saved = store.getItem(LANGUAGE_STORAGE_KEY);
    if (SUPPORTED_LANGUAGES.includes(saved)) return saved;
  } catch {
    // Storage may be disabled; fall back to Chinese for this session.
  }
  // Intentionally do NOT auto-switch from navigator.language: existing tests and
  // Chinese-first users must stay on zh-CN until they explicitly pick English.
  return DEFAULT_LANGUAGE;
}

export function interpolate(template, vars) {
  const text = String(template ?? "");
  if (!vars || typeof vars !== "object") return text;
  return text.replace(/\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g, (match, key) => (
    Object.prototype.hasOwnProperty.call(vars, key) && vars[key] !== undefined
      ? String(vars[key])
      : match
  ));
}

export function translate(lang, source, vars) {
  if (typeof source !== "string" || !source) return source;
  if (lang !== "en") return interpolate(source, vars);
  const template = EN_MESSAGES && Object.prototype.hasOwnProperty.call(EN_MESSAGES, source)
    ? EN_MESSAGES[source]
    : (translateDynamicMessage(source) || translateDynamicLabel(source) || source);
  return interpolate(template, vars);
}
