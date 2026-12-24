import React, { useEffect, useMemo, useState } from "react";
import { postJson, toast } from "../shared/api.js";
import { workflowForParams, workflowLabel } from "../shared/workflows.js";
import { Pagination, usePagination } from "../ui/Pagination.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { ThumbImage } from "../ui/ThumbImage.jsx";
import { useI18n } from "../i18n/i18n.jsx";

const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".bmp"]);
const VIDEO_EXTENSIONS = new Set([".mp4", ".mov", ".webm", ".mkv"]);
const AUDIO_EXTENSIONS = new Set([".wav", ".mp3", ".flac", ".ogg", ".m4a"]);
const KIND_LABELS = { image: "图片", video: "视频", audio: "音频" };

function assetKind(job) {
  const extension = String(job?.output_extension || "").toLowerCase();
  if (IMAGE_EXTENSIONS.has(extension)) return "image";
  if (VIDEO_EXTENSIONS.has(extension)) return "video";
  if (AUDIO_EXTENSIONS.has(extension)) return "audio";
  return job?.params?.mode === "image" ? "image" : "video";
}

function formatDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

function adoptedName(job, payload) {
  let title = String(job?.title || "").trim() || `作品 ${job?.id || ""}`;
  const jobExtension = String(job?.output_extension || "").toLowerCase();
  const extension = (String(payload?.name || "").match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase()
    || jobExtension;
  if (jobExtension && extension !== jobExtension && title.toLowerCase().endsWith(jobExtension)) {
    title = title.slice(0, -jobExtension.length).trim() || title;
  }
  return extension && !title.toLowerCase().endsWith(extension)
    ? `${title}${extension}`
    : title;
}

export function LibraryAssetPicker({
  open,
  jobs = [],
  kinds = ["image", "video", "audio"],
  usedJobIds = [],
  title = "从作品库选择参考素材",
  eyebrow = "LIBRARY ASSETS",
  description = "选择已完成的作品，采用后会保存为当前任务可用的参考素材副本。",
  emptyTitle = "还没有可用于参考的作品",
  emptyHint = "先完成一次图片或视频生成，再回来从作品库选择。",
  footHint = "可多选；图片成为 Picture，视频成为 Video。",
  confirmLabel = "添加到参考",
  successMessage = "",
  multiple = true,
  videoFramePosition = "",
  onClose,
  onAdopted,
}) {
  const { t } = useI18n();
  const [selected, setSelected] = useState([]);
  const [filter, setFilter] = useState("all");
  const [adopting, setAdopting] = useState(false);

  const acceptedKindKey = kinds.join("|");
  const usedJobKey = usedJobIds.join("|");
  const acceptedKinds = useMemo(
    () => new Set(acceptedKindKey.split("|").filter(Boolean)),
    [acceptedKindKey]
  );
  const assets = useMemo(() => jobs
    .filter((job) => job?.status === "completed" && job.output_available && job.output_url)
    .map((job) => ({ job, kind: assetKind(job) }))
    .filter((item) => acceptedKinds.has(item.kind)), [jobs, acceptedKinds]);
  const availableKinds = useMemo(
    () => [...new Set(assets.map((item) => item.kind))],
    [assets]
  );
  const visibleAssets = filter === "all"
    ? assets
    : assets.filter((item) => item.kind === filter);
  const used = useMemo(
    () => new Set(usedJobKey.split("|").filter(Boolean)),
    [usedJobKey]
  );
  const pager = usePagination(visibleAssets, {
    resetKey: `${open}|${filter}`,
    sizeResetKey: String(open),
  });

  const trapRef = useFocusTrap(open, () => {
    if (!adopting) onClose?.();
  });

  useEffect(() => {
    if (!open) return undefined;
    setSelected([]);
    setFilter("all");
    return undefined;
  }, [open]);

  if (!open) return null;

  const toggle = (jobId) => {
    if (adopting || used.has(jobId)) return;
    setSelected((previous) => {
      if (previous.includes(jobId)) {
        return previous.filter((item) => item !== jobId);
      }
      return multiple ? [...previous, jobId] : [jobId];
    });
  };

  const confirm = async () => {
    if (!selected.length || adopting) return;
    setAdopting(true);
    const chosen = selected
      .map((jobId) => assets.find((item) => item.job.id === jobId))
      .filter(Boolean);
    const adopted = [];
    const failures = [];
    for (const item of chosen) {
      try {
        const endpoint = item.kind === "video" && videoFramePosition
          ? `/api/jobs/${encodeURIComponent(item.job.id)}/frame?position=${encodeURIComponent(videoFramePosition)}`
          : `/api/jobs/${encodeURIComponent(item.job.id)}/adopt`;
        const payload = await postJson(
          endpoint,
          {}
        );
        adopted.push({
          ...payload,
          name: adoptedName(item.job, payload),
          source_job_id: item.job.id,
        });
      } catch (error) {
        failures.push(`${item.job.title || item.job.id}：${error.message}`);
      }
    }
    setAdopting(false);
    if (adopted.length) {
      onAdopted?.(adopted);
      const success = successMessage || (multiple
        ? t("已从作品库添加 {n} 个参考素材。", { n: adopted.length })
        : t("已从作品库采用 1 个作品素材。"));
      toast(
        failures.length
          ? t("已添加 {ok} 个作品素材，{fail} 个失败。", { ok: adopted.length, fail: failures.length })
          : t(success),
        failures.length ? "warning" : "success",
        failures.length ? 6500 : 4200
      );
      onClose?.();
      return;
    }
    toast(t("添加作品素材失败：{error}", { error: failures[0] || t("没有可采用的素材。") }), "error", 7000);
  };

  return (
    <div className="asset-picker-backdrop" onMouseDown={() => !adopting && onClose?.()}>
      <section
        ref={trapRef}
        className="asset-picker"
        role="dialog"
        aria-modal="true"
        aria-label={t(title)}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="asset-picker-head">
          <div>
            <span className="eyebrow">{eyebrow}</span>
            <h2>{t(title)}</h2>
            <p>{t(description)}</p>
          </div>
          <button
            type="button"
            className="icon-button"
            onClick={onClose}
            disabled={adopting}
            aria-label={t("关闭")}
          >
            ✕
          </button>
        </header>

        <div className="asset-picker-toolbar">
          <div className="asset-picker-filters">
            <button
              type="button"
              className={`asset-picker-filter${filter === "all" ? " active" : ""}`}
              onClick={() => setFilter("all")}
            >
              {t("全部")}<span>{assets.length}</span>
            </button>
            {availableKinds.map((kind) => {
              const count = assets.filter((item) => item.kind === kind).length;
              return (
                <button
                  type="button"
                  key={kind}
                  className={`asset-picker-filter${filter === kind ? " active" : ""}`}
                  onClick={() => setFilter(kind)}
                >
                  {t(KIND_LABELS[kind])}<span>{count}</span>
                </button>
              );
            })}
          </div>
          <span className="asset-picker-count">
            {assets.length ? t("{n} 个可用作品", { n: assets.length }) : t("没有可用作品")}
          </span>
        </div>

        <div className="asset-picker-body">
          {visibleAssets.length ? (
            <>
              <div className="asset-picker-grid">
                {pager.pageItems.map(({ job, kind }) => {
                  const isSelected = selected.includes(job.id);
                  const isUsed = used.has(job.id);
                  return (
                    <button
                      type="button"
                      key={job.id}
                      className={`asset-picker-card${isSelected ? " selected" : ""}${isUsed ? " used" : ""}`}
                      onClick={() => toggle(job.id)}
                      disabled={adopting || isUsed}
                      title={isUsed ? t("该作品已经添加") : job.title || job.id}
                    >
                      <span className="asset-picker-thumb">
                        {kind === "image" ? (
                          <img src={job.output_url} alt={job.title || job.id} loading="lazy" />
                        ) : kind === "video" ? (
                          <ThumbImage jobId={job.id} fallbackUrl={job.output_url} videoFallback width={240} alt={job.title || job.id} />
                        ) : (
                          <span className="asset-picker-audio">♪</span>
                        )}
                        <span className={`ref-kind-badge ref-kind-${kind}`}>
                          {t(KIND_LABELS[kind])}
                        </span>
                        {isSelected ? <span className="asset-picker-check">✓</span> : null}
                        {isUsed ? <span className="asset-picker-used">{t("已添加")}</span> : null}
                      </span>
                      <span className="asset-picker-copy">
                        <strong>{job.title || job.id}</strong>
                        <small>
                          {t(workflowLabel(workflowForParams(job.params || {})))}
                          {kind === "video" && videoFramePosition
                            ? ` · ${t("抽取{label}", { label: t(videoFramePosition === "last" ? "尾帧" : "首帧") })}`
                            : ""}
                          {formatDate(job.created_at) ? ` · ${formatDate(job.created_at)}` : ""}
                        </small>
                      </span>
                    </button>
                  );
                })}
              </div>
              {pager.total > pager.pageSize ? (
                <Pagination
                  className="asset-picker-pager"
                  page={pager.page}
                  pageSize={pager.pageSize}
                  total={pager.total}
                  unit={t("个可用作品")}
                  disabled={adopting}
                  onPageChange={pager.setPage}
                  onPageSizeChange={pager.setPageSize}
                />
              ) : null}
            </>
          ) : (
            <div className="asset-picker-empty">
              <strong>{t(emptyTitle)}</strong>
              <span>{t(emptyHint)}</span>
            </div>
          )}
        </div>

        <footer className="asset-picker-foot">
          <span>
            {selected.length
              ? (multiple
                ? t("已选 {n} 个素材，将按选择顺序加入参考列表。", { n: selected.length })
                : t("已选 1 个作品。"))
              : t(footHint)}
          </span>
          <div className="asset-picker-actions">
            <button type="button" className="mini-button" onClick={onClose} disabled={adopting}>
              {t("取消")}
            </button>
            <button
              type="button"
              className="mini-button accent-button"
              onClick={confirm}
              disabled={!selected.length || adopting}
            >
              {adopting ? t("正在采用…") : t(confirmLabel)}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
