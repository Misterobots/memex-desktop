// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { requestHelpPage } from "../../lib/wiki";
import { HelpView } from "./HelpView";

afterEach(cleanup);

describe("Help view", () => {
  it("opens on Welcome and follows links between pages", () => {
    render(<HelpView />);
    expect(screen.getByRole("heading", { level: 1, name: "Welcome to Memex" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("link", { name: "Install Memex and run the setup wizard" })[0]!);
    expect(screen.getByRole("heading", { level: 1, name: "Getting started" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Getting started" }).getAttribute("aria-current")).toBe("page");
  });

  it("opens the page the palette asked for, and the sidebar switches pages", () => {
    requestHelpPage("workflows");
    render(<HelpView />);
    expect(screen.getByRole("heading", { level: 1, name: "Workflows" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Troubleshooting" }));
    expect(screen.getByRole("heading", { level: 1, name: "Troubleshooting" })).toBeTruthy();
  });

  it("keeps outside links outside", () => {
    render(<HelpView />);
    fireEvent.click(screen.getByRole("button", { name: "Getting started" }));
    expect(screen.getByRole("link", { name: "Ollama" }).getAttribute("target")).toBe("_blank");
  });
});
