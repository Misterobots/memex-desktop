// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CODE_MODES, InputBar } from "../../components/layout/InputBar";
import { SessionList } from "../../components/sidebar/SessionList";
import { DiffReviewModal } from "../../components/shared/DiffReviewModal";
import { CommandPalette } from "../../components/shared/CommandPalette";
import { ShortcutCapture } from "../../components/settings/ShortcutCapture";
import { MessageOutputs } from "../../components/chat/MessageOutputs";
import { ScheduledTasks } from "../../components/scheduled/ScheduledTasks";
import { useStore } from "../store";
import { streamChat, type StreamOptions } from "../sse-stream";
import { createTrigger, listTriggers, resumeTrigger } from "../trigger-api";

vi.mock("../sse-stream", () => ({ streamChat: vi.fn(), runRoleModels: async () => ({}), runRoleRoutes: async () => ({}) }));
vi.mock("../conv-sync", () => ({ pushSession: vi.fn(), deleteRemoteSession: vi.fn(), archiveRemoteSession: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../../components/layout/ModelPickerPopover", () => ({ ModelPickerPopover: () => null }));
vi.mock("../../components/layout/ContextMeter", () => ({ ContextMeter: () => null }));
vi.mock("../trigger-api", () => ({ listTriggers: vi.fn(), createTrigger: vi.fn(), pauseTrigger: vi.fn(), resumeTrigger: vi.fn(), deleteTrigger: vi.fn() }));

let stop = vi.fn<() => void>();
beforeEach(() => {
  vi.clearAllMocks();
  delete window.memex;
  localStorage.clear();
  useStore.setState({ sessions: [], activeSessionIds: {}, workspaceDisplayModes: {}, workspaceRunPreferences: {}, workspaceDrafts: {}, streamingSessions: {}, stopStreams: {}, activeTab: "chat", mode: "chat", selectedModel: "qwen3:14b" });
  stop = vi.fn<() => void>();
  vi.mocked(streamChat).mockReturnValue(stop);
  vi.mocked(listTriggers).mockResolvedValue({ status: 200, triggers: [] });
});
afterEach(cleanup);

describe("desktop parity interaction contracts (mocked runtime)", () => {
  it("shows Collective while sending/storing legacy swarm and stops the owning stream", async () => {
    const user = userEvent.setup();
    render(<InputBar lockMode="swarm" experience="code" workspaceKey="C:/alpha" />);
    expect(screen.getByText("Collective")).toBeTruthy();
    await user.selectOptions(screen.getByRole("combobox", { name: "Output detail" }), "high");
    await user.selectOptions(screen.getByRole("combobox", { name: "Work history detail" }), "detailed");
    await user.selectOptions(screen.getByRole("combobox", { name: "Reasoning effort" }), "high");
    await user.type(screen.getByRole("textbox"), "Build a local example{enter}");
    const request = vi.mocked(streamChat).mock.calls[0][0];
    expect(request).toMatchObject({ mode: "swarm", style: "explanatory", modeFlags: { swarm_mode: true, research_mode: true, ultrathink_mode: true }, workspaceKey: "C:/alpha" });
    const session = useStore.getState().activeSession("code", "C:/alpha")!;
    expect(session.displayMode).toBe("thought");
    expect(session.messages[0].mode).toBe("swarm");
    await user.click(screen.getByRole("button", { name: "Stop" }));
    expect(stop).toHaveBeenCalledOnce();
    expect(useStore.getState().streamingSessions[session.id]).toBe(false);
    expect(useStore.getState().activeSession("code", "C:/alpha")!.messages.at(-1)!.events.at(-1)!.data?.type).toBe("cancelled");
  });

  it("continues the previous Collective as a debate instead of starting fresh research", async () => {
    useStore.setState({
      sessions: [{
        id: "collective-session", title: "Perspectives", experience: "code", workspaceKey: "C:/alpha", createdAt: 1,
        messages: [{
          id: "collective-answer", role: "assistant", content: "Perspective matrix complete", timestamp: 2,
          mode: "swarm", events: [{ type: "status", content: "Collective ready", data: { coordination_id: "coord-12345678" } }],
        }],
      }],
      activeSessionIds: { "code:C:/alpha": "collective-session" },
    });
    const user = userEvent.setup();
    render(<InputBar lockMode="swarm" experience="code" workspaceKey="C:/alpha" />);
    await user.type(screen.getByRole("textbox"), "Debate it out: resolve the cost disagreement{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0]).toMatchObject({
      mode: "swarm",
      collectiveDebate: {
        parentCoordinationId: "coord-12345678",
        focus: "resolve the cost disagreement",
      },
    });
  });

  it("makes Gauntlet available in Code, requires its quality bar, and serializes Collective orchestration", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="swarm" />);
    await user.click(screen.getByTitle("Select mode"));
    await user.click(screen.getByText("Gauntlet"));
    await user.type(screen.getByRole("textbox", { name: "" }), "Create a product page{enter}");
    expect(streamChat).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("named, fetchable reference");
    await user.type(screen.getByRole("textbox", { name: "Gauntlet quality bar" }), "Stripe's pricing page");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(vi.mocked(streamChat).mock.calls[0][0]).toMatchObject({
      mode: "gauntlet", gauntletBar: "Stripe's pricing page", modeFlags: { swarm_mode: true, gauntlet_mode: true },
    });
  });

  it("defaults the Code composer to a standard Code turn that asks for no orchestrator", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" extraFlags={{ dev_mode: true }} />);
    expect(screen.getByTitle("Select mode").textContent).toContain("Code");
    await user.type(screen.getByRole("textbox"), "Rename the resolver module and update its imports{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0]).toMatchObject({ mode: "code", modeFlags: { dev_mode: true } });
  });

  it("lists the orchestrators beside Code instead of replacing it", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" />);
    await user.click(screen.getByTitle("Select mode"));
    expect(screen.getByText("Coordinator researches through multiple Pioneer perspectives, then reconciles them")).toBeTruthy();
    expect(screen.getByText("Pioneer builders and critics iterate against a quality bar")).toBeTruthy();
    expect(screen.queryByText("Single-pass web/doc research & synthesis")).toBeNull();
  });

  it("runs Collective with both the coordinator and research flags from the Code workspace", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" extraFlags={{ dev_mode: true }} />);
    await user.click(screen.getByTitle("Select mode"));
    await user.click(screen.getByText("Coordinator researches through multiple Pioneer perspectives, then reconciles them"));
    await user.type(screen.getByRole("textbox"), "How should the gateway be rate-limited?{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0]).toMatchObject({
      mode: "swarm", modeFlags: { dev_mode: true, swarm_mode: true, research_mode: true },
    });
  });

  it("states when a slash command selects a pipeline this workspace does not offer", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" />);
    await user.type(screen.getByRole("textbox"), "/research");
    await user.tab();
    const notice = await screen.findByText(/\/research selects Research/);
    expect(notice.textContent).toContain("the mode shown stays Code");
    expect(screen.getByTitle("Select mode").textContent).toContain("Code");
  });

  it("keeps the selected model when Product Design or Sites locks design mode", async () => {
    useStore.setState({ selectedModel: "gemma3:12b" });
    const user = userEvent.setup();
    render(<InputBar lockMode="design" experience="sites" />);
    await user.type(screen.getByRole("textbox"), "Create a responsive launch page{enter}");

    const request = vi.mocked(streamChat).mock.calls[0][0];
    const siteSession = useStore.getState().activeSession("sites");
    expect(request).toMatchObject({
      mode: "design",
      model: "gemma3:12b",
      modeFlags: { design_mode: true },
    });
    expect(request.sessionId).toBe(siteSession?.id);
  });

  it("keeps ordinary Routines prompts on the conversational route", async () => {
    const user = userEvent.setup();
    render(<InputBar experience="goals" lockMode="chat" lockModeLabel="Routine" />);
    await user.type(screen.getByRole("textbox"), "Prepare a repeatable checklist{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0]).toMatchObject({
      skill: "general",
      mode: "chat",
    });
  });

  it("keeps Shift+Enter as a newline and allows another send after stream failure", async () => {
    const user = userEvent.setup();
    render(<InputBar />);
    const input = screen.getByRole("textbox");
    await user.type(input, "First{Shift>}{Enter}{/Shift}Second");
    expect(streamChat).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Send" }));
    const request = vi.mocked(streamChat).mock.calls[0][0] as StreamOptions;
    expect(request.messages.at(-1)!.content).toBe("First\nSecond");
    act(() => request.onError(new Error("Test transport failure")));
    await user.type(input, "Retry explicitly{enter}");
    expect(streamChat).toHaveBeenCalledTimes(2);
  });

  it("keeps unsent Code drafts isolated when switching projects", async () => {
    const user = userEvent.setup();
    const view = render(<InputBar experience="code" workspaceKey="C:/alpha" />);
    await user.type(screen.getByRole("textbox"), "alpha draft");
    view.rerender(<InputBar experience="code" workspaceKey="C:/beta" />);
    expect(screen.getByRole("textbox")).toHaveProperty("value", "");
    view.rerender(<InputBar experience="code" workspaceKey="C:/alpha" />);
    await waitFor(() => expect(screen.getByRole("textbox")).toHaveProperty("value", "alpha draft"));
  });

  it("restores the Gauntlet request and quality bar with its project scope", async () => {
    const user = userEvent.setup();
    const view = render(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" />);
    await user.click(screen.getByTitle("Select mode"));
    await user.click(screen.getByText("Pioneer builders and critics iterate against a quality bar"));
    await user.type(screen.getByPlaceholderText("Message Memex…"), "Build the acceptance panel");
    await user.type(screen.getByRole("textbox", { name: "Gauntlet quality bar" }), "No overlap at 900 x 600");

    view.rerender(<InputBar experience="code" workspaceKey="C:/beta" modeOptions={CODE_MODES} defaultMode="code" />);
    expect(screen.getByPlaceholderText("Message Memex…")).toHaveProperty("value", "");
    view.rerender(<InputBar experience="code" workspaceKey="C:/alpha" modeOptions={CODE_MODES} defaultMode="code" />);

    await waitFor(() => {
      expect(screen.getByPlaceholderText("Message Memex…")).toHaveProperty("value", "Build the acceptance panel");
      expect(screen.getByRole("textbox", { name: "Gauntlet quality bar" })).toHaveProperty("value", "No overlap at 900 x 600");
    });
    expect(vi.mocked(streamChat)).not.toHaveBeenCalled();
  });

  it("sends only the remaining bounded text attachments and records safe message metadata", async () => {
    const openFiles = vi.fn().mockResolvedValue(["C:/notes/brief.md", "C:/notes/data.json"]);
    const stat = vi.fn()
      .mockResolvedValueOnce({ mtimeMs: 1, size: 12 })
      .mockResolvedValueOnce({ mtimeMs: 1, size: 7 });
    const readFile = vi.fn()
      .mockResolvedValueOnce("first brief")
      .mockResolvedValueOnce('{"a":1}');
    window.memex = { isDesktop: true, dialog: { openFiles }, fs: { stat, readFile } } as never;
    const user = userEvent.setup();
    render(<InputBar />);

    await user.click(screen.getByTitle("Attach"));
    await user.click(screen.getByText("Attach text files"));
    await waitFor(() => expect(screen.getByTestId("composer-attachments").textContent).toContain("brief.md"));
    expect(openFiles).toHaveBeenCalledWith({ title: "Attach text files", multiSelections: true });
    expect(readFile).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole("button", { name: "Remove data.json" }));
    await user.type(screen.getByRole("textbox"), "Use the attached brief{enter}");
    const request = vi.mocked(streamChat).mock.calls[0][0];
    expect(request.attachments).toEqual([expect.objectContaining({ name: "brief.md", mimeType: "text/markdown", size: 11 })]);
    expect(JSON.stringify(request.attachments)).not.toContain("C:/notes");
    const message = useStore.getState().activeSession()!.messages[0];
    expect(message.attachments).toEqual([{ name: "brief.md", mimeType: "text/markdown", size: 11 }]);
  });

  it("accepts an explicit explorer file-context request without attaching an editor selection implicitly", async () => {
    const stat = vi.fn().mockResolvedValue({ mtimeMs: 1, size: 12 });
    const readFile = vi.fn().mockResolvedValue("project brief");
    window.memex = { isDesktop: true, fs: { stat, readFile } } as never;
    const user = userEvent.setup();
    render(<InputBar experience="code" workspaceKey="C:/project" />);

    window.dispatchEvent(new CustomEvent("chat:attach-file", { detail: "C:/project/brief.md" }));
    await waitFor(() => expect(screen.getByTestId("composer-attachments").textContent).toContain("brief.md"));
    await user.type(screen.getByRole("textbox"), "Use this project brief{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0].attachments).toEqual([
      expect.objectContaining({ name: "brief.md", mimeType: "text/markdown", size: 13 }),
    ]);
    expect(readFile).toHaveBeenCalledWith("C:/project/brief.md");
  });

  it("sends bounded image context through the guarded binary bridge", async () => {
    const openFiles = vi.fn().mockResolvedValue(["C:/images/reference.png"]);
    const stat = vi.fn().mockResolvedValue({ mtimeMs: 1, size: 8 });
    const readFileBase64 = vi.fn().mockResolvedValue("cG5nZGF0YQ==");
    window.memex = { isDesktop: true, dialog: { openFiles }, fs: { stat, readFileBase64 }, api: { request: vi.fn().mockResolvedValue({ status: 200, body: JSON.stringify({ mode: "direct", detail: "Images handled directly by test model." }), headers: {} }) } } as never;
    const user = userEvent.setup();
    render(<InputBar />);

    await user.click(screen.getByTitle("Attach"));
    await user.click(screen.getByText("Attach images"));
    await waitFor(() => expect(screen.getByTestId("composer-attachments").textContent).toContain("reference.png"));
    expect(readFileBase64).toHaveBeenCalledWith("C:/images/reference.png");
    expect(document.querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,cG5nZGF0YQ==");
    await waitFor(() => expect(screen.getByText("Images handled directly by test model.")).toBeTruthy());
    await user.type(document.querySelector("textarea")!, "Use this image{enter}");
    expect(vi.mocked(streamChat).mock.calls[0][0].attachments).toEqual([
      { name: "reference.png", mimeType: "image/png", data: "cG5nZGF0YQ==", size: 8 },
    ]);
  });

  it("switches only scoped sessions without cancelling another thread's stream", async () => {
    const store = useStore.getState();
    const first = store.createSession("code", "C:/alpha");
    store.addMessage(first, { id: "first", role: "user", content: "Alpha first", events: [], timestamp: 1, mode: "swarm" });
    const second = store.createSession("code", "C:/alpha");
    store.addMessage(second, { id: "second", role: "user", content: "Alpha second", events: [], timestamp: 2, mode: "swarm" });
    const other = store.createSession("code", "C:/beta");
    store.setStreaming(second, true, stop);
    render(<SessionList experience="code" workspaceKey="C:/alpha" />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Alpha first" }));
    expect(store.activeSession("code", "C:/alpha")!.id).toBe(first);
    expect(store.activeSession("code", "C:/beta")!.id).toBe(other);
    expect(useStore.getState().streamingSessions[second]).toBe(true);
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps pinned conversations first and commits an explicit inline rename", async () => {
    const store = useStore.getState();
    const older = store.createSession("chat");
    const newer = store.createSession("chat");
    useStore.setState((state) => ({
      sessions: state.sessions.map((session) => {
        if (session.id === older) return { ...session, title: "Pinned history", updatedAt: 100 };
        if (session.id === newer) return { ...session, title: "Latest work", updatedAt: 200 };
        return session;
      }),
    }));
    useStore.getState().setSessionPinned(older, true);
    render(<SessionList />);

    const rows = Array.from(screen.getByTestId("session-list").querySelectorAll<HTMLButtonElement>("[data-session-row]"));
    expect(rows.map((row) => row.getAttribute("aria-label"))).toEqual(["Pinned history", "Latest work"]);
    await userEvent.setup().click(screen.getByRole("button", { name: "Rename conversation: Pinned history" }));
    const input = screen.getByRole("textbox", { name: "Rename conversation: Pinned history" });
    fireEvent.change(input, { target: { value: "  Decisions  " } });
    fireEvent.keyDown(input, { key: "Enter" });

    expect(useStore.getState().sessions.find((session) => session.id === older)?.title).toBe("Decisions");
    expect(useStore.getState().activeSession()?.id).toBe(newer);
  });

  it("requires distinct explicit approve/reject actions in diff review", async () => {
    const approve = vi.fn(), reject = vi.fn();
    render(<DiffReviewModal filePath="example.txt" oldContent="old" newContent="new" onApprove={approve} onReject={reject} />);
    expect(approve).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Reject" }));
    expect(reject).toHaveBeenCalledOnce();
    expect(approve).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole("button", { name: "Approve write" }));
    expect(approve).toHaveBeenCalledOnce();
  });

  it("captures shortcuts and lets Escape cancel rebinding", async () => {
    const change = vi.fn();
    render(<ShortcutCapture value="Control+K" onChange={change} />);
    const button = screen.getByRole("button");
    await userEvent.setup().click(button);
    fireEvent.keyDown(button, { key: "Escape" });
    expect(change).not.toHaveBeenCalled();
    await userEvent.setup().click(button);
    fireEvent.keyDown(button, { key: "j", ctrlKey: true, shiftKey: true });
    expect(change).toHaveBeenCalledWith("Control+Shift+J");
  });

  it("supports keyboard navigation and exposes the active command", async () => {
    useStore.setState({ codeEnabled: true });
    const user = userEvent.setup();
    render(<CommandPalette />);
    const input = screen.getByRole("textbox", { name: "Search conversations and commands" });
    const options = screen.getAllByRole("option");
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowDown}{End}");
    expect(screen.getAllByRole("option").at(-1)?.getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Home}");
    expect(screen.getAllByRole("option")[0].getAttribute("aria-selected")).toBe("true");
    await user.clear(input);
    await user.type(input, "Open Code");
    await user.keyboard("{Enter}");
    expect(useStore.getState().activeTab).toBe("dev");
    expect(useStore.getState().commandPaletteOpen).toBe(false);
  });

  it("returns focus to the palette opener when dismissed", async () => {
    const opener = document.createElement("button");
    opener.setAttribute("aria-label", "Open commands");
    document.body.appendChild(opener);
    opener.focus();
    useStore.setState({ commandPaletteOpen: true });
    function PaletteHarness() {
      return useStore((state) => state.commandPaletteOpen) ? <CommandPalette /> : null;
    }
    render(<PaletteHarness />);
    await userEvent.setup().keyboard("{Escape}");
    expect(document.activeElement).toBe(opener);
    opener.remove();
  });

  it("switches generated HTML between preview/source and expands its pane", async () => {
    const user = userEvent.setup();
    render(<MessageOutputs events={[{ type: "artifact", content: "", data: { type: "design_artifact", content: { filename: "test.html", html: "<h1>Preview test</h1>" } } }]} />);
    expect(screen.getByTitle("test.html preview").getAttribute("sandbox")).toBe("allow-scripts");
    await user.click(screen.getByRole("button", { name: "Source" }));
    expect(screen.queryByTitle("test.html preview")).toBeNull();
    expect(screen.getByText("<h1>Preview test</h1>")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Preview" }));
    await user.click(screen.getByRole("button", { name: "Expand preview" }));
    expect(screen.getByRole("button", { name: "Compact preview" }).getAttribute("aria-expanded")).toBe("true");
  });

  it("uses the native save dialog for HTML output when running in Desktop", async () => {
    const saveText = vi.fn().mockResolvedValue({ canceled: false, path: "C:/Users/Memex/Downloads/test.html" });
    window.memex = { isDesktop: true, dialog: { saveText } } as never;
    render(<MessageOutputs events={[{ type: "artifact", content: "", data: { type: "design_artifact", content: { filename: "test.html", html: "<h1>Native save</h1>" } } }]} />);
    await userEvent.setup().click(screen.getByRole("button", { name: "Download HTML" }));
    await waitFor(() => expect(saveText).toHaveBeenCalledWith("test.html", "<h1>Native save</h1>", "text/html"));
    expect(screen.getByRole("status").textContent).toContain("Saved C:/Users/Memex/Downloads/test.html.");
  });

  it("renders live audio, video, and downloadable file outputs without inventing a preview", () => {
    const event = (type: string, content: Record<string, unknown>) => ({ type: "artifact" as const, content: "", data: { type, content } });
    const { container } = render(<MessageOutputs events={[
      event("media_attachment", { filename: "voice.wav", mimeType: "audio/wav", url: "/delivered_artifacts/voice.wav", downloadUrl: "/delivered_artifacts/voice.wav?dl=1" }),
      event("media_attachment", { filename: "clip.mp4", mimeType: "video/mp4", url: "/delivered_artifacts/clip.mp4", downloadUrl: "/delivered_artifacts/clip.mp4?dl=1" }),
      event("artifact", { filename: "report.pdf", mimeType: "application/pdf", url: "/delivered_artifacts/report.pdf", downloadUrl: "/delivered_artifacts/report.pdf?dl=1" }),
    ]} />);
    expect(container.querySelector("audio")?.getAttribute("src")).toContain("/delivered_artifacts/voice.wav");
    expect(container.querySelector("video")?.getAttribute("src")).toContain("/delivered_artifacts/clip.mp4");
    expect(screen.getByText("Use Open / download to view this file.")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Open / download" })).toHaveLength(3);
  });

  it.each(["Daily", "Repeating", "One-time"])("serializes Collective schedules with both orchestration flags for %s", async (schedule) => {
    vi.mocked(createTrigger).mockResolvedValue({ status: 200 });
    const user = userEvent.setup();
    render(<ScheduledTasks />);
    await user.click(screen.getByRole("button", { name: "+ New scheduled task" }));
    await user.type(screen.getByPlaceholderText("Task name"), "QA only");
    await user.type(screen.getByPlaceholderText("Prompt to run when this fires…"), "Test prompt");
    await user.click(screen.getByRole("button", { name: schedule }));
    await user.click(screen.getByRole("checkbox", { name: "Run in Collective mode" }));
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(createTrigger).toHaveBeenCalledWith(expect.objectContaining({
      task_config: { prompt: "Test prompt", model: useStore.getState().selectedModel, swarm_mode: true, research_mode: true },
    }));
  });

  it("retries a failed schedule load and resumes only the selected schedule", async () => {
    vi.mocked(listTriggers).mockResolvedValueOnce({ status: 0, triggers: [] }).mockResolvedValue({ status: 200, triggers: [{ trigger_id: "qa", name: "QA", state: "paused", trigger_type: "interval", interval_seconds: 60, fire_count: 0, created_at: 0 }] });
    vi.mocked(resumeTrigger).mockResolvedValue(true);
    render(<ScheduledTasks />);
    await userEvent.setup().click(await screen.findByRole("button", { name: "Retry" }));
    await userEvent.setup().click(await screen.findByRole("button", { name: "Resume" }));
    await waitFor(() => expect(resumeTrigger).toHaveBeenCalledWith("qa"));
  });

  it("shows slash command menu with tooltips and autocompletes agent flows", async () => {
    const user = userEvent.setup();
    render(<InputBar />);
    const input = screen.getByRole("textbox");
    await user.type(input, "/flow");
    expect(screen.getByRole("listbox", { name: "Slash commands" })).toBeTruthy();
    expect(screen.getByText("/flow-blockout")).toBeTruthy();
    expect(screen.getByText("Blockout Flow")).toBeTruthy();
    expect(screen.getByText(/Rough, rapid first-pass draft/)).toBeTruthy();
    const blockoutButton = screen.getByRole("option", { name: /Blockout Flow/i });
    expect(blockoutButton.getAttribute("title")).toContain("Rough, rapid first-pass draft");

    await user.keyboard("{Enter}");
    expect(input).toHaveProperty("value", "/flow-blockout ");
    expect(screen.queryByRole("listbox", { name: "Slash commands" })).toBeNull();
  });
});
