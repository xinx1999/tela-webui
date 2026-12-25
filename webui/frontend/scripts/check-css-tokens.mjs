/**
 * Read-only CSS token guard (P0-6 / C3 acceptance).
 * Checks:
 *   1. undefined var(--x) references
 *   2. bare hex color literals outside tokens.css
 *   3. hardcoded rgba(63,224,180, ...) outside tokens.css
 * Add a token-allow comment on (or directly above) a line to whitelist an intentional exception.
 * Exits 1 on any violation.
 */
/* global console, process */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "styles");
const ALLOW = "/* token-allow */";
const violations = [];

const files = fs.readdirSync(ROOT).filter(f => f.endsWith(".css")).sort();
const sources = new Map(files.map(f => [f, fs.readFileSync(path.join(ROOT, f), "utf8")]));

// Collect every custom property definition from tokens.css + all local scoped definitions
const defined = new Set();
for (const src of sources.values()) {
  for (const m of src.matchAll(/(^|[\s;{])(--[\w-]+)\s*:/g)) {
    defined.add(m[2]);
  }
}

function isAllowed(lines, idx) {
  return (lines[idx] && lines[idx].includes(ALLOW)) ||
         (idx > 0 && lines[idx - 1] && lines[idx - 1].includes(ALLOW));
}

for (const [file, src] of sources) {
  const lines = src.split(/\r?\n/);
  lines.forEach((line, idx) => {
    const loc = `${file}:${idx + 1}`;
    const allowed = isAllowed(lines, idx);
    if (!allowed) {
      for (const m of line.matchAll(/var\(\s*(--[\w-]+)/g)) {
        if (!defined.has(m[1])) {
          violations.push(`${loc} undefined variable ${m[1]}`);
        }
      }
      if (file !== "tokens.css") {
        const hex = line.match(/#[0-9a-fA-F]{3,8}\b/g);
        if (hex) violations.push(`${loc} bare hex ${hex.join(", ")}`);
        if (/rgba\(\s*63\s*,\s*224\s*,\s*180\b/.test(line)) {
          violations.push(`${loc} hardcoded accent rgba`);
        }
      }
    }
  });
}

if (violations.length) {
  console.error(`check-css-tokens: ${violations.length} violation(s):`);
  for (const v of violations) console.error("  " + v);
  process.exit(1);
}
console.log(`check-css-tokens: OK (${files.length} CSS files, ${defined.size} tokens defined)`);
