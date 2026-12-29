import React, { useEffect, useMemo, useRef, useState } from "react";
import { readStorage, writeStorage } from "../shared/storage.js";
import { Select } from "./Select.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export const PAGE_SIZES = [10, 20, 50, 100];
export const DEFAULT_PAGE_SIZE = 20;
const EMPTY_LIST = [];

export function readPageSize(key, fallback = DEFAULT_PAGE_SIZE) {
  try {
    const value = Number(readStorage(key, "0"));
    return PAGE_SIZES.includes(value) ? value : fallback;
  } catch {
    return fallback;
  }
}

export function pageNumbers(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, index) => index + 1);
  const pages = new Set([1, total, current, current - 1, current + 1]);
  if (current <= 3) [2, 3, 4].forEach((value) => pages.add(value));
  if (current >= total - 2) [total - 1, total - 2, total - 3].forEach((value) => pages.add(value));
  const sorted = [...pages].filter((value) => value >= 1 && value <= total).sort((a, b) => a - b);
  const out = [];
  let previous = 0;
  for (const value of sorted) {
    if (value - previous > 1) out.push(0);
    out.push(value);
    previous = value;
  }
  return out;
}

/**
 * Shared pager bar. Page sizes are always 10 / 20 / 50 / 100 with 20 as default.
 */
export function Pagination({
  page,
  pageSize,
  total,
  unit = "项",
  disabled = false,
  onPageChange,
  onPageSizeChange,
  className = "",
}) {
  const { t } = useI18n();
  const totalPages = Math.max(1, Math.ceil(Number(total || 0) / Math.max(1, pageSize)));
  if (!total) return null;
  return (
    <nav className={`library-pager${className ? ` ${className}` : ""}`} aria-label={t("分页")}>
      <span className="library-pager-summary">
        {t("共 {total} {unit} · 第 {page} / {pages} 页", { total, unit: t(unit), page, pages: totalPages })}
      </span>
      <div className="library-pager-controls">
        {onPageSizeChange ? (
          <label className="library-pager-size">
            <span>{t("每页")}</span>
            <Select
              size="sm"
              value={String(pageSize)}
              disabled={disabled}
              onChange={(event) => onPageSizeChange(Number(event.target.value) || DEFAULT_PAGE_SIZE)}
            >
              {PAGE_SIZES.map((size) => <option key={size} value={size}>{size} {t("个")}</option>)}
            </Select>
          </label>
        ) : null}
        <button
          type="button"
          className="mini-button"
          disabled={disabled || page <= 1}
          onClick={() => onPageChange?.(Math.max(1, page - 1))}
        >{t("上一页")}</button>
        <div className="library-pager-pages">
          {pageNumbers(page, totalPages).map((value, index) => (value === 0 ? (
            <span key={`gap-${index}`} className="library-pager-gap" aria-hidden="true">…</span>
          ) : (
            <button
              key={value}
              type="button"
              className={`library-pager-page${value === page ? " active" : ""}`}
              aria-current={value === page ? "page" : undefined}
              disabled={disabled && value !== page}
              onClick={() => onPageChange?.(value)}
            >{value}</button>
          )))}
        </div>
        <button
          type="button"
          className="mini-button"
          disabled={disabled || page >= totalPages}
          onClick={() => onPageChange?.(Math.min(totalPages, page + 1))}
        >{t("下一页")}</button>
      </div>
    </nav>
  );
}

/**
 * Slice a list into pages and keep the current page valid when the list shrinks.
 * - `resetKey`: change to jump back to page 1 (e.g. project id or filter).
 * - `sizeResetKey`: change to reset page size back to `defaultSize` (e.g. project switch).
 * - `storageKey`: persist the chosen page size across sessions (optional).
 */
export function usePagination(items, {
  storageKey = "",
  resetKey = "",
  sizeResetKey = "",
  defaultSize = DEFAULT_PAGE_SIZE,
} = {}) {
  const list = useMemo(() => (Array.isArray(items) ? items : EMPTY_LIST), [items]);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(() => (
    storageKey ? readPageSize(storageKey, defaultSize) : defaultSize
  ));

  const setPageSize = (value) => {
    const next = PAGE_SIZES.includes(Number(value)) ? Number(value) : defaultSize;
    setPageSizeState(next);
    if (storageKey) {
      try {
        writeStorage(storageKey, String(next));
      } catch {
        // 本地存储不可用时仅保留本次会话的每页数量。
      }
    }
  };

  const total = list.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  useEffect(() => {
    setPage(1);
  }, [resetKey, pageSize]);

  // 切换项目时每页条数回到默认 20（首次挂载不触发，保留 storageKey 的已存值）。
  const sizeResetReadyRef = useRef(false);
  useEffect(() => {
    if (!sizeResetReadyRef.current) {
      sizeResetReadyRef.current = true;
      return;
    }
    setPageSizeState(defaultSize);
    if (storageKey) {
      try {
        writeStorage(storageKey, String(defaultSize));
      } catch {
        // 忽略本地存储不可用。
      }
    }
  }, [sizeResetKey, defaultSize, storageKey]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const start = (page - 1) * pageSize;
  const pageItems = useMemo(
    () => list.slice(start, start + pageSize),
    [list, start, pageSize],
  );
  return { page, setPage, pageSize, setPageSize, total, totalPages, pageItems, start };
}
