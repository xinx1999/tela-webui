import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const STYLES_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..", "src", "styles");
const IMPORT_RE = /^\s*@import\s+["']([^"']+)["']\s*;\s*$/;

/** Expand @import recursively in cascade order so CSS assertions survive style splits. */
export function readCssBundle(entry = "styles.css") {
  const seen = new Set();
  const expand = (file) => {
    const abs = resolve(STYLES_DIR, file);
    if (seen.has(abs)) return "";
    seen.add(abs);
    const out = [];
    for (const line of readFileSync(abs, "utf8").split(/\r?\n/)) {
      const match = line.match(IMPORT_RE);
      if (match) {
        out.push("\n" + expand(resolve(dirname(abs), match[1])) + "\n");
      } else {
        out.push(line);
      }
    }
    return out.join("\n");
  };
  return expand(entry);
}
