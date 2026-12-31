import React, { useEffect, useId, useRef, useState } from "react";
import { useI18n } from "../i18n/i18n.jsx";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { assetName } from "./dramaUtils.js";

export function DeleteIcon() {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path
        d="M3.5 4.5h9M6.2 4.5V3.3c0-.4.3-.7.7-.7h2.2c.4 0 .7.3.7.7v1.2M4.8 4.5l.5 8.1c0 .4.4.7.8.7h4c.4 0 .7-.3.8-.7l.5-8.1M6.7 7v4.1M9.3 7v4.1"
        fill="none" stroke="currentColor" strokeWidth="1.25"
        strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
  );
}

export function IssueList({ title, items, tone, emptyText }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (!items || !items.length) return null;
  const limit = 6;
  const shown = expanded ? items : items.slice(0, limit);
  const hidden = items.length - shown.length;
  return (
    <div className={`drama-issue-panel ${tone}`}>
      <strong>{title}</strong>
      <ul>
        {shown.map((item, index) => <li key={`${title}-${index}`}>{item}</li>)}
      </ul>
      {items.length > limit ? (
        <button
          type="button"
          className="drama-issue-more"
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? t("收起") : t("还有 {n} 条，展开全部", { n: hidden })}
        </button>
      ) : null}
    </div>
  );
}

export function FilterChips({ options, value, onChange, ariaLabel = "状态筛选" }) {
  const { t } = useI18n();
  return (
    <div className="drama-filter-chips" role="tablist" aria-label={t(ariaLabel)}>
      {options.map(([id, label, count]) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={value === id}
          className={`drama-filter-chip${value === id ? " active" : ""}`}
          onClick={() => onChange(id)}
        >
          {t(label)}<span>{count}</span>
        </button>
      ))}
    </div>
  );
}

export function NamePromptDialog({
  open, title, eyebrow, label, placeholder, value, onChange, onConfirm, onCancel, confirmLabel, busy,
  lead = "新建后会进入创作详情，可继续添加角色、场景与分镜。",
  validate,
  inherit = false, onInheritChange, inheritLabel = "",
}) {
  const { t } = useI18n();
  const inputRef = useRef(null);
  const inheritId = useId();
  const trapRef = useFocusTrap(open, () => {
    if (!busy) onCancel?.();
  });
  const trimmed = String(value || "").trim();
  const customError = typeof validate === "function" ? String(validate(trimmed) || "") : "";
  const titleText = t(title || "");
  const leadText = t(lead);
  const labelText = t(label || "");
  const placeholderText = t(placeholder || "");
  const confirmText = t(confirmLabel || "");
  const inheritText = inheritLabel ? t(inheritLabel) : "";
  const error = !trimmed
    ? t("请输入名称。")
    : (trimmed.length > 60 ? t("名称请控制在 60 字以内。") : (customError ? t(customError) : ""));

  useEffect(() => {
    if (!open) return undefined;
    const focusTimer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(focusTimer);
  }, [open]);

  if (!open) return null;

  const handleSubmit = (event) => {
    event.preventDefault();
    if (busy || error) return;
    onConfirm?.();
  };

  return (
    <div
      className="modal-backdrop drama-prompt-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel?.();
      }}
    >
      <section
        ref={trapRef}
        className="modal-card drama-prompt-card"
        role="dialog"
        aria-modal="true"
        aria-label={titleText}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-header">
          <div>
            {eyebrow ? <span className="eyebrow">{eyebrow}</span> : null}
            <h2>{titleText}</h2>
            <p>{t("给这部短剧起一个名字，方便在项目列表里识别与切换。")}</p>
          </div>
          <button type="button" className="icon-button" onClick={() => onCancel?.()} disabled={busy} aria-label={t("关闭")}>
            ×
          </button>
        </header>

        <form className="drama-prompt-body" onSubmit={handleSubmit}>
          <div className="drama-prompt-lead">
            <span className="drama-prompt-mark" aria-hidden="true">▶</span>
            <span>{leadText}</span>
          </div>
          <label className="form-field drama-prompt-field" htmlFor="drama-name-input">
            <span>{labelText}</span>
            <div className={`drama-prompt-input-wrap${error ? " invalid" : ""}`}>
              <span className="drama-prompt-input-icon" aria-hidden="true">✎</span>
              <input
                id="drama-name-input"
                ref={inputRef}
                data-autofocus="true"
                value={value}
                placeholder={placeholderText}
                onChange={(event) => onChange(event.target.value)}
                disabled={busy}
                maxLength={60}
                autoComplete="off"
                aria-invalid={Boolean(error)}
                aria-describedby={error ? "drama-name-error" : "drama-name-count"}
              />
            </div>
          </label>
          {error ? (
            <small id="drama-name-error" className="drama-prompt-error">{error}</small>
          ) : null}
          <div className="drama-prompt-meta">
            <span id="drama-name-count" className="drama-prompt-count">
              {t("已输入 {n} / 60 字", { n: trimmed.length })}
            </span>
            <span className="drama-prompt-hint">{t("名称会作为项目标题，创建后可随时修改。")}</span>
          </div>
          {inheritLabel ? (
            <label className="drama-inherit-row" htmlFor={inheritId}>
              <input
                type="checkbox"
                checked={inherit}
                onChange={(event) => onInheritChange?.(event.target.checked)}
                disabled={busy}
                id={inheritId} />
              <span>
                <strong>{t("继承上一集资产")}</strong>
                <small>{inheritText}</small>
              </span>
            </label>
          ) : null}
        </form>

        <footer className="modal-actions">
          <button type="button" className="button secondary-button" onClick={() => onCancel?.()} disabled={busy}>
            {t("取消")}
          </button>
          <button
            type="button"
            className="button model-path-button"
            onClick={handleSubmit}
            disabled={busy || Boolean(error)}
          >
            {busy ? t("创建中…") : confirmText}
          </button>
        </footer>
      </section>
    </div>
  );
}

