import React, { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useFocusTrap } from "../shared/useFocusTrap.js";
import { useI18n } from "../i18n/i18n.jsx";

const WIDTH_CLASSES = {
  sm: "modal-sm",
  md: "modal-md",
  lg: "modal-lg",
  xl: "modal-xl",
};

const STACK_EVENT = "tela:modal-stack";
const modalStack = [];
let scrollLockCount = 0;
let savedBodyStyle = null;

function lockBodyScroll() {
  if (scrollLockCount === 0) {
    savedBodyStyle = {
      overflow: document.body.style.overflow,
      paddingRight: document.body.style.paddingRight,
    };
    const gap = window.innerWidth - document.documentElement.clientWidth;
    document.body.style.overflow = "hidden";
    if (gap > 0) document.body.style.paddingRight = `${gap}px`;
  }
  scrollLockCount += 1;
}

function unlockBodyScroll() {
  scrollLockCount = Math.max(0, scrollLockCount - 1);
  if (scrollLockCount === 0 && savedBodyStyle) {
    document.body.style.overflow = savedBodyStyle.overflow;
    document.body.style.paddingRight = savedBodyStyle.paddingRight;
    savedBodyStyle = null;
  }
}

/**
 * Shared dialog shell: focus trap, Escape/backdrop dismiss, focus restoration,
 * nested modal stack and reference-counted body scroll lock.
 *
 * Nested dialogs only activate their own trap while topmost, so parent and child
 * never fight over Tab or Escape.
 */
export default function Modal({
  open,
  onClose,
  title,
  width = "md",
  children,
  footer,
  className = "",
  labelledBy,
  closeDisabled = false,
  role = "dialog",
  describedBy,
  headerClassName = "",
  headerActions,
  backdropClassName = "",
  closeClassName = "icon-button",
  closeLabel,
  portal = true,
  ...rest
}) {
  const { t } = useI18n();
  const generatedId = useId();
  const titleId = `${generatedId}-title`;
  const instanceRef = useRef(`modal-${Math.random().toString(36).slice(2)}`);
  const [isTop, setIsTop] = useState(false);
  const restoreRef = useRef(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  const syncTop = () => {
    setIsTop(modalStack[modalStack.length - 1] === instanceRef.current);
  };

  useEffect(() => {
    if (!open) return undefined;
    const instanceId = instanceRef.current;
    restoreRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    modalStack.push(instanceId);
    lockBodyScroll();
    syncTop();
    window.addEventListener(STACK_EVENT, syncTop);
    window.dispatchEvent(new Event(STACK_EVENT));
    return () => {
      window.removeEventListener(STACK_EVENT, syncTop);
      const index = modalStack.lastIndexOf(instanceId);
      if (index >= 0) modalStack.splice(index, 1);
      unlockBodyScroll();
      syncTop();
      window.dispatchEvent(new Event(STACK_EVENT));
      const target = restoreRef.current;
      if (target && document.contains(target)) {
        window.setTimeout(() => target.focus?.({ preventScroll: true }), 0);
      }
    };
  }, [open]);

  const handleClose = () => {
    if (isTop && !closeDisabled) onCloseRef.current?.();
  };

  const trapRef = useFocusTrap(open && isTop, onClose && !closeDisabled ? handleClose : undefined);

  useEffect(() => {
    if (!open || !isTop || typeof window === "undefined") return undefined;
    const onWindowKeyDown = (event) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        if (!onClose || closeDisabled) return;
        event.preventDefault();
        onCloseRef.current?.();
        return;
      }
      if (event.key !== "Tab") return;
      const container = trapRef.current;
      if (!container) return;
      const all = Array.from(container.querySelectorAll(
        "a[href], button:not(:disabled), textarea:not(:disabled), input:not(:disabled):not([type='hidden']), select:not(:disabled), [tabindex]:not([tabindex='-1'])"
      )).filter((node) => !node.disabled);
      const visible = all.filter((node) => node.offsetParent !== null || node === document.activeElement);
      const items = visible.length > 1 ? visible : all;
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || !container.contains(activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeElement === last || !container.contains(activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onWindowKeyDown);
    return () => window.removeEventListener("keydown", onWindowKeyDown);
  }, [open, isTop, onClose, closeDisabled, trapRef]);

  if (!open || typeof document === "undefined") return null;

  const widthClass = WIDTH_CLASSES[width] || WIDTH_CLASSES.md;
  const heading = title ? <h2 id={titleId}>{title}</h2> : null;
  const explicitAriaLabel = rest["aria-label"];
  const ariaLabel = explicitAriaLabel || (!labelledBy && !title ? t("对话框") : undefined);

  const dialog = (
    <div
      className={`modal-backdrop${backdropClassName ? ` ${backdropClassName}` : ""}`}
      data-overlay="true"
      role="presentation"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        {...rest}
        ref={trapRef}
        className={`modal-card ${widthClass}${className ? ` ${className}` : ""}`}
        role={role}
        aria-modal="true"
        aria-labelledby={labelledBy || (title ? titleId : undefined)}
        aria-describedby={describedBy}
        aria-label={ariaLabel}
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        {(title || onClose) ? (
          <div className={`modal-header${headerClassName ? ` ${headerClassName}` : ""}`}>
            <div>{heading}</div>
            {headerActions}
            {onClose ? (
              <button
                type="button"
                className={closeClassName}
                onClick={handleClose}
                disabled={closeDisabled}
                aria-label={t("关闭")}
              >
                {closeLabel || "✕"}
              </button>
            ) : null}
          </div>
        ) : null}
        {children}
        {footer ? <div className="modal-actions">{footer}</div> : null}
      </div>
    </div>
  );

  return portal ? createPortal(dialog, document.body) : dialog;
}

export { Modal };
