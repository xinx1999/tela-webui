import React, { useEffect, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";

const MIN_SCALE = 0.2;
const MAX_SCALE = 8;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/** 画布卡片图片大图预览：滚轮缩放（以光标为中心）、拖动平移、双击放大。 */
export function CanvasImageLightbox({ image, onClose, onViewPrompt }) {
  const { t } = useI18n();
  const open = Boolean(image?.url);
  const [view, setView] = useState({ scale: 1, x: 0, y: 0 });
  const stageRef = useRef(null);
  const dragRef = useRef(null);
  const trapRef = useFocusTrap(open, onClose);

  useEffect(() => {
    if (open) setView({ scale: 1, x: 0, y: 0 });
  }, [open, image?.url]);

  useEffect(() => {
    if (!open) return undefined;
    const el = stageRef.current;
    if (!el) return undefined;
    const onWheel = (event) => {
      event.preventDefault();
      const rect = el.getBoundingClientRect();
      const cx = event.clientX - rect.left - rect.width / 2;
      const cy = event.clientY - rect.top - rect.height / 2;
      setView((prev) => {
        const scale = clamp(prev.scale * Math.exp(-event.deltaY * 0.0015), MIN_SCALE, MAX_SCALE);
        const ratio = scale / prev.scale;
        return {
          scale,
          x: prev.x - (cx - prev.x) * (ratio - 1),
          y: prev.y - (cy - prev.y) * (ratio - 1),
        };
      });
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [open]);

  if (!open) return null;

  const zoomBy = (factor) => setView((prev) => ({
    ...prev,
    scale: clamp(prev.scale * factor, MIN_SCALE, MAX_SCALE),
  }));
  const reset = () => setView({ scale: 1, x: 0, y: 0 });

  return (
    <div
      className="modal-backdrop canvas-image-lightbox-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        ref={trapRef}
        className="canvas-image-lightbox"
        role="dialog"
        aria-modal="true"
        aria-label={t("大图预览：{title}", { title: image.title || t("图片") })}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="canvas-image-lightbox-head">
          <strong title={image.title || ""}>{image.title || t("图片预览")}</strong>
          <div className="canvas-image-lightbox-tools">
            {image.prompt && onViewPrompt ? (
              <button
                type="button"
                className="mini-button"
                onClick={() => onViewPrompt(image.prompt)}
                title={t("查看这张图片使用的完整提示词")}
              >
                {t("查看提示词")}
              </button>
            ) : null}
            <button type="button" className="mini-button" onClick={() => zoomBy(1 / 1.25)} title={t("缩小")}>－</button>
            <span className="canvas-image-lightbox-scale">{Math.round(view.scale * 100)}%</span>
            <button type="button" className="mini-button" onClick={() => zoomBy(1.25)} title={t("放大")}>＋</button>
            <button type="button" className="mini-button" onClick={reset} title={t("重置缩放")}>{t("重置")}</button>
            <button type="button" className="icon-button" aria-label={t("关闭大图")} onClick={onClose}>✕</button>
          </div>
        </div>
        <div
          ref={stageRef}
          className="canvas-image-lightbox-stage"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture?.(event.pointerId);
            dragRef.current = { x: event.clientX, y: event.clientY, ox: view.x, oy: view.y };
          }}
          onPointerMove={(event) => {
            const drag = dragRef.current;
            if (!drag) return;
            setView((prev) => ({
              ...prev,
              x: drag.ox + event.clientX - drag.x,
              y: drag.oy + event.clientY - drag.y,
            }));
          }}
          onPointerUp={() => { dragRef.current = null; }}
          onPointerCancel={() => { dragRef.current = null; }}
          onDoubleClick={() => setView((prev) => (
            prev.scale > 1.2 ? { scale: 1, x: 0, y: 0 } : { scale: 2.2, x: 0, y: 0 }
          ))}
        >
          <img
            className="canvas-image-lightbox-img"
            src={image.url}
            alt={image.title || t("生成图片")}
            draggable={false}
            style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
          />
        </div>
        <div className="canvas-image-lightbox-foot">{t("滚轮缩放 · 拖动平移 · 双击放大 · Esc 关闭")}</div>
      </div>
    </div>
  );
}
