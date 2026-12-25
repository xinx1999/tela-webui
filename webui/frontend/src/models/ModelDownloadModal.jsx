import React, { useEffect, useMemo, useRef, useState } from "react";
import { api, formatBytes, postJson, toast } from "../shared/api.js";
import { Select } from "../ui/Select.jsx";
import { ConfirmDialog } from "../ui/ConfirmDialog.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { useI18n } from "../i18n/i18n.jsx";

const GROUP_ORDER = ["主模型", "文本编码器", "VAE", "LoRA", "超分"];
const ACTIVE_STATES = new Set(["queued", "downloading", "verifying"]);
const MIRROR_OPTIONS = [
  { value: "", label: "官方源（huggingface.co）" },
  { value: "https://hf-mirror.com", label: "HF 镜像（hf-mirror.com）" },
];

function formatSpeed(bytesPerSec) {
  return bytesPerSec > 0 ? `${formatBytes(bytesPerSec)}/s` : "";
}

async function copyText(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 非安全上下文时退回隐藏 textarea 复制。
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(area);
    return ok;
  } catch {
    return false;
  }
}

/**
 * 单页「模型下载与管理」：只列项目实际用到的模型文件。
 * 已安装显示状态，未安装给「下载」按钮，也可一键下载全部缺失。
 */
