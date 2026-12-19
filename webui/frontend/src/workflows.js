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
    title: "人物替换",
    shortTitle: "人物替换",
    icon: "◉",
    description: "用角色参考图或 RefMod 固定人物，适合换角、换装与角色延续。",
  },
  {
    id: "reference",
    mode: "ref2va",
    title: "参考驱动",
    shortTitle: "参考驱动",
    icon: "▣",
    description: "用图片、视频或音频作为参考，保持主体、风格或声音。",
  },
  {
    id: "storyboard",
    mode: "t2va",
    title: "分段故事板",
    shortTitle: "故事板",
    icon: "▤",
    description: "把长视频拆成多个连续镜头，每镜独立提示词、时长与采样参数。",
    storyboard: true,
  },
  {
    id: "extend",
    mode: "t2va",
    title: "视频续写",
    shortTitle: "续写",
    icon: "↠",
    description: "上传前续视频，从上一段结尾继续生成下一段。",
    extend: true,
  },
  {
    id: "dub",
    mode: "t2va",
    title: "配音重制",
    shortTitle: "配音",
    icon: "♫",
    description: "锁定原视频画面，只重新生成对白、音效与环境声并回封装。",
    dub: true,
  },
  {
    id: "edit",
    mode: "t2va",
    title: "局部重绘",
    shortTitle: "局部重绘",
    icon: "◌",
    description: "用画布、遮罩与重绘强度修复画面或替换局部区域。",
    edit: true,
  },
  {
    id: "image",
    mode: "image",
    title: "H3 生图",
    shortTitle: "H3 生图",
    icon: "▧",
    description: "生成单张 PNG，可附加参考图片引导构图与风格。",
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
  const refmods = Array.isArray(params.refmods)
    ? params.refmods
    : String(params.refmods || "").split(/\s+/).filter(Boolean);
  if (Array.isArray(params.storyboard) && params.storyboard.length > 0) return "storyboard";
  if (params.extend_clip) return "extend";
  if (params.dub) return "dub";
  if (params.canvas) return "edit";
  if (mode === "ref2va" && refmods.length > 0) return "character";
  return workflowForMode(mode);
}

export function workflowLabel(id) {
  return getWorkflow(id).shortTitle;
}
