// Fail CI if any Chinese string passed literally to t("...") lacks an English translation.
// Dynamic keys like t(item.text) are out of scope here; literal UI strings must not silently fall back.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const frontendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const srcRoot = path.join(frontendRoot, "src");
const { translate } = await import(pathToFileURL(path.join(srcRoot, "i18n", "i18nCore.js")).href);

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
let checked = 0;

for (const file of walk(srcRoot)) {
  const rawText = fs.readFileSync(file, "utf8");
  const lines = rawText.split(/\r?\n/);
  lines.forEach((line, index) => {
    const re = /\bt\(\s*(['"])((?:\\.|(?!\1).)*)\1/g;
    let match;
    while ((match = re.exec(line))) {
      const key = match[2];
      if (!CJK_RE.test(key)) continue;
      checked += 1;
      if (translate("en", key) === key) {
        missing.push(`${path.relative(frontendRoot, file)}:${index + 1}  ${key}`);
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
        if (translate("en", key) === key) {
          const lineNo = rawText.slice(0, tagMatch.index + attrMatch.index).split(/\r?\n/).length;
          missing.push(`${path.relative(frontendRoot, file)}:${lineNo}  <${tagMatch[1]}> ${attrMatch[1]}="${key}"`);
        }
      }
    }
  }
}

if (missing.length) {
  console.error(`i18n coverage check failed: ${missing.length} Chinese t() string(s) have no English translation:`);
  console.error(missing.join("\n"));
  console.error('Add them to src/i18n/locales/en.js or a rule in src/i18n/locales/messageEn.js.');
  process.exit(1);
}

console.log(`i18n coverage OK: ${checked} Chinese t() literal occurrences all have English translations.`);
