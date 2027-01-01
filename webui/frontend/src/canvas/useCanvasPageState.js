import { useState } from "react";
import { readMinimapPref } from "./canvasStorage.js";

/**
 * CanvasPage 的状态按领域归组（纯状态声明，不改变原有默认值与 setter 名称）。
 *
 * - 工作区状态：项目列表/当前项目、加载与保存状态、标题草稿、新建标记、列表重命名、失败素材。
 * - 交互与浮层状态：选中、生成面板、灯箱/提示词预览、素材选择器、确认弹框、框选/连线/平移、
 *   小地图与舞台尺寸、卡片重命名、帮助弹层等界面瞬时状态。
 */
export function useCanvasWorkspaceState() {
  const [projects, setProjects] = useState([]);
  const [projectId, setProjectId] = useState("");
  const [project, setProject] = useState(null);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [titleDraft, setTitleDraft] = useState("");
  const [saveState, setSaveState] = useState({ status: "saved", error: "" });
  const [mode, setMode] = useState("list");
  const [renamingListId, setRenamingListId] = useState("");
  const [listRenameDraft, setListRenameDraft] = useState("");
  const [failedMedia, setFailedMedia] = useState({});
  return {
    projects, setProjects,
    projectId, setProjectId,
    project, setProject,
    loading, setLoading,
    creating, setCreating,
    titleDraft, setTitleDraft,
    saveState, setSaveState,
    mode, setMode,
    renamingListId, setRenamingListId,
    listRenameDraft, setListRenameDraft,
    failedMedia, setFailedMedia,
  };
}

export function useCanvasInteractionState() {
  const [selectedIds, setSelectedIds] = useState([]);
  const [selectedEdgeId, setSelectedEdgeId] = useState("");
  const [genNodeId, setGenNodeId] = useState("");
  const [lightbox, setLightbox] = useState(null);
  const [promptPreview, setPromptPreview] = useState("");
  const [busyNodeId, setBusyNodeId] = useState("");
  const [canvasAi, setCanvasAi] = useState({ busyId: "", suggestion: null });
  const [picker, setPicker] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDeleteListId, setConfirmDeleteListId] = useState("");
  const [marquee, setMarquee] = useState(null);
  const [connecting, setConnecting] = useState(null);
  const [connectMenu, setConnectMenu] = useState(null);
  const [isPanning, setIsPanning] = useState(false);
  const [showMinimap, setShowMinimap] = useState(() => readMinimapPref());
  const [stageSize, setStageSize] = useState({ width: 0, height: 0 });
  const [renamingNodeId, setRenamingNodeId] = useState("");
  const [renameDraft, setRenameDraft] = useState("");
  const [genPanelHeight, setGenPanelHeight] = useState(330);
  const [clipboardSize, setClipboardSize] = useState(0);
  const [helpOpen, setHelpOpen] = useState(false);
  return {
    selectedIds, setSelectedIds,
    selectedEdgeId, setSelectedEdgeId,
    genNodeId, setGenNodeId,
    lightbox, setLightbox,
    promptPreview, setPromptPreview,
    busyNodeId, setBusyNodeId,
    canvasAi, setCanvasAi,
    picker, setPicker,
    confirmDelete, setConfirmDelete,
    confirmDeleteListId, setConfirmDeleteListId,
    marquee, setMarquee,
    connecting, setConnecting,
    connectMenu, setConnectMenu,
    isPanning, setIsPanning,
    showMinimap, setShowMinimap,
    stageSize, setStageSize,
    renamingNodeId, setRenamingNodeId,
    renameDraft, setRenameDraft,
    genPanelHeight, setGenPanelHeight,
    clipboardSize, setClipboardSize,
    helpOpen, setHelpOpen,
  };
}
