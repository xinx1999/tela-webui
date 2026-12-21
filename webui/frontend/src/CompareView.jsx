import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

const MODES = [
  ["side", "并排"],
  ["curtain", "幕帘"],
  ["onion", "洋葱皮"],
];

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

export function CompareView({
  open,
  onClose,
  sourceUrl,
  resultUrl,
  mediaKind = "image",
  sourceLabel = "源文件",
  resultLabel = "结果",
  title = "对比视图",
}) {
  const [mode, setMode] = useState("curtain");
  const [split, setSplit] = useState(50);
  const [opacity, setOpacity] = useState(50);
  const [zoom, setZoom] = useState(1);
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const stageRef = useRef(null);
  const baseVideoRef = useRef(null);
  const overlayVideoRef = useRef(null);
  const dragRef = useRef(null);
  const isVideo = mediaKind === "video";

  const resetView = useCallback(() => {
    setZoom(1);
    setOffset({ x: 0, y: 0 });
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    setZoom(1);
    setOffset({ x: 0, y: 0 });
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onClose?.();
      } else if (event.key === "1") setMode("side");
      else if (event.key === "2") setMode("curtain");
      else if (event.key === "3") setMode("onion");
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  const updateSplitFromClientX = useCallback((clientX) => {
    const stage = stageRef.current;
    if (!stage) return;
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplit(clamp(((clientX - rect.left) / rect.width) * 100, 0, 100));
  }, []);

  const onStagePointerDown = (event) => {
    if (event.target.closest("input, button, video")) return;
    if (zoom > 1) {
      dragRef.current = {
        type: "pan",
        startX: event.clientX,
        startY: event.clientY,
        originX: offset.x,
        originY: offset.y,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }
    if (mode === "curtain") {
      dragRef.current = { type: "curtain" };
      updateSplitFromClientX(event.clientX);
      event.currentTarget.setPointerCapture?.(event.pointerId);
    }
  };

  const onStagePointerMove = (event) => {
    const drag = dragRef.current;
    if (!drag) return;
    if (drag.type === "pan") {
      setOffset({
        x: drag.originX + (event.clientX - drag.startX),
        y: drag.originY + (event.clientY - drag.startY),
      });
    } else if (drag.type === "curtain") {
      updateSplitFromClientX(event.clientX);
    }
  };

  const onStagePointerUp = () => {
    dragRef.current = null;
  };

  const onStageWheel = (event) => {
    event.preventDefault();
    const direction = event.deltaY < 0 ? 1 : -1;
    setZoom((prev) => {
      const next = clamp(prev * (direction > 0 ? 1.15 : 1 / 1.15), 1, 8);
      if (next === 1) setOffset({ x: 0, y: 0 });
      return next;
    });
  };

  const syncOverlayTime = () => {
    const base = baseVideoRef.current;
    const overlay = overlayVideoRef.current;
    if (!base || !overlay) return;
    if (Math.abs(overlay.currentTime - base.currentTime) > 0.08) {
      try { overlay.currentTime = base.currentTime; } catch { /* ignore */ }
    }
  };

  const baseVideoHandlers = {
    ref: baseVideoRef,
    controls: true,
    playsInline: true,
    onPlay: () => overlayVideoRef.current?.play().catch(() => {}),
    onPause: () => overlayVideoRef.current?.pause(),
    onSeeked: syncOverlayTime,
    onTimeUpdate: syncOverlayTime,
    onRateChange: () => {
      if (overlayVideoRef.current && baseVideoRef.current) {
        overlayVideoRef.current.playbackRate = baseVideoRef.current.playbackRate;
      }
    },
  };

  const overlayVideoHandlers = {
    ref: overlayVideoRef,
    muted: true,
    playsInline: true,
    preload: "auto",
  };

  const renderMedia = (url, videoHandlers, alt) => (
    isVideo ? (
      <video src={url} {...videoHandlers} />
    ) : (
      <img src={url} alt={alt} draggable="false" />
    )
  );

  const stageStyle = useMemo(() => ({
    transform: `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
  }), [offset.x, offset.y, zoom]);

  if (!open) return null;

  return (
    <div className="compare-backdrop" role="presentation" onClick={onClose}>
      <div
        className="compare-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="compare-head">
          <div className="compare-title">
            <span className="eyebrow">COMPARE</span>
            <h2>{title}</h2>
          </div>
          <div className="compare-modes" role="tablist" aria-label="对比模式">
            {MODES.map(([value, label], index) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={mode === value}
                className={`compare-mode${mode === value ? " active" : ""}`}
                onClick={() => setMode(value)}
                title={`${label}（快捷键 ${index + 1}）`}
              >
                {label}
              </button>
            ))}
          </div>
          <div className="compare-head-actions">
            <button type="button" className="mini-button" onClick={resetView} disabled={zoom === 1 && offset.x === 0 && offset.y === 0}>
              重置缩放
            </button>
            <button type="button" className="icon-button" onClick={onClose} aria-label="关闭对比视图">✕</button>
          </div>
        </header>

        <div
          className={`compare-stage compare-mode-${mode}${zoom > 1 ? " is-zoomed" : ""}`}
          ref={stageRef}
          onWheel={onStageWheel}
          onPointerDown={onStagePointerDown}
          onPointerMove={onStagePointerMove}
          onPointerUp={onStagePointerUp}
          onPointerCancel={onStagePointerUp}
          onDoubleClick={resetView}
        >
          <div className="compare-stage-inner" style={stageStyle}>
            {mode === "side" ? (
              <div className="compare-side">
                <figure className="compare-pane">
                  <figcaption>{sourceLabel}</figcaption>
                  <div className="compare-media">
                    {renderMedia(sourceUrl, { controls: true, playsInline: true }, sourceLabel)}
                  </div>
                </figure>
                <figure className="compare-pane">
                  <figcaption>{resultLabel}</figcaption>
                  <div className="compare-media">
                    {renderMedia(resultUrl, { controls: true, playsInline: true }, resultLabel)}
                  </div>
                </figure>
              </div>
            ) : (
              <div className="compare-overlay">
                <figure className="compare-layer compare-layer-base">
                  {renderMedia(resultUrl, baseVideoHandlers, resultLabel)}
                </figure>
                <figure
                  className="compare-layer compare-layer-overlay"
                  style={mode === "curtain"
                    ? { clipPath: `inset(0 ${100 - split}% 0 0)` }
                    : { opacity: opacity / 100 }}
                >
                  {renderMedia(sourceUrl, overlayVideoHandlers, sourceLabel)}
                </figure>
                {mode === "curtain" ? (
                  <div className="compare-divider" style={{ left: `${split}%` }} aria-hidden="true">
                    <span className="compare-divider-handle">↔</span>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {mode === "curtain" ? (
            <input
              className="compare-range"
              type="range"
              min="0"
              max="100"
              step="0.1"
              value={split}
              aria-label="幕帘位置"
              onChange={(event) => setSplit(Number(event.target.value))}
            />
          ) : null}
          {mode === "onion" ? (
            <label className="compare-opacity">
              <span>叠加透明度 {Math.round(opacity)}%</span>
              <input
                type="range"
                min="0"
                max="100"
                step="1"
                value={opacity}
                aria-label="叠加透明度"
                onChange={(event) => setOpacity(Number(event.target.value))}
              />
            </label>
          ) : null}
        </div>

        <footer className="compare-foot">
          <span className="compare-legend source"><i />{mode === "side" ? "左" : "幕帘左 / 叠加层"}：{sourceLabel}</span>
          <span className="compare-legend result"><i />{mode === "side" ? "右" : "底图"}：{resultLabel}</span>
          <span className="compare-zoom">
            缩放 {Math.round(zoom * 100)}% · 滚轮缩放 · 拖动平移{mode === "curtain" && zoom === 1 ? " / 拖动画面移动幕帘" : ""} · 双击重置
          </span>
        </footer>
      </div>
    </div>
  );
}
