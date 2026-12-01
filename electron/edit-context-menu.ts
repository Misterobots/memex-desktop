import type { ContextMenuParams, MenuItemConstructorOptions, WebContents } from "electron";

/**
 * Electron draws no context menu of its own, so the spell checker's suggestions had
 * nowhere to appear and right-click in the composer did nothing. This builds the
 * standard edit menu: spelling fixes first, then the usual clipboard actions.
 */
export function editMenuTemplate(params: Pick<ContextMenuParams,
  "misspelledWord" | "dictionarySuggestions" | "isEditable" | "selectionText" | "editFlags">,
  contents: Pick<WebContents, "replaceMisspelling" | "session">,
): MenuItemConstructorOptions[] {
  const items: MenuItemConstructorOptions[] = [];
  if (params.isEditable && params.misspelledWord) {
    const suggestions = params.dictionarySuggestions.slice(0, 6);
    if (suggestions.length) {
      for (const word of suggestions) items.push({ label: word, click: () => contents.replaceMisspelling(word) });
    } else {
      items.push({ label: "No spelling suggestions", enabled: false });
    }
    items.push({
      label: "Add to dictionary",
      click: () => contents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
    });
    items.push({ type: "separator" });
  }
  if (params.isEditable) {
    items.push(
      { role: "undo", enabled: params.editFlags.canUndo },
      { role: "redo", enabled: params.editFlags.canRedo },
      { type: "separator" },
      { role: "cut", enabled: params.editFlags.canCut },
      { role: "copy", enabled: params.editFlags.canCopy },
      { role: "paste", enabled: params.editFlags.canPaste },
      { role: "selectAll" },
    );
  } else if (params.selectionText.trim()) {
    items.push({ role: "copy" });
  }
  return items;
}
