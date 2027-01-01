import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { useJobProgress } from "../shared/jobStore.js";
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
  previewPending = false,
  renaming,
  renameDraft,
  actionsRef,
}) {
  const { t } = useI18n();
  // 画布只拿得到 jobs 列表快照；SSE progress 帧只更新 jobStore.progressMap，
  // 不触发 App 重渲染。卡片自己订阅当前任务进度，才能与作品库同步刷新百分比。
  const liveProgress = useJobProgress(jobLabel ? node.job_id || "" : "");
  const livePercentValue = Number(liveProgress.progress);
  const livePercent = jobLabel && Number.isFinite(livePercentValue) && livePercentValue > 0
    ? String(Math.min(100, Math.round(livePercentValue)))
    : "";
  const displayPercent = livePercent || jobPercent;
  const act = () => actionsRef.current || {};
  const preset = CANVAS_NODE_DEFAULTS[node.type] || CANVAS_NODE_DEFAULTS.text;
  const asset = node.asset || null;
  const assetUrl = node.type === "text" ? "" : (failedUrl ? "" : asset?.url || "");
  const running = Boolean(jobLabel);
  const isFailed = ["failed", "canceled", "interrupted"].includes(node.job_status);
  const displayTitle = node.title || asset?.name || t("未命名{label}", { label: t(preset.label) });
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
      aria-label={t("{label}卡片：{title}", { label: t(preset.label), title: displayTitle })}
    >
      <header className="canvas-node-head">
        <span className={`canvas-node-badge badge-${node.type}`}>{t(preset.label)}</span>
        {renaming ? (
          <input
            className="canvas-node-title-input"
            value={renameDraft}
            maxLength={120}
            aria-label={t("卡片名称")}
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
            title={t("{title}（双击重命名）", { title: displayTitle })}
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
              title={t("打开生成面板")}
              aria-label={t("生成")}
              onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
            >
              ▷
            </button>
          ) : null}
          {String(node.prompt || "").trim() ? (
            <button
              type="button"
              className="canvas-node-btn"
              title={t("查看这张卡片使用的完整提示词")}
              aria-label={t("查看提示词")}
              onClick={(event) => { event.stopPropagation(); act().viewPrompt?.(node.id); }}
            >
              {t("文")}
            </button>
          ) : null}
          {canUpscale ? (
            <button
              type="button"
              className="canvas-node-btn"
              title={t("超分 ×2（RelayVSR，新建派生卡片）")}
              aria-label={t("超分")}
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
              title={t("带入创作台复用参数")}
              aria-label={t("带入创作台")}
              onClick={(event) => { event.stopPropagation(); act().reuseNodeJob?.(node); }}
            >
              ↺
            </button>
          ) : null}
          <button
            type="button"
            className="canvas-node-btn"
            title={t("复制卡片 (Ctrl+D)")}
            aria-label={t("复制卡片")}
            onClick={(event) => { event.stopPropagation(); act().duplicateNode?.(node); }}
          >
            ⧉
          </button>
          <button
            type="button"
            className="canvas-node-btn danger"
            title={t("删除卡片 (Delete)")}
            aria-label={t("删除卡片")}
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
            placeholder={t("写下提示词、想法或备注；连到右侧的卡片会自动读取这段文字。")}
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
              title={t("点击查看大图")}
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
                ? t("素材已不可用（可能作品已被删除）")
                : node.type === "image" ? t("还没有图片") : t("还没有视频")}
            </span>
            <div className="canvas-node-empty-actions">
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().pickAsset?.(node.type, node.id); }}
              >
                {t("从作品库选择")}
              </button>
              <button
                type="button"
                className="mini-button"
                onClick={(event) => { event.stopPropagation(); act().uploadToNode?.(node.id); }}
              >
                {t("上传文件")}
              </button>
            </div>
            {!isFailed ? (
              <button
                type="button"
                className="mini-button accent-outline"
                onClick={(event) => { event.stopPropagation(); act().openGeneration?.(node.id); }}
              >
                {t("打开生成面板")}
              </button>
            ) : null}
          </div>
        )}

        {running ? (
          <div className="canvas-node-status" data-state="running">
            <span className="view-loading-spinner" aria-hidden="true" />
            <strong>{jobLabel}{displayPercent ? ` ${displayPercent}%` : ""}</strong>
            <button
              type="button"
              className="mini-button"
              onClick={(event) => { event.stopPropagation(); act().cancelNodeJob?.(node); }}
            >
              {t("停止")}
            </button>
          </div>
        ) : null}
        {!running && isFailed ? (
          <div className="canvas-node-status" data-state="error" title={t(node.error || "生成失败")}>
            <strong>{t(node.error || "生成失败")}</strong>
            <button
              type="button"
              className="mini-button"
              title={node.gen_meta ? t("按上次提交快照重试（沿用上次参考素材与参数）") : t("打开生成面板重试")}
              onClick={(event) => {
                event.stopPropagation();
                if (node.gen_meta) act().retryNode?.(node);
                else act().openGeneration?.(node.id);
              }}
            >
              {t("重试")}
            </button>
          </div>
        ) : null}
        {!running && !isFailed && previewPending ? (
          <div
            className="canvas-node-status canvas-node-preview-status"
            data-state="preview"
            title={t("一采预览已完成。确认效果后提交二采精修，或丢弃预览释放潜变量。")}
            onPointerDown={(event) => event.stopPropagation()}
          >
            <strong>{t("待精修")}</strong>
            <button
              type="button"
              className="mini-button accent-outline"
              onClick={(event) => { event.stopPropagation(); act().refinePreview?.(node); }}
            >
              {t("精修此条")}
            </button>
            <button
              type="button"
              className="mini-button danger-outline"
              onClick={(event) => { event.stopPropagation(); act().discardPreview?.(node); }}
            >
              {t("丢弃预览")}
            </button>
          </div>
        ) : null}
      </div>

      <span
        className="canvas-handle canvas-handle-in"
        data-side="input"
        title={t("输入")}
        aria-hidden="true"
      />
      <span
        className="canvas-handle canvas-handle-out"
        data-side="output"
        title={t("拖动连线到另一张卡片")}
        onPointerDown={(event) => act().onConnectPointerDown?.(event, node)}
      />
      <span
        className="canvas-resize"
        title={t("拖动调整卡片大小")}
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
  && previous.previewPending === next.previewPending
  && previous.renaming === next.renaming
  && previous.renameDraft === next.renameDraft
  && previous.actionsRef === next.actionsRef
));
