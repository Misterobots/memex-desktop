import { describe, expect, it } from "vitest";
import { hostKey, modelChipPlace, modelPlace } from "../model-location";

describe("modelPlace", () => {
  it("calls a model on this machine Local <engine>", () => {
    expect(modelPlace({ baseUrl: "http://[::1]:11434", engineKind: "ollama", engineLabel: "Ollama" })).toBe("Local Ollama");
    expect(modelPlace({ baseUrl: "http://127.0.0.1:8011", engineKind: "llama.cpp", engineLabel: "llama.cpp" })).toBe("Local llama.cpp");
  });

  it("names another host by its hostname", () => {
    expect(modelPlace({ baseUrl: "http://turing:11434", engineKind: "ollama", engineLabel: "Ollama" })).toBe("Turing Ollama");
    expect(modelPlace({ baseUrl: "http://lovelace.lan:11434", engineKind: "ollama" })).toBe("Lovelace Ollama");
  });

  it("names a host that is only an address by the lane's own label, or by the address", () => {
    expect(modelPlace({ baseUrl: "http://192.168.2.107:11434", engineKind: "ollama", engineLabel: "Turing" })).toBe("Turing Ollama");
    expect(modelPlace({ baseUrl: "http://192.168.2.107:11434", engineKind: "ollama", engineLabel: "Turing Ollama" })).toBe("Turing Ollama");
    expect(modelPlace({ baseUrl: "http://192.168.2.107:11434", engineKind: "ollama", engineLabel: "Ollama" })).toBe("192.168.2.107 Ollama");
  });

  it("names a provider row by its provider, and a row with no address by its engine", () => {
    expect(modelPlace({ gateway: "openrouter" })).toBe("openrouter");
    expect(modelPlace({ engineKind: "ollama" })).toBe("Ollama");
  });
});

describe("modelPlace with the runtime's host names", () => {
  const names = { "192.168.2.103": "Turing", ollama: "Lovelace" };

  it("prefers the runtime's name for a remote host over its address", () => {
    expect(modelPlace({ baseUrl: "http://192.168.2.103:11434", engineKind: "ollama", engineLabel: "Ollama" }, names)).toBe("Turing Ollama");
    expect(modelPlace({ baseUrl: "http://ollama:11434", engineKind: "ollama", engineLabel: "Ollama" }, names)).toBe("Lovelace Ollama");
  });

  it("still says Local for this machine, even if a name is known for it", () => {
    expect(modelPlace({ baseUrl: "http://[::1]:11434", engineKind: "ollama" }, { "::1": "Dell" })).toBe("Local Ollama");
  });

  it("falls back to the address when the runtime has no name for the host", () => {
    expect(modelPlace({ baseUrl: "http://192.168.2.50:11434", engineKind: "ollama", engineLabel: "Ollama" }, names)).toBe("192.168.2.50 Ollama");
  });

  it("matches hosts by address alone, ignoring scheme, port, brackets and case", () => {
    expect(hostKey("http://192.168.2.103:11434")).toBe("192.168.2.103");
    expect(hostKey("HTTP://Turing.LAN:11434/")).toBe("turing.lan");
    expect(hostKey("http://[::1]:11434")).toBe("::1");
    expect(hostKey("192.168.2.103")).toBe("192.168.2.103");
    expect(hostKey(undefined)).toBe("");
  });
});

describe("modelChipPlace", () => {
  it("says API for a gateway model", () => {
    expect(modelChipPlace({ gateway: "openrouter" })).toEqual({ text: "API", remote: false });
    expect(modelChipPlace(undefined, "openrouter")).toEqual({ text: "API", remote: false });
  });
  it("says which lane on this PC for a local engine", () => {
    expect(modelChipPlace({ baseUrl: "http://[::1]:11434", engineLabel: "GPU0" })).toEqual({ text: "GPU0, this PC", remote: false });
  });
  it("flags a remote engine with its host name", () => {
    expect(modelChipPlace({ baseUrl: "http://192.168.2.103:11434", engineLabel: "Ollama" }, null, { "192.168.2.103": "Turing" }))
      .toEqual({ text: "Ollama, Turing", remote: true });
  });
  it("shows nothing when the model's place is unknown", () => {
    expect(modelChipPlace(undefined)).toBeNull();
  });
});
