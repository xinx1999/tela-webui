import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/**
 * Editable field with a dropdown of ready-made values and a larger edit popup.
 * Used for composite values such as `name:strength:copies` where the user may
 * either pick a preset or type/tweak the full token by hand.
 *
 * Props:
 *   - label, placeholder, hint, disabled
 *   - value / onChange(value)   (plain string, not an event)
 *   - options: [{ value, label, title }]
 *   - emptyOption: { value: "", label: "不使用" } (set null to omit)
 *   - bare: render only the control row (for inline grids), no label/hint wrapper
 *   - className: applied to the control row
 */
export function ComboField({
  label,
  value = "",
  onChange,
  options = [],
  placeholder = "",
  hint = "",
  disabled = false,
  emptyOption = { value: "", label: "不使用" },
  bare = false,
  className = "",
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [rect, setRect] = useState(null);
  const rootRef = useRef(null);
  const inputRef = useRef(null);
  const menuRef = useRef(null);
  const current = String(value ?? "");
  const choices = emptyOption ? [emptyOption, ...options] : options;

  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const el = rootRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      const wanted = Math.min(280, Math.max(120, choices.length * 32));
      const placement = below < wanted && above > below ? "top" : "bottom";
      const available = placement === "bottom" ? below : above;
      setRect({
        left: r.left,
        top: placement === "bottom" ? r.bottom + 6 : r.top - 6,
        width: r.width,
        maxHeight: Math.max(140, Math.min(280, available)),
        placement,
      });
    };
    measure();
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, true);
    return () => {
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure, true);
    };
  }, [open, choices.length]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (rootRef.current?.contains(event.target)) return;
      if (menuRef.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const pick = (option) => {
    onChange?.(option.value);
    setOpen(false);
    inputRef.current?.focus();
  };

  const control = (
    <div className={`combo-control${className ? ` ${className}` : ""}`} ref={rootRef}>
      <input
        ref={inputRef}
        type="text"
        value={current}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => onChange?.(event.target.value)}
      />
      <button
        type="button"
        className="combo-toggle"
        disabled={disabled}
        aria-label="展开候选"
        title="从候选中选择"
        onClick={() => setOpen((previous) => !previous)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <button
        type="button"
        className="combo-edit"
        disabled={disabled}
        aria-label="弹框编辑"
        title="在弹框中编辑"
        onClick={() => { setOpen(false); setEditing(true); }}
      >
        ⤢
      </button>
    </div>
  );

  const menu = open && rect && createPortal(
    <div
      ref={menuRef}
      className={`combo-menu${rect.placement === "top" ? " is-top" : ""}`}
      style={{
        left: rect.left,
        top: rect.top,
        width: rect.width,
        maxHeight: rect.maxHeight,
        transform: rect.placement === "top" ? "translateY(-100%)" : undefined,
      }}
      role="listbox"
    >
      {choices.length === 0 && <div className="combo-menu-empty">暂无候选，可直接手动输入</div>}
      {choices.map((option) => {
        const selected = option.value === current;
        return (
          <button
            type="button"
            key={`${option.value}-${option.label}`}
            className={`combo-option${selected ? " is-selected" : ""}`}
            role="option"
            aria-selected={selected}
            title={option.title || option.value}
            onClick={() => pick(option)}
          >
            <span>{option.label}</span>
            {option.value && <code>{option.value}</code>}
          </button>
        );
      })}
    </div>,
    document.body,
  );

  const modal = editing && createPortal(
    <div className="modal-backdrop combo-modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) setEditing(false);
    }}>
      <div className="combo-modal" role="dialog" aria-modal="true" aria-label={`编辑${label || "参数"}`}>
        <div className="combo-modal-head">
          <h3>{label || "编辑参数"}</h3>
          <button type="button" className="icon-button" onClick={() => setEditing(false)} aria-label="关闭">✕</button>
        </div>
        <div className="combo-modal-body">
          <label>完整值</label>
          <textarea
            rows="3"
            autoFocus
            value={current}
            onChange={(event) => onChange?.(event.target.value)}
            placeholder={placeholder}
          />
          {hint && <small>{hint}</small>}
          {choices.length > 0 && (
            <>
              <label className="combo-modal-sub">从候选中选择</label>
              <div className="combo-modal-options">
                {choices.map((option) => (
                  <button
                    type="button"
                    key={`${option.value}-${option.label}`}
                    className={`combo-modal-option${option.value === current ? " is-selected" : ""}`}
                    title={option.title || option.value}
                    onClick={() => onChange?.(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="combo-modal-actions">
          <button type="button" className="button" onClick={() => setEditing(false)}>完成</button>
        </div>
      </div>
    </div>,
    document.body,
  );

  if (bare) {
    return <>{control}{menu}{modal}</>;
  }
  return (
    <div className="form-field compact combo-field">
      {label && <label>{label}</label>}
      {control}
      {hint && <small>{disabled ? "当前 Tela 不支持此参数。" : hint}</small>}
      {menu}
      {modal}
    </div>
  );
}

export default ComboField;
