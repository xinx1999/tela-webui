import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { basename, shortName } from "../shared/api.js";
import { CanvasPromptField } from "./CanvasPromptField.jsx";
import { PromptViewer } from "../ui/PromptViewer.jsx";
import { isGenMetaInputsStale } from "./canvasGenMeta.js";
import {
  CANVAS_DEFAULT_STEPS,
  CANVAS_MEGAPIXELS,
  CANVAS_VIDEO_MODES,
  CANVAS_VIDEO_SECONDS,
  normalizeCanvasMegapixels,
} from "./canvasPayload.js";
import { CANVAS_ASPECTS, canvasRefRole } from "./canvasModel.js";

/** 卡片生成面板：提示词、上游参考顺序、模型参数与提交。 */
export function CanvasGenPanel({
  genNode,
  genPanelRef,
  genPanelPos,
  nodes,
  genUpstream,
  genMentionInfo,
  genMeta,
  genVideoMode,
  canvasAi,
  busyNodeId,
  genJobState,
  genAutoModel,
  genCheckpointGroups,
  genCheckpointMismatch,
  onClose,
  onUpdatePrompt,
  onUpdateOption,
  onRunAiPrompt,
  onDismissAi,
  onSetRefOrder,
  onMoveRefImage,
  onSetFirstRefImage,
  onViewPrompt,
  onRetryGeneration,
  onCancelNodeJob,
  onSubmitGeneration,
  onBeginTextEdit,
  onEndTextEdit,
}) {
  const { t } = useI18n();
  const [aiMenuOpen, setAiMenuOpen] = useState(false);
  const aiMenuRef = useRef(null);
  const currentPrompt = String(genNode?.prompt || "").trim();
  const upstreamText = String(genUpstream?.textPrompt || "").trim();
  const aiBusy = Boolean(genNode && canvasAi.busyId === genNode.id);
  const aiRunning = Boolean(canvasAi.busyId);
  const canOptimize = Boolean(currentPrompt) && !aiRunning;
  const canGenerate = Boolean(currentPrompt || upstreamText) && !aiRunning;

  useEffect(() => {
    setAiMenuOpen(false);
  }, [genNode?.id]);

  useEffect(() => {
    if (!aiMenuOpen) return undefined;
    const closeMenu = (event) => {
      if (!aiMenuRef.current?.contains(event.target)) setAiMenuOpen(false);
    };
    const closeOnEscape = (event) => {
      if (event.key === "Escape") setAiMenuOpen(false);
    };
    document.addEventListener("pointerdown", closeMenu);
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.removeEventListener("pointerdown", closeMenu);
      document.removeEventListener("keydown", closeOnEscape);
    };
  }, [aiMenuOpen]);

  const runAi = (action) => {
    setAiMenuOpen(false);
    onRunAiPrompt?.(action);
  };

  const suggestion = canvasAi.suggestion?.nodeId === genNode?.id
    ? canvasAi.suggestion
    : null;
  const suggestionStale = Boolean(suggestion) && (
    String(genNode?.prompt || "") !== String(suggestion.basePrompt || "")
    || String(genUpstream?.textPrompt || "") !== String(suggestion.baseUpstreamText || "")
  );
  const actionLabel = suggestion?.action === "generate"
    ? "根据素材生成"
    : suggestion?.action === "motion"
      ? "补全镜头运动"
      : "优化当前提示词";

  return genNode ? (
  <div
    className="canvas-gen-panel"
    data-canvas-no-zoom
    role="dialog"
    aria-label={t("卡片生成面板")}
    ref={genPanelRef}
    style={genPanelPos ? { left: genPanelPos.left, top: genPanelPos.top, width: genPanelPos.width } : undefined}
  >
    <div className="canvas-gen-head">
      <div>
        <span className="eyebrow">
          生成 · {genNode.type === "image" ? "图片" : "视频卡片"}
          {genMeta?.modeLabel ? ` · ${genMeta.modeLabel}` : ""}
        </span>
        <strong>{genNode.title || (genNode.type === "image" ? "未命名图片" : "未命名视频")}</strong>
      </div>
      <button
        type="button"
        className="icon-button"
        aria-label={t("关闭生成面板")}
        onClick={() => onClose()}
      >
        ✕
      </button>
    </div>
    <div className="canvas-gen-prompt-head">
      <span>提示词</span>
      <div className="canvas-gen-prompt-tools">
        <PromptViewer
          label="生成提示词"
          value={genNode.prompt || ""}
          placeholder={genNode.type === "image"
            ? "描述要生成的图片；当前为空时会使用连接的上游文本卡片。"
            : "描述镜头、动作、对白与环境声；当前为空时使用上游文本，连接 1 张图作首帧、2 张图作首尾帧。"}
          onChange={(value) => onUpdatePrompt(genNode.id, value)}
        />
        <div className="canvas-gen-ai-menu" ref={aiMenuRef}>
          <button
            type="button"
            className="mini-button canvas-gen-ai-button"
            disabled={aiRunning || (!canOptimize && !canGenerate)}
            aria-expanded={aiMenuOpen}
            aria-haspopup="menu"
            onClick={() => setAiMenuOpen((open) => !open)}
            title="优化现有提示词，或结合上游文本和图片素材生成"
          >
            {aiBusy ? "AI 处理中…" : "AI 帮写 ▾"}
          </button>
          {aiMenuOpen ? (
            <div className="canvas-gen-ai-menu-pop" role="menu" data-canvas-no-zoom>
              <button
                type="button"
                role="menuitem"
                disabled={!currentPrompt}
                onClick={() => runAi("optimize")}
              >
                <strong>优化当前提示词</strong>
                <span>保留原意，补全画面、动作与镜头细节</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!currentPrompt && !upstreamText}
                onClick={() => runAi("generate")}
              >
                <strong>{currentPrompt ? "结合素材扩写" : "根据上游文本生成"}</strong>
                <span>
                  {upstreamText
                    ? "读取上游文本与图片角色，自动保留 @ 顺序"
                    : "把当前一句话创意扩写成完整提示词"}
                </span>
              </button>
              {genNode.type === "video" ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={!currentPrompt}
                  onClick={() => runAi("motion")}
                >
                  <strong>补镜头运动与环境声</strong>
                  <span>只补运动、连续性和声音，不改主体剧情</span>
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
    <CanvasPromptField
      value={genNode.prompt || ""}
      mentions={genNode.options?.mentions || []}
      nodes={nodes}
      imageNodes={genUpstream.imageNodes}
      textNodes={genUpstream.textNodes}
      targetType={genNode.type}
      placeholder={genNode.type === "image"
        ? "描述要生成的图片；当前为空时使用上游文本，或输入 @ 引用指定上游卡片。"
        : "描述镜头、动作、对白与环境声；当前为空时使用上游文本，也可连接图片或输入 @ 指定参考。"}
      onChange={(value, nextMentions) => onUpdatePrompt(genNode.id, value, nextMentions)}
      onFocus={onBeginTextEdit}
      onBlur={onEndTextEdit}
    />
    {suggestion ? (
      <div className="canvas-gen-ai-suggestion" data-canvas-no-zoom>
        <div className="canvas-gen-ai-head">
          <span>AI 建议 · {actionLabel}</span>
          <span>{String(suggestion.prompt || "").length} / 4000 字符</span>
        </div>
        {suggestionStale ? (
          <div className="canvas-gen-ai-stale">
            提示词或上游文本在生成后发生了变化。建议重新生成后再应用。
          </div>
        ) : null}
        <pre>{suggestion.prompt}</pre>
        <div className="canvas-gen-ai-actions">
          <button
            type="button"
            className="mini-button accent-button"
            onClick={() => {
              onUpdatePrompt(genNode.id, suggestion.prompt, suggestion.mentions);
              onDismissAi();
            }}
          >
            {suggestionStale ? "覆盖当前内容" : "应用建议"}
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => runAi(suggestion.action || "optimize")}
            disabled={aiRunning}
          >
            重新生成
          </button>
          <button
            type="button"
            className="mini-button"
            onClick={() => onDismissAi()}
          >
            放弃
          </button>
        </div>
      </div>
    ) : null}
    <div className="canvas-gen-hint">
      {genMeta?.error ? (
        <span className="canvas-gen-error">{genMeta.error}</span>
      ) : (
        <>
          <span>
            使用模型：<strong title={genMeta?.fullLabel || undefined}>{genMeta?.label || "…"}</strong>
            {genMeta?.precision ? (
              <em className="canvas-gen-tag">{String(genMeta.precision).toUpperCase()} · {genMeta.steps} 步</em>
            ) : null}
          </span>
          {genMeta?.summary ? (
            <span className="canvas-gen-config" title={genMeta.summary.detail}>
              {genMeta.summary.main} · {genMeta.summary.detail}
              {genMeta.summary.encoder ? ` · ${genMeta.summary.encoder}` : ""}
            </span>
          ) : null}
          {genMeta?.summary?.manualNote ? (
            <span className="canvas-gen-manual-note">
              {genMeta.summary.manualNote}
              <button
                type="button"
                className="canvas-gen-reset-model"
                onClick={() => onUpdateOption(genNode.id, { checkpoint: "" })}
              >
                切回自动
              </button>
            </span>
          ) : genNode?.options?.checkpoint ? (
            <button
              type="button"
              className="canvas-gen-reset-model"
              onClick={() => onUpdateOption(genNode.id, { checkpoint: "" })}
            >
              切回自动
            </button>
          ) : null}
          {genMentionInfo.explicitCount ? (
            <span className="canvas-gen-upstream">
              {`已用 @ 指定 ${genMentionInfo.explicitCount} 张图片：按引用顺序参与生成，其余上游图片不发送`}
            </span>
          ) : genUpstream.textCount || genUpstream.images.length ? (
            <span className="canvas-gen-upstream">
              {genUpstream.textCount
                ? (currentPrompt
                    ? "当前提示词会优先使用，上游文本仅在清空后生效"
                    : "上游文本会作为本次提示词")
                : ""}
              {genUpstream.images.length
                ? `${genUpstream.textCount ? " · " : ""}${
                    genNode.type === "video" && genVideoMode === "ref2va"
                      ? `上游图片 ${genUpstream.images.length} 张：全部作为多图参考（--ref）`
                      : genNode.type === "video" && genVideoMode === "t2va"
                        ? `文生视频模式，上游 ${genUpstream.images.length} 张图片不使用`
                        : genNode.type === "video" && genUpstream.images.length >= 2
                          ? `上游图片 ${genUpstream.images.length} 张：第 1 张作首帧、第 2 张作尾帧（其余忽略）`
                          : genNode.type === "video"
                            ? `上游图片 ${genUpstream.images.length} 张：第 1 张作首帧`
                            : `上游图片 ${genUpstream.images.length} 张作为参考图`
                  }`
                : ""}
            </span>
          ) : (
            <span className="canvas-gen-upstream">
              {genNode.type === "video"
                ? genVideoMode === "ref2va"
                  ? "多图参考模式需要连接至少一张上游图片"
                  : "未连接上游图片，将文生视频；可再连第 2 张图作为尾帧"
                : "未连接上游卡片"}
            </span>
          )}
          {genNode.type === "video" && genVideoMode === "ref2va" && !genUpstream.images.length && !genMentionInfo.explicitCount ? (
            <span className="canvas-gen-error">尚无参考图，请连接至少一张图片卡片</span>
          ) : null}
          {genMentionInfo.ignoredTokens.length ? (
            <span className="canvas-gen-error">
              {`有 @ 引用未生效（${genMentionInfo.ignoredTokens.map((item) => `${item.token}：${item.reason}`).join("；")}）`}
            </span>
          ) : null}
        </>
      )}
    </div>
    {genNode.type === "video" ? (
      <div className="canvas-gen-row canvas-gen-mode-row">
        <label htmlFor="canvas-gen-mode">
          生成模式
          <select
            id="canvas-gen-mode"
            value={genNode.options?.gen_mode || ""}
            onChange={(event) => onUpdateOption(genNode.id, { gen_mode: event.target.value })}
            aria-label={t("视频生成模式")}
          >
            {CANVAS_VIDEO_MODES.map((item) => (
              <option key={item.value} value={item.value}>{item.label}</option>
            ))}
          </select>
        </label>
        <span className="canvas-gen-mode-hint">
          {genVideoMode === "ref2va"
            ? "上游图片全部作为参考图，走 Ref2VA 主模型"
            : genVideoMode === "fl2va"
              ? "上游图片作首帧 / 首尾帧"
              : "仅用提示词生成"}
        </span>
      </div>
    ) : null}
    {genUpstream.imageNodes.length >= 2 ? (
      <div className="canvas-gen-ref-order">
        <div className="canvas-gen-ref-order-head">
          <span>参考顺序</span>
          <span className="canvas-gen-ref-order-source">
            {Array.isArray(genNode.options?.ref_order) && genNode.options.ref_order.length
              ? "已手动调整"
              : "按连线顺序"}
          </span>
          <button
            type="button"
            className="canvas-gen-reset-model"
            onClick={() => onSetRefOrder(genNode.id, [])}
            disabled={!Array.isArray(genNode.options?.ref_order)
              || !genNode.options.ref_order.length}
          >
            按连线重置
          </button>
        </div>
        <div className="canvas-gen-ref-list">
          {genUpstream.imageNodes.map((node, index) => (
            <div className="canvas-gen-ref-item" key={node.id}>
              <span className="canvas-gen-ref-index">{index + 1}</span>
              {node.asset?.url ? (
                <img className="canvas-gen-ref-thumb" src={node.asset.url} alt="" />
              ) : null}
              <span
                className="canvas-gen-ref-name"
                title={node.title || node.asset?.name || ""}
              >
                {node.title || node.asset?.name
                  || basename(node.asset?.path || "") || `图片 ${index + 1}`}
              </span>
              <span className="canvas-gen-ref-role">
                {canvasRefRole(index, genNode.type, genVideoMode)}
              </span>
              <div className="canvas-gen-ref-actions">
                <button
                  type="button"
                  aria-label={`将第 ${index + 1} 张${genNode.type === "video" && genVideoMode === "fl2va" ? "设为首帧" : "排到第一"}`}
                  title={genNode.type === "video" && genVideoMode === "fl2va" ? "设为首帧" : "排到第一"}
                  onClick={() => onSetFirstRefImage(node.id)}
                  disabled={index === 0}
                >⇤</button>
                <button
                  type="button"
                  aria-label={`上移第 ${index + 1} 张`}
                title={t("上移")}
                  onClick={() => onMoveRefImage(node.id, -1)}
                  disabled={index === 0}
                >↑</button>
                <button
                  type="button"
                  aria-label={`下移第 ${index + 1} 张`}
                title={t("下移")}
                  onClick={() => onMoveRefImage(node.id, 1)}
                  disabled={index === genUpstream.imageNodes.length - 1}
                >↓</button>
              </div>
            </div>
          ))}
        </div>
      </div>
    ) : null}
    {genNode.gen_meta ? (
      <div className="canvas-gen-meta">
        <div className="canvas-gen-meta-head">
          <span className="canvas-gen-meta-title">
            上次提交 · {genNode.gen_meta.width}×{genNode.gen_meta.height} · {genNode.gen_meta.steps} 步
          </span>
          <span className="canvas-gen-spacer" />
          <button
            type="button"
            className="canvas-gen-reset-model"
            onClick={() => onViewPrompt(genNode.gen_meta.prompt || "")}
          >
            查看提示词
          </button>
          <button
            type="button"
            className="mini-button accent-outline"
            disabled={busyNodeId === genNode.id || Boolean(genJobState)}
            onClick={() => onRetryGeneration(genNode)}
            title="按上次提交的快照重新生成，沿用当时的参考素材与参数"
          >
            按上次重试
          </button>
        </div>
        {genNode.gen_meta.inputs?.length ? (
          <div className="canvas-gen-meta-inputs">
            {genNode.gen_meta.inputs.map((input, index) => (
              <span className="canvas-gen-meta-input" key={`${input.node_id || input.path}-${index}`}>
                {input.url ? <img className="canvas-gen-ref-thumb" src={input.url} alt="" /> : null}
                <em>{input.role || `图 ${index + 1}`}</em>
                <span title={input.name}>{input.name || `素材 ${index + 1}`}</span>
              </span>
            ))}
          </div>
        ) : null}
        {isGenMetaInputsStale(
          genNode.gen_meta,
          genUpstream.imageNodes.slice(0, 8).map((node) => node.asset?.path || "")
        ) ? (
          <span className="canvas-gen-meta-stale">
            当前连线/上游素材与上次不同；重试将沿用上次快照的参考素材，不受连线变动影响。
          </span>
        ) : null}
      </div>
    ) : null}
    <div className="canvas-gen-row canvas-gen-model-row">
      <label className="canvas-gen-model-field" htmlFor="canvas-gen-model">
        模型
        <select
          id="canvas-gen-model"
          value={genNode.options?.checkpoint || ""}
          onChange={(event) => onUpdateOption(genNode.id, { checkpoint: event.target.value })}
          aria-label={t("生成模型")}
        >
          <option value="" title={genAutoModel.fullPath}>自动 · {genAutoModel.label}</option>
          {genCheckpointGroups.map((group) => (
            <optgroup key={group.label} label={group.label}>
              {group.items.map((item) => (
                <option key={item.value || item.text} value={item.value} title={item.title}>
                  {item.text}
                </option>
              ))}
            </optgroup>
          ))}
          {genCheckpointMismatch ? (
            <option
              value={genNode.options?.checkpoint || ""}
              title={genNode.options?.checkpoint || ""}
            >
              {shortName(genNode.options?.checkpoint || "", 30)}（不适用于当前模式）
            </option>
          ) : null}
        </select>
      </label>
      <label htmlFor="canvas-gen-steps">
        步数
        <input
          id="canvas-gen-steps"
          type="number"
          min="1"
          max="50"
          step="1"
          value={String(genNode.options?.steps ?? CANVAS_DEFAULT_STEPS)}
          onChange={(event) => onUpdateOption(genNode.id, { steps: event.target.value })}
          aria-label={t("生成步数")}
          title="可直接输入 1–50 步，默认 6 步"
        />
      </label>
      <span className="canvas-gen-spacer" />
    </div>
    <div className="canvas-gen-row">
      <label htmlFor="canvas-gen-aspect">
        画幅
        <select
          id="canvas-gen-aspect"
          value={genNode.options?.aspect || (genNode.type === "image" ? "1:1" : "16:9")}
          onChange={(event) => onUpdateOption(genNode.id, { aspect: event.target.value })}
          aria-label={t("画幅")}
        >
          {CANVAS_ASPECTS.map((aspect) => (
            <option key={aspect} value={aspect}>{aspect}</option>
          ))}
        </select>
      </label>
      <label htmlFor="canvas-gen-megapixels">
        输出像素
        <select
          id="canvas-gen-megapixels"
          value={normalizeCanvasMegapixels(genNode.type, genNode.options?.megapixels)}
          onChange={(event) => onUpdateOption(genNode.id, { megapixels: event.target.value })}
          aria-label={t("输出像素")}
        >
          {CANVAS_MEGAPIXELS[genNode.type === "image" ? "image" : "video"].map((mp) => (
            <option key={mp} value={mp}>{mp} MP</option>
          ))}
        </select>
      </label>
      {genNode.type === "video" ? (
        <label htmlFor="canvas-gen-seconds">
          时长
          <select
            id="canvas-gen-seconds"
            value={genNode.options?.seconds || 5}
            onChange={(event) => onUpdateOption(genNode.id, { seconds: Number(event.target.value) || 5 })}
            aria-label={t("时长")}
          >
            {CANVAS_VIDEO_SECONDS.map((seconds) => (
              <option key={seconds} value={seconds}>{seconds} 秒</option>
            ))}
          </select>
        </label>
      ) : null}
      <span className="canvas-gen-spacer" />
      {genJobState ? (
        <button
          type="button"
          className="mini-button"
          onClick={() => onCancelNodeJob(genNode)}
        >
          停止
        </button>
      ) : null}
      <button
        type="button"
        className="mini-button accent-button"
        onClick={() => onSubmitGeneration(genNode.id)}
        disabled={busyNodeId === genNode.id || Boolean(genJobState) || !String(genNode.prompt || "").trim() || Boolean(genMeta?.error)}
        title={genJobState ? "当前任务运行中，可先停止或等完成后再生成" : "提交生成任务"}
      >
        {busyNodeId === genNode.id ? "提交中…" : genJobState ? "生成中…" : "生成"}
      </button>
    </div>
  </div>
  ) : null;
}
