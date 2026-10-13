/** Minimal process-map rule shared by the IPC handler and tests. */
export function existingTerminalPid(processes: ReadonlyMap<string, { pid: number }>, id: string): number | undefined {
  return processes.get(id)?.pid;
}