export function DramaHeadMoreMenu({ saving, dirty, onSave, onDelete }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const onDown = (event) => {
      if (ref.current && !ref.current.contains(event.target)) setOpen(false);
    };
    const onKey = (event) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);
  const run = (action) => {
    setOpen(false);
    action?.();
  };
  return (
    <div className="drama-more" ref={ref}>
      <button
        type="button"
        className={`mini-button drama-more-button${open ? " open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        ⋯ {t("更多")}
      </button>
      {open ? (
        <div className="drama-more-menu" role="menu">
          <button type="button" role="menuitem" onClick={() => run(onSave)} disabled={saving}>
            <strong>{saving ? t("保存中…") : dirty ? t("保存项目") : t("已保存")}</strong>
            <small>{dirty ? t("写入当前分集的全部修改") : t("当前没有未保存的修改")}</small>
          </button>
          <button type="button" role="menuitem" className="danger" onClick={() => run(onDelete)}>
            <strong>{t("删除本集")}</strong>
            <small>{t("删除这一集的角色、场景、分镜与续写")}</small>
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function AssetPreviewModal({ preview, onClose }) {
  const { t } = useI18n();
  const closeRef = useRef(null);
  const hasPreview = Boolean(preview?.asset?.ref_url);
  const trapRef = useFocusTrap(hasPreview, onClose);

  useEffect(() => {
    if (!hasPreview) return undefined;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [hasPreview]);

  const asset = preview?.asset;
  if (!asset?.ref_url) return null;
  const label = assetName(preview.kind);

  return (
    <div
      className="drama-asset-preview-backdrop"
      data-overlay
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={trapRef}
        className="drama-asset-preview-modal"
        role="dialog"
        aria-modal="true"
        aria-label={t("{name}{label}参考图预览", { name: asset.name, label })}
        tabIndex={-1}
      >
        <header className="drama-asset-preview-modal-head">
          <div>
            <span className="eyebrow">{t("{label}参考图", { label })}</span>
            <h3>{asset.name}</h3>
          </div>
          <button
            ref={closeRef}
            type="button"
            className="icon-button"
            data-autofocus="true"
            onClick={onClose}
            aria-label={t("关闭预览")}
          >
            ×
          </button>
        </header>
        <div className="drama-asset-preview-modal-body">
          <img src={asset.ref_url} alt={t("{name}{label}参考图", { name: asset.name, label })} />
        </div>
      </section>
    </div>
  );
}


/** T1.3：空白短剧的三步上手清单；全部完成后不渲染。 */
export function DramaStartChecklist({ steps = [], onGoAssets, onGoShots }) {
  const { t } = useI18n();
  const meta = {
    assets: { label: t("添加角色并生成定妆图"), cta: t("去添加角色"), action: onGoAssets },
    script: { label: t("写剧本或用 AI 拆解分镜"), cta: t("去写剧本"), action: null },
    shots: { label: t("试拍关键帧并核对分镜台"), cta: t("去分镜台"), action: onGoShots },
  };
  if (steps.length && steps.every((step) => step.done)) return null;
  return (
    <section className="drama-start-checklist" aria-label={t("新短剧上手清单")}>
      <strong>{t("三步开始你的短剧")}</strong>
      <ol>
        {steps.map((step, index) => {
          const info = meta[step.id] || {};
          return (
            <li key={step.id || index} className={step.done ? "done" : ""}>
              <span className="drama-start-step-mark" aria-hidden="true">{step.done ? "✓" : String(index + 1).padStart(2, "0")}</span>
              <span className="drama-start-step-label">{info.label}</span>
              {!step.done && info.action ? (
                <button type="button" className="mini-button" onClick={info.action}>{info.cta}</button>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
