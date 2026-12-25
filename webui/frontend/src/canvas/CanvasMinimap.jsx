import React from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { worldToMinimap } from "./canvasModel.js";

/** 画布小地图：卡片位置缩略 + 当前视口框。 */
export function CanvasMinimap({
  minimapRef,
  minimap,
  cardNodes,
  selectedSet,
  stageWidth,
  onPointerDown,
}) {
  const { t } = useI18n();
  return (
    <div
      className="canvas-minimap"
      data-canvas-no-zoom
      ref={minimapRef}
      aria-label={t("小地图")}
      onPointerDown={onPointerDown}
    >
      <div className="canvas-minimap-inner">
        {cardNodes.map((node) => {
          const point = worldToMinimap(node.x, node.y, minimap.layout);
          return (
            <span
              key={node.id}
              className={`canvas-minimap-node map-${node.type}${selectedSet.has(node.id) ? " selected" : ""}`}
              style={{
                left: point.x,
                top: point.y,
                width: Math.max(3, node.width * minimap.layout.scale),
                height: Math.max(3, node.height * minimap.layout.scale),
              }}
            />
          );
        })}
        {cardNodes.length && stageWidth > 0 ? (
          <span
            className="canvas-minimap-view"
            style={{
              left: minimap.layout.offsetX + minimap.viewRect.x * minimap.layout.scale,
              top: minimap.layout.offsetY + minimap.viewRect.y * minimap.layout.scale,
              width: Math.max(4, minimap.viewRect.width * minimap.layout.scale),
              height: Math.max(4, minimap.viewRect.height * minimap.layout.scale),
            }}
          />
        ) : null}
      </div>
    </div>
  );
}
