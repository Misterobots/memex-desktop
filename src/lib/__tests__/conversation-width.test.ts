import { describe, expect, it } from "vitest";
// @ts-expect-error tailwind.config.js ships no type declarations
import tailwind from "../../../tailwind.config.js";

import conversationPane from "../../components/chat/ConversationPane.tsx?raw";
import inputBar from "../../components/layout/InputBar.tsx?raw";

describe("conversation width", () => {
  const width = (tailwind as any).theme.extend.maxWidth.conversation as string;

  it("grows past the old fixed 768px on wide views but stays inside narrow viewports", () => {
    expect(width).toBe("min(calc(100vw - 3rem), 1120px)");
    expect(width).not.toContain("768");
    // Wide: the 1120px cap wins; narrow: viewport minus 3rem gutter wins (no horizontal overflow).
    const resolve = (vw: number) => Math.min(vw - 48, 1120);
    expect(resolve(1920)).toBe(1120);
    expect(resolve(900)).toBe(852);
    expect(resolve(600)).toBe(552);
  });

  it("applies the same token to the conversation column and the composer", () => {
    expect(conversationPane).toContain("max-w-conversation mx-auto");
    expect(inputBar).toContain("max-w-conversation mx-auto");
  });
});
