// @vitest-environment jsdom
/**
 * MEMEX_DECK_PLAN.md C1: the Agents section — list, create, open, duplicate, delete,
 * persistence. Runs on the localStorage backing of deck-client (no native bridge),
 * which serves the same contract and validation as the main-process store.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { AgentsView } from "./AgentsView";
import { loadCatalog } from "../../lib/catalog";
import { useStore } from "../../lib/store";

const weapon = loadCatalog().catalog!.items.weapon![0]!;

beforeEach(() => { localStorage.clear(); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); useStore.setState({ codeEnabled: false, featureFlags: null }); });

async function createAgent(name: string) {
  fireEvent.click(await screen.findByText("Create agent"));
  fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: name } });
  fireEvent.click(screen.getByText("Create", { selector: "button[type=submit]" }));
  await screen.findByLabelText("Agent intent"); // the editor opened on the new build
}

describe("AgentsView", () => {
  it("offers the Model Arena beside the builds, and drops it when the eval feature is revoked", async () => {
    useStore.setState({ codeEnabled: true, featureFlags: null });
    const view = render(<AgentsView />);
    fireEvent.click(await screen.findByRole("tab", { name: "Model Arena" }));
    expect(await screen.findByText("Model Arena is only available inside Memex Desktop.")).toBeTruthy();
    view.unmount();
    useStore.setState({ featureFlags: { eval: false } });
    render(<AgentsView />);
    expect(screen.queryByRole("tab", { name: "Model Arena" })).toBeNull();
  });

  it("the New domain expert template opens an expert on its Guidance tab", async () => {
    render(<AgentsView />);
    fireEvent.click(await screen.findByText("New domain expert"));
    fireEvent.change(screen.getByLabelText("Agent name"), { target: { value: "Tax adviser" } });
    fireEvent.click(screen.getByText("Create", { selector: "button[type=submit]" }));
    expect(await screen.findByLabelText("Charter")).toBeTruthy();
    expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    expect(screen.getByText("Add source")).toBeTruthy();
  });

  it("starts empty and says what to do", async () => {
    render(<AgentsView />);
    expect(await screen.findByText("No agents yet")).toBeTruthy();
  });

  it("creates an agent, opens it in the grid, and the edits are there after leaving and after a remount", async () => {
    const view = render(<AgentsView />);
    await createAgent("Scout");
    fireEvent.change(screen.getByLabelText("Agent intent"), { target: { value: "Finds things" } });
    fireEvent.click(screen.getByTestId(`pick-${weapon.id}`));
    expect(screen.getByText(/equipped 1\//)).toBeTruthy();
    fireEvent.click(screen.getByText("← Agents"));

    await screen.findByText("Scout");
    expect(screen.getByText("Finds things")).toBeTruthy();
    expect(screen.getByText(/equipped 1\//)).toBeTruthy();

    view.unmount();
    render(<AgentsView />); // a new session of the app
    expect(await screen.findByText("Scout")).toBeTruthy();
    expect(screen.getByText(/equipped 1\//)).toBeTruthy();
  });

  it("reopening a build restores its gear in the grid", async () => {
    render(<AgentsView />);
    await createAgent("Scout");
    fireEvent.click(screen.getByTestId(`pick-${weapon.id}`));
    fireEvent.click(screen.getByText("← Agents"));
    fireEvent.click(await screen.findByLabelText("Open Scout"));
    await screen.findByLabelText("Agent intent");
    expect(screen.getByTestId("tile-weapon").textContent).not.toBe("—");
  });

  it("duplicates into an independent build", async () => {
    render(<AgentsView />);
    await createAgent("Scout");
    fireEvent.click(screen.getByTestId(`pick-${weapon.id}`));
    fireEvent.click(screen.getByText("← Agents"));
    fireEvent.click(await screen.findByLabelText("Duplicate Scout"));
    await screen.findByText("Scout (copy)");
    expect(screen.getAllByText(/equipped 1\//)).toHaveLength(2);

    // Changing the copy leaves the original alone.
    fireEvent.click(screen.getByLabelText("Open Scout (copy)"));
    await screen.findByLabelText("Agent intent");
    fireEvent.click(screen.getByTestId("unequip-weapon"));
    fireEvent.click(screen.getByText("← Agents"));
    await screen.findByText("Scout");
    expect(screen.getAllByText(/equipped 1\//)).toHaveLength(1);
    expect(screen.getAllByText(/equipped 0\//)).toHaveLength(1);
  });

  it("deletes only after confirmation", async () => {
    render(<AgentsView />);
    await createAgent("Scout");
    fireEvent.click(screen.getByText("← Agents"));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(await screen.findByLabelText("Delete Scout"));
    expect(screen.getByText("Scout")).toBeTruthy();
    fireEvent.click(screen.getByLabelText("Delete Scout"));
    await waitFor(() => expect(screen.queryByText("Scout")).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(JSON.parse(localStorage.getItem("memex.deck.v1") ?? "{}")).toEqual({});
  });

  it("names a file it cannot read and leaves it alone", async () => {
    localStorage.setItem("memex.deck.v1", JSON.stringify({ broken: { format: "agent-build/9", id: "broken" } }));
    render(<AgentsView />);
    expect((await screen.findByRole("alert")).textContent).toMatch(/broken.*format/s);
    expect(JSON.parse(localStorage.getItem("memex.deck.v1")!)).toHaveProperty("broken");
  });
});
