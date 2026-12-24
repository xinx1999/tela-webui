export const WORKFLOWS = [
  {
    id: "text",
    mode: "t2va",
    title: "文生视频",
    shortTitle: "文生视频",
    icon: "✦",
    description: "只用提示词生成画面与声音，适合快速构思镜头。",
  },
  {
    id: "frames",
    mode: "fl2va",
    title: "首尾帧",
    shortTitle: "首尾帧",
    icon: "⇥",
    description: "上传首帧或尾帧，控制镜头的起点、终点与运动过程。",
  },
  {
    id: "character",
    mode: "ref2va",
    title: "视频换人",
    shortTitle: "视频换人",
    icon: "◉",
    description: "用 H3 Ref2VA（推荐 Singularity）替换视频角色，保留动作与镜头，可完整替换脸、发型、体型和服装。",
  },
  {
    id: "reference",
    mode: "ref2va",
    title: "参考生视频",
    shortTitle: "参考生视频",
    icon: "▣",
    description: "用图片、视频或音频作为参考，生成新的视频并保持主体、风格或声音。",
  },
  {
    id: "storyboard",
    mode: "t2va",
    title: "短剧分镜",
    shortTitle: "短剧分镜",
    icon: "▤",
    description: "把短剧拆成多个连续镜头，每镜独立提示词、时长与角色参考。",
    storyboard: true,
    hidden: true,
  },
  {
    id: "extend",
    mode: "t2va",
    title: "视频续写",
    shortTitle: "续写",
    icon: "↠",
    description: "上传前续视频，从上一段结尾继续生成下一段。",
    extend: true,
    hidden: true,
  },
  {
    id: "dub",
    mode: "t2va",
    title: "配音重制（兼容）",
    shortTitle: "配音重制",
    icon: "♫",
    description: "锁定原视频画面，只重新生成对白、音效与环境声并回封装。",
    hidden: true,
    dub: true,
  },
  {
    id: "edit",
    mode: "t2va",
    title: "局部重绘（兼容）",
    shortTitle: "局部重绘",
    icon: "◌",
    description: "用画布、遮罩与重绘强度修复画面或替换局部区域。",
    hidden: true,
    edit: true,
  },
  {
    id: "image",
    mode: "image",
    title: "图片创作",
    shortTitle: "图片创作",
    icon: "▧",
    description: "生成单张图片；上传人物图和服装图，可做换脸、换装与多参考合成。",
  },
  {
    id: "upscale",
    mode: "upscale",
    title: "独立超分",
    shortTitle: "超分",
    icon: "⤢",
    description: "不上主模型、不写提示词，直接放大已有图片或视频并保留原音轨。",
    upscale: true,
  },
];

export const DEFAULT_WORKFLOW = "text";

export function getWorkflow(id) {
  return WORKFLOWS.find((item) => item.id === id) || WORKFLOWS[0];
}

export function workflowForMode(mode) {
  if (mode === "image") return "image";
  if (mode === "upscale") return "upscale";
  if (mode === "fl2va") return "frames";
  if (mode === "ref2va") return "reference";
  return "text";
}

export function workflowForParams(params = {}) {
  params = params || {};
  if (params.kind === "upscale" || params.mode === "upscale") return "upscale";
  const mode = params.mode || "t2va";
  if (params.workflow === "character") return "character";
  const refmods = Array.isArray(params.refmods)
    ? params.refmods
    : String(params.refmods || "").split(/\s+/).filter(Boolean);
  if (Array.isArray(params.storyboard) && params.storyboard.length > 0) return "storyboard";
  if (params.extend_clip) return "extend";
  if (params.dub) return "dub";
  if (params.canvas) return "edit";
  if (mode === "ref2va" && refmods.length > 0) return "character";
  if (mode === "ref2va") return "reference";
  return workflowForMode(mode);
}

export function workflowLabel(id) {
  return getWorkflow(id).shortTitle;
}
