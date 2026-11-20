// @vitest-environment jsdom
/** C14: consent before a member first runs on Claude Code or Codex; declining blocks it; revoking asks again. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  state: { consent: false },
  harnessStatus: vi.fn(), giveConsent: vi.fn(), revokeConsent: vi.fn(), saveHarnessKey: vi.fn(), deleteHarnessKey: vi.fn(),
}));
vi.mock("../../lib/harness-api", () => ({
  HARNESS_LABEL: { "claude-code": "Claude Code", codex: "Codex" },
  harnessStatus: harness.harnessStatus, giveConsent: harness.giveConsent, revokeConsent: harness.revokeConsent,
  saveHarnessKey: harness.saveHarnessKey, deleteHarnessKey: harness.deleteHarnessKey,
}));
const specs = vi.hoisted(() => ({ listSpecs: vi.fn(), getTeam: vi.fn(), saveSpec: vi.fn(), deploySpec: vi.fn(), deleteSpec: vi.fn(),
  exportBundle: vi.fn(), previewBundle: vi.fn(), installBundle: vi.fn() }));
vi.mock("../../lib/specs-api", () => specs);

import { TeamBuilderView } from "../views/TeamBuilderView";
import { HarnessSettings } from "./HarnessSettings";

const status = () => ({ ok: true, value: {
  image: "localhost/memex/harness:x", caps: { max_turns: 30, budget_usd: 2, wall_clock_min: 30 },
  harnesses: {
    "claude-code": { consent: harness.state.consent, credential: false, provider: "anthropic", notice: "Anthropic will see the code; usage is billed to that key.", version: "2.1.329" },
    codex: { consent: false, credential: false, provider: "openai", notice: "OpenAI will see the code.", version: "0.171.0" },
  } } });

const TEAM = { ref: "core:code", name: "Code", deliverable: "artifact", loop: "single", max_parallel: 3, culture: "", judge: "user", flagged: [],
  members: [{ id: "coder", agent_ref: "core:coder", name: "Coder", kind: "worker", role: "coder", count: 1 }], edges: [] };

beforeEach(() => {
  harness.state.consent = false;
  for (const f of [harness.harnessStatus, harness.giveConsent, harness.revokeConsent]) f.mockReset();
  harness.harnessStatus.mockImplementation(async () => status());
  harness.giveConsent.mockImplementation(async () => { harness.state.consent = true; return { ok: true, value: {} }; });
  harness.revokeConsent.mockImplementation(async () => { harness.state.consent = false; return { ok: true, value: {} }; });
  specs.listSpecs.mockResolvedValue({ ok: true, value: { agents: [{ ref: "core:coder", id: "coder", name: "Coder", namespace: "core", editable: false, kind: "worker", issues: [] }],
    teams: [{ ref: "core:code", id: "code", name: "Code", namespace: "core", editable: false, issues: [] }], load_errors: [] } });
  specs.getTeam.mockResolvedValue({ ok: true, value: { ref: "core:code", raw: { id: "code", version: "1.0.0", members: [{ id: "coder", agent_ref: "coder" }] },
    editable: false, team: TEAM, issues: [] } });
  specs.saveSpec.mockResolvedValue({ ok: true, value: { ref: "user:code" } });
});
afterEach(cleanup);

async function openTeam() {
  render(<TeamBuilderView />);
  fireEvent.click(await screen.findByText("Code"));
  return screen.findByLabelText("Runtime for coder") as Promise<HTMLSelectElement>;
}

describe("harness consent (C14)", () => {
  it("the first external member asks for consent; declining keeps it on Memex", async () => {
    const picker = await openTeam();
    await waitFor(() => expect(harness.harnessStatus).toHaveBeenCalled());
    fireEvent.change(picker, { target: { value: "claude-code" } });
    expect(await screen.findByRole("dialog", { name: "Allow Claude Code" })).toBeTruthy();
    expect(screen.getByText(/billed to that key/)).toBeTruthy();
    fireEvent.click(screen.getByText("Don't allow"));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(picker.value).toBe("memex");
    expect(harness.giveConsent).not.toHaveBeenCalled();
  });

  it("allowing records consent and sets the runtime, which the saved team carries", async () => {
    const picker = await openTeam();
    await waitFor(() => expect(harness.harnessStatus).toHaveBeenCalled());
    fireEvent.change(picker, { target: { value: "claude-code" } });
    fireEvent.click(await screen.findByText("Allow"));
    await waitFor(() => expect(picker.value).toBe("claude-code"));
    expect(harness.giveConsent).toHaveBeenCalledWith("claude-code");
    fireEvent.click(screen.getByText("Save team"));
    await waitFor(() => expect(specs.saveSpec).toHaveBeenCalled());
    expect(specs.saveSpec.mock.calls[0]![1].members[0]).toMatchObject({ id: "coder", runtime: "claude-code" });
  });

  it("revoking in Settings means the next pick asks again", async () => {
    harness.state.consent = true;
    render(<HarnessSettings />);
    fireEvent.click(await screen.findByText("Revoke consent"));
    await waitFor(() => expect(harness.revokeConsent).toHaveBeenCalledWith("claude-code"));
    cleanup();
    const picker = await openTeam();
    await waitFor(() => expect(harness.harnessStatus).toHaveBeenCalled());
    fireEvent.change(picker, { target: { value: "claude-code" } });
    expect(await screen.findByRole("dialog", { name: "Allow Claude Code" })).toBeTruthy();
  });

  it("the key field is write-only", async () => {
    render(<HarnessSettings />);
    const input = (await screen.findByLabelText("Claude Code API key")) as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
  });
});
