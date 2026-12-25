import React, { useEffect, useId, useRef, useState } from "react";
import Modal from "./Modal.jsx";
import { useI18n } from "../i18n/i18n.jsx";

export function PromptViewer({
  label = "提示词",
  value = "",
  onChange,
  placeholder = "",
  readOnly = false,
  open: controlledOpen,
  onClose,
}) {
  const { t } = useI18n();
  const textareaId = useId();
  const [internalOpen, setInternalOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef(null);
  const open = controlledOpen === undefined ? internalOpen : Boolean(controlledOpen);
  const labelText = t(label);

  const openViewer = () => {
    setDraft(value || "");
    setCopied(false);
    setInternalOpen(true);
  };

  const closeViewer = () => {
    setInternalOpen(false);
    onClose?.();
  };

  useEffect(() => {
    if (!open) return undefined;
    setDraft(value || "");
    setCopied(false);
    const focusTimer = window.setTimeout(() => textareaRef.current?.focus(), 30);
    return () => window.clearTimeout(focusTimer);
  }, [open, value]);

  const save = () => {
    onChange?.(draft);
    closeViewer();
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(draft);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      textareaRef.current?.select();
    }
  };

  const lineCount = draft ? draft.split("\n").length : 0;

  return (
    <>
      {controlledOpen === undefined ? (
        <button
          type="button"
          className="prompt-expand-button"
          onClick={openViewer}
          title={t("查看并编辑完整{label}（当前 {n} 字符）", { label: labelText, n: (value || "").length })}
        >
          {t("查看全部")}
        </button>
      ) : null}
      <Modal
        open={open}
        onClose={closeViewer}
        title={labelText}
        width="md"
        className="prompt-viewer-card"
        backdropClassName="prompt-viewer-backdrop"
        headerClassName="prompt-viewer-head"
        closeClassName="mini-button"
        closeLabel={t("关闭")}
        headerActions={(
          <span className="prompt-viewer-meta">
            {t("{n} 字符 · {lines} 行", { n: draft.length, lines: lineCount })}
          </span>
        )}
      >
        <div className="prompt-viewer-body">
          <label htmlFor={textareaId} className="sr-only">{labelText}</label>
          <textarea
            id={textareaId}
            ref={textareaRef}
            className="prompt-viewer-textarea"
            value={draft}
            onChange={readOnly ? undefined : (event) => setDraft(event.target.value)}
            readOnly={readOnly}
            placeholder={t(placeholder)}
            spellCheck={false}
          />
        </div>
        <div className="prompt-viewer-actions">
          <button type="button" className="mini-button" onClick={copy}>{copied ? t("已复制") : t("复制")}</button>
          {!readOnly ? (
            <button type="button" className="mini-button accent-outline" onClick={save}>{t("保存到提示词")}</button>
          ) : null}
        </div>
      </Modal>
    </>
  );
}
