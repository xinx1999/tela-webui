// Fail CI if any Chinese string passed literally to t("...") lacks an English translation.
// Dynamic keys like t(item.text) are out of scope here; literal UI strings must not silently fall back.
// Additionally, warn (never fail) on unwrapped CJK in JSX text nodes and aria-label/title/placeholder
// attributes so the English-mode boundary is visible with a numeric baseline.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(frontendRoot, "src");
const { EN_MESSAGES } = await import(pathToFileURL(path.join(srcRoot, "i18n", "locales", "en.js")).href);
const { translateDynamicLabel, translateDynamicMessage } = await import(
  pathToFileURL(path.join(srcRoot, "i18n", "locales", "messageEn.js")).href
);

function translateEn(key) {
  if (Object.prototype.hasOwnProperty.call(EN_MESSAGES, key)) return EN_MESSAGES[key];
  return translateDynamicMessage(key) || translateDynamicLabel(key) || key;
}

// No legacy debt remains; any unwrapped CJK UI occurrence now fails CI.
const UNWRAPPED_CJK_BASELINE = 0;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(js|jsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const CJK_RE = /[\u4e00-\u9fff]/;
const missing = [];
const unwrapped = [];
let checked = 0;

function skipQuoted(source, start) {
  const quote = source[start];
  let i = start + 1;
  while (i < source.length) {
    if (source[i] === "\\") { i += 2; continue; }
    if (source[i] === quote) return i + 1;
    i += 1;
  }
  return source.length;
}

function skipBalanced(source, start, open, close) {
  let depth = 0;
  let i = start;
  while (i < source.length) {
    const ch = source[i];
    if (ch === "'" || ch === '"' || ch === "`") { i = skipQuoted(source, i); continue; }
    if (ch === "/" && source[i + 1] === "*") {
      const end = source.indexOf("*/", i + 2);
      i = end < 0 ? source.length : end + 2;
      continue;
    }
    if (ch === "/" && source[i + 1] === "/") {
      const end = source.indexOf("\n", i + 2);
      i = end < 0 ? source.length : end + 1;
      continue;
    }
    if (ch === open) depth += 1;
    else if (ch === close) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
    i += 1;
  }
  return source.length;
}

/** Report CJK in JSX text nodes and literal aria-label/title/placeholder attributes. */
function scanUnwrappedCjk(rel, rawText) {
  const attrRe = /\b(aria-label|title|placeholder)="([^"]*)"/g;
  let attrMatch;
  while ((attrMatch = attrRe.exec(rawText))) {
    if (!CJK_RE.test(attrMatch[2])) continue;
    const lineNo = rawText.slice(0, attrMatch.index).split(/\r?\n/).length;
    unwrapped.push(`${rel}:${lineNo}  ${attrMatch[1]}="${attrMatch[2].slice(0, 80)}"`);
  }

  // Only scan text while inside JSX elements, so plain JS object literals are not flagged.
  let jsxDepth = 0;
  let i = 0;
  let textStart = -1;
  let textLine = 0;
  let lineNo = 1;

  const flushText = (end) => {
    if (textStart < 0) return;
    const chunk = rawText.slice(textStart, end);
    if (CJK_RE.test(chunk)) {
      unwrapped.push(`${rel}:${textLine}  ${chunk.trim().replace(/\s+/g, " ").slice(0, 80)}`);
    }
    textStart = -1;
  };

  while (i < rawText.length) {
    const ch = rawText[i];
    if (ch === "\n") lineNo += 1;
    if (jsxDepth > 0 && textStart < 0) {
      textStart = i;
      textLine = lineNo;
    }
    if (ch === "/" && rawText[i + 1] === "*") {
      flushText(i);
      const end = rawText.indexOf("*/", i + 2);
      const next = end < 0 ? rawText.length : end + 2;
      lineNo += rawText.slice(i, next).split("\n").length - 1;
      i = next;
      textStart = -1;
      continue;
    }
    if (ch === "/" && rawText[i + 1] === "/") {
      flushText(i);
      const end = rawText.indexOf("\n", i + 2);
      i = end < 0 ? rawText.length : end;
      textStart = -1;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === "`") {
      flushText(i);
      const next = skipQuoted(rawText, i);
      lineNo += rawText.slice(i, next).split("\n").length - 1;
      i = next;
      textStart = -1;
      continue;
    }
    if (ch === "{") {
      flushText(i);
      const next = skipBalanced(rawText, i, "{", "}");
      lineNo += rawText.slice(i, next).split("\n").length - 1;
      i = next;
      textStart = -1;
      continue;
    }
    if (ch === "<" && /[A-Za-z/!]/.test(rawText[i + 1] || "")) {
      flushText(i);
      textStart = -1;
      const tagEnd = skipBalanced(rawText, i, "<", ">");
      const tag = rawText.slice(i, tagEnd);
      lineNo += tag.split("\n").length - 1;
      if (/^<\/[A-Za-z]/.test(tag)) jsxDepth = Math.max(0, jsxDepth - 1);
      else if (/^<[A-Za-z]/.test(tag) && !/\/\s*>$/.test(tag)) jsxDepth += 1;
      i = tagEnd;
      continue;
    }
    i += 1;
  }
  flushText(rawText.length);
}

