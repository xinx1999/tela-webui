import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { readJsonStorage, writeJsonStorage, readSessionJson, writeSessionJson } from "../shared/storage.js";
import { STATUS_LABELS, api, postJson, toast } from "../shared/api.js";
import { workflowForParams, workflowLabel } from "../shared/workflows.js";
import { Select } from "../ui/Select.jsx";
import { moveItem, useDragSort } from "../shared/useDragSort.js";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, Pagination } from "../ui/Pagination.jsx";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { comparePairForJob } from "../ui/comparePair.js";
import Thumb from "../ui/Thumb.jsx";
import { useI18n } from "../i18n/i18n.jsx";
import { formatDate, formatElapsed, useLiveElapsed } from "../shared/format.js";
import { useJobProgress, useJobsRevision } from "../shared/jobStore.js";
import { dramaProjectIdForJob, isDramaStoryboardJob } from "../shared/appHelpers.js";

const CompareView = lazy(() => import("../ui/CompareView.jsx").then((module) => ({ default: module.CompareView })));

const LIBRARY_ORDER_KEY = "tela.library.order";
const LIBRARY_VIEW_STATE_KEY = "tela.library.view-state";
const MODE_LABELS = { t2va: "文本生视频", fl2va: "首尾帧", ref2va: "参考驱动", image: "H3 生图", upscale: "独立超分" };
const SORT_OPTIONS = [
  ["newest", "最新优先"],
  ["oldest", "最早优先"],
  ["elapsed", "耗时最长"],
  ["manual", "手动排序"],
];
const ORIGIN_FILTERS = ["all", "studio", "canvas", "drama"];
const ORIGIN_META = {
  studio: { label: "创作台", title: "创作台" },
  canvas: { label: "画布", title: "无限画布" },
  drama: { label: "短剧", title: "短剧创作" },
};
const DEFAULT_ORIGIN_COUNTS = { all: 0, studio: 0, canvas: 0, drama: 0 };
const MEDIA_FILTERS = ["all", "video", "image"];

