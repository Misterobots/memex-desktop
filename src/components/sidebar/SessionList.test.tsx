// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { SessionList } from "./SessionList";
import { useStore } from "../../lib/store";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("SessionList Archive", () => {
  it("only archives after the user confirms, naming the conversation", () => {
    const deleteSession = vi.fn();
    useStore.setState({
      deleteSession,
      sessions: [{ id: "s1", title: "Quarterly plan", messages: [], experience: "chat", createdAt: Date.now(), updatedAt: Date.now() } as any],
    });
    render(<SessionList />);
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button", { name: /Archive conversation: Quarterly plan/ }));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("Quarterly plan"));
    expect(deleteSession).not.toHaveBeenCalled();

    confirm.mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: /Archive conversation: Quarterly plan/ }));
    expect(deleteSession).toHaveBeenCalledWith("s1");
  });
});
