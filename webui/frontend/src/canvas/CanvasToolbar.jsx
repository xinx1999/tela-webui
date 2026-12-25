import React from "react";
import { useI18n } from "../i18n/i18n.jsx";

/** 画布缩放与迷你地图开关（叠在视口右下/右上控制区）。 */
export function CanvasZoomControls({
  zoomLabel,
  showMinimap,
  onZoomOut,
  onZoomIn,
  onToggleMinimap,
}) {
  const { t } = useI18n();
  return (
    <div className="canvas-zoom-controls" data-canvas-no-zoom>
      <button type="button" className="canvas-zoom-btn" onClick={onZoomOut} aria-label={t("缩小")} title={t("缩小")}>−</button>
      <span className="canvas-zoom-value" title={t("当前缩放")}>{zoomLabel}</span>
      <button type="button" className="canvas-zoom-btn" onClick={onZoomIn} aria-label={t("放大")} title={t("放大")}>＋</button>
      <span className="canvas-zoom-divider" aria-hidden="true" />
      <button
        type="button"
        className={`canvas-zoom-btn canvas-map-toggle${showMinimap ? " active" : ""}`}
        onClick={onToggleMinimap}
        aria-label={t(showMinimap ? "隐藏小地图" : "显示小地图")}
        aria-pressed={showMinimap}
        title={t(showMinimap ? "隐藏小地图" : "显示小地图")}
      >
        ▣
      </button>
    </div>
  );
}

/** 画布底部工具栏：添加卡片、撤销重做、粘贴、视图与导入导出。 */
export function CanvasToolbar({
  canUndo,
  canRedo,
  clipboardSize,
  creating,
  onAddText,
  onAddImage,
  onAddVideo,
  onUploadFile,
  onUndo,
  onRedo,
  onPaste,
  onFitAll,
  onResetView,
  onExport,
  onImport,
  onHelp,
}) {
  return (
    <div className="canvas-toolbar" data-canvas-no-zoom>
      <button type="button" className="canvas-tool-btn" onClick={onAddText}>＋ 文本</button>
      <button type="button" className="canvas-tool-btn" onClick={onAddImage}>＋ 图片</button>
      <button type="button" className="canvas-tool-btn" onClick={onAddVideo}>＋ 视频</button>
      <button type="button" className="canvas-tool-btn" onClick={onUploadFile}>上传文件</button>
      <span className="canvas-tool-divider" aria-hidden="true" />
      <button type="button" className="canvas-tool-btn" onClick={onUndo} disabled={!canUndo}>撤销</button>
      <button type="button" className="canvas-tool-btn" onClick={onRedo} disabled={!canRedo}>重做</button>
      <button type="button" className="canvas-tool-btn" onClick={onPaste} disabled={!clipboardSize} title="粘贴已复制的卡片与连线 (Ctrl+V)">粘贴</button>
      <button type="button" className="canvas-tool-btn" onClick={onFitAll}>适应</button>
      <button type="button" className="canvas-tool-btn" onClick={onResetView}>重置视图</button>
      <span className="canvas-tool-divider" aria-hidden="true" />
      <button type="button" className="canvas-tool-btn" onClick={onExport} title="导出当前画布为 JSON 备份">导出</button>
      <button
        type="button"
        className="canvas-tool-btn"
        onClick={onImport}
        disabled={creating}
        title="从 JSON 备份导入为新画布"
      >
        导入
      </button>
      <span className="canvas-tool-divider" aria-hidden="true" />
      <button type="button" className="canvas-tool-btn" onClick={onHelp} title="快捷键与节点手册 (?)">? 帮助</button>
    </div>
  );
}
