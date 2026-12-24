import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../shared/api.js";
import { useI18n } from "../i18n/i18n.jsx";

const POLL_MS = 5000;
const LIGHT_LABELS = { ok: "绿灯", warn: "黄灯", error: "红灯" };

function gibText(value) {
  const num = Number(value);
  if (!Number.isFinite(num)) return "—";
  if (num <= 0) return "0 GB";
  if (num >= 10) return `${num.toFixed(1)} GB`;
  return `${num.toFixed(2)} GB`;
}

export function PreflightMemory({
  mode = "t2va",
  frames = 0,
  width = 0,
  height = 0,
  preloadCodecs = "",
  qkvChunk = "",
  quant = "",
  onOpenSettings,
  onVerdict,
}) {
  const { t } = useI18n();
  const [memory, setMemory] = useState(null);
  const [error, setError] = useState("");
  const aliveRef = useRef(true);
  const busyRef = useRef(false);

  const query = useMemo(() => {
    const search = new URLSearchParams();
    const payloadMode = String(mode || "").trim();
    if (payloadMode) search.set("mode", payloadMode);
    if (Number(frames) > 0) search.set("frames", String(frames));
    if (Number(width) > 0) search.set("width", String(width));
    if (Number(height) > 0) search.set("height", String(height));
    const preload = String(preloadCodecs || "").trim();
    if (preload) search.set("preload_codecs", preload);
    const chunk = String(qkvChunk || "").trim();
    if (chunk) search.set("qkv_chunk", chunk);
    const quantParts = Array.isArray(quant)
      ? quant
      : String(quant || "").split(/\s+/);
    const cleaned = quantParts.map((part) => String(part || "").trim()).filter(Boolean);
    if (cleaned.length) search.set("quant", cleaned.join(" "));
    return search.toString();
  }, [mode, frames, width, height, preloadCodecs, qkvChunk, quant]);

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
      setError(err?.message || t("读取失败"));
    } finally {
      busyRef.current = false;
    }
  }, [query, t]);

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
  const light = available ? memory?.traffic_light : null;
  const level = light?.level || "";
  const rawLabel = light?.label || LIGHT_LABELS[level] || "";
  const loading = !memory && !error;
  const dataLevel = loading ? "checking" : (level || (error ? "unavailable" : "checking"));

  useEffect(() => {
    onVerdict?.(level);
  }, [level, onVerdict]);

  const metrics = light
    ? [
      [t("提交余量"), `${gibText(light.commit_available_gib)} / ${gibText(light.commit_limit_gib)}`],
      [t("建议提交"), gibText(light.commit_required_gib)],
      [t("解码需求"), gibText(light.need_gib)],
      [t("安全线"), gibText(light.required_gib)],
      [t("当前余量"), gibText(light.headroom_gib)],
    ]
    : [];

  const summary = loading
    ? t("正在读取主机提交内存与本次解码内存需求…")
    : error && !memory
      ? t("读取内存状态失败：{error}", { error })
      : light?.summary
        ? t(light.summary)
        : error ? t("刷新失败：{error}", { error }) : t("暂无提交内存体检结果。");
  const showSettings = Boolean(onOpenSettings) && (level === "error" || level === "warn");

  return (
    <div className="preflight-memory" data-level={dataLevel} role="status" aria-live="polite">
      <span className="memory-light" aria-hidden="true" />
      <div className="memory-main">
        <div className="memory-title">
          <strong>{t("提交内存体检")}</strong>
          <span className="memory-verdict">
            {loading ? t("体检中…") : error && !memory ? t("暂不可用") : (t(rawLabel) || t("体检中…"))}
          </span>
        </div>
        <p className="memory-summary">{summary}</p>
        {metrics.length ? (
          <dl className="memory-metrics">
            {metrics.map(([name, value]) => (
              <div key={name}>
                <dt>{name}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </div>
      <div className="memory-actions">
        <button type="button" className="mini-button" onClick={refresh}>
          {loading ? t("检测中") : t("重新体检")}
        </button>
        {showSettings ? (
          <button type="button" className="mini-button" onClick={onOpenSettings}>
            {t("内存设置")}
          </button>
        ) : null}
      </div>
    </div>
  );
}
