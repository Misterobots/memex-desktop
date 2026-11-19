import { describe, expect, it, vi } from "vitest";
import { editMenuTemplate } from "../edit-context-menu";

const flags = { canUndo: true, canRedo: false, canCut: true, canCopy: true, canPaste: true, canSelectAll: true, canDelete: true, canEditRichly: false };

function contents() {
  return { replaceMisspelling: vi.fn(), session: { addWordToSpellCheckerDictionary: vi.fn() } } as any;
}

describe("editMenuTemplate", () => {
  it("offers spelling fixes first for a misspelled word in an editable field", () => {
    const wc = contents();
    const items = editMenuTemplate({ misspelledWord: "teh", dictionarySuggestions: ["the", "ten"], isEditable: true, selectionText: "", editFlags: flags }, wc);

    expect(items.slice(0, 3).map((item) => item.label)).toEqual(["the", "ten", "Add to dictionary"]);
    (items[0].click as () => void)();
    expect(wc.replaceMisspelling).toHaveBeenCalledWith("the");
    (items[2].click as () => void)();
    expect(wc.session.addWordToSpellCheckerDictionary).toHaveBeenCalledWith("teh");
    expect(items.some((item) => item.role === "paste")).toBe(true);
  });

  it("says when the dictionary has no suggestion", () => {
    const items = editMenuTemplate({ misspelledWord: "qwen4", dictionarySuggestions: [], isEditable: true, selectionText: "", editFlags: flags }, contents());
    expect(items[0]).toMatchObject({ label: "No spelling suggestions", enabled: false });
  });

  it("offers only copy for selected read-only text, and nothing otherwise", () => {
    const base = { misspelledWord: "", dictionarySuggestions: [], isEditable: false, editFlags: flags };
    expect(editMenuTemplate({ ...base, selectionText: "hello" }, contents()).map((item) => item.role)).toEqual(["copy"]);
    expect(editMenuTemplate({ ...base, selectionText: "" }, contents())).toEqual([]);
  });
});
