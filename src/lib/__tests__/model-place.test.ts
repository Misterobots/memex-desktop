import { describe, expect, it } from "vitest";
import { modelPlace } from "../model-location";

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
