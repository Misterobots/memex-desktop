import { describe, expect, it } from "vitest";
import { SETTINGS_CATEGORIES, consumePendingSettingsSection, requestSettingsSection, searchSettingsSections, settingsSectionTitles } from "./settings-sections";
import { SETTINGS_SECTIONS } from "../components/settings/SettingsSectionNavigation";

describe("settings section metadata", () => {
  it("navigation index is derived from the categories, minus the admin-only section", () => {
    expect(SETTINGS_SECTIONS).toEqual(settingsSectionTitles());
    expect(new Set(SETTINGS_SECTIONS).size).toBe(SETTINGS_SECTIONS.length);
    const all = SETTINGS_CATEGORIES.flatMap((c) => c.sections);
    expect(SETTINGS_SECTIONS).toEqual(all.filter((t) => t !== "User permissions (administrator)"));
  });

  it("finds sections by title and by keyword, titles first", () => {
    expect(searchSettingsSections("gpu")[0].title).toBe("GPU lanes");
    expect(searchSettingsSections("ollama").map((h) => h.title)).toContain("Model hosts");
    expect(searchSettingsSections("zzzz-nothing")).toEqual([]);
    expect(searchSettingsSections("   ")).toEqual([]);
  });

  it("parks a jump request until the view claims it, once", () => {
    requestSettingsSection("Hooks");
    expect(consumePendingSettingsSection()).toBe("Hooks");
    expect(consumePendingSettingsSection()).toBeNull();
  });
});
