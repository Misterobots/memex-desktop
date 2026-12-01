import { afterEach, describe, expect, it, vi } from "vitest";
import { GauntletHandoffStore, type GauntletHandoff } from "../gauntlet-handoff-store";
import { GauntletWorkItemSync } from "../gauntlet-work-items";

const files = new Map<string, string>();
vi.mock("node:fs", () => ({
  existsSync: (path: string) => files.has(path),
  readFileSync: (path: string) => files.get(path) ?? "",
  appendFileSync: (path: string, data: string) => files.set(path, `${files.get(path) ?? ""}${data}`),
  writeFileSync: (path: string, data: string) => files.set(path, data),
}));
vi.mock("node:path", () => ({ join: (...parts: string[]) => parts.join("/") }));
let uuid = 0;
vi.mock("node:crypto", () => ({ randomUUID: () => `handoff-${++uuid}` }));

const DIR = "C:/ud";
const effort = { model: "qwen3:14b", outputDetail: "high" as const, reasoningSummary: "detailed" as const, reasoningEffort: "high" as const };
afterEach(() => { files.clear(); uuid = 0; vi.restoreAllMocks(); });

type Call = { url: string; body: Record<string, unknown>; headers: Record<string, string> };

function runtime(responses: Array<number | Error>) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: JSON.parse(String(init.body)), headers: init.headers as Record<string, string> });
    const next = responses.length ? responses.shift()! : 200;
    if (next instanceof Error) throw next;
    return { ok: next < 300, status: next, json: async () => ({ migrated: {}, already: {}, skipped: [], failed: {}, item_id: "i1" }) } as Response;
  });
  return { calls, fetchFn: fetchFn as unknown as typeof fetch };
}

function setup(responses: Array<number | Error> = []) {
  const store = new GauntletHandoffStore(DIR);
  const rt = runtime(responses);
  const sync = new GauntletWorkItemSync({
    userData: DIR, runtimeUrl: () => "http://localhost:8008/", uid: () => "alice", packets: () => store.list(),
    fetchFn: rt.fetchFn, baseDelayMs: 0, sleep: async () => {},
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
  return { store, sync, ...rt };
}

const make = (store: GauntletHandoffStore): GauntletHandoff =>
  store.create({ sessionId: "s1", role: "coordinator", goal: "Build login", qualityBar: "a11y", effort });

describe("GauntletWorkItemSync", () => {
  it("migrates the JSONL once, with the owner header, then skips on the next start", async () => {
    const { store, sync, calls } = setup();
    make(store);
    await sync.migrate();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("http://localhost:8008/api/v1/work-items/gauntlet/import");
    expect(calls[0].headers["X-authentik-uid"]).toBe("alice");
    expect((calls[0].body.packets as GauntletHandoff[])[0].goal).toBe("Build login");
    expect(sync.status().migrated).toBe(true);
    await sync.migrate();
    expect(calls).toHaveLength(1);
  });

  it("does not write the marker when the runtime is unreachable, so the next start retries", async () => {
    const { store, sync, calls } = setup([new Error("ECONNREFUSED"), new Error("ECONNREFUSED"), new Error("ECONNREFUSED")]);
    make(store);
    const status = await sync.migrate();
    expect(calls).toHaveLength(3);
    expect(status.migrated).toBe(false);
    expect(status.lastError).toContain("ECONNREFUSED");
  });

  it("sends each status change, retrying a transient failure", async () => {
    const { store, sync, calls } = setup([200, 503, 200]);
    await sync.migrate();
    const packet = make(store);
    store.onStatusChange((record) => { void sync.sync(record); });
    store.accept(packet.id, "desktop coordinator");
    await vi.waitFor(() => expect(calls).toHaveLength(3));
    expect(calls.slice(1).every((call) => call.url.endsWith("/gauntlet/sync"))).toBe(true);
    expect((calls[2].body.packet as GauntletHandoff).status).toBe("accepted");
    expect(sync.status().pending).toEqual([]);
  });

  it("keeps a packet that could not be sent and re-sends its latest status at the next start", async () => {
    const { store, sync, calls } = setup([200, 500, 500, 500]);
    await sync.migrate();
    const packet = make(store);
    store.accept(packet.id, "desktop coordinator");
    expect(await sync.sync(store.get(packet.id)!)).toBe(false);
    expect(sync.status()).toEqual(expect.objectContaining({ pending: [packet.id], lastError: expect.stringContaining("500") }));
    await sync.migrate();
    expect((calls.at(-1)!.body.packet as GauntletHandoff).status).toBe("accepted");
    expect(sync.status().pending).toEqual([]);
  });

  it("does not retry a request the runtime rejected as bad", async () => {
    const { store, sync, calls } = setup([200, 400]);
    await sync.migrate();
    expect(await sync.sync(make(store))).toBe(false);
    expect(calls).toHaveLength(2);
  });

  it("the store notifies on create and on status changes only", () => {
    const store = new GauntletHandoffStore(DIR);
    const seen: string[] = [];
    store.onStatusChange((record) => seen.push(record.status));
    const packet = make(store);
    store.patch(packet.id, { nextAction: "no status change" });
    store.accept(packet.id, "me");
    expect(seen).toEqual(["ready", "accepted"]);
  });
});
