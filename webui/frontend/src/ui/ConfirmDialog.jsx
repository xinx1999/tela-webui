import React, { useEffect, useState } from "react";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { useI18n } from "../i18n/i18n.jsx";

export function ConfirmDialog({
  open,
  title = "确认操作",
  message = "",
  detail = "",
  confirmLabel = "确认",
  cancelLabel = "取消",
  tone = "danger",
  onConfirm,
  onCancel,
}) {
  const { t } = useI18n();
  const [busy, setBusy] = useState(false);
  const trapRef = useFocusTrap(open, () => {
    if (!busy) onCancel?.();
  });

  useEffect(() => {
    if (open) setBusy(false);
  }, [open]);

  if (!open) return null;

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm?.();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="confirm-backdrop"
      role="presentation"
      onClick={() => { if (!busy) onCancel?.(); }}
    >
      <div
        ref={trapRef}
        className="confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={message || detail ? "confirm-dialog-desc" : undefined}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={`confirm-badge${tone === "danger" ? " danger" : ""}`} aria-hidden="true">
          {tone === "danger" ? "!" : "?"}
        </div>
        <div className="confirm-content">
          <h3 id="confirm-dialog-title">{t(title)}</h3>
          {(message || detail) && (
            <div id="confirm-dialog-desc" className="confirm-copy">
              {message && <p className="confirm-message">{t(message)}</p>}
              {detail && <p className="confirm-detail">{t(detail)}</p>}
            </div>
          )}
        </div>
        <div className="confirm-actions">
          <button
            type="button"
            className="button secondary-button"
            onClick={() => onCancel?.()}
            disabled={busy}
          >
            {t(cancelLabel)}
          </button>
          <button
            type="button"
            className={`button ${tone === "danger" ? "confirm-danger-button" : "model-path-button"}`}
            onClick={handleConfirm}
            disabled={busy}
          >
            {busy ? t("处理中…") : t(confirmLabel)}
          </button>
        </div>
      </div>
    </div>
  );
}
