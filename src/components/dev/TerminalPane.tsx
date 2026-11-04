import { useEffect, useRef, useCallback, useState } from "react";
import { Terminal } from "xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "xterm/css/xterm.css";
import { desktop } from "../../lib/desktop";

interface Props {
  id: string;
  cwd?: string;
  className?: string;
  initialCommand?: string;
  stopOnUnmount?: boolean;
}

export function TerminalPane({ id, cwd, className = "", initialCommand, stopOnUnmount = false }: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef      = useRef<Terminal | null>(null);
  const fitRef       = useRef<FitAddon | null>(null);
  const cleanupRef   = useRef<Array<() => void>>([]);
  const [processState, setProcessState] = useState<"starting" | "running" | "stopping" | "exited" | "unavailable">("starting");

  const fit = useCallback(() => {
    if (!fitRef.current || !termRef.current) return;
    try {
      fitRef.current.fit();
      const { cols, rows } = termRef.current;
      desktop()?.pty.resize(id, cols, rows);
    } catch {}
  }, [id]);

  useEffect(() => {
    if (!containerRef.current) return;
    let active = true;
    setProcessState("starting");

    const sessionMarker = `memex.terminal.session:${id}`;
    let previousSession: string | null = null;
    try {
      previousSession = localStorage.getItem(sessionMarker);
      localStorage.setItem(sessionMarker, "active");
    } catch { /* storage may be unavailable in browser previews */ }

    const term = new Terminal({
      theme: {
        background:  "#111114",
        foreground:  "#ededf0",
        cursor:      "#00cca8",
        cursorAccent:"#111114",
        selectionBackground: "rgba(0,204,168,0.3)",
        black:   "#111114", brightBlack:   "#5b5b66",
        red:     "#f06d6d", brightRed:     "#ff8080",
        green:   "#34d399", brightGreen:   "#5ee9b5",
        yellow:  "#e0b341", brightYellow:  "#f0c95e",
        blue:    "#7a9fc2", brightBlue:    "#8bafd2",
        magenta: "#9580ff", brightMagenta: "#ad9bff",
        cyan:    "#00cca8", brightCyan:    "#00eed0",
        white:   "#ededf0", brightWhite:   "#ffffff",
      },
      fontFamily: "'Cascadia Code', 'Fira Code', 'SF Mono', Consolas, monospace",
      fontSize: 13,
      lineHeight: 1.4,
      cursorBlink: true,
      cursorStyle: "bar",
      scrollback: 5000,
      allowTransparency: true,
    });

    const fitAddon  = new FitAddon();
    const linkAddon = new WebLinksAddon();
    term.loadAddon(fitAddon);
    term.loadAddon(linkAddon);
    term.open(containerRef.current);

    termRef.current = term;
    fitRef.current  = fitAddon;

    // Slight delay to let the container settle before fitting
    const fitTimer = setTimeout(fit, 50);

    const bridge = desktop();
    if (bridge) {
      let attached = false;
      let exited = false;
      let boundary = -1;
      const pending: Array<{ data: string; sequence?: number }> = [];
      const offData = bridge.pty.onData(id, (data, sequence) => {
        if (!active) return;
        if (!attached) pending.push({ data, sequence });
        else if (sequence === undefined || sequence > boundary) term.write(data);
      });
      const offExit = bridge.pty.onExit(id, () => {
        if (!active) return;
        exited = true;
        try { localStorage.setItem(sessionMarker, "exited"); } catch { /* storage unavailable */ }
        setProcessState("exited");
        term.write("\r\n\x1b[90m[process exited]\x1b[0m\r\n");
      });
      cleanupRef.current.push(offData, offExit);
      bridge.pty.create(id, cwd).then((connection) => {
        if (!active) { if (stopOnUnmount) void bridge.pty.kill(id); return; }
        boundary = connection.sequence ?? -1;
        if (connection.replay) term.write(connection.replay);
        for (const event of pending) {
          if (event.sequence === undefined || event.sequence > boundary) term.write(event.data);
        }
        pending.length = 0;
        attached = true;
        if (connection.reattached) {
          term.write("\r\n\x1b[90m[reattached to running process]\x1b[0m\r\n");
        } else if (previousSession) {
          term.write("\x1b[90m[previous terminal is no longer running; started a new shell]\x1b[0m\r\n");
        }
        if (!exited) setProcessState("running");
        if (initialCommand && !connection.reattached && !exited) void bridge.pty.write(id, `${initialCommand}\r`);
      }).catch(() => {
        if (!active) return;
        setProcessState("unavailable");
        term.write("\r\n\x1b[31m[terminal could not start; check workspace permissions]\x1b[0m\r\n");
      });

      // onData captures all input including paste and control sequences,
      // unlike onKey which only fires for single keystrokes.
      const onData = term.onData((data) => bridge.pty.write(id, data));
      cleanupRef.current.push(() => onData.dispose());
    } else {
      term.write("\x1b[90mTerminal requires the Memex Desktop app.\x1b[0m\r\n");
    }

    const ro = new ResizeObserver(fit);
    ro.observe(containerRef.current);
    cleanupRef.current.push(() => ro.disconnect());

    return () => {
      active = false;
      clearTimeout(fitTimer);
      if (stopOnUnmount) void bridge?.pty.kill(id);
      cleanupRef.current.forEach((fn) => fn());
      cleanupRef.current = [];
      term.dispose();
      termRef.current = null;
      fitRef.current  = null;
    };
  }, [id, cwd, initialCommand, stopOnUnmount]);

  const stopProcess = () => {
    if (processState !== "running") return;
    setProcessState("stopping");
    void desktop()?.pty.kill(id);
  };

  return (
    <div className={`relative bg-surface ${className}`}>
      <div className="absolute right-2 top-2 z-10 flex items-center gap-2 text-[10px]">
        <span className={processState === "running" ? "text-green" : processState === "stopping" ? "text-yellow" : "text-muted"}>
          {processState === "running" ? "Process running" : processState === "stopping" ? "Stopping…" : processState === "exited" ? "Process exited" : processState === "unavailable" ? "Unavailable" : "Starting…"}
        </span>
        {processState === "running" && <button type="button" onClick={stopProcess} className="rounded border border-red-400/40 bg-canvas/90 px-2 py-1 text-red-300 hover:bg-red-400/10">Stop process</button>}
      </div>
      <div ref={containerRef} className="h-full" style={{ padding: "8px 4px" }} />
    </div>
  );
}
