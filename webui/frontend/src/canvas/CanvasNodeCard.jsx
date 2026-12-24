import React from "react";
import { CANVAS_NODE_DEFAULTS } from "./canvasModel.js";
import { canUpscaleAsset } from "./canvasPayload.js";
import { sourceJobIdOf } from "./canvasNodeStatus.js";

/**
 * 单张卡片的纯展示组件：用 React.memo 隔离 SSE 进度刷新与拖动时的整页重渲染——
 * 只有节点对象、选中/忙碌状态、自己的任务进度或素材失败状态变化时才重渲染。
 * 事件处理函数统一从 actionsRef.current 取最新实现，保持 props 稳定。
 */
export const CanvasNodeCard = React.memo(function CanvasNodeCard({
  node,
  selected,
  busy,
  jobLabel,
  jobPercent,
  failedUrl,
  renaming,
  renameDraft,
  actionsRef,
}) {
  const act = () => actionsRef.current || {};
  const preset = CANVAS_NODE_DEFAULTS[node.type] || CANVAS_NODE_DEFAULTS.text;
  const asset = node.asset || null;
  const assetUrl = node.type === "text" ? "" : (failedUrl ? "" : asset?.url || "");
  const running = Boolean(jobLabel);
  const isFailed = ["failed", "canceled", "interrupted"].includes(node.job_status);
  const displayTitle = node.title || asset?.name || `未命名${preset.label}`;
  const sourceJobId = sourceJobIdOf(node);
  const canUpscale = canUpscaleAsset(asset);
  const canReuse = Boolean(sourceJobId && act().reuseNodeJob);
  const editableText = node.type === "text";
  return (
    <section
      className={`canvas-node canvas-node-${node.type}${selected ? " selected" : ""}${running ? " busy" : ""}`}
      style={{ left: node.x, top: node.y, width: node.width, height: node.height }}
      data-node-id={node.id}
      onPointerDown={(event) => act().onNodePointerDown?.(event, node)}
      aria-label={`${preset.label}卡片：${displayTitle}`}
    >
      <header className="canvas-node-head">
        <span className={`canvas-node-badge badge-${node.type}`}>{preset.label}</span>
        {renaming ? (
          <input
            className="canvas-node-title-input"
            value={renameDraft}
            maxLength={120}
            aria-label="卡片名称"
            autoFocus
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => act().changeRename?.(event.target.value)}
            onBlur={() => act().commitRename?.(node)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                event.preventDefault();
                act().cancelRename?.();
              }
            }}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={(event) => event.stopPropagation()}
          />
        ) : (
          <span
            className="canvas-node-title"
            title={`${displayTitle}（双击重命名）`}
            onDoubleClick={(event) => {
              event.stopPropagation();
              act().beginRename?.(node, displayTitle);
            }}
          >
            {displayTitle}
          </span>
        )}
        <div className="canvas-node-actions">
          {node.type !== "text" ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="打开生成面板"
              aria-label="生成"
              onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
            >
              ▷
            </button>
          ) : null}
          {String(node.prompt || "").trim() ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="查看这张卡片使用的完整提示词"
              aria-label="查看提示词"
              onClick={(event) => { event.stopPropagation(); act().viewPrompt?.(node.id); }}
            >
              文
            </button>
          ) : null}
          {canUpscale ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="超分 ×2（RelayVSR，新建派生卡片）"
              aria-label="超分"
              disabled={busy}
              onClick={(event) => { event.stopPropagation(); act().runUpscale?.(node.id); }}
            >
              ⤢
            </button>
          ) : null}
          {canReuse ? (
            <button
              type="button"
              className="canvas-node-btn"
              title="带入创作台复用参数"
              aria-label="带入创作台"
              onClick={(event) => { event.stopPropagation(); act().reuseNodeJob?.(node); }}
            >
              ↺
            </button>
          ) : null}
          <button
            type="button"
            className="canvas-node-btn"
            title="复制卡片 (Ctrl+D)"
            aria-label="复制卡片"
            onClick={(event) => { event.stopPropagation(); act().duplicateNode?.(node); }}
          >
            ⧉
          </button>
          <button
            type="button"
            className="canvas-node-btn danger"
            title="删除卡片 (Delete)"
            aria-label="删除卡片"
            onClick={(event) => { event.stopPropagation(); act().deleteNode?.(node); }}
          >
            ✕
          </button>
        </div>
      </header>

      <div className="canvas-node-body">
        {editableText ? (
          <textarea
            className="canvas-node-textarea"
            value={node.text || ""}
            placeholder="写下提示词、想法或备注；连到右侧的卡片会自动读取这段文字。"
            spellCheck="false"
            onChange={(event) => act().changeText?.(node.id, event.target.value)}
            onFocus={() => act().beginTextEdit?.()}
            onBlur={() => act().endTextEdit?.()}
          />
        ) : assetUrl ? (
          asset.media === "video" ? (
            <video
              className="canvas-node-media"
              src={assetUrl}
              controls
              preload="metadata"
              playsInline
              onError={() => act().mediaError?.(asset.url)}
            />
          ) : (
            <img
              className="canvas-node-media canvas-node-media-previewable"
              src={assetUrl}
              alt={displayTitle}
              title="点击查看大图"
              draggable={false}
              loading="lazy"
              onError={() => act().mediaError?.(asset.url)}
              onClick={(event) => {
                event.stopPropagation();
                act().previewImage?.({ url: assetUrl, title: displayTitle, prompt: node.prompt || "" });
              }}
            />
          )
        ) : (
          <div className="canvas-node-empty">
            <span>
              {asset?.url && failedUrl
                ? "素材已不可用（可能作品已被删除）"
                : node.type === "image" ? "还没有图片" : "还没有视频"}
            </span>
            <div className="canvas-node-empty-actions">
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().pickAsset?.(node.type, node.id); }}
              >
                从作品库选择
              </button>
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().uploadToNode?.(node.id); }}
              >
                上传文件
              </button>
            </div>
            {!isFailed ? (
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
              >
                打开生成面板
              </button>
            ) : null}
          </div>
        )}

        {running ? (
          <div className="canvas-node-status" data-state="running">
            <span className="view-loading-spinner" aria-hidden="true" />
            <strong>{jobLabel}{jobPercent ? ` ${jobPercent}%` : ""}</strong>
            <button
              type="button"
              className="mini-button"
              onClick={(event) => { event.stopPropagation(); act().cancelNodeJob?.(node); }}
            >
              停止
            </button>
          </div>
        ) : null}
        {!running && isFailed ? (
          <div className="canvas-node-status" data-state="error" title={node.error || "生成失败"}>
            <strong>{node.error || "生成失败"}</strong>
            <button
              type="button"
              className="mini-button"
              title={node.gen_meta ? "按上次提交快照重试（沿用上次参考素材与参数）" : "打开生成面板重试"}
              onClick={(event) => {
                event.stopPropagation();
                if (node.gen_meta) act().retryNode?.(node);
                else act().openGeneration?.(node.id);
              }}
            >
              重试
            </button>
          </div>
        ) : null}
      </div>

      <span
        className="canvas-handle canvas-handle-in"
        data-side="input"
        title="输入"
        aria-hidden="true"
      />
      <span
        className="canvas-handle canvas-handle-out"
        data-side="output"
        title="拖动连线到另一张卡片"
        onPointerDown={(event) => act().onConnectPointerDown?.(event, node)}
      />
      <span
        className="canvas-resize"
        title="拖动调整卡片大小"
        onPointerDown={(event) => act().onResizePointerDown?.(event, node)}
      />
    </section>
  );
}, (previous, next) => (
  previous.node === next.node
  && previous.selected === next.selected
  && previous.busy === next.busy
  && previous.jobLabel === next.jobLabel
  && previous.jobPercent === next.jobPercent
  && previous.failedUrl === next.failedUrl
  && previous.renaming === next.renaming
  && previous.renameDraft === next.renameDraft
  && previous.actionsRef === next.actionsRef
));
