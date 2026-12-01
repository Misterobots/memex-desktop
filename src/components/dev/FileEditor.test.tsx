// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { FileEditor } from "./FileEditor";
import { NotebookEditor } from "./NotebookEditor";
import { parseNotebook, serializeNotebook } from "../../lib/notebook";
import { ipc } from "../../lib/ipc";
import { clearEditorBuffers, setEditorBuffer } from "../../lib/editorBufferStore";

vi.mock("../../lib/ipc", () => ({ ipc: { readFile: vi.fn(), writeFile: vi.fn(), stat: vi.fn() } }));
vi.mock("../../lib/desktop", () => ({ desktop: () => null }));
const path = "C:/fixture/example.txt";

beforeEach(() => {
  vi.resetAllMocks();
  clearEditorBuffers();
  localStorage.clear();
  vi.mocked(ipc.readFile).mockResolvedValue("original");
  vi.mocked(ipc.writeFile).mockResolvedValue(undefined);
  vi.mocked(ipc.stat).mockResolvedValue({ mtimeMs: 1, size: 8 } as Awaited<ReturnType<typeof ipc.stat>>);
  vi.spyOn(window, "confirm").mockReturnValue(false);
});
afterEach(() => { cleanup(); clearEditorBuffers(); vi.restoreAllMocks(); });

describe("editor save preserves external and local work", () => {
  it("restores an unsaved edit after memory is lost and warns if recovery writes fail", async () => {
    const first = render(<FileEditor path={path} onClose={() => {}} />);
    await screen.findByDisplayValue("original");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "recover me" } });
    first.unmount();
    clearEditorBuffers();
    render(<FileEditor path={path} onClose={() => {}} />);
    expect(await screen.findByDisplayValue("recover me")).toBeTruthy();
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota"); });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "newer edit" } });
    expect(screen.getByRole("alert").textContent).toContain("Latest edits could not");
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("newer edit");
  });

  it("ignores a slow read from a previously selected file", async () => {
    let resolveOld!: (text: string) => void;
    vi.mocked(ipc.readFile).mockImplementation(p => p === path ? new Promise(resolve => { resolveOld = resolve; }) : Promise.resolve("second file"));
    const view = render(<FileEditor path={path} onClose={() => {}} />);
    view.rerender(<FileEditor path="C:/fixture/second.txt" onClose={() => {}} />);
    await screen.findByDisplayValue("second file");
    await act(async () => resolveOld("late first file"));
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("second file");
  });

  it("recovers notebook cells and guards their saved baseline", async () => {
    const raw = JSON.stringify({ nbformat: 4, nbformat_minor: 5, metadata: {}, cells: [{ cell_type: "code", source: ["old"], metadata: {}, outputs: [], execution_count: null }] });
    const original = serializeNotebook(parseNotebook(raw));
    const edited = serializeNotebook(parseNotebook(raw.replace('"old"', '"recovered cell"')));
    setEditorBuffer("C:/fixture/test.ipynb", { content: edited, original });
    clearEditorBuffers();
    vi.mocked(ipc.readFile).mockResolvedValue(raw.replace('"old"', '"external"'));
    render(<NotebookEditor path="C:/fixture/test.ipynb" onClose={() => {}} />);
    expect(await screen.findByDisplayValue("recovered cell")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledOnce());
    expect(ipc.writeFile).not.toHaveBeenCalled();
  });

  it("checks an external change before the polling timer can notice it", async () => {
    render(<FileEditor path={path} onClose={() => {}} />);
    await screen.findByDisplayValue("original");
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "local edit" } });
    vi.mocked(ipc.readFile).mockResolvedValue("external edit");
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledOnce());
    expect(ipc.writeFile).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("local edit");
  });

  it("requires a decision for a cached buffer whose file changed while unmounted", async () => {
    setEditorBuffer(path, { content: "cached edit", original: "old disk" });
    vi.mocked(ipc.readFile).mockResolvedValue("new disk");
    render(<FileEditor path={path} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(window.confirm).toHaveBeenCalledOnce());
    expect(ipc.writeFile).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(ipc.writeFile).toHaveBeenCalledWith(path, "cached edit"));
  });

  it("keeps the editor available and refuses to write when the disk check fails", async () => {
    setEditorBuffer(path, { content: "recoverable edit", original: "original" });
    vi.mocked(ipc.readFile).mockRejectedValue(new Error("File unavailable"));
    render(<FileEditor path={path} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("File unavailable"));
    expect(ipc.writeFile).not.toHaveBeenCalled();
    expect((screen.getByRole("textbox") as HTMLTextAreaElement).value).toBe("recoverable edit");
  });

  it("saves against an unchanged baseline without a conflict prompt", async () => {
    setEditorBuffer(path, { content: "local edit", original: "original" });
    render(<FileEditor path={path} onClose={() => {}} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(ipc.writeFile).toHaveBeenCalledWith(path, "local edit"));
    expect(window.confirm).not.toHaveBeenCalled();
  });
});
