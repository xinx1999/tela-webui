import React, { Suspense, lazy, useEffect, useMemo, useRef, useState } from "react";
import { STATUS_LABELS, api, postJson, toast } from "./api.js";
import { workflowForParams, workflowLabel } from "./workflows.js";
import { Select } from "./Select.jsx";
import { moveItem, useDragSort } from "./useDragSort.js";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES, Pagination } from "./Pagination.jsx";
import { ConfirmDialog } from "./ConfirmDialog.jsx";
import { useFocusTrap } from "./useFocusTrap.js";
import { comparePairForJob } from "./comparePair.js";
import { ThumbImage } from "./ThumbImage.jsx";

const CompareView = lazy(() => import("./CompareView.jsx").then((module) => ({ default: module.CompareView })));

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
    const parsed = JSON.parse(window.localStorage.getItem(LIBRARY_ORDER_KEY) || "[]");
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
    const parsed = JSON.parse(window.sessionStorage.getItem(LIBRARY_VIEW_STATE_KEY) || "null");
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

function formatElapsed(seconds) {
  const total = Math.max(0, Math.floor(Number(seconds) || 0));
  if (!total) return "";
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const mm = String(minutes).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hours > 0 ? `${hours}:${mm}:${ss}` : `${mm}:${ss}`;
}

function formatDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hour = String(date.getHours()).padStart(2, "0");
  const minute = String(date.getMinutes()).padStart(2, "0");
  return `${month}-${day} ${hour}:${minute}`;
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

function useLiveElapsed(job) {
  const running = Boolean(job && job.status === "running" && job.started_epoch);
  const [now, setNow] = useState(() => Date.now() / 1000);
  useEffect(() => {
    if (!running) return undefined;
    setNow(Date.now() / 1000);
    const timer = window.setInterval(() => setNow(Date.now() / 1000), 1000);
    return () => window.clearInterval(timer);
  }, [running, job?.id, job?.started_epoch]);
  if (!job) return 0;
  if (running) return Math.max(0, now - Number(job.started_epoch));
  return Number(job.elapsed_s || 0);
}

function JobMeta({ job }) {
  const params = job.params || {};
  const elapsedSeconds = useLiveElapsed(job);
  const details = [];
  const visible = [];
  details.push(workflowLabel(workflowForParams(params)));
  if (params.mode && params.mode !== "t2va") details.push(MODE_LABELS[params.mode] || params.mode);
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
  if (params.steps) details.push(`${params.steps}步`);
  if (job.peak_vram_mb) details.push(`峰值 ${Math.round(job.peak_vram_mb / 1024 * 10) / 10}GB`);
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

function JobThumb({ job }) {
  const [hovered, setHovered] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  useEffect(() => {
    setHovered(false);
    setVideoFailed(false);
  }, [job.id]);
  if (!job.output_available) {
    const active = ["queued", "running"].includes(job.status);
    if (active) {
      const pct = Math.max(0, Math.min(100, Math.round(Number(job.progress) || 0)));
      return (
        <div className="library-loading">
          <div className="loading-ring small" style={{ "--pct": pct }}>
            <strong>{job.status === "queued" ? "…" : `${pct}%`}</strong>
          </div>
          <span>{job.status === "queued" ? "排队中" : "正在生成"}</span>
        </div>
      );
    }
    return (
      <div className="library-placeholder">
        <span>{STATUS_LABELS[job.status] || job.status}</span>
      </div>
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
          <ThumbImage
            jobId={job.id}
            fallbackUrl={job.output_url}
            videoFallback
            width={480}
            alt={job.title || ""}
          />
        )}
      </span>
    );
  }
  return <img src={job.output_url} alt={job.title} loading="lazy" />;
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
  return (
    <div className="library-prompt-block">
      <div className="library-prompt-block-head">
        <strong>{label}</strong>
        <span>{text.length} 字符 · {text ? text.split("\n").length : 0} 行</span>
        {text ? (
          <button type="button" className="mini-button" onClick={() => onCopy(text)}>复制</button>
        ) : null}
      </div>
      <pre className="library-prompt-text">{text}</pre>
    </div>
  );
}

