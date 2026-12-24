import React, { useEffect, useState } from "react";
import { thumbUrl } from "../shared/api.js";

/**
 * 用 /api/thumb 的 JPEG 缓存替代列表里的 <video preload="metadata">，
 * 避免几十个卡片同时创建视频解码器抢占显存/内存。
 * 缩略图生成失败时回退到原始输出（视频回退为静音 <video> 预览）。
 */
export function ThumbImage({
  jobId,
  fallbackUrl = "",
  videoFallback = false,
  width = 360,
  className = "",
  alt = "",
  loading = "lazy",
  ...rest
}) {
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [jobId]);

  if (!jobId || failed) {
    if (videoFallback && fallbackUrl) {
      return <video className={className} src={fallbackUrl} muted playsInline preload="metadata" {...rest} />;
    }
    return fallbackUrl
      ? <img className={className} src={fallbackUrl} alt={alt} loading={loading} {...rest} />
      : null;
  }
  return (
    <img
      className={className}
      src={thumbUrl(jobId, width)}
      alt={alt}
      loading={loading}
      decoding="async"
      onError={() => setFailed(true)}
      {...rest}
    />
  );
}
