// 画布 JSON 备份/恢复：导出保留完整项目结构；导入剥离身份字段，始终创建新画布避免覆盖。

export function canvasExportFilename(title, fallbackTitle = "未命名画布") {
  const safe = String(title || "")
    .replace(/[\\/:*?"<>|\r\n\t]+/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 60)
    .replace(/[._ ]+$/, "");
  return `${safe || fallbackTitle}.json`;
}

export function canvasExportPayload(project, fallbackTitle = "未命名画布") {
  const source = project && typeof project === "object" ? project : {};
  const payload = {
    schema: 1,
    id: String(source.id || ""),
    title: String(source.title || fallbackTitle),
    viewport: source.viewport && typeof source.viewport === "object"
      ? { ...source.viewport }
      : { x: 0, y: 0, zoom: 1 },
    nodes: Array.isArray(source.nodes) ? source.nodes.map((node) => ({ ...node })) : [],
    edges: Array.isArray(source.edges) ? source.edges.map((edge) => ({ ...edge })) : [],
  };
  if (source.created_at) payload.created_at = String(source.created_at);
  return payload;
}

export function parseCanvasImport(text, fallbackTitle = "导入的画布") {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, error: "文件不是合法的 JSON 格式" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "JSON 顶层必须是一个画布对象" };
  }
  if (!Array.isArray(parsed.nodes)) {
    return { ok: false, error: "缺少 nodes 数组，不是有效的画布备份" };
  }
  if (parsed.edges !== undefined && !Array.isArray(parsed.edges)) {
    return { ok: false, error: "edges 必须是数组" };
  }
  // 导入始终创建新画布：清空 id 让后端生成新项目，其余字段交给后端统一归一化清洗。
  return {
    ok: true,
    project: {
      schema: 1,
      id: "",
      title: String(parsed.title || fallbackTitle),
      viewport: parsed.viewport && typeof parsed.viewport === "object" ? { ...parsed.viewport } : undefined,
      nodes: parsed.nodes,
      edges: Array.isArray(parsed.edges) ? parsed.edges : [],
    },
  };
}
