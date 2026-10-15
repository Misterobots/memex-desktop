// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { IdentitySection } from "../../components/views/SettingsView";
import { IDENTITY_CHANGED_EVENT } from "../user-permissions";

const install = (identity: { get: () => Promise<string>; set: (uid: string) => Promise<string> }) => {
  (window as unknown as { memex: unknown }).memex = { identity };
};
afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("Settings → Identity", () => {
  it("shows the current identity and saves a changed one, announcing the change", async () => {
    const set = vi.fn().mockResolvedValue("bob@example.com");
    install({ get: vi.fn().mockResolvedValue("alice@example.com"), set });
    const changed = vi.fn();
    window.addEventListener(IDENTITY_CHANGED_EVENT, changed);
    render(<IdentitySection />);
    const input = (await screen.findByDisplayValue("alice@example.com")) as HTMLInputElement;
    const save = screen.getByText("Save") as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    fireEvent.change(input, { target: { value: " bob@example.com " } });
    fireEvent.click(save);
    await waitFor(() => expect(set).toHaveBeenCalledWith("bob@example.com"));
    expect(changed).toHaveBeenCalled();
    expect(await screen.findByText("Identity saved.")).toBeTruthy();
    window.removeEventListener(IDENTITY_CHANGED_EVENT, changed);
  });

  it("an emptied identity falls back to the desktop default", async () => {
    const set = vi.fn().mockResolvedValue("desktop");
    install({ get: vi.fn().mockResolvedValue("alice"), set });
    render(<IdentitySection />);
    fireEvent.change(await screen.findByDisplayValue("alice"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Save"));
    await waitFor(() => expect(set).toHaveBeenCalledWith("desktop"));
  });

  it("renders nothing without the desktop bridge", () => {
    const { container } = render(<IdentitySection />);
    expect(container.innerHTML).toBe("");
  });
});
