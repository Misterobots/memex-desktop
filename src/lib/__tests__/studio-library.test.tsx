// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { libraryItems } from "../studio-library";
import { StudioView } from "../../components/views/StudioView";
import { useStore } from "../store";
import type { ChatMessage, ExperienceId, Session } from "../../types/memex";

const artifact = (filename: string, extra: Record<string, unknown> = {}) => ({
  type: "message" as const, content: "",
  data: { type: "design_artifact", content: { filename, html: "<p>hello</p>", ...extra } },
});
const message = (id: string, timestamp: number, events: ChatMessage["events"], role: ChatMessage["role"] = "assistant"): ChatMessage =>
  ({ id, role, content: "", events, timestamp, mode: "design" });
const session = (id: string, title: string, experience: ExperienceId, messages: ChatMessage[]): Session =>
  ({ id, title, experience, createdAt: 1, messages });

beforeEach(() => {
  localStorage.clear();
  useStore.setState({ studioKind: "prototype", featureFlags: null, sessions: [], activeSessionIds: {} });
});
afterEach(cleanup);

describe("Studio library", () => {
  it("collects what Studio made, newest first, and ignores other conversations and user messages", () => {
    const items = libraryItems([
      session("s1", "Landing page", "product_design", [message("m1", 100, [artifact("old.html")]), message("m2", 300, [artifact("new.html")])]),
      session("s2", "Poster", "design", [message("m3", 200, [{ type: "message", content: "", data: { type: "media_attachment", content: { filename: "p.png", url: "https://x.test/p.png", mimeType: "image/png" } } }])]),
      session("c1", "A chat", "chat", [message("m4", 400, [artifact("not-studio.html")])]),
      session("s3", "Mine", "sites", [message("m5", 500, [artifact("typed-by-user.html")], "user")]),
    ]);
    expect(items.map((i) => [i.name, i.type, i.sessionTitle])).toEqual([
      ["new.html", "Page", "Landing page"], ["p.png", "Image", "Poster"], ["old.html", "Page", "Landing page"],
    ]);
    expect(new Set(items.map((i) => i.id)).size).toBe(3);
  });
});

describe("Studio threads and library rail", () => {
  it("can start a new thread of the kind being made, and lists that kind's threads", () => {
    useStore.setState({ sessions: [session("s1", "Landing page", "product_design", [])] });
    render(<StudioView />);
    expect(screen.getByText("Landing page")).toBeTruthy();
    fireEvent.click(screen.getByText("New prototype"));
    expect(useStore.getState().sessions.filter((s) => s.experience === "product_design")).toHaveLength(2);
    fireEvent.click(screen.getByText("Site"));
    expect(screen.getByText("New site")).toBeTruthy();
    expect(screen.queryByText("Landing page")).toBeNull(); // sites have their own threads
  });

  it("shows the library, previews a result, and opens the thread that made it", () => {
    useStore.setState({
      sessions: [
        session("s1", "Landing page", "product_design", [message("m1", 100, [artifact("hero.html")])]),
        session("s2", "Other work", "product_design", []),
      ],
      activeSessionIds: { product_design: "s2" },
    });
    render(<StudioView />);
    fireEvent.click(screen.getByRole("tab", { name: "library" }));
    expect(screen.getByText("hero.html")).toBeTruthy();
    expect(screen.getByText(/Page · Landing page/)).toBeTruthy();
    fireEvent.click(screen.getByText("Preview"));
    expect(screen.getByTitle("hero.html preview")).toBeTruthy();
    fireEvent.click(screen.getByText("Open thread"));
    expect(useStore.getState().activeSession("product_design")?.id).toBe("s1");
    expect(screen.getByRole("tab", { name: "threads", selected: true })).toBeTruthy();
  });

  it("says so when nothing has been made, and the rail can be hidden", () => {
    render(<StudioView />);
    fireEvent.click(screen.getByRole("tab", { name: "library" }));
    expect(screen.getByText(/Nothing made yet/)).toBeTruthy();
    fireEvent.click(screen.getByText("Hide threads"));
    expect(screen.queryByLabelText("Studio threads and library")).toBeNull();
    expect(screen.getByText("Threads & library")).toBeTruthy();
  });
});
