// Canonical model recipe facts shared with the Python backend.
// Source of truth: webui/shared/model_recipes.json (this file is generated).
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const FRONTEND_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SOURCE = resolve(FRONTEND_DIR, "..", "shared", "model_recipes.json");
const TARGET = resolve(FRONTEND_DIR, "src", "shared", "modelRecipesData.js");
const HEADER = [
  "// Generated from webui/shared/model_recipes.json by scripts/sync-model-recipes.mjs.",
  "// Do not edit directly: edit the JSON and re-run `node scripts/sync-model-recipes.mjs`.",
  "export const MODEL_RECIPES = ",
].join("\n");

export function renderModelRecipesModule() {
  const data = JSON.parse(readFileSync(SOURCE, "utf8"));
  return `${HEADER}${JSON.stringify(data, null, 2)};\n`;
}

export function checkModelRecipesModule() {
  const expected = renderModelRecipesModule();
  const actual = existsSync(TARGET) ? readFileSync(TARGET, "utf8") : "";
  return { expected, actual, ok: actual === expected };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes("--check")) {
    const { ok } = checkModelRecipesModule();
    if (!ok) {
      console.error("model-recipes check failed: src/shared/modelRecipesData.js is out of date. Run `node scripts/sync-model-recipes.mjs`.");
      process.exit(1);
    }
    console.log("model-recipes check OK: frontend data matches webui/shared/model_recipes.json.");
  } else {
    const content = renderModelRecipesModule();
    mkdirSync(dirname(TARGET), { recursive: true });
    writeFileSync(TARGET, content, "utf8");
    console.log(`model-recipes generated: ${TARGET}`);
  }
}
