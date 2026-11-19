import { useEffect, useId, useRef, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from "react";

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

export function focusableWithin(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-hidden") !== "true" && !el.closest("[hidden]"),
  );
}

export interface DialogProps {
  /** Called on Escape and (unless disabled) backdrop click. The parent owns the open state. */
  onClose: () => void;
  /** Accessible name when there is no visible title. */
  label?: string;
  /** Id of a visible title element inside the dialog. */
  labelledBy?: string;
  children: ReactNode;
  /** Classes for the full-screen backdrop (positioning, tint). */
  overlayClassName?: string;
  /** Classes for the dialog surface. */
  className?: string;
  closeOnBackdrop?: boolean;
  closeOnEscape?: boolean;
  /** Modal (default): aria-modal and a Tab trap. Non-modal is for anchored popovers: Esc, labelling and focus return only. */
  modal?: boolean;
  /** Element to focus on open; defaults to the first focusable control, else the dialog itself. */
  initialFocusRef?: React.RefObject<HTMLElement | null>;
}

/**
 * The shared modal. Renders only while mounted, so callers do `{open && <Dialog …/>}`.
 * Moves focus in on open, keeps Tab inside, closes on Escape, and returns focus to the
 * element that opened it.
 */
export function Dialog({
  onClose, label, labelledBy, children, overlayClassName = "fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4",
  className, closeOnBackdrop = true, closeOnEscape = true, modal = true, initialFocusRef,
}: DialogProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = ref.current;
    if (root && !root.contains(document.activeElement)) {
      const target = initialFocusRef?.current ?? focusableWithin(root)[0] ?? root;
      target.focus();
    }
    return () => {
      if (previous && previous.isConnected) previous.focus();
    };
    // Focus management runs once per mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape" && closeOnEscape) {
      event.stopPropagation();
      onCloseRef.current();
      return;
    }
    if (event.key !== "Tab" || !modal) return;
    const root = ref.current;
    if (!root) return;
    const items = focusableWithin(root);
    if (items.length === 0) { event.preventDefault(); root.focus(); return; }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    if (event.shiftKey && (active === first || active === root || !root.contains(active))) {
      event.preventDefault(); last.focus();
    } else if (!event.shiftKey && (active === last || !root.contains(active))) {
      event.preventDefault(); first.focus();
    }
  };

  return (
    <div
      className={overlayClassName}
      onMouseDown={(e) => { if (closeOnBackdrop && e.target === e.currentTarget) onCloseRef.current(); }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal={modal ? "true" : undefined}
        aria-label={labelledBy ? undefined : label}
        aria-labelledby={labelledBy}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={`${className ?? ""} focus:outline-none`}
      >
        {children}
      </div>
    </div>
  );
}

/** Stable id for a dialog's visible title. */
export function useDialogTitleId(): string {
  return useId();
}
