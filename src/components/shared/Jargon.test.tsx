// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { Jargon } from "./Jargon";
import { jargonText } from "../../lib/jargon";
import { renderToStaticMarkup } from "react-dom/server";
import { LiveAgentRoster } from "../sidebar/LiveAgentRoster";

afterEach(cleanup);

describe("Jargon", () => {
  it("explains the term on hover (title) and on focus (tab stop), from the shared copy", () => {
    render(<Jargon term="loadout">Loadout</Jargon>);
    const el = screen.getByText("Loadout");
    expect(el.getAttribute("title")).toBe(jargonText("loadout"));
    expect(el.getAttribute("tabindex")).toBe("0");
  });

  it("can opt out of the tab stop inside buttons and menu items", () => {
    render(<button><Jargon term="decomp" focusable={false}>Decomp</Jargon></button>);
    expect(screen.getByText("Decomp").hasAttribute("tabindex")).toBe(false);
    expect(screen.getByText("Decomp").getAttribute("title")).toBe(jargonText("decomp"));
  });

  it("is used where the terms are headings or labels", async () => {
    const markup = renderToStaticMarkup(<LiveAgentRoster active events={[
      { type: "status", content: "plan", data: { type: "swarm_task_list", workers: [{ worker_id: "w", pioneer_name: "Ada", role: "builder", task: "t", status: "running" }] } },
    ] as any} />);
    expect(markup).toContain('data-jargon="pioneers"');
    const fs = await import("node:fs");
    const read = (p: string) => fs.readFileSync(new URL(p, import.meta.url), "utf8");
    expect(read("../settings/GpuLanesSection.tsx")).toContain('<Jargon term="gpuLanes">');
    expect(read("../views/LoadoutView.tsx")).toContain('<Jargon term="loadout">');
    expect(read("../views/DevView.tsx")).toContain('<Jargon term="decomp"');
    expect(read("../swarm/PioneersView.tsx")).toContain('<Jargon term="pioneers">');
    expect(read("../onboarding/SetupWizard.tsx")).toContain('jargonText("mempalace")');
  });
});
