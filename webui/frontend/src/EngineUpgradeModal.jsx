import React from "react";

const STATUS_LABELS = {
  idle: "等待开始",
  queued: "准备中",
  downloading: "下载中",
  verifying: "校验中",
  installing: "安装中",
  done: "升级完成",
  error: "升级失败",
};

function formatSize(bytes) {
  const value = Number(bytes) || 0;
  if (value >= 1024 * 1024 * 1024) return `${(value / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (value >= 1024 * 1024) return `${(value / 1024 / 1024).toFixed(0)} MB`;
  if (value > 0) return `${(value / 1024).toFixed(0)} KB`;
  return "未知大小";
}

export function EngineUpgradeModal({ open, info, onClose, onRefresh, onStart }) {
  if (!open) return null;
  const progress = info?.progress || {};
  const busy = ["queued", "downloading", "verifying", "installing"].includes(progress.status);
  const canUpgrade = Boolean(info?.ok && info?.update_available && !info?.busy && !busy && info?.url && info?.sha256);
  const percent = Math.max(0, Math.min(100, Number(progress.percent) || 0));

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget && !busy) onClose?.(); }}>
      <section className="modal-card engine-upgrade-modal" role="dialog" aria-modal="true" aria-label="引擎升级">
        <header className="modal-header">
          <div>
            <span className="eyebrow">ENGINE</span>
            <h2>升级 Tela 引擎</h2>
          </div>
          <button type="button" className="icon-button" onClick={onClose} disabled={busy} aria-label="关闭">×</button>
        </header>

        <div className="upgrade-versions">
          <div>
            <span>当前版本</span>
            <strong>v{info?.current_version || "--"}</strong>
          </div>
          <div className="upgrade-arrow">→</div>
          <div>
            <span>最新版本</span>
            <strong>{info?.ok ? `v${info.version}` : "--"}</strong>
          </div>
          {info?.update_available && <span className="upgrade-badge">有更新</span>}
        </div>

        {info?.ok && (
          <p className="upgrade-detail">
            官方安装包 {formatSize(info.size)} · 已校验 SHA-256。升级会保留模型目录，并把旧版 tela.exe 备份为 .exe.bak。
          </p>
        )}
        {!info?.ok && <p className="upgrade-detail error-text">{info?.error || "正在检查最新版本…"}</p>}
        {info?.busy && <p className="upgrade-detail warning-text">当前有任务正在生成或排队，请先停止后再升级。</p>}

        {(busy || progress.status === "done" || progress.status === "error") && (
          <div className="upgrade-progress">
            <div className="upgrade-progress-head">
              <span>{STATUS_LABELS[progress.status] || progress.status}</span>
              <strong>{percent}%</strong>
            </div>
            <div className="progress-track"><span style={{ width: `${percent}%` }} /></div>
            <p>{progress.error || progress.message || ""}</p>
          </div>
        )}

        <footer className="modal-actions">
          <button type="button" className="mini-button" onClick={() => onRefresh?.(true)} disabled={busy}>重新检查</button>
          <button type="button" className="mini-button accent-button" onClick={() => onStart?.()} disabled={!canUpgrade}>
            {busy ? "升级中…" : "立即升级"}
          </button>
        </footer>
      </section>
    </div>
  );
}
