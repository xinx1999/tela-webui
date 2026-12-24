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
  const [mediaBox, setMediaBox] = useState(null);
  const stageRef = useRef(null);
  const overlayRef = useRef(null);
  const baseMediaRef = useRef(null);
  const baseVideoRef = useRef(null);
  const overlayVideoRef = useRef(null);
  const leftVideoRef = useRef(null);
  const rightVideoRef = useRef(null);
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

  // 幕帘按底图实际显示区域计算，9:16 竖屏时不再按整个舞台宽度定位。
  const measureMedia = useCallback(() => {
    const container = overlayRef.current;
    const media = isVideo ? baseVideoRef.current : baseMediaRef.current;
    if (!container || !media) return;
    const cw = container.clientWidth;
    const ch = container.clientHeight;
    const mw = isVideo ? media.videoWidth : media.naturalWidth;
    const mh = isVideo ? media.videoHeight : media.naturalHeight;
    if (!cw || !ch || !mw || !mh) return;
    // object-fit: contain 下内容按原始比例居中，算出真实显示区域。
    const scale = Math.min(cw / mw, ch / mh);
    const width = mw * scale;
    const height = mh * scale;
    const next = {
      left: (cw - width) / 2,
      top: (ch - height) / 2,
      width,
      height,
      cw,
      ch,
    };
    setMediaBox((prev) => (
      prev && prev.left === next.left && prev.top === next.top
        && prev.width === next.width && prev.height === next.height
        && prev.cw === next.cw && prev.ch === next.ch
        ? prev
        : next
    ));
  }, [isVideo]);

  useEffect(() => {
    if (!open || mode === "side") return undefined;
    measureMedia();
    const observer = new ResizeObserver(measureMedia);
    if (overlayRef.current) observer.observe(overlayRef.current);
    const media = isVideo ? baseVideoRef.current : baseMediaRef.current;
    if (media) observer.observe(media);
    return () => observer.disconnect();
  }, [open, mode, measureMedia, sourceUrl, resultUrl, isVideo]);

  const updateSplitFromClientX = useCallback((clientX) => {
    const stage = stageRef.current;
    if (!stage) return;
    if (mediaBox && mediaBox.width > 0) {
      const inner = stage.querySelector(".compare-stage-inner");
      const rect = inner?.getBoundingClientRect();
      if (!rect || rect.width <= 0) return;
      const scale = rect.width / mediaBox.cw || 1;
      const xInContainer = (clientX - rect.left) / scale;
      setSplit(clamp(((xInContainer - mediaBox.left) / mediaBox.width) * 100, 0, 100));
      return;
    }
    const rect = stage.getBoundingClientRect();
    if (rect.width <= 0) return;
    setSplit(clamp(((clientX - rect.left) / rect.width) * 100, 0, 100));
  }, [mediaBox]);

  const onStagePointerDown = (event) => {
    if (event.target.closest("input, button")) return;
    const video = event.target.closest("video");
    if (video && zoom === 1) {
      // 保留原生控制条的点击/拖动；幕帘模式下其余画面区域可直接拖动分割线。
      if (mode !== "curtain" || event.clientY > video.getBoundingClientRect().bottom - 48) return;
    }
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
    if (!base || !overlay || overlay.readyState < 1) return;
    if (Math.abs(overlay.currentTime - base.currentTime) > 0.08) {
      try { overlay.currentTime = base.currentTime; } catch { /* ignore */ }
    }
  };

  const baseVideoHandlers = {
    ref: baseVideoRef,
    controls: true,
    playsInline: true,
    onPlay: () => {
      syncOverlayTime();
      overlayVideoRef.current?.play().catch(() => {});
    },
    onPause: () => overlayVideoRef.current?.pause(),
    onSeeked: syncOverlayTime,
    onTimeUpdate: syncOverlayTime,
    onRateChange: () => {
      if (overlayVideoRef.current && baseVideoRef.current) {
        overlayVideoRef.current.playbackRate = baseVideoRef.current.playbackRate;
      }
    },
    onLoadedMetadata: measureMedia,
  };

  const overlayVideoHandlers = {
    ref: overlayVideoRef,
    muted: true,
    playsInline: true,
    preload: "auto",
    onLoadedMetadata: () => {
      measureMedia();
      syncOverlayTime();
    },
  };

  // 并排模式：任一视频播放/暂停/跳转时同步另一侧，方便逐帧对照。
  const sideHandlers = (side) => {
    const selfRef = side === "left" ? leftVideoRef : rightVideoRef;
    const otherRef = side === "left" ? rightVideoRef : leftVideoRef;
    const syncFromSelf = () => {
      const self = selfRef.current;
      const other = otherRef.current;
      if (!self || !other) return;
      if (Math.abs(other.currentTime - self.currentTime) > 0.12) {
        try { other.currentTime = self.currentTime; } catch { /* ignore */ }
      }
    };
    return {
      ref: selfRef,
      controls: true,
      playsInline: true,
      onPlay: () => {
        syncFromSelf();
        otherRef.current?.play().catch(() => {});
      },
      onPause: () => otherRef.current?.pause(),
      onSeeked: syncFromSelf,
      onTimeUpdate: () => {
        const self = selfRef.current;
        const other = otherRef.current;
        if (!self || !other || self.paused) return;
        if (Math.abs(other.currentTime - self.currentTime) > 0.3) syncFromSelf();
      },
    };
  };

  const renderMedia = (url, videoHandlers, alt, mediaRef) => (
    isVideo ? (
      <video src={url} {...videoHandlers} />
    ) : (
      <img src={url} alt={alt} draggable="false" ref={mediaRef} onLoad={measureMedia} />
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
                    {renderMedia(sourceUrl, sideHandlers("left"), sourceLabel)}
                  </div>
                </figure>
                <figure className="compare-pane">
                  <figcaption>{resultLabel}</figcaption>
                  <div className="compare-media">
                    {renderMedia(resultUrl, sideHandlers("right"), resultLabel)}
                  </div>
                </figure>
              </div>
            ) : (
              <div className="compare-overlay" ref={overlayRef}>
                <figure className="compare-layer compare-layer-base">
                  <div className="compare-media-frame" style={mediaBox ? {
                    left: mediaBox.left,
                    top: mediaBox.top,
                    width: mediaBox.width,
                    height: mediaBox.height,
                  } : undefined}>
                    {renderMedia(resultUrl, baseVideoHandlers, resultLabel, baseMediaRef)}
                  </div>
                </figure>
                <figure
                  className="compare-layer compare-layer-overlay"
                  style={mode === "curtain"
                    ? {
                        clipPath: mediaBox
                          ? `inset(${mediaBox.top}px ${Math.max(0, mediaBox.cw - mediaBox.left - mediaBox.width * split / 100)}px ${Math.max(0, mediaBox.ch - mediaBox.top - mediaBox.height)}px ${mediaBox.left}px)`
                          : `inset(0 ${100 - split}% 0 0)`,
                      }
                    : { opacity: opacity / 100 }}
                >
                  <div className="compare-media-frame" style={mediaBox ? {
                    left: mediaBox.left,
                    top: mediaBox.top,
                    width: mediaBox.width,
                    height: mediaBox.height,
                  } : undefined}>
                    {renderMedia(sourceUrl, overlayVideoHandlers, sourceLabel)}
                  </div>
                </figure>
                {mode === "curtain" ? (
                  <div
                    className="compare-divider"
                    style={mediaBox
                      ? {
                          left: `${mediaBox.left + mediaBox.width * split / 100}px`,
                          top: `${mediaBox.top}px`,
                          height: `${mediaBox.height}px`,
                          bottom: "auto",
                        }
                      : { left: `${split}%` }}
                    aria-hidden="true"
                  >
                    <span className="compare-divider-handle">↔</span>
                  </div>
                ) : null}
              </div>
            )}
          </div>

          {mode === "curtain" ? (
            <input
              className="compare-range"
              style={mediaBox ? {
                left: `${mediaBox.left}px`,
                right: `${Math.max(0, mediaBox.cw - mediaBox.left - mediaBox.width)}px`,
                width: "auto",
              } : undefined}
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
