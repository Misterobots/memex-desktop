// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

const { activeSession } = vi.hoisted(() => ({ activeSession: vi.fn(() => null) }));
vi.mock("../../lib/store", () => ({ useStore: (select?: (s: unknown) => unknown) => { const s = { activeSession }; return select ? select(s) : s; } }));
vi.mock("../chat/ConversationPane", () => ({ ConversationPane: () => <div /> }));
vi.mock("../layout/InputBar", () => ({ InputBar: () => <div /> }));
vi.mock("../scheduled/ScheduledTasks", () => ({ ScheduledTasks: () => <div /> }));

import { GoalsView } from "./GoalsView";

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe("GoalsView navigation", () => {
  it("exposes Threads and Schedules as one selected-state button group", () => {
    render(<GoalsView />);
    const group = screen.getByRole("group", { name: "Routine views" });
    const threads = screen.getByRole("button", { name: "Threads" });
    const schedules = screen.getByRole("button", { name: "Schedules" });
    expect(group.contains(threads)).toBe(true);
    expect(threads.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(schedules);
    expect(schedules.getAttribute("aria-pressed")).toBe("true");
    expect(threads.getAttribute("aria-pressed")).toBe("false");
  });
});
