import { toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  CANVAS_NODE_DEFAULTS,
  addEdge,
  createCanvasNode,
  patchCanvasNode,
  screenToWorld,
} from "./canvasModel.js";
import { resolveRememberedOptions } from "./canvasPayload.js";

function adoptedToAsset(item, media) {
  return {
    kind: "upload",
    media,
    path: item.path || "",
    url: item.url || "",
    name: item.name || "",
    source_job_id: item.source_job_id || "",
  };
}

/**
 * 画布节点操作：文本编辑/卡片改名、新增空白节点、作品库选择器与文件上传。
 *
 * 从 CanvasPage 抽出的逻辑块；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasNodes({
  projectRef,
  canvasRef,
  textBaselineRef,
  skipRenameCommitRef,
  renameDraftRef,
  selectedIdsRef,
  selectedEdgeIdRef,
  uploadTargetRef,
  lastOptionsRef,
  setRenamingNodeId,
  setRenameDraft,
  setSelectedIds,
  setSelectedEdgeId,
  setGenNodeId,
  setPicker,
  picker,
  setFailedMedia,
  pushHistorySnapshot,
  mutateProject,
  models,
}) {
  const { t } = useI18n();
  const beginTextEdit = () => {
    textBaselineRef.current = projectRef.current;
  };

  const endTextEdit = () => {
    const baseline = textBaselineRef.current;
    textBaselineRef.current = null;
    if (baseline && baseline !== projectRef.current) pushHistorySnapshot(baseline);
  };

  // ---------- 卡片改名 ----------
  const beginRename = (node, currentTitle) => {
    skipRenameCommitRef.current = false;
    const initial = currentTitle || "";
    renameDraftRef.current = initial;
    setRenamingNodeId(node.id);
    setRenameDraft(initial);
  };

  const changeRename = (value) => {
    renameDraftRef.current = value;
    setRenameDraft(value);
  };

  const cancelRename = () => {
    skipRenameCommitRef.current = true;
    renameDraftRef.current = "";
    setRenamingNodeId("");
    setRenameDraft("");
  };

  const commitRename = (node) => {
    if (skipRenameCommitRef.current) {
      skipRenameCommitRef.current = false;
      renameDraftRef.current = "";
      setRenamingNodeId("");
      return;
    }
    const current = projectRef.current;
    setRenamingNodeId("");
    if (!current) return;
    const target = current.nodes.find((item) => item.id === node.id);
    if (!target) {
      renameDraftRef.current = "";
      setRenameDraft("");
      return;
    }
    // 用 ref 读取最新输入，避免失焦与最后一次输入同批次时的旧闭包问题。
    const value = renameDraftRef.current.trim();
    const nextTitle = value || CANVAS_NODE_DEFAULTS[target.type]?.title || "";
    renameDraftRef.current = "";
    setRenameDraft("");
    if (nextTitle !== (target.title || "")) {
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: patchCanvasNode(previous.nodes, target.id, { title: nextTitle }),
      } : previous));
    }
  };

  // ---------- 节点与项目操作 ----------
  const viewportCenter = () => {
    const current = projectRef.current;
    const el = canvasRef.current;
    if (!current || !el) return { x: 0, y: 0 };
    const rect = el.getBoundingClientRect();
    return screenToWorld(
      rect.left + rect.width / 2,
      rect.top + rect.height / 2,
      rect,
      current.viewport || { x: 0, y: 0, zoom: 1 }
    );
  };

  const spawnNodes = (items, { record = true, select = true } = {}) => {
    if (!items.length) return;
    mutateProject((previous) => (previous ? {
      ...previous,
      nodes: [...previous.nodes, ...items],
    } : previous), { record });
    if (select) {
      const ids = items.map((item) => item.id);
      setSelectedIds(ids);
      selectedIdsRef.current = ids;
      setSelectedEdgeId("");
      selectedEdgeIdRef.current = "";
    }
  };

  // 记住上次使用的生成参数（模型/步数/画幅/时长），新建图片、视频卡片时沿用。
  const defaultNodeOptions = (type) => {
    const remembered = resolveRememberedOptions(type, lastOptionsRef.current, models);
    return {
      aspect: remembered.aspect,
      megapixels: remembered.megapixels,
      seconds: type === "video" ? remembered.seconds : 5,
      video_mode: "t2va",
      gen_mode: type === "video" ? remembered.gen_mode : "",
      checkpoint: remembered.checkpoint,
      steps: remembered.steps,
    };
  };

  // 新卡片优先放在当前选中卡片右侧，形成从左到右的流程；没有选中时放到视口中心。
  const nextNodePosition = (preset) => {
    const current = projectRef.current;
    const selectedNode = current?.nodes.find((node) => selectedIdsRef.current.includes(node.id));
    if (selectedNode) {
      return {
        x: Math.round(selectedNode.x + selectedNode.width + 80),
        y: Math.round(selectedNode.y),
      };
    }
    const center = viewportCenter();
    return {
      x: Math.round(center.x - preset.width / 2),
      y: Math.round(center.y - preset.height / 2),
    };
  };

  const addBlankNode = (type) => {
    const preset = CANVAS_NODE_DEFAULTS[type] || CANVAS_NODE_DEFAULTS.text;
    const position = nextNodePosition(preset);
    const extras = type === "image" || type === "video" ? { options: defaultNodeOptions(type) } : {};
    const node = createCanvasNode(type, position.x, position.y, extras);
    spawnNodes([node]);
    if (type === "image" || type === "video") {
      setGenNodeId(node.id);
    }
  };

  // 拖线松手在空白处：直接在落点创建兼容的图片/视频卡片并连上。
  const addConnectedNode = (fromId, type, worldX, worldY) => {
    const media = type === "video" ? "video" : "image";
    const preset = CANVAS_NODE_DEFAULTS[media];
    const node = createCanvasNode(
      media,
      Math.round(worldX),
      Math.round(worldY - preset.height / 2),
      { options: defaultNodeOptions(media) }
    );
    const current = projectRef.current;
    if (!current) return null;
    const nextEdges = addEdge(current.edges, fromId, node.id);
    if (!nextEdges) return null;
    mutateProject({ ...current, nodes: [...current.nodes, node], edges: nextEdges });
    setSelectedIds([node.id]);
    selectedIdsRef.current = [node.id];
    setSelectedEdgeId("");
    selectedEdgeIdRef.current = "";
    setGenNodeId(node.id);
    return node;
  };

  const openPicker = (kind, targetId = "") => {
    setPicker({
      kinds: [kind],
      multiple: !targetId,
      targetId,
      title: targetId ? `更换${kind === "image" ? "图片" : "视频"}` : `从作品库添加${kind === "image" ? "图片" : "视频"}`,
    });
  };

  const handleAdopted = (adopted) => {
    if (!picker || !adopted?.length) {
      setPicker(null);
      return;
    }
    const media = picker.kinds[0] === "video" ? "video" : "image";
    if (picker.targetId) {
      const first = adopted[0];
      mutateProject((previous) => (previous ? {
        ...previous,
        nodes: previous.nodes.map((node) => (
          node.id === picker.targetId
            ? {
                ...node,
                asset: adoptedToAsset(first, media),
                job_id: "",
                job_status: "completed",
                error: "",
              }
            : node
        )),
      } : previous));
      setFailedMedia((previous) => {
        const next = { ...previous };
        if (first.url) delete next[first.url];
        return next;
      });
      setPicker(null);
      return;
    }
    const preset = CANVAS_NODE_DEFAULTS[media];
    const origin = nextNodePosition(preset);
    const created = adopted.map((item, index) => createCanvasNode(
      media,
      origin.x + index * (preset.width + 28),
      origin.y,
      {
        title: item.name || "",
        asset: adoptedToAsset(item, media),
        job_status: "completed",
        options: defaultNodeOptions(media),
      }
    ));
    spawnNodes(created);
    setPicker(null);
  };

  const handleFilesPicked = async (event) => {
    const files = Array.from(event.target.files || []);
    event.target.value = "";
    const targetId = uploadTargetRef.current;
    uploadTargetRef.current = "";
    if (!files.length || !projectRef.current) return;
    const created = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      try {
        const response = await fetch(`/api/upload?filename=${encodeURIComponent(file.name)}`, {
          method: "POST",
          body: file,
        });
        let payload = null;
        try {
          payload = await response.json();
        } catch {
          payload = null;
        }
        if (!response.ok || !payload?.path) {
          throw new Error(payload?.error || t("上传失败（HTTP {status}）", { status: response.status }));
        }
        const media = payload.kind === "video" ? "video" : payload.kind === "image" ? "image" : "";
        if (!media) throw new Error(t("画布只支持图片或视频文件。"));
        const asset = {
          kind: "upload",
          media,
          path: payload.path,
          url: payload.url || "",
          name: payload.name || file.name,
          source_job_id: "",
        };
        if (targetId && !created.length) {
          mutateProject((previous) => (previous ? {
            ...previous,
            nodes: previous.nodes.map((node) => (
              node.id === targetId
                ? { ...node, asset, job_id: "", job_status: "completed", error: "" }
                : node
            )),
          } : previous));
          setFailedMedia((previous) => {
            const next = { ...previous };
            if (asset.url) delete next[asset.url];
            return next;
          });
          continue;
        }
        const preset = CANVAS_NODE_DEFAULTS[media];
        const origin = nextNodePosition(preset);
        created.push(createCanvasNode(
          media,
          origin.x + (index % 4) * (preset.width + 24),
          origin.y + Math.floor(index / 4) * (preset.height + 24),
          { title: asset.name, asset, job_status: "completed", options: defaultNodeOptions(media) }
        ));
      } catch (error) {
        toast(t("{name}：{error}", { name: file.name, error: t(error.message) }), "error", 6500);
      }
    }
    if (created.length) spawnNodes(created);
  };

  return {
    beginTextEdit,
    endTextEdit,
    beginRename,
    changeRename,
    cancelRename,
    commitRename,
    spawnNodes,
    defaultNodeOptions,
    addBlankNode,
    addConnectedNode,
    openPicker,
    handleAdopted,
    handleFilesPicked,
    viewportCenter,
    nextNodePosition,
  };
}
