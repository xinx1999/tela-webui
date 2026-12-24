import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

export function PromptViewer({
  label = "提示词",
  value = "",
  onChange,
  placeholder = "",
  readOnly = false,
  open: controlledOpen,
  onClose,
}) {
  const [internalOpen, setInternalOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [copied, setCopied] = useState(false);
  const textareaRef = useRef(null);
  const open = controlledOpen === undefined ? internalOpen : Boolean(controlledOpen);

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
    const onKeyDown = (event) => {
      if (event.key === "Escape") closeViewer();
    };
    window.addEventListener("keydown", onKeyDown);
    const focusTimer = window.setTimeout(() => textareaRef.current?.focus(), 30);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.clearTimeout(focusTimer);
    };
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

  const modal = open ? createPortal(
    <div className="prompt-viewer-backdrop" role="presentation" onClick={closeViewer}>
      <div
        className="prompt-viewer-card"
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="prompt-viewer-head">
          <div>
            <h3>{label}</h3>
            <span className="prompt-viewer-meta">{draft.length} 字符 · {lineCount} 行</span>
          </div>
          <button type="button" className="mini-button" onClick={closeViewer}>关闭</button>
        </div>
        <div className="prompt-viewer-body">
          <textarea
            ref={textareaRef}
            className="prompt-viewer-textarea"
            value={draft}
            onChange={readOnly ? undefined : (event) => setDraft(event.target.value)}
            readOnly={readOnly}
            placeholder={placeholder}
            spellCheck={false}
          />
        </div>
        <div className="prompt-viewer-actions">
          <button type="button" className="mini-button" onClick={copy}>{copied ? "已复制" : "复制"}</button>
          {!readOnly ? (
            <button type="button" className="mini-button accent-outline" onClick={save}>保存到提示词</button>
          ) : null}
        </div>
      </div>
    </div>,
    document.body
  ) : null;

  return (
    <>
      {controlledOpen === undefined ? (
        <button
          type="button"
          className="prompt-expand-button"
          onClick={openViewer}
          title={`查看并编辑完整${label}（当前 ${(value || "").length} 字符）`}
        >
          查看全部
        </button>
      ) : null}
      {modal}
    </>
  );
}
