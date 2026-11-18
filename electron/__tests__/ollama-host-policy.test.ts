import { describe, expect, it } from "vitest";
import { allowedRemoteOllama, isLocalOllamaUrl, ollamaUrlPermitted } from "../ollama-host-policy";
import { buildHarnessEnv } from "../harness-env";
import { deriveRoutingFromProfile } from "../routing-config";

const HERE = ["192.168.2.101"];

describe("Memex's Ollama stays on this machine", () => {
  it("treats loopback and this machine's own IPs as local, other machines as remote", () => {
    for (const url of ["http://localhost:11434", "http://127.0.0.1:55408", "http://[::1]:11434", "http://192.168.2.101:11434"]) {
      expect(isLocalOllamaUrl(url, HERE)).toBe(true);
    }
    expect(isLocalOllamaUrl("http://192.168.2.103:11434", HERE)).toBe(false);
  });

  it("allows a remote Ollama only from an engine explicitly marked allowRemote", () => {
    const allowed = allowedRemoteOllama({
      inherited: { kind: "ollama", baseUrl: "http://192.168.2.103:11434" },
      chosen: { kind: "ollama", baseUrl: "http://192.168.2.110:11434", allowRemote: true },
    });
    expect(allowed).toEqual(["http://192.168.2.110:11434"]);
    expect(ollamaUrlPermitted("http://192.168.2.103:11434", HERE, allowed)).toBe(false);
    expect(ollamaUrlPermitted("http://192.168.2.110:11434/", HERE, allowed)).toBe(true);
  });

  it("does not hand a profile's remote Ollama to the harness", () => {
    const profile = { agentRuntime: "", mempalace: "", ollama: "http://192.168.2.103:11434" };
    const env = buildHarnessEnv(profile, { localHosts: HERE });
    expect(env.OLLAMA_HOST).toBeUndefined();
    expect(env.MEMEX_LOCAL_HOSTS).toBe("192.168.2.101");
    expect(buildHarnessEnv({ ...profile, ollama: "http://192.168.2.101:11434" }, { localHosts: HERE }).OLLAMA_HOST).toBe("http://192.168.2.101:11434");
    const optedIn = buildHarnessEnv(profile, { localHosts: HERE, allowedOllamaHosts: ["http://192.168.2.103:11434"] });
    expect(optedIn.OLLAMA_HOST).toBe("http://192.168.2.103:11434");
    expect(optedIn.MEMEX_ALLOWED_OLLAMA_HOSTS).toBe("http://192.168.2.103:11434");
  });

  it("never derives the default engine from another machine's address", () => {
    expect(deriveRoutingFromProfile({ ollama: "http://192.168.2.103:11434" }, HERE).engines.ollama.baseUrl).toBe("http://localhost:11434");
    expect(deriveRoutingFromProfile({ ollama: "http://192.168.2.101:11434" }, HERE).engines.ollama.baseUrl).toBe("http://192.168.2.101:11434");
  });
});
