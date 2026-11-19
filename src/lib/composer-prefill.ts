/** Pure composer-text rules shared by the prefill and coordinator-resume handlers. */

/** An empty composer takes the incoming text; a non-empty one gets it on a new paragraph. Typing is never overwritten. */
export function mergePrefill(current: string, incoming: string): string {
  if (!current.trim() || current === incoming) return incoming;
  if (current.includes(incoming)) return current;
  return `${current.replace(/\s+$/, "")}\n\n${incoming}`;
}

/** The exact sentence that asks the runtime to resume an interrupted coordination. */
export function coordinatorResumeText(coordinationId: string): string {
  return `Resume interrupted coordination ${coordinationId}`;
}

/**
 * True when a submitted message is a resume request. The sentence must be the whole
 * message, or its own final paragraph when the user already had text in the composer
 * (the resume sentence is appended below it, never over it).
 */
export function isCoordinatorResumeRequest(content: string, coordinationId: string | undefined): boolean {
  if (!coordinationId) return false;
  const marker = coordinatorResumeText(coordinationId);
  const trimmed = content.trim();
  if (trimmed === marker) return true;
  const paragraphs = trimmed.split(/\n\s*\n/);
  return paragraphs.length > 1 && paragraphs[paragraphs.length - 1].trim() === marker;
}
