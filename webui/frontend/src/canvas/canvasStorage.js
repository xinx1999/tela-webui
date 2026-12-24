const LAST_VISIT_KEY = "tela.canvas.lastVisit";
const MINIMAP_KEY = "tela.canvas.minimap";
const LAST_OPTIONS_KEY = "tela.canvas.lastOptions";

export function readMinimapPref() {
  try {
    return localStorage.getItem(MINIMAP_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeMinimapPref(visible) {
  try {
    localStorage.setItem(MINIMAP_KEY, visible ? "1" : "0");
  } catch {
    // 只记住小地图开关，浏览器存储不可用时忽略。
  }
}

export function readLastOptions() {
  try {
    const raw = JSON.parse(localStorage.getItem(LAST_OPTIONS_KEY) || "{}");
    return raw && typeof raw === "object" ? raw : {};
  } catch {
    return {};
  }
}

export function writeLastOptions(options) {
  try {
    localStorage.setItem(LAST_OPTIONS_KEY, JSON.stringify(options || {}));
  } catch {
    // 只用于记住上次生成参数，浏览器存储不可用时忽略。
  }
}

export function readLastVisit() {
  try {
    return localStorage.getItem(LAST_VISIT_KEY) || "";
  } catch {
    return "";
  }
}

export function writeLastVisit(projectId) {
  try {
    if (projectId) localStorage.setItem(LAST_VISIT_KEY, projectId);
    else localStorage.removeItem(LAST_VISIT_KEY);
  } catch {
    // 只用于记住上次进入的画布，浏览器存储不可用时忽略。
  }
}
