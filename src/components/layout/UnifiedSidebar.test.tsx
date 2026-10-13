import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UnifiedSidebar } from "./UnifiedSidebar";

describe("UnifiedSidebar", () => {
  it("renders Projects section with create project button", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    expect(markup).toContain("Projects");
    expect(markup).toContain("Create project");
  });

  it("has no control that does nothing", () => {
    // "Project settings" was a button with an empty handler.
    expect(renderToStaticMarkup(<UnifiedSidebar />)).not.toContain("Project settings");
  });

  it("links every Chat-shell workspace, so none is reachable only from the welcome cards", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    for (const label of ["New chat", "Research", "Design", "Art &amp; Print", "Routines", "Memory"]) {
      expect(markup).toContain(label);
    }
  });

  it("does not list Sites or Scheduled twice: they live inside Design and Routines", () => {
    const markup = renderToStaticMarkup(<UnifiedSidebar />);
    expect(markup).not.toMatch(/<span>Sites<\/span>/);
    expect(markup).not.toMatch(/<span>Scheduled<\/span>/);
  });
});
