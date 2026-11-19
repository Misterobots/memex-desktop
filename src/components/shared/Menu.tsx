import { useEffect, useRef, type ButtonHTMLAttributes, type ReactNode, type KeyboardEvent as ReactKeyboardEvent } from "react";

const ITEM = "[role='menuitem']:not([disabled])";

export interface MenuProps {
  /** Accessible name for the menu. */
  label: string;
  /** Called on Escape or Tab. The parent owns the open state. */
  onClose: () => void;
  className?: string;
  children: ReactNode;
  /** Focus the first item on open (default true). */
  autoFocus?: boolean;
  /** Element to refocus on close; defaults to whatever had focus when the menu opened. */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onClick?: (e: React.MouseEvent<HTMLDivElement>) => void;
}

/**
 * Popup action menu: role="menu" with roving arrow-key focus over its role="menuitem"
 * children. Mounted only while open (`{open && <Menu …/>}`); closing returns focus to the trigger.
 */
export function Menu({ label, onClose, className, children, autoFocus = true, returnFocusRef, onClick }: MenuProps) {
  const ref = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (autoFocus) ref.current?.querySelector<HTMLElement>(ITEM)?.focus();
    return () => {
      const target = returnFocusRef?.current ?? previous;
      // Only pull focus back when it would otherwise be lost (inside the closing menu or on body).
      const active = document.activeElement;
      if (target && target.isConnected && (!active || active === document.body || ref.current?.contains(active) || active === target)) target.focus();
    };
    // Runs once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const root = ref.current;
    if (!root) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onCloseRef.current(); return; }
    if (event.key === "Tab") { onCloseRef.current(); return; }
    const items = Array.from(root.querySelectorAll<HTMLElement>(ITEM));
    if (items.length === 0) return;
    const index = items.indexOf(document.activeElement as HTMLElement);
    let next = -1;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = index <= 0 ? items.length - 1 : index - 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    if (next >= 0) { event.preventDefault(); items[next].focus(); }
  };

  return (
    <div ref={ref} role="menu" aria-label={label} className={className} onKeyDown={onKeyDown} onClick={onClick}>
      {children}
    </div>
  );
}

export function MenuItem({ children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" role="menuitem" tabIndex={-1} {...rest}>
      {children}
    </button>
  );
}
