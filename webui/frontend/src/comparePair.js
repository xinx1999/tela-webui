export function comparePairForJob(job) {
  if (!job?.output_url) return null;
  const params = job.params || {};
  const isUpscale = params.kind === "upscale" || params.mode === "upscale";
  if (isUpscale) {
    const sourceUrl = String(params.source_url || "").trim();
    if (!sourceUrl) return null;
    const mediaKind = params.source_kind === "image" ? "image" : "video";
    const modifiers = String(params.upscaler_modifiers || "");
    const scaleMatch = modifiers.match(/(?:^|:)x(\d+)(?=:|$)/);
    return {
      sourceUrl,
      resultUrl: job.output_url,
      mediaKind,
      sourceLabel: params.source_name || (mediaKind === "image" ? "原始图片" : "原始视频"),
      resultLabel: `超分结果${scaleMatch ? ` · x${scaleMatch[1]}` : ""}`,
      title: "超分对比",
    };
  }
  if (params.workflow === "character") {
    const refs = Array.isArray(params.refs) ? params.refs : [];
    const sourceVideo = refs.find((item) => item && item.kind === "video" && item.url);
    if (!sourceVideo) return null;
    return {
      sourceUrl: sourceVideo.url,
      resultUrl: job.output_url,
      mediaKind: "video",
      sourceLabel: "参考表演视频",
      resultLabel: "换人结果",
      title: "视频换人对比",
    };
  }
  return null;
}