for (const file of walk(srcRoot)) {
  const rel = path.relative(frontendRoot, file);
  const rawText = fs.readFileSync(file, "utf8");
  const lines = rawText.split(/\r?\n/);
  lines.forEach((line, index) => {
    const re = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
    let match;
    while ((match = re.exec(line))) {
      const key = match[2].replace(/\\(u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/g, (_, esc) => {
        if (esc === "n") return "\n";
        if (esc === "r") return "\r";
        if (esc === "t") return "\t";
        if (esc[0] === "u" || esc[0] === "x") return String.fromCharCode(parseInt(esc.slice(1), 16));
        return esc;
      });
      if (!CJK_RE.test(key)) continue;
      checked += 1;
      if (translateEn(key) === key) {
        missing.push(`${rel}:${index + 1}  ${key}`);
      }
    }
  });

  // Field/Choice/Group translate string label/hint/title/placeholder props internally,
  // so literal t("...") scanning above never sees those props. Check them explicitly.
  if (/<(?:Field|Choice|Group)\b/.test(rawText)) {
    const tagRe = /<(Field|Choice|Group)\b([^>]*?)>/g;
    let tagMatch;
    while ((tagMatch = tagRe.exec(rawText))) {
      const attrRe = /\b(label|title|hint|placeholder)="([^"]+)"/g;
      let attrMatch;
      while ((attrMatch = attrRe.exec(tagMatch[2]))) {
        const key = attrMatch[2];
        if (!CJK_RE.test(key)) continue;
        checked += 1;
        if (translateEn(key) === key) {
          const lineNo = rawText.slice(0, tagMatch.index + attrMatch.index).split(/\r?\n/).length;
          missing.push(`${rel}:${lineNo}  <${tagMatch[1]}> ${attrMatch[1]}="${key}"`);
        }
      }
    }
  }

  scanUnwrappedCjk(rel, rawText);
}

if (missing.length) {
  console.error(`i18n coverage check failed: ${missing.length} Chinese t() string(s) have no English translation:`);
  console.error(missing.join("\n"));
  console.error('Add them to src/i18n/locales/en.js or a rule in src/i18n/locales/messageEn.js.');
  process.exit(1);
}

console.log(`i18n coverage OK: ${checked} Chinese t() literal occurrences all have English translations.`);
if (unwrapped.length > UNWRAPPED_CJK_BASELINE) {
  console.error(
    `i18n boundary check failed: ${unwrapped.length} unwrapped CJK UI occurrence(s) exceed baseline ${UNWRAPPED_CJK_BASELINE}.`,
  );
  console.error(unwrapped.join("\n"));
  process.exit(1);
}
if (unwrapped.length) {
  console.warn(`i18n boundary warning: ${unwrapped.length} unwrapped CJK UI occurrence(s) (baseline: ${UNWRAPPED_CJK_BASELINE}; new occurrences will fail CI):`);
  console.warn(unwrapped.join("\n"));
} else {
  console.log(`i18n boundary OK: 0 unwrapped CJK UI occurrences (baseline: ${UNWRAPPED_CJK_BASELINE}).`);
}
