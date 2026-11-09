/**
 * The install request form: what an agent wants to install, why, how it applies to
 * the project, where it comes from, and the exact command. Shown for every install;
 * there is no "always allow".
 */
const FIELDS: Array<[key: string, label: string]> = [
  ["name", "Tool"],
  ["purpose", "Intended use"],
  ["project_relevance", "How it applies to the project"],
  ["source", "Source"],
  ["command", "Command"],
];

export interface InstallDialogOptions {
  type: "question";
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId: number;
  cancelId: number;
  noLink: true;
}

export function installDialog(input: Record<string, unknown>): InstallDialogOptions {
  const value = (key: string) => String(input?.[key] ?? "").trim() || "(not given)";
  const detail = FIELDS.map(([key, label]) => `${label}:\n    ${value(key).slice(0, 600)}`).join("\n\n");
  return {
    type: "question",
    title: "Install request",
    message: `An agent wants to install ${value("name")}`,
    detail: `${detail}\n\nApprove to install it now, or reject to stop. Rejecting ends this run, and the agent confirms what was rejected.`,
    buttons: ["Approve install", "Reject"],
    defaultId: 1,
    cancelId: 1,
    noLink: true,
  };
}
