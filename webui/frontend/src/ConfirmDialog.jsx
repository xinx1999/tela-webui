import React, { useEffect, useRef, useState } from "react";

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
  const [busy, setBusy] = useState(false);
  const cancelRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    setBusy(false);
    const focusTimer = window.setTimeout(() => cancelRef.current?.focus(), 30);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event) => {
      if (event.key === "Escape" && !busy) onCancel?.();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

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
        className="confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="confirm-dialog-title"
        aria-describedby={message || detail ? "confirm-dialog-desc" : undefined}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={`confirm-badge${tone === "danger" ? " danger" : ""}`} aria-hidden="true">
          {tone === "danger" ? "!" : "?"}
        </div>
        <div className="confirm-content">
          <h3 id="confirm-dialog-title">{title}</h3>
          {(message || detail) && (
            <div id="confirm-dialog-desc" className="confirm-copy">
              {message && <p className="confirm-message">{message}</p>}
              {detail && <p className="confirm-detail">{detail}</p>}
            </div>
          )}
        </div>
        <div className="confirm-actions">
          <button
            ref={cancelRef}
            type="button"
            className="button secondary-button"
            onClick={() => onCancel?.()}
            disabled={busy}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`button ${tone === "danger" ? "confirm-danger-button" : "model-path-button"}`}
            onClick={handleConfirm}
            disabled={busy}
          >
            {busy ? "处理中…" : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
