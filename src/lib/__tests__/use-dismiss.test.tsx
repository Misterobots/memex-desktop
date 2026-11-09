// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { useRef } from "react";
import { createRoot } from "react-dom/client";
import { act } from "react";
import { useDismiss } from "../use-dismiss";

function Menu({ open, close }: { open: boolean; close: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useDismiss(open, close, ref);
  return <div><div ref={ref} id="menu"><button id="inside">item</button></div><button id="outside">elsewhere</button></div>;
}

describe("useDismiss", () => {
  it("closes on a click outside or Escape, but not on a click inside", () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const close = vi.fn();
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => root.render(<Menu open close={close} />));
    document.getElementById("inside")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(close).not.toHaveBeenCalled();
    document.getElementById("outside")!.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(close).toHaveBeenCalledTimes(1);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledTimes(2);
    act(() => root.render(<Menu open={false} close={close} />));
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    expect(close).toHaveBeenCalledTimes(2);
    act(() => root.unmount());
  });
});
