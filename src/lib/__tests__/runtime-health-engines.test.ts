import { describe, expect, it } from "vitest";
import { describeHealth } from "../runtime-health";

const ollama = (c: Parameters<typeof describeHealth>[0]) => describeHealth(c, {}).services.find((s) => s.id === "ollama")!;

describe("describeHealth: Local models across engines", () => {
  it("is available through a GPU lane and says which engine answered", () => {
    const svc = ollama({
      agentRuntime: "connected", mempalace: "connected", ollama: "connected",
      ollamaDetail: { ollamaVia: "RTX 5060 Ti · GPU lane", ollamaFix: "", ollamaSuggestStart: false },
    });
    expect(svc.state).toBe("connected");
    expect(svc.summary).toContain("Ollama: RTX 5060 Ti · GPU lane");
    expect(svc.fix).toBe("");
  });

  it("only tells the user to start Ollama when the main process found no engine / none answering", () => {
    const none = ollama({ agentRuntime: "connected", mempalace: "connected", ollama: "disconnected" });
    expect(none.fix).toMatch(/Start Ollama/);
    const laneDown = ollama({
      agentRuntime: "connected", mempalace: "connected", ollama: "disconnected",
      ollamaDetail: { ollamaFix: "RTX 5060 Ti · GPU lane isn't responding. Open Settings → GPU lanes to start it, then choose Check connection." },
    });
    expect(laneDown.fix).toContain("Settings → GPU lanes");
    expect(laneDown.fix).not.toMatch(/Start Ollama/);
  });
});
