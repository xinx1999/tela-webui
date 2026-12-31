// T1.2：短剧工作区内部路由（#hash）的解析、生成与默认页签。
// 形态：#/drama（我的短剧）· #/drama?series=<名称>（分集页）
//      · #/drama?project=<id>&tab=<assets|script|shots|timeline|extensions>（分集详情）

export const DRAMA_TAB_IDS = ["assets", "script", "shots", "timeline", "extensions"];
const DRAMA_TAB_SET = new Set(DRAMA_TAB_IDS);

/** 从 URLSearchParams 里取短剧路由参数（空串归一为空字符串）。 */
export function parseDramaHashParams(params) {
  const get = (key) => String(params?.get?.(key) || "").trim();
  return {
    series: get("series"),
    project: get("project"),
    tab: get("tab"),
  };
}

/** 解析一段 hash（含或不含 # 前缀）；不是 #/drama 时返回 null。 */
export function parseDramaRoute(hash) {
  const raw = String(hash || "").replace(/^#\/?/, "");
  const [path, query] = raw.split("?");
  if (path !== "drama") return null;
  return parseDramaHashParams(new URLSearchParams(query || ""));
}

/** 由路由对象生成 hash；未知 tab 会被丢弃，落到上一层视图。 */
export function formatDramaRoute({ series = "", project = "", tab = "" } = {}) {
  if (project) {
    const params = new URLSearchParams({ project });
    if (DRAMA_TAB_SET.has(tab)) params.set("tab", tab);
    return `#/drama?${params.toString()}`;
  }
  if (series) return `#/drama?${new URLSearchParams({ series }).toString()}`;
  return "#/drama";
}

/** 进入分集详情时的默认页签：有分镜落分镜台，否则落剧本页。 */
export function defaultDramaTab(project) {
  return (Array.isArray(project?.shots) && project.shots.length) ? "shots" : "script";
}

/** route.tab 是否是合法页签 id。 */
export function isValidDramaTab(tab) {
  return DRAMA_TAB_SET.has(tab);
}