export function ModelDownloadModal({ open, onClose, onRefresh, modelsDir = "", settings = null }) {
  const { t } = useI18n();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [onlyMissing, setOnlyMissing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [mirrorSaving, setMirrorSaving] = useState(false);
  const [pendingDelete, setPendingDelete] = useState(null);
  const hadActiveRef = useRef(false);
  const trapRef = useFocusTrap(open, onClose);

  const load = async () => {
    try {
      const res = await api("/api/model-requirements");
      setData(res);
      setError("");
      return res;
    } catch (err) {
      setError(err.message || String(err));
      return null;
    }
  };

  useEffect(() => {
    if (!open) return undefined;
    load();
    return undefined;
  }, [open]);

  const activeCount = (data?.items || []).filter((item) => ACTIVE_STATES.has(item.state)).length;
  useEffect(() => {
    if (!open || activeCount === 0) return undefined;
    const timer = setInterval(load, 1000);
    return () => clearInterval(timer);
  }, [open, activeCount]);

  // 下载全部结束后通知外层刷新模型扫描。
  useEffect(() => {
    if (activeCount > 0) {
      hadActiveRef.current = true;
    } else if (hadActiveRef.current) {
      hadActiveRef.current = false;
      onRefresh?.();
    }
  }, [activeCount, onRefresh]);

  const startOne = async (key) => {
    setBusy(true);
    try {
      await postJson("/api/model-requirements/start", { key });
      await load();
    } catch (err) {
      toast(err.message, "error", 5000);
    } finally {
      setBusy(false);
    }
  };

  const startAll = async () => {
    setBusy(true);
    try {
      const res = await postJson("/api/model-requirements/start-all", {});
      await load();
      toast(
        res.count > 0 ? t("已加入 {n} 个下载任务", { n: res.count }) : (res.errors?.[0] || t("没有需要下载的模型")),
        res.count > 0 ? "success" : "info",
        3500
      );
    } catch (err) {
      toast(err.message, "error", 5000);
    } finally {
      setBusy(false);
    }
  };

  const cancelJob = async (jobId) => {
    try {
      await postJson(`/api/model-downloads/${encodeURIComponent(jobId)}/cancel`, {});
      await load();
    } catch (err) {
      toast(err.message, "error", 4000);
    }
  };

  const changeMirror = async (value) => {
    setMirrorSaving(true);
    try {
      await postJson("/api/settings", { hf_endpoint: value });
      await load();
      onRefresh?.();
    } catch (err) {
      toast(err.message, "error", 4000);
    } finally {
      setMirrorSaving(false);
    }
  };

  const confirmDeleteExtra = async () => {
    if (!pendingDelete) return;
    try {
      await postJson("/api/model-requirements/delete", { relative: pendingDelete.relative });
      toast(t("已移入回收站：{name}", { name: pendingDelete.name }), "success", 3500);
      setPendingDelete(null);
      await load();
      onRefresh?.();
    } catch (err) {
      toast(err.message, "error", 5000);
      setPendingDelete(null);
    }
  };

  const items = data?.items || [];
  const optional = data?.optional || [];
  const optionalVisible = onlyMissing ? optional.filter((item) => !item.installed) : optional;
  const extra = onlyMissing ? [] : (data?.extra || []);
  const extraBytes = data?.extra_bytes || 0;
  const groups = useMemo(() => {
    const visible = onlyMissing ? items.filter((item) => !item.installed) : items;
    return GROUP_ORDER.map((label) => {
      const groupItems = visible.filter((item) => item.group === label);
      const total = items.filter((item) => item.group === label).length;
      const done = items.filter((item) => item.group === label && item.installed).length;
      return { label, items: groupItems, total, done };
    }).filter((group) => group.items.length > 0);
  }, [items, onlyMissing]);

  const doCopy = async (text, label) => {
    const ok = await copyText(text);
    toast(ok ? t("{label}已复制到剪贴板", { label }) : t("复制失败，请手动选中复制"), ok ? "success" : "warning", 2000);
  };

  const renderCatalogRow = (item) => (
    <div className="model-req-row" key={item.key} data-state={item.state}>
      <div className="model-req-info">
        <div className="model-req-title">
          <strong>{item.name}</strong>
        </div>
        <small className="model-req-file" title={item.relative}>{item.filename} · {formatBytes(item.size)}</small>
        <p>{item.purpose}</p>
        <div className="model-link-box">
          <div className="model-link-line">
            <span className="model-link-tag">{t("目录")}</span>
            <code title={item.target_dir}>{item.target_dir}</code>
            <button type="button" className="mini-button tiny-button" onClick={() => doCopy(item.target_dir, t("目标目录"))}>{t("复制")}</button>
          </div>
          <div className="model-link-line">
            <span className="model-link-tag">{t("链接")}</span>
            <code title={item.url}>{item.url}</code>
            <button type="button" className="mini-button tiny-button" onClick={() => doCopy(item.url, t("下载链接"))}>{t("复制")}</button>
            <a className="mini-button tiny-button link-open" href={item.page_url} target="_blank" rel="noreferrer" title={t("在浏览器打开模型页面，可手动下载后放入左侧目录")}>{t("打开网页")}</a>
          </div>
        </div>
        {ACTIVE_STATES.has(item.state) && item.job ? (
          <div className="model-req-progress">
            <div className="download-progress"><span style={{ width: `${Math.min(100, Number(item.job.progress) || 0)}%` }} /></div>
            <small>
              {item.state === "queued" ? t("排队中…") : `${Number(item.job.progress || 0).toFixed(1)}%`}
              {formatSpeed(Number(item.job.speed_bps)) ? ` · ${formatSpeed(Number(item.job.speed_bps))}` : ""}
              {` · ${formatBytes(Number(item.job.bytes_received) || 0)} / ${formatBytes(Number(item.job.total_bytes) || item.size)}`}
            </small>
          </div>
        ) : null}
        {item.state === "failed" && item.job?.error ? (
          <p className="model-req-error" title={item.job.error}>{item.job.error}</p>
        ) : null}
      </div>
      <div className="model-req-action">
        {item.installed ? (
          <span className="model-req-done-check">✓ {t("已安装")}</span>
        ) : ACTIVE_STATES.has(item.state) ? (
          <button type="button" className="mini-button" onClick={() => cancelJob(item.job.id)}>{t("取消")}</button>
        ) : (
          <button type="button" className="mini-button accent-button" disabled={busy} onClick={() => startOne(item.key)}>
            {item.state === "failed" ? t("重试") : t("下载")}
          </button>
        )}
      </div>
    </div>
  );

  if (!open) return null;

  const installedCount = data?.installed || 0;
  const totalCount = data?.total || items.length || 0;
  const remainingBytes = data?.remaining_bytes || 0;
  const missingCount = totalCount - installedCount;
  const endpoint = data?.hf_endpoint ?? settings?.hf_endpoint ?? "";
  const mirrorOptionsKnown = MIRROR_OPTIONS.some((item) => item.value === endpoint);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose?.(); }}>
      <section
        ref={trapRef}
        className="modal-card model-download-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("模型下载与管理")}
        tabIndex={-1}
      >
        <header className="modal-header">
          <div>
            <span className="eyebrow">MODELS</span>
            <h2>{t("模型下载与管理")}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} aria-label={t("关闭")}>×</button>
        </header>

        <div className="model-download-toolbar">
          <div className="model-download-path-line" title={modelsDir || data?.models_dir || ""}>
            <span>{t("模型目录")}</span>
            <code>{modelsDir || data?.models_dir || t("未配置")}</code>
          </div>
          <div className="model-download-toolbar-actions">
            <label className="model-only-missing">
              <input type="checkbox" checked={onlyMissing} onChange={(event) => setOnlyMissing(event.target.checked)} />
              {t("只看未安装")}
            </label>
            <button type="button" className="mini-button" onClick={async () => { await load(); onRefresh?.(); toast(t("已重新扫描本地模型"), "success", 1800); }}>{t("刷新")}</button>
            <Select
              className="model-mirror-select"
              value={mirrorOptionsKnown ? endpoint : "__custom__"}
              onChange={(event) => { if (event.target.value !== "__custom__") changeMirror(event.target.value); }}
              disabled={mirrorSaving}
            >
              {MIRROR_OPTIONS.map((item) => (
                <option key={item.value || "official"} value={item.value}>{item.label}</option>
              ))}
              {!mirrorOptionsKnown ? <option value="__custom__">{endpoint}</option> : null}
            </Select>
          </div>
        </div>

        <div className="model-download-body">
          {!data && !error ? (
            <div className="model-download-empty">{t("正在读取模型信息…")}</div>
          ) : error && !data ? (
            <div className="model-download-empty error-text">{error}</div>
          ) : groups.length === 0 && optionalVisible.length === 0 ? (
            <div className="model-download-empty">{onlyMissing ? t("当前没有缺失的模型，全部已安装。") : t("未找到模型。")}</div>
          ) : (
            groups.map((group) => (
              <section className="model-req-group" key={group.label}>
                <h3>
                  <span>{t(group.label)}</span>
                  <small>{t("已安装 {a} / {b}", { a: group.done, b: group.total })}</small>
                </h3>
                <div className="model-req-list">{group.items.map(renderCatalogRow)}</div>
              </section>
            ))
          )}

          {optionalVisible.length > 0 ? (
            <section className="model-req-group model-extra-group">
              <h3>
                <span>{t("其他模型（可选功能与扩展）")}</span>
                <small>{t("已安装 {a} / {b}", { a: data.optional_installed || 0, b: data.optional_total || optional.length })}</small>
              </h3>
              <p className="model-extra-hint">
                {t("不在上方必需清单：官方回退主模型、备选加速 LoRA 与超分扩展。已装的标「已安装」，未装的可单独下载（不占用底部一键下载）。")}
              </p>
              <div className="model-req-list">{optionalVisible.map(renderCatalogRow)}</div>
            </section>
          ) : null}

          {extra.length > 0 ? (
            <section className="model-req-group model-extra-group">
              <h3>
                <span>{t("本地其他文件（清单未收录）")}</span>
                <small>
                  {t("{n} 个 · 共 {size}", { n: extra.length, size: formatBytes(extraBytes) })}
                  {data.extra_deletable_count > 0 ? ` · ${t("可删除 {n} 个", { n: data.extra_deletable_count })}` : ""}
                </small>
              </h3>
              <p className="model-extra-hint">
                {t("模型目录中存在但未收录进清单的本地文件：只要项目或引擎可能用到就标「已安装」并禁止删除；只有完全不落在引擎与界面检索目录内的孤立文件才提供删除（移入回收站）。")}
              </p>
              <div className="model-req-list">
                {extra.map((item) => (
                  <div className="model-req-row" key={item.relative} data-state="extra">
                    <div className="model-req-info">
                      <div className="model-req-title">
                        <strong>{item.name}</strong>
                        {item.valid === false ? <span className="model-failed-badge">{t("不完整")}</span> : null}
                      </div>
                      <small className="model-req-file" title={item.relative}>{item.relative} · {formatBytes(item.size)}</small>
                      {item.usage ? <p>{item.usage}</p> : null}
                      <small className="model-extra-note">{item.note}</small>
                    </div>
                    <div className="model-req-action">
                      {item.deletable ? (
                        <button type="button" className="mini-button danger-mini" onClick={() => setPendingDelete(item)}>{t("删除")}</button>
                      ) : (
                        <span className="model-req-done-check">✓ {t("已安装")}</span>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </section>
          ) : null}
        </div>

        <footer className="model-download-footer">
          <div className="model-download-summary">
            <span>
              {t("必需模型：已安装 {a} / {b}", { a: installedCount, b: totalCount })}
              {missingCount > 0 ? ` · ${t("缺失 {n} 个（{size}）", { n: missingCount, size: formatBytes(remainingBytes) })}` : ` · ${t("必需模型已全部安装")}`}
            </span>
            {missingCount > 0 ? (
              <button type="button" className="mini-button accent-button" disabled={busy} onClick={startAll}>
                {t("下载全部缺失（{n}）", { n: missingCount })}
              </button>
            ) : null}
            <button type="button" className="button secondary-button" onClick={onClose}>{t("关闭")}</button>
          </div>
        </footer>
      </section>
      <ConfirmDialog
        open={Boolean(pendingDelete)}
        title="删除未被项目引用的文件"
        message={pendingDelete ? t("确定把「{name}」（{size}）移入回收站吗？", { name: pendingDelete.name, size: formatBytes(pendingDelete.size) }) : ""}
        detail={pendingDelete ? t("{note} 可从系统回收站恢复。", { note: pendingDelete.note || "" }) : ""}
        confirmLabel="确认删除"
        cancelLabel="取消"
        tone="danger"
        onConfirm={confirmDeleteExtra}
        onCancel={() => setPendingDelete(null)}
      />
    </div>
  );
}
