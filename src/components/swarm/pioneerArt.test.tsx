// @vitest-environment jsdom
/**
 * Pins the Pioneer art mapping to the originator's roster (verified
 * 2026-10-03): seven seats, labels per ROUTING_ROWS, persona titles ONLY
 * where WORKER_PIONEERS actually has a pool — coordinator's stays bare.
 * If the runtime roster drifts, this test fails before the UI lies.
 */
import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { PIONEER_SEATS, PioneerEmblem } from "./pioneerArt";

describe("pioneerArt", () => {
  it("is exactly the seven verified seats, labels included", () => {
    expect(PIONEER_SEATS.map(s => `${s.key}:${s.label}`)).toEqual([
      "coordinator:Coordinator",
      "coder:Coder",
      "architect:Architect",
      "researcher:Researcher",
      "analyst:Analyst",
      "verifier:Verifier",
      "devops:DevOps",
    ]);
  });

  it("personas mirror WORKER_PIONEERS pools[0]; coordinator has none and invents none", () => {
    const personas = Object.fromEntries(PIONEER_SEATS.map(s => [s.key, s.persona ?? null]));
    expect(personas).toEqual({
      coordinator: null, // agents/coordination/pioneers.py has no coordinator pool
      coder: "Knuth",
      architect: "Babbage",
      researcher: "Shannon",
      analyst: "Codd",
      verifier: "Hoare",
      devops: "Cerf",
    });
  });

  it("renders an accessible emblem per seat; persona appears in the title only when real", () => {
    for (const s of PIONEER_SEATS) {
      render(<PioneerEmblem seat={s.key} />);
      const svg = screen.getByTestId(`pioneer-emblem-${s.key}`);
      expect(svg.querySelector("path, circle")).toBeTruthy();
      const expected = s.persona ? `${s.label} · ${s.persona}` : s.label;
      expect(svg.getAttribute("aria-label")).toBe(expected);
    }
  });

  it("an unknown seat degrades to a neutral marker, never a wrong persona", () => {
    render(<PioneerEmblem seat="bard" />);
    const svg = screen.getByTestId("pioneer-emblem-bard");
    expect(svg.getAttribute("aria-label")).toBe("bard");
  });
});
