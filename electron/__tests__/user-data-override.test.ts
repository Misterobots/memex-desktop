import { describe, expect, it, vi } from "vitest";
import { applyUserDataOverride } from "../user-data-override";

describe("applyUserDataOverride", () => {
  it("leaves the normal Electron profile alone without an explicit override", () => {
    const setPath = vi.fn();
    expect(applyUserDataOverride({ setPath }, {})).toBeNull();
    expect(setPath).not.toHaveBeenCalled();
  });

  it("uses exactly the explicitly supplied isolated path", () => {
    const setPath = vi.fn();
    expect(applyUserDataOverride({ setPath }, { MEMEX_USER_DATA_DIR: "C:\\Temp\\memex-native-qual" })).toBe("C:\\Temp\\memex-native-qual");
    expect(setPath).toHaveBeenCalledWith("userData", "C:\\Temp\\memex-native-qual");
  });
});
