import { describe, expect, it } from "vitest";
import { lanCandidates, loopbackCandidates, ollamaHosts, probeFirst } from "../service-probe";

const iface = (address: string, internal = false) => ({ address, family: "IPv4", internal }) as never;

describe("service-probe", () => {
  it("sweeps the /24 of each private interface, skipping self and loopback", () => {
    const urls = lanCandidates({ eth0: [iface("192.168.7.20")], lo: [iface("127.0.0.1", true)] }, 8200);
    expect(urls).toHaveLength(253);
    expect(urls).toContain("http://192.168.7.1:8200");
    expect(urls).not.toContain("http://192.168.7.20:8200");
    expect(urls.every((url) => url.startsWith("http://192.168.7."))).toBe(true);
  });

  it("does not sweep a public address", () => {
    expect(lanCandidates({ wan: [iface("8.8.8.8")] }, 8200)).toEqual([]);
  });

  it("returns the first responder and tolerates failures", async () => {
    const fetchFn = async (url: string) => {
      if (url.includes("192.168.7.9")) return { ok: true };
      if (url.includes("192.168.7.3")) throw new Error("refused");
      return { ok: false };
    };
    const found = await probeFirst({ candidates: lanCandidates({ eth0: [iface("192.168.7.20")] }, 8200), path: "/health", fetchFn });
    expect(found).toBe("http://192.168.7.9:8200");
  });

  it("returns null when nothing answers", async () => {
    expect(await probeFirst({ candidates: loopbackCandidates(8200), path: "/health", fetchFn: async () => ({ ok: false }) })).toBeNull();
  });

  it("builds Ollama hosts only from loopback and the user's own configuration", () => {
    const hosts = ollamaHosts({
      active: "http://box.local:11434/",
      profiles: [{ ollama: "http://box.local:11434" }, { ollama: "http://10.0.0.5:11434" }, {}],
      engines: { a: { kind: "ollama", baseUrl: "http://10.0.0.6:11434" }, b: { kind: "llama.cpp", baseUrl: "http://10.0.0.7:8080" } },
    });
    expect(hosts).toEqual([
      "http://box.local:11434", "http://[::1]:11434", "http://127.0.0.1:11434", "http://10.0.0.5:11434", "http://10.0.0.6:11434",
    ]);
  });

  it("with nothing configured, probes this machine only", () => {
    expect(ollamaHosts({})).toEqual(["http://[::1]:11434", "http://127.0.0.1:11434"]);
  });
});
