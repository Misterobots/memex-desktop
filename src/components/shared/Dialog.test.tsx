// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Dialog } from "./Dialog";

afterEach(cleanup);

function Harness({ onClose }: { onClose?: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button onClick={() => setOpen(true)}>Open it</button>
      {open && (
        <Dialog labelledBy="t" onClose={() => { onClose?.(); setOpen(false); }}>
          <h2 id="t">Delete everything</h2>
          <button>First</button>
          <button>Last</button>
        </Dialog>
      )}
    </div>
  );
}

describe("Dialog", () => {
  it("is a labelled modal dialog and moves focus inside", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Open it"));
    const dialog = screen.getByRole("dialog", { name: "Delete everything" });
    expect(dialog.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(screen.getByText("First"));
  });

  it("traps Tab and Shift+Tab inside the dialog", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Open it"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByText("Last"));
    await user.tab();
    expect(document.activeElement).toBe(screen.getByText("First"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(screen.getByText("Last"));
  });

  it("closes on Escape and returns focus to the opener", async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<Harness onClose={onClose} />);
    const opener = screen.getByText("Open it");
    await user.click(opener);
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("uses aria-label when there is no visible title, and non-modal omits aria-modal", () => {
    render(<Dialog label="Sandbox setup" modal={false} onClose={() => {}}><button>x</button></Dialog>);
    const dialog = screen.getByRole("dialog", { name: "Sandbox setup" });
    expect(dialog.getAttribute("aria-modal")).toBeNull();
  });
});
