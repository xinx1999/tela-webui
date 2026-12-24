import React from "react";
import { useI18n } from "../i18n/i18n.jsx";

const STATUS_KEYS = {
  idle: "等待开始",
  queued: "准备中",
  downloading: "下载中",
  verifying: "校验中",
  installing: "安装中",
  done: "升级完成",
  error: "升级失败",
};

function formatSize(bytes, t) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(0)} MB`;
  if (value > 0) return `${(value / 1024).toFixed(0)} KB`;
  return t("未知大小");
}

export function EngineUpgradeModal({ open, info, onClose, onRefresh, onStart }) {
  const { t } = useI18n();
  if (!open) return null;
  const progress = info?.progress || {};
  const busy = ["queued", "downloading", "verifying", "installing"].includes(progress.status);
  const canUpgrade = Boolean(info?.ok && info?.update_available && !info?.busy && !busy && info?.url && info?.sha256);
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.(); }}>
      <section className="modal-card engine-upgrade-modal" role="dialog" aria-modal="true" aria-label={t("引擎升级")}>
        <header className="modal-header">
          <div>
            <span className="eyebrow">ENGINE</span>
            <h2>{t("升级 Tela 引擎")}</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label={t("关闭")}>×</button>
        </header>

        <div className="upgrade-versions">
          <div>
            <span>{t("当前版本")}</span>
            <strong>v{info?.current_version || "--"}</strong>
          </div>
          <div className="upgrade-arrow">→</div>
          <div>
            <span>{t("最新版本")}</span>
            <strong>{info?.ok ? `v${info.version}` : "--"}</strong>
          </div>
          {info?.update_available && <span className="upgrade-badge">{t("有更新")}</span>}
        </div>

        {info?.ok && (
          <p className="upgrade-detail">
            {t("官方安装包 {size} · 已校验 SHA-256。升级会保留模型目录，升级成功后自动删除旧版 tela.exe。", { size: formatSize(info.size, t) })}
          </p>
        )}
        {!info?.ok && <p className="upgrade-detail error-text">{info?.error || t("正在检查最新版本…")}</p>}
        {info?.busy && <p className="upgrade-detail warning-text">{t("当前有任务正在生成或排队，请先停止后再升级。")}</p>}

        {(busy || progress.status === "done" || progress.status === "error") && (
          <div className="upgrade-progress">
            <div className="upgrade-progress-head">
              <span>{STATUS_KEYS[progress.status] ? t(STATUS_KEYS[progress.status]) : progress.status}</span>
              <strong>{percent}%</strong>
            </div>
            <div className="progress-track"><span style={{ width: `${percent}%` }} /></div>
            <p>{progress.error || progress.message || ""}</p>
          </div>
        )}

        <footer className="modal-actions">
          <button type="button" className="mini-button" onClick={() => onRefresh?.(true)} disabled={busy}>{t("重新检查")}</button>
          <button type="button" className="mini-button accent-button" onClick={() => onStart?.()} disabled={!canUpgrade}>
            {busy ? t("升级中…") : t("立即升级")}
          </button>
        </footer>
      </section>
    </div>
  );
}
