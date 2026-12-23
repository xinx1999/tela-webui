import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api.js";

const POLL_MS = 5000;

function gibText(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  if (num <= 0) return "0 GB";
  if (num >= 10) return `${num.toFixed(1)} GB`;
  return `${num.toFixed(2)} GB`;
}

function budgetFlagText(value) {
  const raw = String(value ?? "").trim();
  if (!raw || raw.toLowerCase() === "auto") return "自动";
  const gb = raw.match(/^(\d+(?:\.\d+)?)gb$/i);
  if (gb) return `${Number(gb[1])} GB`;
  const mb = raw.match(/^(\d+(?:\.\d+)?)mb$/i);
  if (mb) {
    const n = Number(mb[1]) / 1024;
    return `${n >= 10 ? n.toFixed(1) : n.toFixed(2)} GB`;
  }
  return raw;
}

function ramBudgetLabel(memory) {
  const effective = memory?.effective || {};
  const source = memory?.budget_source || effective.ram_budget_source || "";
  const flag = effective.ram_budget || memory?.budget || "";
  if (source === "explicit") return `手动 ${budgetFlagText(flag)}`;
  if (source === "auto_tight") return `自动护航 ${budgetFlagText(flag)}`;
  return "自动（余量充足时不设上限）";
}

function vramBudgetLabel(memory) {
  const value = String(memory?.effective?.vram_budget || "auto");
  const source = String(memory?.effective?.vram_budget_source || memory?.vram?.source || "auto");
  if (value.toLowerCase() === "auto") return "自动（引擎决定）";
  if (source === "auto_safe") return `自动护航 ${budgetFlagText(value)}（安全线）`;
  if (source === "explicit") return `手动 ${budgetFlagText(value)}`;
  return budgetFlagText(value);
}

function preloadLabel(memory) {
  const value = String(memory?.effective?.preload_codecs || "auto").toLowerCase();
  if (value === "auto" || !value) return "默认（引擎决定）";
  return value;
}

function vaeDecodeLabel(memory) {
  const parts = Array.isArray(memory?.effective?.quant) ? memory.effective.quant : [];
  const vae = parts.find((part) => String(part).startsWith("vae-video-dec="));
  return vae ? String(vae) : "默认";
}

function pagefileLabel(pagefiles) {
  if (!Array.isArray(pagefiles) || !pagefiles.length) return "";
  return pagefiles
    .map((item) => {
      const path = String(item.path || "").split(/[\\/]/).filter(Boolean).pop() || String(item.path || "");
      const maxMb = Number(item.max_mb) || 0;
      return `${path} ${maxMb > 0 ? `上限 ${(maxMb / 1024).toFixed(0)} GB` : "系统管理"}`;
    })
    .join("；");
}

