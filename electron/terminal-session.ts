/** Minimal process-map rule shared by the IPC handler and tests. */
export function existingTerminalPid(processes: ReadonlyMap<string, { pid: number }>, id: string): number | undefined {
  return processes.get(id)?.pid;
}

/** Recent output survives renderer mounts; sequence marks the snapshot boundary. */
export class TerminalTranscript {
  private output = "";
  private sequence = 0;
  constructor(private readonly limit = 256 * 1024) {}
  append(data: string): number {
    this.output = (this.output + data).slice(-this.limit);
    return ++this.sequence;
  }
  snapshot(): { replay: string; sequence: number } {
    return { replay: this.output, sequence: this.sequence };
  }
}
