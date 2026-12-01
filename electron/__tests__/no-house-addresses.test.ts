import { describe, expect, it } from "vitest";
import configStore from "../config-store.ts?raw";
import ipcHandlers from "../ipc-handlers.ts?raw";
import localLlm from "../local-llm.ts?raw";
import health from "../health.ts?raw";
import desktopTypes from "../../src/lib/desktop.ts?raw";
import runtimeUrls from "../../src/lib/runtime-urls.ts?raw";

/**
 * Shipped defaults must not name anyone's network. A private-LAN literal in these
 * files is a profile or probe that every other install inherits and cannot reach.
 * (Test fixtures and a user's own config.json are not covered, by design.)
 */
const SHIPPED: Record<string, string> = {
  "electron/config-store.ts": configStore, "electron/ipc-handlers.ts": ipcHandlers,
  "electron/local-llm.ts": localLlm, "electron/health.ts": health,
  "src/lib/desktop.ts": desktopTypes, "src/lib/runtime-urls.ts": runtimeUrls,
};

describe("shipped defaults", () => {
  for (const [file, text] of Object.entries(SHIPPED)) {
    it(`${file} contains no private-LAN address`, () => {
      expect(text).not.toMatch(/\b(192\.168|10\.\d{1,3}|172\.(1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}\b/);
    });
  }
});
