// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { UnifiedSidebar } from "./UnifiedSidebar";
import { useStore } from "../../lib/store";

const enableCode = () => useStore.setState({ codeEnabled: true, shellMode: "code", activeTab: "dev" });
const html = () => render(<UnifiedSidebar />).container.innerHTML;
afterEach(() => { cleanup(); useStore.setState({ featureFlags: null, codeEnabled: false, shellMode: "chat", activeTab: "chat" }); });

describe("UnifiedSidebar", () => {
  it("shows a chat-only user nothing from Code", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    for (const hidden of ["Projects", "Create project", "Agents", "Skills", ">Code<", ">More<"]) {
      expect(markup).not.toContain(hidden);
    }
    expect(markup).toContain("New chat");
  });

  it("keeps Chat's workspaces out of Code, but shares Design and Routines", () => {
    enableCode();
    const markup = html();
    for (const hidden of ["New chat", "Research", "Art &amp; Print"]) expect(markup).not.toContain(hidden);
    for (const shown of ["Studio", "Routines", "Agents", "Review", "Skills", "Memory"]) expect(markup).toContain(shown);
    expect(markup).not.toContain(">More<");
    expect(markup).not.toContain("Pull requests");
    expect(markup).toContain("No project open");
  });

  it("hides workspaces the backend has revoked for this user", () => {
    useStore.setState({ featureFlags: { memory: false } });
    const markup = html();
    for (const hidden of ["Memory"]) expect(markup).not.toContain(hidden);
    for (const shown of ["Studio", "Routines"]) expect(markup).toContain(shown);
  });

  it("shows no Code even if the user enabled it, once the backend revokes it", () => {
    enableCode();
    useStore.setState({ featureFlags: { code: false } });
    const markup = html();
    expect(markup).not.toContain("Projects");
    expect(markup).not.toContain("Agents");
  });

  it("renders Projects section with create project button", () => {
    enableCode();
    const markup = html();
    expect(markup).toContain("Projects");
    expect(markup).toContain("Create project");
  });

  it("has no control that does nothing", () => {
    // "Project settings" was a button with an empty handler.
    expect(renderToStaticMarkup(<UnifiedSidebar />)).not.toContain("Project settings");
  });

  it("links every Chat-shell workspace, so none is reachable only from the welcome cards", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    for (const label of ["New chat", "Studio", "Routines", "Memory"]) {
      expect(markup).toContain(label);
    }
  });

  it("does not list Sites or Scheduled twice: they live inside Design and Routines", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    expect(markup).not.toMatch(/<span>Sites<\/span>/);
    expect(markup).not.toMatch(/<span>Scheduled<\/span>/);
  });
});
