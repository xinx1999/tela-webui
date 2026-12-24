import { EN_MESSAGES } from "./locales/en.js";
import { translateDynamicLabel, translateDynamicMessage } from "./locales/messageEn.js";

export const LANGUAGE_STORAGE_KEY = "tela.ui.language";
export const SUPPORTED_LANGUAGES = ["zh-CN", "en"];
export const DEFAULT_LANGUAGE = "zh-CN";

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
  const template = Object.prototype.hasOwnProperty.call(EN_MESSAGES, source)
    ? EN_MESSAGES[source]
    : (translateDynamicMessage(source) || translateDynamicLabel(source) || source);
  return interpolate(template, vars);
}
