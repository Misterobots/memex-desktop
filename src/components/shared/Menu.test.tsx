// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { useState } from "react";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Menu, MenuItem } from "./Menu";

afterEach(cleanup);

function Harness() {
  const [open, setOpen] = useState(false);
  return (
    <div>
      <button aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>Actions</button>
      {open && (
        <Menu label="Row actions" onClose={() => setOpen(false)}>
          <MenuItem>Pin</MenuItem>
          <MenuItem>Rename</MenuItem>
          <MenuItem>Archive</MenuItem>
        </Menu>
      )}
    </div>
  );
}

describe("Menu", () => {
  it("exposes menu/menuitem roles and focuses the first item", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Actions"));
    expect(screen.getByRole("menu", { name: "Row actions" })).toBeTruthy();
    expect(screen.getAllByRole("menuitem")).toHaveLength(3);
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Pin" }));
  });

  it("moves with arrow keys, wrapping, plus Home and End", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    await user.click(screen.getByText("Actions"));
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rename" }));
    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Archive" }));
    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Pin" }));
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Archive" }));
  });

  it("closes on Escape and returns focus to the trigger", async () => {
    const user = userEvent.setup();
    render(<Harness />);
    const trigger = screen.getByText("Actions");
    await user.click(trigger);
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
  });
});
