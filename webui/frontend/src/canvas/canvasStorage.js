import {
  readStorage,
  writeStorage,
  removeStorage,
  readJsonStorage,
  writeJsonStorage,
} from "../shared/storage.js";

const LAST_VISIT_KEY = "tela.canvas.lastVisit";
const MINIMAP_KEY = "tela.canvas.minimap";
const LAST_OPTIONS_KEY = "tela.canvas.lastOptions";

export function readMinimapPref() {
  return readStorage(MINIMAP_KEY, "1") !== "0";
}

export function writeMinimapPref(visible) {
  writeStorage(MINIMAP_KEY, visible ? "1" : "0");
}

export function readLastOptions() {
  const raw = readJsonStorage(LAST_OPTIONS_KEY, {});
  return raw && typeof raw === "object" ? raw : {};
}

export function writeLastOptions(options) {
  writeJsonStorage(LAST_OPTIONS_KEY, options || {});
}

export function readLastVisit() {
  return readStorage(LAST_VISIT_KEY, "");
}

export function writeLastVisit(projectId) {
  if (projectId) writeStorage(LAST_VISIT_KEY, projectId);
  else removeStorage(LAST_VISIT_KEY);
}
