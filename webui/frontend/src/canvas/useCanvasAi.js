import { basename, toast } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";
import {
  extractMentionTokens,
  protectCanvasMentions,
  requestPromptAssistant,
} from "../shared/promptAssistantClient.js";
import { canvasRefRole, orderedUpstreamImageNodes, upstreamPrompt } from "./canvasModel.js";
import { pruneMentions, resolveCanvasMentions } from "./canvasMentions.js";
import { CANVAS_VIDEO_REF_LIMIT, resolveCanvasVideoMode } from "./canvasPayload.js";

/**
 * 画布 AI 提示词助手：根据当前节点、上游文本与参考图角色，请求优化/生成/运动提示词。
 *
 * 从 CanvasPage 抽出的逻辑块；状态与 ref 仍由宿主定义，通过参数注入。
 */
export function useCanvasAi({ projectRef, genNode, canvasAi, setCanvasAi }) {
  const { t } = useI18n();
  const runCanvasAiPrompt = async (requestedAction = "optimize") => {
    const current = projectRef.current;
    const node = current?.nodes.find((item) => item.id === genNode?.id);
    if (!current || !node || canvasAi.busyId) return;
    const action = ["optimize", "generate", "motion"].includes(requestedAction)
      ? requestedAction
      : "optimize";
    const currentPrompt = String(node.prompt || "").trim();
    const upstreamText = upstreamPrompt(current.nodes, current.edges, node.id);
    const source = action === "generate"
      ? (currentPrompt || upstreamText)
      : currentPrompt;
    if (!source) {
      toast(
        action === "generate"
          ? t("请先写一句创意，或连接一个上游文本卡片。")
          : t("请先填写提示词，再让 AI 优化。"),
        "warning",
        3600
      );
      return;
    }

    const upstreamImageNodes = orderedUpstreamImageNodes(
      current.nodes,
      current.edges,
      node.id,
      node.options?.ref_order
    );
    const baseVideoMode = resolveCanvasVideoMode(
      node.options?.gen_mode || "",
      upstreamImageNodes.length
    );
    const mentionResult = resolveCanvasMentions({
      prompt: source,
      mentions: node.options?.mentions,
      nodes: current.nodes,
      edges: current.edges,
      nodeId: node.id,
      targetType: node.type,
      videoMode: baseVideoMode,
    });
    const effectiveGenMode = mentionResult.hasExplicitImages
      ? mentionResult.videoMode
      : baseVideoMode;
    const effectiveImages = (
      mentionResult.hasExplicitImages ? mentionResult.imageNodes : upstreamImageNodes
    ).slice(0, node.type === "video"
      ? (effectiveGenMode === "ref2va" ? CANVAS_VIDEO_REF_LIMIT : 2)
      : 8);
    const imageRoles = effectiveImages.map((item, index) => ({
      role: canvasRefRole(index, node.type, effectiveGenMode),
      name: item.title || item.asset?.name || basename(item.asset?.path || "") || "",
    }));
    const usedImageRoles = imageRoles.filter(
      (item) => !["不使用", "忽略"].includes(item.role)
    );
    const motionInstruction = [
      "保留原有主体、动作、场景、@ 引用和参考顺序，",
      "重点补全镜头运动、动作连续性、同步环境声与氛围；",
      "不要新增剧情、切换场景或改变参考图职责。",
    ].join("");

    setCanvasAi({ busyId: node.id, suggestion: null });
    try {
      const data = await requestPromptAssistant({
        mode: action === "generate" ? "generate" : "optimize",
        prompt: action === "generate" ? "" : source,
        instruction: action === "generate" ? source : (action === "motion" ? motionInstruction : ""),
        language: "zh",
        workflow: node.type === "video" ? "text" : "image",
        context: {
          canvas_prompt: true,
          canvas_mentions: extractMentionTokens(source),
          target_type: node.type,
          aspect: node.options?.aspect || "",
          frames: node.type === "video" ? node.options?.frames : undefined,
          seconds: node.type === "video" ? node.options?.seconds : undefined,
          video_mode: node.type === "video" ? effectiveGenMode : "",
          image_roles: usedImageRoles,
          upstream_text: upstreamText.slice(0, 4000),
          reference_kinds: usedImageRoles.length ? { image: usedImageRoles.length } : {},
        },
      });
      const safe = protectCanvasMentions(source, data.prompt);
      setCanvasAi({
        busyId: "",
        suggestion: {
          nodeId: node.id,
          action,
          prompt: safe,
          mentions: pruneMentions(safe, node.options?.mentions || []),
          basePrompt: String(node.prompt || ""),
          baseUpstreamText: upstreamText,
        },
      });
    } catch (error) {
      setCanvasAi({ busyId: "", suggestion: null });
      toast(t(error.message), "error", 7200);
    }
  };

  return { runCanvasAiPrompt };
}
