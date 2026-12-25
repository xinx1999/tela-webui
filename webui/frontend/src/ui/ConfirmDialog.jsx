import React, { useEffect, useState } from "react";
import Modal from "./Modal.jsx";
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

  useEffect(() => {
    if (open) setBusy(false);
  }, [open]);

  const handleConfirm = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onConfirm?.();
    } finally {
      setBusy(false);
    }
  };

  const descId = message || detail ? "confirm-dialog-desc" : undefined;

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onCancel?.(); }}
      closeDisabled={busy}
      title={t(title)}
      role="alertdialog"
      describedBy={descId}
      width="sm"
      className="confirm-dialog-shell"
      portal={false}
    >
      <div className="confirm-card">
        <div className={`confirm-badge${tone === "danger" ? " danger" : ""}`} aria-hidden="true">
          {tone === "danger" ? "!" : "?"}
        </div>
        <div className="confirm-content">
          {(message || detail) && (
            <div id={descId} className="confirm-copy">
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
    </Modal>
  );
}
