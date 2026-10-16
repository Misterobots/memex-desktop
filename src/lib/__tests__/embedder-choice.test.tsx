// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { EmbedderChoice } from "../../components/settings/EmbedderChoice";

type Setting = { provider: "gemma" | "ollama"; model?: string };

function install(initial: Setting, status = "ready") {
  const setEmbedder = vi.fn(async (s: Setting) => ({ embedder: s, status: { state: status } }));
  (window as unknown as { memex: unknown }).memex = {
    harness: { getEmbedder: vi.fn(async () => initial), setEmbedder },
    engines: {
      list: async () => [{ id: "ollama", kind: "ollama" }, { id: "llama", kind: "llama.cpp" }],
      models: async (id: string) => id === "ollama"
        ? [{ model: "qwen3:14b" }, { model: "nomic-embed-text:latest" }, { model: "bge-m3" }]
        : [{ model: "should-not-appear-embed" }],
    },
  };
  return setEmbedder;
}
afterEach(() => { cleanup(); delete (window as unknown as { memex?: unknown }).memex; });

describe("Settings → Embeddings", () => {
  it("defaults to the bundled embedder, lists only embedding-looking Ollama models, and says Memory is fixed", async () => {
    install({ provider: "gemma" });
    render(<EmbedderChoice />);
    const select = (await screen.findByLabelText("Routing")) as HTMLSelectElement;
    await waitFor(() => expect([...select.options].map((o) => o.value)).toContain("ollama:bge-m3"));
    expect([...select.options].map((o) => o.value)).toEqual(["gemma", "ollama:bge-m3", "ollama:nomic-embed-text:latest", "__other__"]);
    expect(select.value).toBe("gemma");
    expect((screen.getByText("Apply") as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Memory keeps the model its stored memories were made with/)).toBeTruthy();
  });

  it("assigns an installed Ollama model and reports the runtime restart", async () => {
    const set = install({ provider: "gemma" });
    render(<EmbedderChoice />);
    const select = (await screen.findByLabelText("Routing")) as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBeGreaterThan(2));
    fireEvent.change(select, { target: { value: "ollama:bge-m3" } });
    expect(screen.getByText(/starts stricter/)).toBeTruthy();
    fireEvent.click(screen.getByText("Apply"));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ provider: "ollama", model: "bge-m3" }));
    expect((await screen.findByRole("status")).textContent).toContain("restarted");
    expect((screen.getByLabelText("Routing") as HTMLSelectElement).value).toBe("ollama:bge-m3");
  });

  it("accepts another Ollama model by name, but not an unusable one", async () => {
    const set = install({ provider: "gemma" });
    render(<EmbedderChoice />);
    fireEvent.change(await screen.findByLabelText("Routing"), { target: { value: "__other__" } });
    const input = screen.getByLabelText("Ollama embedding model");
    const apply = screen.getByText("Apply") as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "../../etc" } });
    expect(apply.disabled).toBe(true);
    fireEvent.change(input, { target: { value: "snowflake-arctic-embed" } });
    expect(apply.disabled).toBe(false);
    fireEvent.click(apply);
    await waitFor(() => expect(set).toHaveBeenCalledWith({ provider: "ollama", model: "snowflake-arctic-embed" }));
  });

  it("shows a saved Ollama choice and returns to the bundled one", async () => {
    const set = install({ provider: "ollama", model: "nomic-embed-text" }, "disabled");
    render(<EmbedderChoice />);
    const select = (await screen.findByLabelText("Routing")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("ollama:nomic-embed-text"));
    fireEvent.change(select, { target: { value: "gemma" } });
    fireEvent.click(screen.getByText("Apply"));
    await waitFor(() => expect(set).toHaveBeenCalledWith({ provider: "gemma" }));
    expect((await screen.findByRole("status")).textContent).toContain("next time the built-in runtime starts");
  });

  it("says it needs the desktop app without the bridge", () => {
    render(<EmbedderChoice />);
    expect(screen.getByText("Available in the desktop app.")).toBeTruthy();
  });
});
