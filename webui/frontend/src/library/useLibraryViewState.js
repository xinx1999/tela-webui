import { useEffect, useMemo, useRef, useState } from "react";
import { readJsonStorage, readSessionJson, writeJsonStorage, writeSessionJson } from "../shared/storage.js";
import { DEFAULT_PAGE_SIZE, PAGE_SIZES } from "../ui/Pagination.jsx";

const LIBRARY_ORDER_KEY = "tela.library.order";
const LIBRARY_VIEW_STATE_KEY = "tela.library.view-state";
const SORT_OPTIONS = [
  ["newest", "最新优先"],
  ["oldest", "最早优先"],
  ["elapsed", "耗时最长"],
  ["manual", "手动排序"],
];
const ORIGIN_FILTERS = ["all", "studio", "canvas", "drama"];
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

/**
 * 作品库的筛选 / 搜索 / 排序 / 分页 / 手动顺序状态：
 * 会话内持久化、查询防抖、换筛选项回第一页，并产出请求用的 queryString。
 */
export function useLibraryViewState() {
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
  const [manualOrder, setManualOrder] = useState(readSavedOrder);
  const [page, setPage] = useState(initialState.page);
  const [pageSize, setPageSize] = useState(initialState.pageSize);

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
  }, [filter, originFilter, workflowFilter, checkpointFilter, loraFilter, statusFilter, appliedQuery, pageSize, setPage]);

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

  return {
    filter, setFilter,
    originFilter, setOriginFilter,
    workflowFilter, setWorkflowFilter,
    checkpointFilter, setCheckpointFilter,
    loraFilter, setLoraFilter,
    statusFilter, setStatusFilter,
    queryInput, setQueryInput,
    appliedQuery, setAppliedQuery,
    sort, setSort,
    filtersOpen, setFiltersOpen,
    manualOrder, setManualOrder,
    page, setPage,
    pageSize, setPageSize,
    queryString,
  };
}

export { SORT_OPTIONS, ORIGIN_FILTERS, MEDIA_FILTERS };