export function HardwareDock({ payload, open = false, onToggle, onOpenSettings }) {
  const [memory, setMemory] = useState(null);
  const [error, setError] = useState("");
  const busyRef = useRef(false);
  const aliveRef = useRef(true);

  const query = useMemo(() => {
    const search = new URLSearchParams();
    const mode = String(payload?.mode || "").trim();
    if (mode) search.set("mode", mode);
    if (payload?.frames) search.set("frames", String(payload.frames));
    if (payload?.width) search.set("width", String(payload.width));
    if (payload?.height) search.set("height", String(payload.height));
    if (payload?.preload_codecs) search.set("preload_codecs", String(payload.preload_codecs));
    if (payload?.qkv_chunk) search.set("qkv_chunk", String(payload.qkv_chunk));
    if (Array.isArray(payload?.quant) && payload.quant.length) {
      search.set("quant", payload.quant.join(" "));
    }
    return search.toString();
  }, [
    payload?.mode,
    payload?.frames,
    payload?.width,
    payload?.height,
    payload?.preload_codecs,
    payload?.qkv_chunk,
    payload?.quant,
  ]);

  const refresh = useCallback(async () => {
    if (busyRef.current) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
    busyRef.current = true;
    try {
      const data = await api(`/api/system/memory${query ? `?${query}` : ""}`);
      if (!aliveRef.current) return;
      setMemory(data);
      setError("");
    } catch (err) {
      if (!aliveRef.current) return;
      setError(err?.message || "读取失败");
    } finally {
      busyRef.current = false;
    }
  }, [query]);

  useEffect(() => {
    aliveRef.current = true;
    refresh();
    const timer = window.setInterval(refresh, POLL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") refresh();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      aliveRef.current = false;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [refresh]);

  const available = Boolean(memory?.available);
  const safe = memory?.safe;
  const light = available ? memory?.traffic_light : null;
  const lightLevel = light?.applicable ? light.level : "";
  const loading = memory === null && !error;
  const state = loading || !available
    ? "checking"
    : lightLevel === "error" || safe === false
      ? "error"
      : lightLevel === "warn" || memory?.warning
        ? "warning"
        : "ok";

  const headroom = Number(memory?.headroom_gib);
  const need = Number(memory?.decode_need_gib);
  const required = Number(memory?.required_headroom_gib);
  const needActive = Boolean(payload) && Number(payload?.frames) > 0
    && String(payload?.mode || "") !== "image";
  const chipText = !available
    ? (error ? "内存状态不可用" : "内存检测中…")
    : lightLevel === "error" || safe === false
      ? `内存偏紧 · 余 ${gibText(headroom)}`
      : lightLevel === "warn"
        ? `内存余量 ${gibText(headroom)} · 偏紧`
        : `内存余量 ${gibText(headroom)}`;

  const frames = Number(payload?.frames) || 0;
  const width = Number(payload?.width) || 0;
  const height = Number(payload?.height) || 0;
  const pagefileText = pagefileLabel(memory?.pagefiles);

  const handleToggle = () => {
    if (!open) refresh();
    onToggle?.();
  };

  return (
    <div className="topbar-hw-wrap">
      <button
        type="button"
        className={`status-pill hw-chip${open ? " open" : ""}`}
        data-state={state}
        aria-expanded={open}
        aria-haspopup="true"
        title={memory?.warning || "主机内存与生效预算；渲染前余量不足时会等待并可按设置自动清理"}
        onClick={handleToggle}
      >
        <span className="chip-dot" />
        <span>{chipText}</span>
        {available && needActive && need > 0 ? <em>需 {gibText(need)}</em> : null}
        <span className="caret" aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div className="topbar-popover status-popover hw-popover" role="dialog" aria-label="硬件与预算监控">
          <div className="popover-title">硬件与预算</div>
          {error ? <p className="hw-error">读取内存状态失败：{error}</p> : null}
          <dl className="status-list">
            <div>
              <dt>物理内存</dt>
              <dd>
                {available
                  ? `${gibText(memory.physical_available_gib)} 可用 / ${gibText(memory.physical_total_gib)}`
                  : "读取中…"}
              </dd>
            </div>
            <div>
              <dt>提交内存</dt>
              <dd data-state={available && Number(memory.commit_available_gib) < 2 ? "warning" : undefined}>
                {available
                  ? `${gibText(memory.commit_available_gib)} 余量 / 上限 ${gibText(memory.commit_limit_gib)}`
                  : "读取中…"}
              </dd>
            </div>
            <div>
              <dt>本次解码</dt>
              <dd data-state={safe === false ? "error" : undefined}>
                {available && needActive
                  ? `${gibText(need)}（${frames} 帧 · ${width}×${height}）`
                  : "当前参数无需解码检查"}
              </dd>
            </div>
            <div>
              <dt>安全线</dt>
              <dd data-state={!available || !needActive ? undefined : safe ? "ok" : "error"}>
                {available && needActive
                  ? `${gibText(required)} · ${safe ? "余量充足" : "余量不足，启动前会等待释放"}`
                  : "—"}
              </dd>
            </div>
            <div>
              <dt>内存预算</dt>
              <dd>{available ? ramBudgetLabel(memory) : "—"}</dd>
            </div>
            <div>
              <dt>显存预算</dt>
              <dd>{available ? vramBudgetLabel(memory) : "—"}</dd>
            </div>
            {available && Number(memory?.vram?.total_gb) > 0 ? (
              <div>
                <dt>显存 / 安全线</dt>
                <dd>{`${gibText(memory.vram.total_gb)} 总 · ${gibText(memory.vram.free_gb)} 空闲 · 安全线 ${gibText(memory.vram.safe_gb)}`}</dd>
              </div>
            ) : null}
            <div>
              <dt>预加载编解码</dt>
              <dd>{available ? preloadLabel(memory) : "—"}</dd>
            </div>
            <div>
              <dt>VAE 解码</dt>
              <dd>{available ? vaeDecodeLabel(memory) : "—"}</dd>
            </div>
            {pagefileText ? (
              <div>
                <dt>页面文件</dt>
                <dd>{pagefileText}</dd>
              </div>
            ) : null}
          </dl>
          {available && memory.warning ? <p className="hw-warning">{memory.warning}</p> : null}
          {onOpenSettings ? (
            <button type="button" className="popover-action" onClick={onOpenSettings}>
              打开内存与预算设置
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
