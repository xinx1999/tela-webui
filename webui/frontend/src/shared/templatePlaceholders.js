import { PROMPT_PLACEHOLDER_DEFAULTS, PROMPT_PLACEHOLDER_DEFAULTS_ZH } from "./promptPlaceholders.js";

export function neutralizeTemplatePlaceholders(text, language = "en") {
  const source = String(text || "");
  const replaced = source.replace(/【([^】\n]{1,160})】/g, (_match, rawLabel) => {
    const label = String(rawLabel || "").trim();
    if (language === "zh") {
      return PROMPT_PLACEHOLDER_DEFAULTS_ZH[label] || label || "一个清晰可辨的视觉细节";
    }
    if (PROMPT_PLACEHOLDER_DEFAULTS[label]) {
      return PROMPT_PLACEHOLDER_DEFAULTS[label];
    }
    if (!/[\u3400-\u9fff]/.test(label)) {
      return label;
    }
    return "a clearly described visual detail";
  });
  return replaced
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([,.;:!?，。；：])/g, "$1")
    .replace(/([,;:，；：])\1+/g, "$1")
    .trim();
}
