// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { runRoleNotices } from "../role-plan";

afterEach(() => { delete (window as unknown as { memex?: unknown }).memex; });

describe("runRoleNotices", () => {
  it("returns the fallback notices main produced", async () => {
    const notices = ["architect: engine 'x' isn't available — using your default m:1."];
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, routing: { runPlan: vi.fn(async () => ({ roleModels: {}, roleRoutes: {}, notices })) } };
    await expect(runRoleNotices()).resolves.toEqual(notices);
  });

  it("is empty on an older bridge, on a failing read, and without a bridge", async () => {
    await expect(runRoleNotices()).resolves.toEqual([]);
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, routing: {} };
    await expect(runRoleNotices()).resolves.toEqual([]);
    (window as unknown as { memex: unknown }).memex = { isDesktop: true, routing: { runPlan: async () => { throw new Error("x"); } } };
    await expect(runRoleNotices()).resolves.toEqual([]);
  });
});
