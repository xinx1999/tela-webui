import { useEffect, useRef } from "react";

const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "textarea:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusableItems(container) {
  return Array.from(container.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (node) => !node.disabled && (node.offsetParent !== null || node === document.activeElement)
  );
}

/**
 * Trap Tab focus inside a dialog container, close on Escape, and restore focus
 * to the element that was focused before the dialog opened.
 *
 * Returns a ref to attach to the dialog element.
 */
export function useFocusTrap(active, onClose) {
  const containerRef = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!active) return undefined;
    const container = containerRef.current;
    if (!container) return undefined;
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const timer = window.setTimeout(() => {
      const items = focusableItems(container);
      const target = items.find((node) => node.dataset.autofocus === "true") || items[0] || container;
      target.focus?.();
    }, 0);

    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        if (closeRef.current) {
          event.preventDefault();
          event.stopPropagation();
          closeRef.current();
        }
        return;
      }
      if (event.key !== "Tab") return;
      const items = focusableItems(container);
      if (!items.length) {
        event.preventDefault();
        container.focus?.();
        return;
      }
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

    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("keydown", onKeyDown, true);
      if (previous && document.contains(previous)) {
        previous.focus?.({ preventScroll: true });
      }
    };
  }, [active]);

  return containerRef;
}
