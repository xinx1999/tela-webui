import React, { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useI18n } from "../i18n/i18n.jsx";

/**
 * App-wide dropdown.
 *
 * Keeps the familiar native API (value + onChange(event) + <option> children),
 * but renders a fully styled trigger and popup layer so the menu itself no
 * longer depends on the operating system's default <select> appearance.
 *
 * Features:
 *   - custom chevron / focus ring / hover & selected states
 *   - automatic search for long option lists (> 8, or pass `searchable`)
 *   - keyboard: ↑↓ move, Enter select, Esc close, Tab dismiss
 *   - click-outside dismiss, portal positioning (no clipping by panels)
 *   - `size="sm"` compact variant, `className`, `disabled`, id/aria passthrough
 */
function optionLabel(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(optionLabel).join("");
  if (node.props && node.props.children !== undefined) return optionLabel(node.props.children);
  return "";
}

function collectOptions(children, out = []) {
  React.Children.forEach(children, (child) => {
    if (child == null || typeof child === "boolean") return;
    if (typeof child === "string" || typeof child === "number") return;
    const props = child.props || {};
    if (child.type === "option" || Object.prototype.hasOwnProperty.call(props, "value")) {
      out.push({
        value: String(props.value == null ? "" : props.value),
        label: optionLabel(props.children),
        disabled: Boolean(props.disabled),
        title: props.title,
      });
    } else if (props.children !== undefined) {
      collectOptions(props.children, out);
    }
  });
  return out;
}

