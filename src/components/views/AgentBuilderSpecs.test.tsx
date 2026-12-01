// @vitest-environment jsdom
/** Plan A4: the Guidance tab edits the build's spec, refusals show by field, and the team editor saves and deploys. */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({
  listSpecs: vi.fn(), getTeam: vi.fn(), saveSpec: vi.fn(), deploySpec: vi.fn(), deleteSpec: vi.fn(),
}));
vi.mock("../../lib/specs-api", () => api);

import { parseBuild, type AgentBuild } from "../../lib/deck-format";
import fixture from "../../lib/__tests__/fixtures/deck-build-v1.json";
import { AgentGuidancePanel } from "./AgentGuidancePanel";
import { TeamBuilderView, teamOverlay } from "./TeamBuilderView";

const build = (() => { const r = parseBuild(fixture); if (!r.ok) throw new Error("fixture"); return r.build; })();

afterEach(cleanup);

describe("AgentGuidancePanel", () => {
  it("edits the contract, notes and per-agent skills through onChange", () => {
    let current: AgentBuild = build;
    const onChange = vi.fn((b: AgentBuild) => { current = b; });
    const view = render(<AgentGuidancePanel build={current} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Owns"), { target: { value: "the parser" } });
    expect(current.spec.guidance?.contract?.owns).toBe("the parser");
    view.rerender(<AgentGuidancePanel build={current} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Skill name"), { target: { value: "tdd" } });
    fireEvent.click(screen.getByText("Attach"));
    expect(current.spec.skills).toEqual(["tdd"]);
    view.rerender(<AgentGuidancePanel build={current} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Never (one per line)"), { target: { value: "push to main\n\nskip tests" } });
    fireEvent.blur(screen.getByLabelText("Never (one per line)"));
    expect(current.spec.guidance?.contract?.never).toEqual(["push to main", "skip tests"]);
    expect(current.spec.skills).toEqual(["tdd"]);
  });

  it("an expert lists and adds knowledge sources", () => {
    let current: AgentBuild = { ...build, spec: { expert: { domain: "tax", charter: "VAT", knowledge_sources: [] } } };
    const onChange = vi.fn((b: AgentBuild) => { current = b; });
    render(<AgentGuidancePanel build={current} onChange={onChange} />);
    fireEvent.change(screen.getByLabelText("Source kind"), { target: { value: "url" } });
    fireEvent.change(screen.getByLabelText("Source"), { target: { value: "https://gov.example/vat" } });
    fireEvent.click(screen.getByText("Add source"));
    expect(current.spec.expert?.knowledge_sources).toEqual([{ kind: "url", ref: "https://gov.example/vat" }]);
  });

  it("shows the runtime's refusal in its own words", () => {
    render(<AgentGuidancePanel build={build} onChange={() => {}} issues={["user:x: tools.allow names unknown tools ['teleport']"]} />);
    expect(screen.getByRole("alert").textContent).toContain("teleport");
  });
});

const LISTING = {
  agents: [
    { ref: "core:coordinator", id: "coordinator", name: "Coordinator", namespace: "core", editable: false, kind: "coordinator", role: "coordinator", issues: [] },
    { ref: "core:coder", id: "coder", name: "Coder", namespace: "core", editable: false, kind: "worker", role: "coder", issues: [] },
    { ref: "user:careful", id: "careful", name: "Careful coder", namespace: "user", editable: true, kind: "worker", role: "coder", issues: [] },
  ],
  teams: [{ ref: "core:code", id: "code", name: "Code", namespace: "core", editable: false, issues: [] }],
  load_errors: [],
};
const TEAM = {
  ref: "core:code", name: "Code", deliverable: "artifact", loop: "single", max_parallel: 3, culture: "", judge: "user", flagged: [],
  members: [
    { id: "lead", agent_ref: "core:coordinator", name: "Coordinator", kind: "coordinator", role: "coordinator", count: 1 },
    { id: "coders", agent_ref: "core:coder", name: "Coder", kind: "worker", role: "coder", count: "auto" as const },
  ],
  edges: [{ from: "lead", to: "coders", kind: "delegates_to" }],
};
const RAW = { spec: "team/1", id: "code", version: "1.0.0", name: "Code", members: [{ id: "lead", agent_ref: "coordinator" }, { id: "coders", agent_ref: "coder", count: "auto", overrides: { model: { routing_slot: "code" } } }] };

describe("TeamBuilderView", () => {
  beforeEach(() => {
    Object.values(api).forEach(f => f.mockReset());
    api.listSpecs.mockResolvedValue({ ok: true, value: LISTING });
    api.getTeam.mockResolvedValue({ ok: true, value: { ref: "core:code", raw: RAW, editable: false, team: TEAM, issues: [] } });
  });

  it("previews the team graph and deploys one of your agents into a slot", async () => {
    api.deploySpec.mockResolvedValue({ ok: true, value: { ref: "user:code" } });
    render(<TeamBuilderView />);
    fireEvent.click(await screen.findByText("Code"));
    expect(await screen.findByRole("img", { name: "Code team graph" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Agent to deploy"), { target: { value: "user:careful" } });
    fireEvent.change(screen.getByLabelText("Member slot"), { target: { value: "coders" } });
    fireEvent.click(screen.getByText("Deploy"));
    await waitFor(() => expect(api.deploySpec).toHaveBeenCalledWith("core:code", "coders", "user:careful"));
    expect((await screen.findByRole("status")).textContent).toContain("Deployed user:careful as coders");
  });

  it("saves edits as an overlay and shows a refusal by field without claiming success", async () => {
    api.saveSpec.mockResolvedValue({ ok: false, issues: ["user:code: a team needs exactly one coordinator member, found 0"] });
    render(<TeamBuilderView />);
    fireEvent.click(await screen.findByText("Code"));
    fireEvent.click(await screen.findByLabelText("Remove member lead"));
    fireEvent.click(screen.getByText("Save team"));
    await waitFor(() => expect(api.saveSpec).toHaveBeenCalled());
    const [kind, data] = api.saveSpec.mock.calls[0]!;
    expect(kind).toBe("teams");
    expect(data).toMatchObject({ id: "code", extends: "core:code", edges: [] });
    expect(data.members).toEqual([{ id: "coders", agent_ref: "core:coder", count: "auto", overrides: { model: { routing_slot: "code" } } }]);
    expect((await screen.findByRole("alert")).textContent).toContain("exactly one coordinator");
    expect(screen.queryByRole("status")).toBeNull();
  });
});

describe("teamOverlay", () => {
  it("keeps an existing overlay's own extends and qualifies bare refs", () => {
    const o = teamOverlay("user:code", { id: "code", version: "1.0.0", extends: "core:code", base_version: "1.0.0" }, true, TEAM,
      { members: [{ id: "lead", agent_ref: "coordinator" }], edges: [], culture: "Be kind", max_parallel: 2, judge: "judge_agent" });
    expect(o).toMatchObject({ extends: "core:code", members: [{ id: "lead", agent_ref: "user:coordinator" }], culture: "Be kind", max_parallel: 2, judge: "judge_agent" });
  });
});
