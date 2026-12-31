import React, { useEffect, useState } from "react";
import { thumbUrl } from "../shared/api.js";

/**
 * Shared thumbnail (C9): 4:3 container + object-fit:contain + --panel-deep base.
 * - jobId present -> /api/thumb?job=...&w=min(720, round(width*2))
 * - no image -> visible placeholder text + aria-label={placeholderText}
 */
export default function Thumb({
  jobId,
  src,
  alt = "",
  ratio = "auto",
  width = 360,
  className = "",
  placeholderText = "尚无成片",
}) {
  const [failed, setFailed] = useState(false);
  const resolved = jobId
    ? thumbUrl(jobId, Math.min(720, Math.round(width * 2)))
    : (src || "");

  useEffect(() => { setFailed(false); }, [jobId, src]);

  const hasImage = Boolean(resolved) && !failed;
  const ratioAttr = ratio === "auto" ? "auto" : ratio;
  // 视频直链（成片封面等）用 <video> 帧预览，避免 <img src=".mp4"> 坏图。
  const isVideoSrc = /\.(mp4|webm|mov)([?#]|$)/i.test(resolved);

  return (
    <div
      className={`ui-thumb${className ? " " + className : ""}`}
      data-thumb={jobId || src || "empty"}
      data-ratio={ratioAttr}
      aria-label={hasImage ? alt : placeholderText}
    >
      {hasImage && isVideoSrc ? (
        <video src={resolved} muted playsInline preload="metadata" aria-label={alt || placeholderText} />
      ) : hasImage ? (
        <img
          src={resolved}
          alt={alt || placeholderText}
          loading="lazy"
          decoding="async"
          onError={() => setFailed(true)}
        />
      ) : (
        <span className="ui-thumb-placeholder">{placeholderText}</span>
      )}
    </div>
  );
}