function LibraryPromptModal({ job, onClose }) {
  const { prompt, negative, shots } = useMemo(() => collectPrompts(job), [job]);
  const hasAny = Boolean(prompt || negative || shots.length);
  const dialogRef = useFocusTrap(true, onClose);

  const copy = async (text, label) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label}已复制。`, "success", 2200);
    } catch {
      toast("复制失败，请手动选择文本复制。", "warning");
    }
  };

  const copyAll = () => {
    const parts = [];
    if (prompt) parts.push(`【正面提示词】\n${prompt}`);
    if (negative) parts.push(`【负面提示词】\n${negative}`);
    if (shots.length) {
      parts.push(`【分段故事板 · ${shots.length} 镜】\n${shots
        .map((shot) => `${shot.index}. ${shot.seconds ? `（${Math.round(shot.seconds)} 秒）` : ""}\n${shot.prompt}${shot.negative ? `\n[负面] ${shot.negative}` : ""}`)
        .join("\n\n")}`);
    }
    copy(parts.join("\n\n"), "全部提示词");
  };

  return (
    <div className="library-modal-backdrop" onClick={onClose}>
      <div
        ref={dialogRef}
        className="library-modal library-prompt-modal"
        role="dialog"
        aria-modal="true"
        aria-label="查看提示词"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="library-modal-head">
          <div>
            <span className="eyebrow">PROMPT</span>
            <h2 title={job.title || job.id}>查看提示词 · {job.title || job.id}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="关闭提示词">✕</button>
        </div>
        <div className="library-prompt-body">
          {hasAny ? (
            <>
              {prompt ? <PromptBlock label="正面提示词" text={prompt} onCopy={(text) => copy(text, "正面提示词")} /> : null}
              {negative ? <PromptBlock label="负面提示词" text={negative} onCopy={(text) => copy(text, "负面提示词")} /> : null}
              {shots.length ? (
                <div className="library-prompt-block">
                  <div className="library-prompt-block-head">
                    <strong>分段故事板 · {shots.length} 镜</strong>
                    <span>每镜独立提示词</span>
                  </div>
                  {shots.map((shot) => (
                    <div className="library-prompt-shot" key={shot.index}>
                      <div className="library-prompt-shot-label">
                        第 {shot.index} 镜{shot.seconds ? ` · ${Math.round(shot.seconds)} 秒` : ""}
                        <button type="button" className="mini-button" onClick={() => copy(`${shot.prompt}${shot.negative ? `\n\n[负面] ${shot.negative}` : ""}`, `第 ${shot.index} 镜提示词`)}>复制</button>
                      </div>
                      <pre className="library-prompt-text">{shot.prompt}</pre>
                      {shot.negative ? (
                        <div className="library-prompt-shot-negative">
                          <span>负面</span>
                          <pre className="library-prompt-text">{shot.negative}</pre>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : null}
            </>
          ) : (
            <div className="library-prompt-empty">该任务没有提示词（例如独立超分任务）。</div>
          )}
        </div>
        <div className="library-modal-foot">
          <span className="library-prompt-foot-meta">
            {hasAny ? `正面 ${prompt.length} · 负面 ${negative.length} · 分镜 ${shots.length}` : "无提示词"}
          </span>
          <div className="library-actions">
            {hasAny ? <button type="button" className="mini-button" onClick={copyAll}>复制全部</button> : null}
            <button type="button" className="mini-button accent-outline" onClick={onClose}>关闭</button>
          </div>
        </div>
      </div>
    </div>
  );
}

function SkeletonGrid() {
  return (
    <div className="library-grid library-skeleton-grid" aria-busy="true" aria-label="正在加载作品">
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

export function LibraryPage({ jobs, selectedJobId, onOpen, onReuse, onDelete, onCancel, onRetry, onRefresh }) {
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
      window.localStorage.setItem(LIBRARY_ORDER_KEY, JSON.stringify(manualOrder));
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
      window.sessionStorage.setItem(LIBRARY_VIEW_STATE_KEY, JSON.stringify({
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
      }));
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

  // jobs 变化（新增、删除、重试或轮询刷新）时重新拉取当前页；
  // 只有翻页/筛选/重试才进入加载态，后台静默刷新不闪烁。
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
        setLoadError(error?.message || "作品库加载失败。");
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
        setRefreshing(false);
      });
    return () => {
      cancelled = true;
    };
  }, [queryString, jobs, reloadTick]);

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
        watermark_enabled: true,
        watermark_text: "xin",
        watermark_image: true,
        watermark_video: true,
        chunk_enabled: true,
        chunk_seconds: "30",
        chunk_threshold: "45",
      });
      toast("已加入快速超分队列（RelayVSR x2）。", "success");
      onRefresh?.();
    } catch (error) {
      toast(`快速超分提交失败：${error.message}`, "error", 6500);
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
      toast("选中的作品里没有可下载的输出文件。", "warning");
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
    toast(`已开始下载 ${downloadableSelected.length} 个作品。`, "success");
  };

  const requestBatchDelete = () => {
    if (!selectedCount) return;
    const skipped = selectedCount - deletableSelected.length;
    if (!deletableSelected.length) {
      toast("选中的作品都在排队或生成中，请先停止后再删除。", "warning");
      return;
    }
    if (skipped > 0) {
      toast(`已跳过 ${skipped} 个排队/生成中的作品。`, "warning");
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
      toast(`已删除 ${deleted} 个作品，${failed} 个删除失败。`, "warning", 6000);
    } else {
      toast(`已删除 ${deleted} 个作品。`, "success");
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
            <h1>作品库</h1>
            <p>按来源分为「创作台」与「短剧」两类作品，可随时预览、复用参数或下载；排序选「手动排序」后可拖动卡片右上角的 ⠿ 调整当前页顺序。</p>
          </div>
          <div className="library-head-tools">
            <div className="library-filters library-origin-filters" role="tablist" aria-label="作品分类">
              {originFilters.map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={originFilter === key}
                  className={`library-filter${originFilter === key ? " active" : ""}`}
                  onClick={() => setOriginFilter(key)}
                >
                  {label}<span>{count}</span>
                </button>
              ))}
            </div>
            <button
              type="button"
              className={`library-filter library-filter-toggle${filtersOpen || hasAdvancedFilters ? " active" : ""}`}
              aria-expanded={filtersOpen || hasAdvancedFilters}
              onClick={() => setFiltersOpen((open) => !open)}
            >
              筛选{activeFilterCount ? <span>{activeFilterCount}</span> : null}
              <em aria-hidden="true">{filtersOpen || hasAdvancedFilters ? "▴" : "▾"}</em>
            </button>
            <button
              type="button"
              className={`library-filter${selectMode ? " active" : ""}`}
              onClick={() => (selectMode ? exitSelectMode() : setSelectMode(true))}
              title="批量选择作品"
            >
              批量
            </button>
            <button
              type="button"
              className={`library-filter library-refresh${refreshing ? " is-refreshing" : ""}`}
              onClick={handleRefresh}
              disabled={refreshing}
              title="刷新作品库"
              aria-label="刷新作品库"
            >
              <span className="library-refresh-icon" aria-hidden="true">↻</span>刷新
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
              placeholder="搜索标题 / 提示词 / 任务 ID（按 / 聚焦）"
              aria-label="搜索作品"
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
                aria-label="清除搜索"
              >✕</button>
            ) : null}
          </div>
          <div className="library-sort">
            <Select
              size="sm"
              value={sort}
              aria-label="排序方式"
              title="排序方式"
              onChange={(event) => setSort(event.target.value)}
            >
              {SORT_OPTIONS.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </Select>
          </div>
          <div className="library-type">
            <Select
              size="sm"
              value={filter}
              aria-label="作品类型"
              title="作品类型"
              onChange={(event) => setFilter(event.target.value)}
            >
              {filters.map(([key, label, count]) => (
                <option key={key} value={key}>{label}（{count}）</option>
              ))}
            </Select>
          </div>
          {selectMode ? (
            <div className="library-batch-actions">
              <span className="library-batch-count">已选 {selectedCount} 个</span>
              <button type="button" className="mini-button" onClick={toggleSelectPage}>
                {allPageSelected ? "取消本页" : "全选本页"}
              </button>
              <button type="button" className="mini-button" disabled={!downloadableSelected.length} onClick={batchDownload}>
                批量下载
              </button>
              <button type="button" className="mini-button danger-outline" disabled={!selectedCount} onClick={requestBatchDelete}>
                批量删除
              </button>
              <button type="button" className="mini-button" onClick={exitSelectMode}>退出批量</button>
            </div>
          ) : null}
        </div>

        {(filtersOpen || hasAdvancedFilters) && (
        <div className="library-filter-bar">
          <label>
            <span>工作流</span>
            <Select size="sm" value={workflowFilter} onChange={(event) => setWorkflowFilter(event.target.value)}>
              <option value="">全部工作流</option>
              {facets.workflows.map((item) => <option key={item} value={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>主模型</span>
            <Select size="sm" value={checkpointFilter} onChange={(event) => setCheckpointFilter(event.target.value)}>
              <option value="">全部主模型</option>
              {facets.checkpoints.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>LoRA</span>
            <Select size="sm" value={loraFilter} onChange={(event) => setLoraFilter(event.target.value)}>
              <option value="">全部 LoRA</option>
              {facets.loras.map((item) => <option key={item} value={item} title={item}>{item}</option>)}
            </Select>
          </label>
          <label>
            <span>状态</span>
            <Select size="sm" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
              <option value="">全部状态</option>
              <option value="active">排队 / 生成中</option>
              <option value="success">成功</option>
              <option value="failed">失败</option>
              <option value="canceled">已取消 / 中断</option>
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
              清除筛选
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
                      else toast("该任务还没有可预览的输出。", "warning");
                    }}
                  >
                    <JobThumb job={job} />
                    <div className="library-badges">
                      <span className="library-kind-badge" data-kind={imageJob ? "image" : "video"}>
                        {imageJob ? "图片" : `视频${videoSeconds ? ` ${videoSeconds}` : ""}`}
                      </span>
                      <span className="library-workflow-badge" data-workflow={workflow} title={`工作流：${workflowName}`}>
                        {workflowName}
                      </span>
                      <span className="library-origin-badge" data-origin={origin} title={`来源：${ORIGIN_META[origin].title}`}>
                        {ORIGIN_META[origin].label}
                      </span>
                      <span className="library-status" data-status={job.status}>
                        {STATUS_LABELS[job.status] || job.status}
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
                        aria-label={checked ? "取消选择" : "选择该作品"}
                      >{checked ? "✓" : ""}</button>
                    ) : dragEnabled ? (
                      <span className="sort-handle library-sort-handle" aria-label="拖动排序" {...librarySort.handleProps(index)}>⠿</span>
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
                            else toast("该任务还没有可预览的输出。", "warning");
                          }}
                        >
                          {selectMode ? (checked ? "已选择" : "选择") : active ? "查看进度" : "预览"}
                        </button>
                        {!selectMode && canQuickUpscale(job) && (
                          <button
                            type="button"
                            className="mini-button accent-outline library-upscale-action"
                            disabled={Boolean(upscalingId)}
                            title="快速超分：RelayVSR x2，结果加入队列"
                            onClick={() => quickUpscale(job)}
                          >
                            {upscalingId === job.id ? "提交中…" : "超分"}
                          </button>
                        )}
                      </div>
                      <div className="library-secondary-actions">
                        {comparePairForJob(job) && (
                          <button
                            type="button"
                            className="library-icon-button accent"
                            title="对比源文件与结果"
                            aria-label="对比源文件与结果"
                            onClick={() => setComparePair(comparePairForJob(job))}
                          >◐</button>
                        )}
                        {job.params && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title="查看提示词"
                            aria-label="查看提示词"
                            onClick={() => setPromptId(job.id)}
                          >T</button>
                        )}
                        {job.params && (
                          <button
                            type="button"
                            className="library-icon-button"
                            title="复用参数"
                            aria-label="复用参数"
                            onClick={() => onReuse?.(job)}
                          >⧉</button>
                        )}
                        {!active && job.params && onRetry && (
                          <button
                            type="button"
                            className="library-icon-button accent"
                            title="重试"
                            aria-label="重试"
                            onClick={() => onRetry(job)}
                          >↻</button>
                        )}
                        {job.output_available && (
                          <a
                            className="library-icon-button"
                            href={job.output_url}
                            download
                            title="下载"
                            aria-label="下载"
                          >↓</a>
                        )}
                        {active ? (
                          <button
                            type="button"
                            className="library-icon-button"
                            title="停止"
                            aria-label="停止"
                            onClick={() => onCancel?.(job.id)}
                          >■</button>
                        ) : onDelete && (
                          <button
                            type="button"
                            className="library-icon-button danger"
                            title="删除"
                            aria-label="删除"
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
            <strong>作品库加载失败</strong>
            <span>{loadError}</span>
            <button type="button" className="button model-path-button" onClick={() => setReloadTick((tick) => tick + 1)}>重试</button>
          </div>
        ) : (
          <div className="library-empty">
            <strong>{library.totalAll ? (hasAnyFilter ? "没有符合筛选条件的作品" : "这个分类下还没有作品") : "作品库还是空的"}</strong>
            <span>
              {appliedQuery
                ? `没有找到与「${appliedQuery}」匹配的作品，试试更换关键词或清除筛选。`
                : "回到创作台生成第一个作品，完成后会自动收进作品库。"}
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
              >清除全部条件</button>
            ) : (
              <button type="button" className="button model-path-button" onClick={() => onOpen?.(null)}>去创作</button>
            )}
          </div>
        )}

        <Pagination
          className="library-pager-main"
          page={page}
          pageSize={pageSize}
          total={library.total}
          unit="个作品"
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
            aria-label={`预览 ${previewJob.title || previewJob.id}`}
            tabIndex={-1}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="library-modal-head">
              <div>
                <span className="eyebrow">PREVIEW</span>
                <h2 title={previewJob.title}>{previewJob.title || previewJob.id}</h2>
              </div>
              <button type="button" className="icon-button" onClick={() => setPreviewId(null)} aria-label="关闭预览">✕</button>
            </div>
            <div className="library-modal-media">
              {previewJob.output_available ? (
                isVideo(previewJob)
                  ? <video src={previewJob.output_url} controls autoPlay />
                  : <img src={previewJob.output_url} alt={previewJob.title} />
              ) : (
                <div className="library-placeholder"><span>{STATUS_LABELS[previewJob.status] || previewJob.status}</span></div>
              )}
            </div>
            <div className="library-modal-foot">
              <JobMeta job={previewJob} />
              <div className="library-actions">
                {comparePairForJob(previewJob) && (
                  <button type="button" className="mini-button accent-outline" onClick={() => setComparePair(comparePairForJob(previewJob))}>对比视图</button>
                )}
                {previewJob.params && (
                  <button type="button" className="mini-button" onClick={() => { setPreviewId(null); setPromptId(previewJob.id); }}>查看提示词</button>
                )}
                {previewJob.params && (
                  <button type="button" className="mini-button" onClick={() => { setPreviewId(null); onReuse?.(previewJob); }}>复用参数</button>
                )}
                {previewJob.params && onRetry && (
                  <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onRetry(previewJob); }}>重试</button>
                )}
                {canQuickUpscale(previewJob) && (
                  <button
                    type="button"
                    className="mini-button accent-outline"
                    disabled={Boolean(upscalingId)}
                    title="快速超分：RelayVSR x2，结果加入队列"
                    onClick={() => quickUpscale(previewJob)}
                  >
                    {upscalingId === previewJob.id ? "提交中…" : "快速超分"}
                  </button>
                )}
                {previewJob.output_available && (
                  <a className="mini-button" href={previewJob.output_url} download>下载</a>
                )}
                <button type="button" className="mini-button accent-outline" onClick={() => { setPreviewId(null); onOpen?.(previewJob); }}>
                  打开工作区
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
        title="批量删除作品"
        message={`确定要删除选中的 ${deletableSelected.length} 个作品吗？`}
        detail="对应的输出文件、日志和参数快照也会一并删除，此操作不可恢复。"
        confirmLabel={batchBusy ? "正在删除…" : "确认删除"}
        cancelLabel="取消"
        tone="danger"
        onConfirm={confirmBatchDelete}
        onCancel={() => { if (!batchBusy) setBatchConfirmOpen(false); }}
      />
    </div>
  );
}