export function Select({
  className = "",
  size = "md",
  value,
  onChange,
  children,
  disabled = false,
  placeholder,
  searchable,
  ...rest
}) {
  const { t } = useI18n();
  const generatedId = useId();
  const listboxId = `${generatedId}-listbox`;
  const optionId = (index) => `${generatedId}-option-${index}`;
  const options = useMemo(
    () => collectOptions(children).map((option) => ({
      ...option,
      label: t(option.label),
      title: option.title ? t(option.title) : option.title,
    })),
    [children, t],
  );
  const shouldSearch = searchable === undefined ? options.length > 8 : Boolean(searchable);
  const current = String(value == null ? "" : value);
  const selectedIndex = options.findIndex((option) => option.value === current);
  const selected = selectedIndex >= 0 ? options[selectedIndex] : null;

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(Math.max(0, selectedIndex));
  const [rect, setRect] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const searchRef = useRef(null);
  const listRef = useRef(null);
  const focusDoneRef = useRef(false);
  const composedClass = ["ui-select", size === "sm" ? "ui-select--sm" : "", className]
    .filter(Boolean)
    .join(" ");

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => option.label.toLowerCase().includes(needle));
  }, [options, query]);

  const close = () => {
    setOpen(false);
    setQuery("");
    triggerRef.current?.focus();
  };

  const choose = (option) => {
    if (!option || option.disabled) return;
    onChange?.({ target: { value: option.value } });
    setOpen(false);
    setQuery("");
    triggerRef.current?.focus();
  };

  const toggle = () => {
    if (disabled) return;
    if (open) {
      setOpen(false);
      setQuery("");
      return;
    }
    setActiveIndex(Math.max(0, selectedIndex));
    setQuery("");
    setOpen(true);
  };

  useLayoutEffect(() => {
    if (!open) return undefined;
    const measure = () => {
      const el = triggerRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const below = window.innerHeight - r.bottom - 16;
      const above = r.top - 16;
      const wanted = Math.min(320, (shouldSearch ? 48 : 10) + Math.min(options.length, 10) * 34);
      const placement = below < wanted && above > below ? "top" : "bottom";
      const available = placement === "bottom" ? below : above;
      setRect({
        left: r.left,
        top: placement === "bottom" ? r.bottom + 6 : r.top - 6,
        width: r.width,
        maxHeight: Math.max(140, Math.min(320, available)),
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
  }, [open, options.length, shouldSearch]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event) => {
      if (triggerRef.current?.contains(event.target)) return;
      if (menuRef.current?.contains(event.target)) return;
      setOpen(false);
      setQuery("");
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  useEffect(() => {
    if (!open) {
      focusDoneRef.current = false;
      return;
    }
    if (!rect || focusDoneRef.current) return;
    const node = menuRef.current;
    if (node && !shouldSearch) {
      focusDoneRef.current = true;
      node.focus();
    }
  }, [open, rect, shouldSearch]);

  useEffect(() => {
    if (!open) return;
    const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const onTriggerKeyDown = (event) => {
    if (disabled) return;
    if (["ArrowDown", "ArrowUp", "Enter", " "].includes(event.key)) {
      event.preventDefault();
      toggle();
    }
  };

  const onMenuKeyDown = (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
    } else if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((index) => Math.min(index + 1, visible.length - 1));
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(index - 1, 0));
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      choose(visible[activeIndex]);
    } else if (event.key === "Tab") {
      setOpen(false);
      setQuery("");
    } else if (!shouldSearch && event.key.length === 1) {
      const needle = event.key.toLowerCase();
      const hit = visible.findIndex((option) => option.label.toLowerCase().startsWith(needle));
      if (hit >= 0) setActiveIndex(hit);
    }
  };

  return (
    <>
      <button
        {...rest}
        ref={triggerRef}
        type="button"
        className={`${composedClass}${open ? " is-open" : ""}`}
        disabled={disabled}
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && visible[activeIndex] ? optionId(activeIndex) : undefined}
        onClick={toggle}
        onKeyDown={onTriggerKeyDown}
      >
        <span className={`ui-select-value${selected ? "" : " is-placeholder"}`}>
          {selected ? selected.label : (placeholder ? t(placeholder) : "")}
        </span>
        <svg className="ui-select-chevron" viewBox="0 0 12 12" aria-hidden="true">
          <path d="M2.5 4.5L6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      {open && rect && createPortal(
        <div
          ref={menuRef}
          className={`ui-select-menu${rect.placement === "top" ? " is-top" : ""}`}
          style={{
            left: rect.left,
            top: rect.top,
            width: rect.width,
            maxHeight: rect.maxHeight,
            transform: rect.placement === "top" ? "translateY(-100%)" : undefined,
          }}
          id={listboxId}
          role="listbox"
          tabIndex={-1}
          onKeyDown={onMenuKeyDown}
        >
          {shouldSearch && (
            <div className="ui-select-search">
              <svg viewBox="0 0 14 14" aria-hidden="true">
                <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth="1.5" />
                <path d="M9 9l3.2 3.2" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
              </svg>
              <input
                ref={searchRef}
                autoFocus
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  setActiveIndex(0);
                }}
                placeholder={t("搜索选项…")}
                aria-label={t("搜索选项")}
              />
            </div>
          )}
          <div className="ui-select-options" ref={listRef}>
            {visible.length === 0 && <div className="ui-select-empty">{t("没有匹配的选项")}</div>}
            {visible.map((option, visibleIndex) => {
              const isSelected = option.value === current;
              return (
                <div
                  key={`${option.value}-${visibleIndex}`}
                  id={optionId(visibleIndex)}
                  data-index={visibleIndex}
                  className={`ui-select-option${visibleIndex === activeIndex ? " is-active" : ""}${isSelected ? " is-selected" : ""}${option.disabled ? " is-disabled" : ""}`}
                  role="option"
                  aria-selected={isSelected}
                  aria-disabled={option.disabled || undefined}
                  title={option.title || option.label}
                  onMouseEnter={() => setActiveIndex(visibleIndex)}
                  onClick={() => choose(option)}
                >
                  <span>{option.label}</span>
                  {isSelected && (
                    <svg viewBox="0 0 12 12" aria-hidden="true">
                      <path d="M2 6.2l2.6 2.6L10 3.4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
                    </svg>
                  )}
                </div>
              );
            })}
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Shared labelled field used by the creation panel (and anywhere else). */
export function SelectField({ label, value, onChange, options, placeholder, className = "" }) {
  const { t } = useI18n();
  const fieldId = useId();
  return (
    <div className={`form-field compact select-field ${className}`}>
      {label && <label htmlFor={fieldId}>{t(label)}</label>}
      <Select id={fieldId} value={value} onChange={(event) => onChange(event.target.value)}>
        {placeholder !== undefined && <option value="">{t(placeholder)}</option>}
        {options.map(([optionValue, labelText]) => (
          <option key={optionValue} value={optionValue}>{t(labelText)}</option>
        ))}
      </Select>
    </div>
  );
}

export default Select;
