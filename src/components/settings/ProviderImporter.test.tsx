// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const { vault } = vi.hoisted(() => ({
  vault: {
    sources: vi.fn(),
    list: vi.fn(),
    detect: vi.fn(),
    select: vi.fn(),
    sync: vi.fn(),
    usage: vi.fn(),
  },
}));

vi.mock("../../lib/desktop", () => ({ desktop: () => ({ vault }) }));

import { ProviderImporter } from "./ProviderImporter";

const toolEntry = {
  id: "claude-code",
  kind: "tool" as const,
  adapter: "cli",
  label: "Claude Code",
  baseUrl: "",
  models: [{ id: "sonnet", label: "Sonnet", context: 0 }],
  selected: [],
  importedAt: "2026-11-04T00:00:00Z",
};

beforeEach(() => {
  vi.clearAllMocks();
  vault.sources.mockResolvedValue([
    { id: "openrouter", label: "OpenRouter", note: null, kind: "api", needsEndpoint: false },
    { id: "claude-code", label: "Claude Code (CLI or desktop)", note: "Uses local sign-in", kind: "tool", needsEndpoint: false },
  ]);
  vault.list.mockResolvedValue([]);
  vault.detect.mockImplementation(async () => {
    vault.list.mockResolvedValue([toolEntry]);
    return { ok: true, detail: "Claude Code 2.1.0 found." };
  });
  vault.sync.mockResolvedValue([{ id: "claude-code", ok: true }]);
  vault.usage.mockResolvedValue([]);
});

afterEach(cleanup);

describe("ProviderImporter local CLI discovery", () => {
  it("marks detected CLI models as unavailable for chat routing and disables selection", async () => {
    const user = userEvent.setup();
    render(<ProviderImporter />);

    await user.selectOptions(await screen.findByRole("combobox"), "claude-code");
    await user.click(await screen.findByRole("button", { name: "Detect" }));
    expect(await screen.findByText(/Detected only: local CLI routing is not available in chat yet/)).toBeTruthy();

    const checkbox = await screen.findByRole("checkbox");
    expect((checkbox as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText("Detected locally · not available for chat routing")).toBeTruthy();
    expect((screen.getByRole("button", { name: "Detected" }) as HTMLButtonElement).disabled).toBe(true);
    expect(vault.select).not.toHaveBeenCalled();
  });
});
