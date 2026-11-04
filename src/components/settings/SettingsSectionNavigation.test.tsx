// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SettingsSectionNavigation, settingsSectionId } from "./SettingsSectionNavigation";

afterEach(cleanup);

describe("SettingsSectionNavigation", () => {
  it("offers direct anchors to named settings sections including Decomp", () => {
    render(<SettingsSectionNavigation />);
    fireEvent.click(screen.getByText("Jump to a setting"));
    expect(screen.getByRole("navigation", { name: "Settings sections" }).querySelector('a[href="#settings-decomp-wtf-agents"]')).toBeTruthy();
    expect(settingsSectionId("GitHub — Pull Requests")).toBe("settings-github-pull-requests");
  });
});