function readSavedOrder() {
  try {
    const parsed = readJsonStorage(LIBRARY_ORDER_KEY, []);
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function readLibraryState() {
  const base = {
    filter: "all",
    originFilter: "all",
    workflowFilter: "",
    checkpointFilter: "",
    loraFilter: "",
    statusFilter: "",
    query: "",
    sort: "newest",
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
  };
  try {
    const parsed = readSessionJson(LIBRARY_VIEW_STATE_KEY, null);
    if (!parsed || typeof parsed !== "object") return base;
    const pageValue = Number(parsed.page);
    const sizeValue = Number(parsed.pageSize);
    return {
      filter: MEDIA_FILTERS.includes(parsed.filter) ? parsed.filter : "all",
      originFilter: ORIGIN_FILTERS.includes(parsed.originFilter) ? parsed.originFilter : "all",
      workflowFilter: typeof parsed.workflowFilter === "string" ? parsed.workflowFilter : "",
      checkpointFilter: typeof parsed.checkpointFilter === "string" ? parsed.checkpointFilter : "",
      loraFilter: typeof parsed.loraFilter === "string" ? parsed.loraFilter : "",
      statusFilter: typeof parsed.statusFilter === "string" ? parsed.statusFilter : "",
      query: typeof parsed.query === "string" ? parsed.query : "",
      sort: SORT_OPTIONS.some(([id]) => id === parsed.sort) ? parsed.sort : "newest",
      page: Number.isFinite(pageValue) && pageValue >= 1 ? Math.floor(pageValue) : 1,
      pageSize: PAGE_SIZES.includes(sizeValue) ? sizeValue : DEFAULT_PAGE_SIZE,
    };
  } catch {
    return base;
  }
}

function formatVideoSeconds(frames) {
  const value = Number(frames) || 0;
  if (value <= 0) return "";
  return `${Math.round(value / 24)}s`;
}

function isVideo(job) {
  if (!job?.output_url) return false;
  if (job.output_extension) return ![".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(job.output_extension);
  return job.params?.mode !== "image";
}

function isImageJob(job) {
  const params = job?.params || {};
  if (params.kind === "upscale" || params.mode === "upscale") {
    return params.source_kind === "image";
  }
  if (job?.output_extension) {
    return [".png", ".jpg", ".jpeg", ".webp", ".bmp"].includes(job.output_extension);
  }
  return params.mode === "image";
}

const QUICK_UPSCALE_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".bmp",
  ".mp4", ".mov", ".webm", ".mkv",
]);

function canQuickUpscale(job) {
  if (!job || job.status !== "completed" || !job.output_available || !job.output_url) return false;
  return QUICK_UPSCALE_EXTENSIONS.has(String(job.output_extension || "").toLowerCase());
}

function JobMeta({ job }) {
  const { t } = useI18n();
  const params = job.params || {};
  const elapsedSeconds = useLiveElapsed(job);
  const details = [];
  const visible = [];
  details.push(t(workflowLabel(workflowForParams(params))));
  if (params.mode && params.mode !== "t2va") details.push(t(MODE_LABELS[params.mode] || params.mode));
  if (params.kind === "upscale" || params.mode === "upscale") {
    if (params.upscaler) {
      details.push(params.upscaler);
      visible.push(params.upscaler);
    }
    if (params.source_name) details.push(params.source_name);
  } else if (params.width && params.height) {
    const size = `${params.width}×${params.height}`;
    details.push(size);
    visible.push(size);
  }
  if (params.steps) details.push(t("{n}步", { n: params.steps }));
  if (job.peak_vram_mb) details.push(`${t("峰值")} ${Math.round(job.peak_vram_mb / 1024 * 10) / 10}GB`);
  const elapsed = formatElapsed(elapsedSeconds);
  if (elapsed) {
    details.push(elapsed);
    visible.push(elapsed);
  }
  const date = formatDate(job.created_at);
  if (date) {
    details.push(date);
    visible.push(date);
  }
  const tags = visible.length ? visible : details;
  return (
    <div className="library-tags" title={details.join(" · ")}>
      {tags.map((part) => <span key={part}>{part}</span>)}
    </div>
  );
}

// 排队/生成中的卡片单独订阅 jobStore 的实时进度：作品库分页数据不会随 SSE
// progress 帧重新请求，若直接读快照里的 job.progress 会一直停在进入页面时的值。
function ActiveJobThumb({ job }) {
  const { t } = useI18n();
  const live = useJobProgress(job.id);
  const status = live.status || job.status;
  const queued = status === "queued";
  const pct = Math.max(
    0,
    Math.min(100, Math.round(Number(live.progress ?? job.progress) || 0)),
  );
  return (
    <div className="library-loading">
      <div className="loading-ring small" style={{ "--pct": pct }}>
        <strong>{queued ? "…" : `${pct}%`}</strong>
      </div>
      <span>{queued ? t("排队中") : t("正在生成")}</span>
    </div>
  );
}

function JobThumb({ job }) {
  const { t } = useI18n();
  const [hovered, setHovered] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  useEffect(() => {
    setHovered(false);
    setVideoFailed(false);
  }, [job.id]);
  if (!job.output_available) {
    const active = ["queued", "running"].includes(job.status);
    if (active) {
      return <ActiveJobThumb job={job} />;
    }
    return (
      <Thumb
        placeholderText={`${t(STATUS_LABELS[job.status] || job.status)} · ${t("尚无成片")}`}
      />
    );
  }
  if (isVideo(job)) {
    return (
      <span
        className="library-thumb-media"
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
      >
        {hovered && !videoFailed ? (
          <video
            src={job.output_url}
            autoPlay
            muted
            loop
            playsInline
            preload="metadata"
            onError={() => {
              setVideoFailed(true);
              setHovered(false);
            }}
          />
        ) : (
          <Thumb
            jobId={job.id}
            width={240}
            alt={job.title || ""}
            placeholderText={t("尚无成片")}
          />
        )}
      </span>
    );
  }
  return (
    <Thumb
      jobId={job.id}
      src={job.output_url}
      width={240}
      alt={job.title || ""}
      placeholderText={t("尚无成片")}
    />
  );
}

function collectPrompts(job) {
  const params = job?.params || {};
  const prompt = String(params.prompt || "").trim();
  const negative = String(params.negative_prompt || "").trim();
  const shots = (Array.isArray(params.storyboard) ? params.storyboard : [])
    .map((shot, index) => ({
      index: index + 1,
      seconds: Number(shot?.seconds) || 0,
      prompt: String(shot?.prompt || "").trim(),
      negative: String(shot?.prompt_neg || shot?.negative_prompt || "").trim(),
    }))
    .filter((shot) => shot.prompt || shot.negative);
  return { prompt, negative, shots };
}

function PromptBlock({ label, text, onCopy }) {
  const { t } = useI18n();
  return (
    <div className="library-prompt-block">
      <div className="library-prompt-block-head">
        <strong>{t(label)}</strong>
        <span>{text.length} {t("字符")} · {text ? text.split("\n").length : 0} {t("行")}</span>
        {text ? (
          <button type="button" className="mini-button" onClick={() => onCopy(text)}>{t("复制")}</button>
        ) : null}
      </div>
      <pre className="library-prompt-text">{text}</pre>
    </div>
  );
}

function LibraryPromptModal({ job, onClose }) {
  const { t } = useI18n();
  const { prompt, negative, shots } = useMemo(() => collectPrompts(job), [job]);
  const hasAny = Boolean(prompt || negative || shots.length);
  const dialogRef = useFocusTrap(true, onClose);

  const copy = async (text, label) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast(t("{label}已复制。", { label: t(label) }), "success", 2200);
    } catch {
      toast(t("复制失败，请手动选择文本复制。"), "warning");
    }
  };

  const copyAll = () => {
    const parts = [];
    if (prompt) parts.push(`【${t("正面提示词")}】\n${prompt}`);
    if (negative) parts.push(`【${t("负面提示词")}】\n${negative}`);
    if (shots.length) {
      parts.push(`【${t("分段故事板")} · ${shots.length} ${t("镜")}】\n${shots
        .map((shot) => `${shot.index}. ${shot.seconds ? `(${Math.round(shot.seconds)}s)` : ""}\n${shot.prompt}${shot.negative ? `\n[${t("负面")}] ${shot.negative}` : ""}`)
        .join("\n\n")}`);
    }
    copy(parts.join("\n\n"), t("全部提示词"));
  };

  return (
    <div className="library-modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="library-modal library-prompt-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("查看提示词")}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="library-modal-head">
          <div>
            <span className="eyebrow">PROMPT</span>
            <h2 title={job.title || job.id}>{t("查看提示词")} · {job.title || job.id}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t("关闭提示词")}>✕</button>
        </div>
        <div className="library-prompt-body">
          {hasAny ? (
            <>
              {prompt ? <PromptBlock label={t("正面提示词")} text={prompt} onCopy={(text) => copy(text, t("正面提示词"))} /> : null}
              {negative ? <PromptBlock label={t("负面提示词")} text={negative} onCopy={(text) => copy(text, t("负面提示词"))} /> : null}
              {shots.length ? (
                <div className="library-prompt-block">
                  <div className="library-prompt-block-head">
                    <strong>{t("分段故事板")} · {shots.length} {t("镜")}</strong>
                    <span>{t("每镜独立提示词")}</span>
                  </div>
                  {shots.map((shot) => (
                    <div className="library-prompt-shot" key={shot.index}>
                      <div className="library-prompt-shot-label">
                        {t("第 {n} 镜", { n: shot.index })}{shot.seconds ? ` · ${Math.round(shot.seconds)}${t("秒")}` : ""}
                        <button type="button" className="mini-button" onClick={() => copy(`${shot.prompt}${shot.negative ? `\n\n[${t("负面")}] ${shot.negative}` : ""}`, t("第 {n} 镜提示词", { n: shot.index }))}>{t("复制")}</button>
                      </div>
                      <pre className="library-prompt-text">{shot.prompt}</pre>
                      {shot.negative ? (
                        <div className="library-prompt-shot-negative">
                          <span>{t("负面")}</span>
                          <pre className="library-prompt-text">{shot.negative}</pre>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div className="library-prompt-empty">{t("该任务没有提示词（例如独立超分任务）。")}</div>
          )}
        </div>
        <div className="library-modal-foot">
          <span className="library-prompt-foot-meta">
            {hasAny ? `${t("正面")} ${prompt.length} · ${t("负面")} ${negative.length} · ${t("分镜")} ${shots.length}` : t("无提示词")}
          </span>
          <div className="library-actions">
            {hasAny ? <button type="button" className="mini-button" onClick={copyAll}>{t("复制全部")}</button> : null}
            <button type="button" className="mini-button accent-outline" onClick={onClose}>{t("关闭")}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SkeletonGrid() {
  const { t } = useI18n();
  return (
    <div className="library-grid library-skeleton-grid" aria-busy="true" aria-label={t("正在加载作品")}>
      {Array.from({ length: 8 }, (_, index) => (
        <div className="library-skeleton-card" key={index}>
          <div className="library-skeleton-thumb shimmer" />
          <div className="library-skeleton-line shimmer" />
          <div className="library-skeleton-line short shimmer" />
        </div>
      ))}
    </div>
  );
}

export function LibraryPage({ jobs, jobsRevision: jobsRevisionProp, selectedJobId, onOpen, onReuse, onOpenDrama, onDelete, onCancel, onRetry, onRefinePreview, onDiscardPreview, onRefresh }) {
  const { t } = useI18n();
  const storeRevision = useJobsRevision();
  const jobsRevision = jobsRevisionProp ?? storeRevision;
  const initialStateRef = useRef(null);
  if (!initialStateRef.current) initialStateRef.current = readLibraryState();
  const initialState = initialStateRef.current;

  const [filter, setFilter] = useState(initialState.filter);
  const [originFilter, setOriginFilter] = useState(initialState.originFilter);
  const [workflowFilter, setWorkflowFilter] = useState(initialState.workflowFilter);
  const [checkpointFilter, setCheckpointFilter] = useState(initialState.checkpointFilter);
  const [loraFilter, setLoraFilter] = useState(initialState.loraFilter);
  const [statusFilter, setStatusFilter] = useState(initialState.statusFilter);
  const [queryInput, setQueryInput] = useState(initialState.query);
  const [appliedQuery, setAppliedQuery] = useState(initialState.query.trim());
  const [sort, setSort] = useState(initialState.sort);
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [previewId, setPreviewId] = useState(null);
  const [upscalingId, setUpscalingId] = useState(null);
  const [promptId, setPromptId] = useState(null);
  const [comparePair, setComparePair] = useState(null);
  const [manualOrder, setManualOrder] = useState(readSavedOrder);
  const [page, setPage] = useState(initialState.page);
  const [pageSize, setPageSize] = useState(initialState.pageSize);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState("");
  const [reloadTick, setReloadTick] = useState(0);
  const [selectMode, setSelectMode] = useState(false);
  const [selectedJobs, setSelectedJobs] = useState({});
  const [batchConfirmOpen, setBatchConfirmOpen] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [library, setLibrary] = useState({
    items: [],
    total: 0,
    totalAll: 0,
    counts: { all: 0, video: 0, image: 0 },
    originCounts: { ...DEFAULT_ORIGIN_COUNTS },
    facets: { workflows: [], checkpoints: [], loras: [] },
  });
  const gridRef = useRef(null);
  const searchInputRef = useRef(null);
  const previewModalRef = useFocusTrap(Boolean(previewId && library.items.some((job) => job.id === previewId)), () => setPreviewId(null));

  useEffect(() => {
    try {
      writeJsonStorage(LIBRARY_ORDER_KEY, manualOrder);
    } catch {
      // 本地存储不可用时仅保留本次会话的顺序。
    }
  }, [manualOrder]);

  // 搜索输入防抖，避免每次按键都请求服务端。
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setAppliedQuery(queryInput.trim());
    }, 260);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  // 把筛选/排序/分页写入 sessionStorage，刷新页面后仍回到原位置。
  useEffect(() => {
    try {
      writeSessionJson(LIBRARY_VIEW_STATE_KEY, {
        filter,
        originFilter,
        workflowFilter,
        checkpointFilter,
        loraFilter,
        statusFilter,
        query: queryInput,
        sort,
        page,
        pageSize,
      });
    } catch {
      // 会话存储不可用时忽略。
    }
  }, [filter, originFilter, workflowFilter, checkpointFilter, loraFilter, statusFilter, queryInput, sort, page, pageSize]);

  // 筛选条件或每页数量变化时回到第一页（首次挂载保留还原的页码）。
  const filterResetReadyRef = useRef(false);
  useEffect(() => {
    if (!filterResetReadyRef.current) {
      filterResetReadyRef.current = true;
      return;
    }
    setPage(1);
  }, [filter, originFilter, workflowFilter, checkpointFilter, loraFilter, statusFilter, appliedQuery, pageSize]);

  const queryString = useMemo(() => {
    const search = new URLSearchParams();
    search.set("offset", String((page - 1) * pageSize));
    search.set("limit", String(pageSize));
    if (originFilter !== "all") search.set("origin", originFilter);
    if (filter !== "all") search.set("category", filter);
    if (workflowFilter) search.set("workflow", workflowFilter);
    if (checkpointFilter) search.set("checkpoint", checkpointFilter);
    if (loraFilter) search.set("lora", loraFilter);
    if (statusFilter) search.set("status", statusFilter);
    if (appliedQuery) search.set("q", appliedQuery);
    if (sort === "oldest" || sort === "elapsed") search.set("sort", sort);
    return search.toString();
  }, [page, pageSize, originFilter, filter, workflowFilter, checkpointFilter, loraFilter, statusFilter, appliedQuery, sort]);

  // 仅在任务列表结构变化（新增/状态变化/删除/重试）时重新拉取当前页；
  // SSE progress 帧只改 jobStore 的 progressMap，不再每帧发分页请求（P0-2）。
  const lastRequestKeyRef = useRef("");
  useEffect(() => {
    let cancelled = false;
    const requestKey = `${queryString}|${reloadTick}`;
    if (lastRequestKeyRef.current !== requestKey) {
      lastRequestKeyRef.current = requestKey;
      setLoading(true);
    }
    api(`/api/jobs?${queryString}`)
      .then((payload) => {
        if (cancelled) return;
        const items = Array.isArray(payload?.jobs) ? payload.jobs : [];
        setLibrary({
          items,
          total: Number(payload?.total) || 0,
          totalAll: Number(payload?.total_all) || 0,
          counts: payload?.counts || { all: 0, video: 0, image: 0 },
          originCounts: { ...DEFAULT_ORIGIN_COUNTS, ...(payload?.origin_counts || {}) },
          facets: payload?.facets || { workflows: [], checkpoints: [], loras: [] },
        });
        setLoadError("");
      })
      .catch((error) => {
        if (cancelled) return;
        setLoadError(error?.message || t("作品库加载失败。"));
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [queryString, jobsRevision, reloadTick, t]);

  const handleRefresh = () => {
    if (refreshing) return;
    setRefreshing(true);
    onRefresh?.();
    setReloadTick((tick) => tick + 1);
  };

  const totalPages = Math.max(1, Math.ceil(library.total / pageSize));

  // 删除后当前页可能越界，自动退回最后一页。
  useEffect(() => {
    if (loading) return;
    if (page > totalPages) setPage(totalPages);
  }, [loading, page, totalPages]);

  useEffect(() => {
    if (gridRef.current) gridRef.current.scrollTop = 0;
  }, [page, originFilter, filter, workflowFilter, checkpointFilter, loraFilter, statusFilter, appliedQuery, sort]);

  const orderedJobs = useMemo(() => {
    if (sort !== "manual") return library.items;
    const savedRank = new Map(manualOrder.map((id, index) => [id, index]));
    const baseRank = new Map(library.items.map((job, index) => [job.id, index]));
    return [...library.items].sort((a, b) => {
      const aSaved = savedRank.has(a.id);
      const bSaved = savedRank.has(b.id);
      // 新生成（尚未记录在手动排序里）的作品始终排在最前，按任务列表顺序（从新到旧）。
      if (aSaved !== bSaved) return aSaved ? 1 : -1;
      if (aSaved && bSaved) return savedRank.get(a.id) - savedRank.get(b.id);
      return (baseRank.get(a.id) || 0) - (baseRank.get(b.id) || 0);
    });
  }, [library.items, manualOrder, sort]);

  const dragEnabled = sort === "manual" && !selectMode;

  // 手动排序按页保存：只重写当前页作品在全局顺序中的位置，其它页保持不变。
  const librarySort = useDragSort((from, to) => {
    if (!dragEnabled) return;
    const pageIds = orderedJobs.map((job) => job.id);
    const reordered = moveItem(pageIds, from, to);
    setManualOrder((previous) => {
      const pageSet = new Set(pageIds);
      return [...reordered, ...previous.filter((id) => !pageSet.has(id))];
    });
  });

  const counts = library.counts;
  const originCounts = library.originCounts;
  const facets = library.facets;

  const hasAdvancedFilters = Boolean(workflowFilter || checkpointFilter || loraFilter || statusFilter);
  const activeFilterCount = [workflowFilter, checkpointFilter, loraFilter, statusFilter].filter(Boolean).length;
  const hasAnyFilter = originFilter !== "all" || filter !== "all" || hasAdvancedFilters || Boolean(appliedQuery);

  const previewJob = previewId ? library.items.find((job) => job.id === previewId) || null : null;
  const promptJob = promptId ? library.items.find((job) => job.id === promptId) || null : null;

  const selectedList = Object.values(selectedJobs);
  const selectedCount = selectedList.length;
  const allPageSelected = orderedJobs.length > 0 && orderedJobs.every((job) => Boolean(selectedJobs[job.id]));
  const deletableSelected = selectedList.filter((job) => !["queued", "running"].includes(job.status));
  const downloadableSelected = selectedList.filter((job) => job.output_available && job.output_url);

  const quickUpscale = async (job) => {
    if (upscalingId || !canQuickUpscale(job)) return;
    setUpscalingId(job.id);
    try {
      const adopted = await postJson(`/api/jobs/${encodeURIComponent(job.id)}/adopt`, {});
      const extension = String(job.output_extension || "").toLowerCase();
      const title = String(job.title || "").trim() || `作品 ${job.id}`;
      const sourceName = extension && !title.toLowerCase().endsWith(extension)
        ? `${title}${extension}`
        : title;
      await postJson("/api/jobs", {
        kind: "upscale",
        source: adopted.path,
        source_name: sourceName,
        source_url: adopted.url || "",
        upscaler: "relayvsr",
        scale: "2",
        upscaler_quant: "auto",
        upscaler_seed: "123",
        upscaler_detail: "1",
        upscaler_interval: "15",
        chunk_enabled: true,
        chunk_seconds: "30",
        chunk_threshold: "45",
      });
      toast(t("已加入快速超分队列（RelayVSR x2）。"), "success");
      onRefresh?.();
    } catch (error) {
      toast(t("快速超分提交失败：{error}", { error: error.message }), "error", 6500);
    } finally {
      setUpscalingId(null);
    }
  };

  const toggleSelectJob = (job) => {
    setSelectedJobs((previous) => {
      const next = { ...previous };
      if (next[job.id]) delete next[job.id];
      else next[job.id] = job;
      return next;
    });
  };

  const toggleSelectPage = () => {
    setSelectedJobs((previous) => {
      const next = { ...previous };
      if (allPageSelected) orderedJobs.forEach((job) => { delete next[job.id]; });
      else orderedJobs.forEach((job) => { next[job.id] = job; });
      return next;
    });
  };

  const exitSelectMode = () => {
    setSelectMode(false);
    setSelectedJobs({});
    setBatchConfirmOpen(false);
  };

  const batchDownload = () => {
    if (!downloadableSelected.length) {
      toast(t("选中的作品里没有可下载的输出文件。"), "warning");
      return;
    }
    downloadableSelected.forEach((job, index) => {
      window.setTimeout(() => {
        const anchor = document.createElement("a");
        anchor.href = job.output_url;
        anchor.download = "";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
      }, index * 180);
    });
    toast(t("已开始下载 {n} 个作品。", { n: downloadableSelected.length }), "success");
  };

  const requestBatchDelete = () => {
    if (!selectedCount) return;
    const skipped = selectedCount - deletableSelected.length;
    if (!deletableSelected.length) {
      toast(t("选中的作品都在排队或生成中，请先停止后再删除。"), "warning");
      return;
    }
    if (skipped > 0) {
      toast(t("已跳过 {n} 个排队/生成中的作品。", { n: skipped }), "warning");
    }
    setBatchConfirmOpen(true);
  };

  const confirmBatchDelete = async () => {
    if (batchBusy) return;
    setBatchBusy(true);
    let deleted = 0;
    let failed = 0;
    for (const job of deletableSelected) {
      try {
        await postJson(`/api/jobs/${encodeURIComponent(job.id)}/delete`, {});
        deleted += 1;
      } catch {
        failed += 1;
      }
    }
    setBatchBusy(false);
    setBatchConfirmOpen(false);
    setSelectMode(false);
    setSelectedJobs({});
    onRefresh?.();
    setReloadTick((tick) => tick + 1);
    if (failed) {
      toast(t("已删除 {ok} 个作品，{fail} 个删除失败。", { ok: deleted, fail: failed }), "warning", 6000);
    } else {
      toast(t("已删除 {n} 个作品。", { n: deleted }), "success");
    }
  };

  const originFilters = [
    ["all", "全部作品", originCounts.all],
    ["studio", "创作台", originCounts.studio],
    ["canvas", "画布", originCounts.canvas],
    ["drama", "短剧", originCounts.drama],
  ];

  const filters = [
    ["all", "全部类型", counts.all],
    ["video", "视频", counts.video],
    ["image", "图片", counts.image],
  ];

  return (
    <div className="library-page">
      <section className="panel library-panel">
        <div className="library-head">
          <div className="library-head-copy">
            <span className="eyebrow">LIBRARY</span>
            <h1>{t("作品库")}</h1>
            <p>{t("按来源分为「创作台」「画布」与「短剧」三类作品，可随时预览、复用参数或下载；排序选「手动排序」后可拖动卡片右上角的 ⠿ 调整当前页顺序。")}</p>
          </div>
          <div className="library-head-tools">
            <div className="library-filters library-origin-filters" role="tablist" aria-label={t("作品分类")}>
              {originFilters.map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={originFilter === key}
                  className={`library-filter${originFilter === key ? " active" : ""}`}
                  onClick={() => setOriginFilter(key)}
                >
                  {t(label)}<span>{count}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`library-filter library-filter-toggle${filtersOpen || hasAdvancedFilters ? " active" : ""}`}
              aria-expanded={filtersOpen || hasAdvancedFilters}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              {t("筛选")}{activeFilterCount ? <span>{activeFilterCount}</span> : null}
              <em aria-hidden="true">{filtersOpen || hasAdvancedFilters ? "▴" : "▾"}</em>
            </button>
            <button
              type="button"
              className={`library-filter${selectMode ? " active" : ""}`}
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
              title={t("批量选择作品")}
            >
              {t("批量")}
            </button>
            <button
              type="button"
              className={`library-filter library-refresh${refreshing ? " is-refreshing" : ""}`}
              onClick={handleRefresh}
              disabled={refreshing}
              title={t("刷新作品库")}
              aria-label={t("刷新作品库")}
            >
              <span className="library-refresh-icon" aria-hidden="true">↻</span>{t("刷新")}
            </button>
          </div>
        </div>

        <div className="library-toolbar">
          <div className="library-search">
            <span className="library-search-icon" aria-hidden="true">⌕</span>
            <input
              ref={searchInputRef}
              type="search"
              value={queryInput}
              onChange={(event) => setQueryInput(event.target.value)}
              placeholder={t("搜索标题 / 提示词 / 任务 ID（按 / 聚焦）")}
              aria-label={t("搜索作品")}
            />
            {queryInput ? (
              <button
                type="button"
                className="library-search-clear"
                onClick={() => {
                  setQueryInput("");
                  setAppliedQuery("");
                  searchInputRef.current?.focus();
                }}
                aria-label={t("清除搜索")}
              >✕</button>
            ) : null}
          </div>
          <div className="library-sort">
            <Select
              size="sm"
              value={sort}
              aria-label={t("排序方式")}
              title={t("排序方式")}
              onChange={(event) => setSort(event.target.value)}
            >
              {SORT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </Select>
          </div>
          <div className="library-type">
            <Select
              size="sm"
              value={filter}
              aria-label={t("作品类型")}
              title={t("作品类型")}
              onChange={(event) => setFilter(event.target.value)}
            >
              {filters.map(([key, label, count]) => (
                <option key={key} value={key}>{t("{label}（{count}）", { label: t(label), count })}</option>
              ))}
            </Select>
          </div>
          {selectMode ? (
            <div className="library-batch-actions">
              <span className="library-batch-count">{t("已选 {n} 个", { n: selectedCount })}</span>
              <button type="button" className="mini-button" onClick={toggleSelectPage}>
                {allPageSelected ? t("取消本页") : t("全选本页")}
              </button>
              <button type="button" className="mini-button" disabled={!downloadableSelected.length} onClick={batchDownload}>
                {t("批量下载")}
              </button>
              <button type="button" className="mini-button danger-outline" disabled={!selectedCount} onClick={requestBatchDelete}>
                {t("批量删除")}
              </button>
              <button type="button" className="mini-button" onClick={exitSelectMode}>{t("退出批量")}</button>
            </div>
          ) : null}
        </div>

        {(filtersOpen || hasAdvancedFilters) && (
        <div className="library-filter-bar">
          <label>
            <span>{t("工作流")}</span>
            <Select size="sm" value={workflowFilter} onChange={(event) => setWorkflowFilter(event.target.value)}>
              <option value="">{t("全部工作流")}</option>
              {facets.workflows.map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>{t("主模型")}</span>
            <Select size="sm" value={checkpointFilter} onChange={(event) => setCheckpointFilter(event.target.value)}>
              <option value="">{t("全部主模型")}</option>
              {facets.checkpoints.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>LoRA</span>
            <Select size="sm" value={loraFilter} onChange={(event) => setLoraFilter(event.target.value)}>
              <option value="">{t("全部 LoRA")}</option>
              {facets.loras.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>{t("状态")}</span>
            <Select size="sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">{t("全部状态")}</option>
              <option value="active">{t("排队 / 生成中")}</option>
              <option value="success">{t("成功")}</option>
              <option value="failed">{t("失败")}</option>
              <option value="canceled">{t("已取消 / 中断")}</option>
            </Select>
          </label>
          {hasAdvancedFilters && (
            <button
              type="button"
              className="mini-button"
              onClick={() => {
                setWorkflowFilter("");
                setCheckpointFilter("");
                setLoraFilter("");
                setStatusFilter("");
              }}
            >
              {t("清除筛选")}
            </button>
          )}
        </div>
        )}

        {orderedJobs.length > 0 ? (
          <div className={`library-grid${loading ? " is-loading" : ""}${selectMode ? " is-selecting" : ""}`} ref={gridRef} aria-busy={loading}>
            {orderedJobs.map((job, index) => {
              const active = ["queued", "running"].includes(job.status);
              const imageJob = isImageJob(job);
              const videoSeconds = formatVideoSeconds(job.params?.frames);
              const workflow = workflowForParams(job.params || {});
              const workflowName = workflowLabel(workflow);
              const checked = Boolean(selectedJobs[job.id]);
              const origin = ORIGIN_META[job.origin] ? job.origin : "studio";
              return (
                <article
                  key={job.id}
                  className={`library-card${job.id === selectedJobId ? " selected" : ""}${checked ? " is-checked" : ""}${dragEnabled && librarySort.dragIndex === index ? " sorting-dragging" : ""}${dragEnabled && librarySort.overIndex === index ? " sorting-over" : ""}`}
                  {...(dragEnabled ? librarySort.dropProps(index) : {})}
                >
                  <div
                    className={`library-thumb${job.output_available || active ? " clickable" : ""}`}
                    onClick={() => {
                      if (selectMode) {
                        toggleSelectJob(job);
                        return;
                      }
                      if (job.output_available) setPreviewId(job.id);
                      else if (active) onOpen?.(job);
                      else toast(t("该任务还没有可预览的输出。"), "warning");
                    }}
                  >
                    <JobThumb job={job} />
                    <div className="library-badges">
                      <span className="library-kind-badge" data-kind={imageJob ? "image" : "video"}>
                        {imageJob ? t("图片") : `${t("视频")}${videoSeconds ? ` ${videoSeconds}` : ""}`}
                      </span>
                      <span className="library-workflow-badge" data-workflow={workflow} title={`${t("工作流")}：${t(workflowName)}`}>
                        {t(workflowName)}
                      </span>
                      <span className="library-origin-badge" data-origin={origin} title={`${t("来源")}：${t(ORIGIN_META[origin].title)}`}>
                        {t(ORIGIN_META[origin].label)}
                      </span>
                      {job.preview_state === "pending" && (
                        <span className="library-status" data-status="preview">{t("待精修")}</span>
                      )}
                      <span className="library-status" data-status={job.status}>
                        {t(STATUS_LABELS[job.status] || job.status)}
                      </span>
                    </div>
                    {selectMode ? (
                      <button
                        type="button"
                        className={`library-select-check${checked ? " checked" : ""}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleSelectJob(job);
                        }}
                        aria-pressed={checked}
                        aria-label={checked ? t("取消选择") : t("选择该作品")}
                      >{checked ? "✓" : ""}</button>
                    ) : dragEnabled ? (
                      <span className="sort-handle library-sort-handle" aria-label={t("拖动排序")} {...librarySort.handleProps(index)}>⠿</span>
                    ) : null}
                    {job.output_available && !selectMode ? (
                      <span className="library-play" aria-hidden="true">{isVideo(job) ? "▶" : "⤢"}</span>
                    ) : null}
                  </div>
                  <div className="library-info">
                    <strong className="library-title" title={job.title}>{job.title || job.id}</strong>
                    <JobMeta job={job} />
                    {job.diagnosis?.code ? (
                      <div className="library-diagnosis" data-code={job.diagnosis.code}>
                        <strong>{job.diagnosis.label}</strong>
                        <span>{job.diagnosis.hint}</span>
                      </div>
                    ) : null}
                    <div className="library-actions">
                      <div className="library-main-actions">
                        <button
                          type="button"
                          className="mini-button library-primary-action"
                          onClick={() => {
                            if (selectMode) {
                              toggleSelectJob(job);
                              return;
                            }
                            if (job.output_available) setPreviewId(job.id);
                            else if (active) onOpen?.(job);
                            else toast(t("该任务还没有可预览的输出。"), "warning");
                          }}
                        >
                          {selectMode ? (checked ? t("已选择") : t("选择")) : active ? t("查看进度") : t("预览")}
                        </button>
                        {!selectMode && job.preview_refine_available && onRefinePreview && (
                          <button
                            type="button"
                            className="mini-button accent-outline library-upscale-action"
                            title={t("确认一采效果，提交全步数二采精修")}
                            onClick={() => onRefinePreview(job)}
                          >
                            {t("精修")}
                          </button>
                        )}
                        {!selectMode && canQuickUpscale(job) && (
                          <button
                            type="button"
                            className="mini-button accent-outline library-upscale-action"
                            disabled={Boolean(upscalingId)}
                            title={t("快速超分：RelayVSR x2，结果加入队列")}
                            onClick={() => quickUpscale(job)}
                          >
                            {upscalingId === job.id ? t("提交中…") : t("超分")}
                          </button>
                        )}
                      </div>
                      <div className="library-secondary-actions">
                        {comparePairForJob(job) && (
                          <button
                            type="button"
                            className="library-icon-button accent"
                            title={t("对比源文件与结果")}
                            aria-label={t("对比源文件与结果")}
                            onClick={() => setComparePair(comparePairForJob(job))}
                          >◐</button>
                        )}
                        {job.params && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title={t("查看提示词")}
                            aria-label={t("查看提示词")}
                            onClick={() => setPromptId(job.id)}
                          >T</button>
                        )}
                        {!selectMode && onOpenDrama && dramaProjectIdForJob(job) && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title={t("回到短剧")}
                            aria-label={t("回到短剧")}
                            onClick={() => onOpenDrama(job)}
                          >↗</button>
                        )}
                        {job.params && !isDramaStoryboardJob(job) && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title={t("复用参数")}
                            aria-label={t("复用参数")}
                            onClick={() => onReuse?.(job)}
                          >⧉</button>
                        )}
                        {!active && job.params && onRetry && !isDramaStoryboardJob(job) && (
                          <button
                            type="button"
                            className="library-icon-button accent"
                            title={t("重试")}
                            aria-label={t("重试")}
                            onClick={() => onRetry(job)}
                          >↻</button>
                        )}
                        {!selectMode && job.preview_refine_available && onDiscardPreview && (
                          <button
                            type="button"
                            className="library-icon-button danger"
                            title={t("丢弃预览并清理一采潜变量")}
                            aria-label={t("丢弃预览并清理一采潜变量")}
                            onClick={() => onDiscardPreview(job)}
                          >⌫</button>
                        )}
                        {job.output_available && (
                          <a
                            className="library-icon-button"
                            href={job.output_url}
                            download
                            title={t("下载")}
                            aria-label={t("下载")}
                          >↓</a>
                        )}
                        {active ? (
                          <button
                            type="button"
                            className="library-icon-button"
                            title={t("停止")}
                            aria-label={t("停止")}
                            onClick={() => onCancel?.(job.id)}
                          >■</button>
                        ) : onDelete && (
                          <button
                            type="button"
                            className="library-icon-button danger"
                            title={t("删除")}
                            aria-label={t("删除")}
                            onClick={() => onDelete(job)}
                          >✕</button>
                        )}
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        ) : loading ? (
          <SkeletonGrid />
        ) : loadError ? (
          <div className="library-empty">
            <strong>{t("作品库加载失败")}</strong>
            <span>{loadError}</span>
            <button type="button" className="button model-path-button" onClick={() => setReloadTick((tick) => tick + 1)}>{t("重试")}</button>
          </div>
        ) : (
          <div className="library-empty">
            <strong>{library.totalAll ? (hasAnyFilter ? t("没有符合筛选条件的作品") : t("这个分类下还没有作品")) : t("作品库还是空的")}</strong>
            <span>
              {appliedQuery
                ? t("没有找到与「{q}」匹配的作品，试试更换关键词或清除筛选。", { q: appliedQuery })
                : t("回到创作台生成第一个作品，完成后会自动收进作品库。")}
            </span>
            {hasAnyFilter ? (
              <button
                type="button"
                className="button model-path-button"
                onClick={() => {
                  setFilter("all");
                  setOriginFilter("all");
                  setWorkflowFilter("");
                  setCheckpointFilter("");
                  setLoraFilter("");
                  setStatusFilter("");
                  setQueryInput("");
                  setAppliedQuery("");
                }}
              >{t("清除全部条件")}</button>
            ) : (
              <button type="button" className="button model-path-button" onClick={() => onOpen?.(null)}>{t("去创作")}</button>
            )}
          </div>
        )}

        <Pagination
          className="library-pager-main"
          page={page}
          pageSize={pageSize}
          total={library.total}
          unit={t("个作品")}
          disabled={loading}
          onPageChange={setPage}
          onPageSizeChange={(size) => setPageSize(size)}
        />
      </section>

      {previewJob && (
        <div className="library-modal-backdrop" onClick={() => setPreviewId(null)}>
          <div
            ref={previewModalRef}
            className="library-modal"
            role="dialog"
            aria-modal="true"
            aria-label={`${t("预览")} ${previewJob.title || previewJob.id}`}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="library-modal-head">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <h2 title={previewJob.title}>{previewJob.title || previewJob.id}</h2>
              </div>
              <button type="button" className="icon-button" onClick={() => setPreviewId(null)} aria-label={t("关闭预览")}>✕</button>
            </div>
            <div className="library-modal-media">
              {previewJob.output_available ? (
                isVideo(previewJob)
                  ? <video src={previewJob.output_url} controls autoPlay />
                  : <img src={previewJob.output_url} alt={previewJob.title} />
              ) : (
                <div className="library-placeholder"><span>{t(STATUS_LABELS[previewJob.status] || previewJob.status)}</span></div>
              )}
            </div>
            <div className="library-modal-foot">
              <JobMeta job={previewJob} />
              <div className="library-actions">
                {comparePairForJob(previewJob) && (
                  <button type="button" className="mini-button accent-outline" onClick={() => setComparePair(comparePairForJob(previewJob))}>{t("对比视图")}</button>
                )}
                {previewJob.params && (
                  <button type="button" className="mini-button" onClick={() => { setPreviewId(null); setPromptId(previewJob.id); }}>{t("查看提示词")}</button>
                )}
                {onOpenDrama && dramaProjectIdForJob(previewJob) && (
                  <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onOpenDrama(previewJob); }}>{t("回到短剧")}</button>
                )}
                {previewJob.params && !isDramaStoryboardJob(previewJob) && (
                  <button type="button" className="mini-button" onClick={() => { setPreviewId(null); onReuse?.(previewJob); }}>{t("复用参数")}</button>
                )}
                {previewJob.params && onRetry && !isDramaStoryboardJob(previewJob) && (
                  <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onRetry(previewJob); }}>{t("重试")}</button>
                )}
                {previewJob.preview_refine_available && onRefinePreview && (
                  <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onRefinePreview(previewJob); }}>{t("精修此条")}</button>
                )}
                {previewJob.preview_refine_available && onDiscardPreview && (
                  <button type="button" className="mini-button danger-outline" onClick={() => { setPreviewId(null); onDiscardPreview(previewJob); }}>{t("丢弃预览")}</button>
                )}
                {canQuickUpscale(previewJob) && (
                  <button
                    type="button"
                    className="mini-button accent-outline"
                    disabled={Boolean(upscalingId)}
                    title={t("快速超分：RelayVSR x2，结果加入队列")}
                    onClick={() => quickUpscale(previewJob)}
                  >
                    {upscalingId === previewJob.id ? t("提交中…") : t("快速超分")}
                  </button>
                )}
                {previewJob.output_available && (
                  <a className="mini-button" href={previewJob.output_url} download>{t("下载")}</a>
                )}
                <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onOpen?.(previewJob); }}>
                  {t("打开工作区")}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {promptJob && <LibraryPromptModal job={promptJob} onClose={() => setPromptId(null)} />}

      {comparePair ? (
        <Suspense fallback={null}>
          <CompareView open onClose={() => setComparePair(null)} {...comparePair} />
        </Suspense>
      ) : null}

      <ConfirmDialog
        open={batchConfirmOpen}
        title={t("批量删除作品")}
        message={t("确定要删除选中的 {n} 个作品吗？", { n: deletableSelected.length })}
        detail={t("对应的输出文件、日志和参数快照也会一并删除，此操作不可恢复。")}
        confirmLabel={batchBusy ? t("正在删除…") : t("确认删除")}
        cancelLabel={t("取消")}
        tone="danger"
        onConfirm={confirmBatchDelete}
        onCancel={() => { if (!batchBusy) setBatchConfirmOpen(false); }}
      />
    </div>
  );
}
