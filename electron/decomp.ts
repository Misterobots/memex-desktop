/**
 * decomp.wtf integration (https://github.com/i12bp8/decomp.wtf).
 *
 * decomp.wtf is a separately installed local app (its Linux toolchain runs in
 * WSL 2 on Windows and Docker on macOS).  Memex does not vendor or install it:
 * it drives decomp.wtf (on Windows through wsl.exe into its `decomp-wtf` distro, as decomp's own shim does) and shows the loopback web UI that
 * `decomp url` prints in the sandboxed Browser pane.
 */
import { execFile } from "node:child_process";
import { decodeWslOutput, decompInvocation, parseDecompUrl, redactSecrets, wslListHasDecomp } from "./decomp-pure";

export const DECOMP_INSTALL_PAGE = "https://decomp.wtf";
export const DECOMP_MCP_COMMAND = "claude mcp add decomp -- decomp mcp";

export type DecompStartResult =
  | { status: "ready"; url: string }
  | { status: "missing"; canSetup: boolean }
  | { status: "error"; message: string };

export interface DecompCommandResult {
  status: "ok" | "missing" | "error";
  output: string;
}

export interface DecompMemexModelRoute {
  engineKind: "ollama" | "llama.cpp";
  engineId: string;
  baseUrl: string;
  model: string;
}

export type DecompConfigureResult = DecompCommandResult;

export type DecompAgentKind = "claude" | "codex" | "antigravity";
export interface DecompAgentStatus {
  id: DecompAgentKind;
  name: string;
  installed: boolean;
  authenticated: boolean | null;
}
export interface DecompStatus extends DecompCommandResult {
  runtime?: string;
  agents?: DecompAgentStatus[];
  savedModel?: { model: string; baseUrl: string };
}
type DecompState = {
  runtime?: string;
  settings?: { endpoints?: Array<{ id?: string; name?: string; model?: string; base_url?: string }> };
  agents?: Array<{ id: string; name: string; installed: boolean }>;
};

/** Only the validated app origin receives the session cookie. Redirects are refused. */
export async function decompClient(fetchFn: typeof fetch = fetch, startFn: typeof startDecomp = startDecomp) {
  const started = await startFn();
  if (started.status !== "ready") throw new Error(started.status === "missing" ? "DECOMP_MISSING" : started.message);
  const valid = parseDecompUrl(started.url);
  if (!valid) throw new Error("Decomp returned an invalid local address.");
  const root = new URL(valid);
  const landing = await fetchFn(valid, { redirect: "manual", signal: AbortSignal.timeout(15000) });
  const cookie = /(?:^|,\s*)decomp_live=([^;,]+)/.exec(landing.headers.get("set-cookie") ?? "");
  const sessionRedirect = landing.status === 303 && landing.headers.get("location") === "/";
  if ((!landing.ok && !sessionRedirect) || !cookie) throw new Error("Could not authenticate with Decomp. Open Decomp and retry.");
  return async <T>(path: string, body?: unknown): Promise<T> => {
    const response = await fetchFn(`${root.origin}${path}`, {
      method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(60000),
      headers: { Cookie: `decomp_live=${cookie[1]}`, ...(body === undefined ? {} : { "X-Decomp": "1", "Content-Type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (!response.ok) throw new Error(`Decomp request failed (${response.status}). Open Decomp, then retry.`);
    return await response.json() as T;
  };
}

function commandError(error: unknown): DecompCommandResult {
  const message = error instanceof Error ? error.message : "Unknown error";
  if (message === "DECOMP_MISSING") return { status: "missing", output: "Decomp isn't installed. Set it up from the Decomp pane." };
  return { status: "error", output: redactSecrets(message.replace(/https?:\/\/[^\s]+/g, "the local service")) };
}

/** Sign-in runs where Decomp's helper agents run: its WSL distro on Windows. */
export function decompLoginCommand(kind: DecompAgentKind, platform = process.platform): string {
  const commands = { claude: "claude auth login", codex: "codex login", antigravity: "agy" };
  if (!Object.prototype.hasOwnProperty.call(commands, kind)) throw new Error("Unknown Decomp agent.");
  const command = commands[kind];
  if (platform === "win32") return `wsl.exe -d decomp-wtf --cd ~ --exec /bin/bash -lc 'export PATH="$HOME/.local/bin:$HOME/.claude/local:$HOME/.npm-global/bin:$PATH"; ${command}'`;
  if (platform !== "linux") throw new Error("Account sign-in requires Decomp on Windows WSL or native Linux.");
  return command;
}

async function accountAuthenticated(kind: DecompAgentKind): Promise<boolean | null> {
  if (kind === "antigravity") return null; // No supported noninteractive status command is known.
  const command = 'export PATH="$HOME/.local/bin:$HOME/.claude/local:$HOME/.npm-global/bin:$PATH"; ' + (kind === "claude" ? "claude auth status" : "codex login status");
  const file = process.platform === "win32" ? "wsl.exe" : "/bin/bash";
  const args = process.platform === "win32"
    ? ["-d", "decomp-wtf", "--cd", "~", "--exec", "/bin/bash", "-lc", command]
    : ["-lc", command];
  return new Promise((resolve) => execFile(file, args, { windowsHide: true, timeout: 15000, maxBuffer: 65536 }, (error, stdout, stderr) => {
    if (!error) return resolve(true);
    // Unsupported commands, old versions, timeouts and launch errors remain unknown.
    const output = `${stdout}\n${stderr}`;
    resolve(/not logged in|not signed in|loggedIn["\s:]+false|authMethod["\s:]+none/i.test(output) ? false : null);
  }));
}

export async function readDecompStatus(): Promise<DecompStatus> {
  try {
    const api = await decompClient();
    const state = await api<DecompState>("/api/state");
    const agents = await Promise.all((state.agents ?? []).filter((a) => ["claude", "codex", "antigravity"].includes(a.id)).map(async (a) => ({
      id: a.id as DecompAgentKind, name: a.name, installed: a.installed,
      authenticated: a.installed && state.runtime !== "docker" ? await accountAuthenticated(a.id as DecompAgentKind) : null,
    })));
    const endpoint = state.settings?.endpoints?.find((e) => e.name === "Memex Desktop");
    return { status: "ok", output: "Decomp status refreshed.", runtime: state.runtime, agents,
      ...(endpoint?.model && endpoint.base_url ? { savedModel: { model: endpoint.model, baseUrl: endpoint.base_url } } : {}) };
  } catch (error) { return commandError(error); }
}

export async function installDecompAgent(kind: DecompAgentKind): Promise<DecompCommandResult & { job?: string }> {
  if (!["claude", "codex", "antigravity"].includes(kind)) return { status: "error", output: "Unknown Decomp agent." };
  try {
    const api = await decompClient();
    const { job } = await api<{ job: string }>("/api/agents/install", { kind });
    return { status: "ok", output: "Installation started in Decomp's environment.", job };
  } catch (error) { return commandError(error); }
}

export async function decompInstallJob(id: string): Promise<DecompCommandResult & { finished?: boolean }> {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) return { status: "error", output: "Invalid installation job." };
  try {
    const api = await decompClient();
    const job = await api<{ state: string; error?: string; log?: string[] }>(`/api/job?id=${encodeURIComponent(id)}`);
    return { status: job.state === "error" ? "error" : "ok", finished: job.state === "done" || job.state === "error",
      output: job.error ? redactSecrets(job.error) : job.state === "done" ? "Agent installed. Refresh status, then sign in." : "Installing agent…" };
  } catch (error) { return { ...commandError(error), finished: true }; }
}

function openAiBaseUrl(baseUrl: string): string {
  const parsed = new URL(baseUrl);
  if (!(["http:", "https:"].includes(parsed.protocol)) || parsed.username || parsed.password) {
    throw new Error("The assigned model engine must use an HTTP(S) URL without embedded credentials.");
  }
  const path = parsed.pathname.replace(/\/+$/, "");
  parsed.pathname = /\/v1$/i.test(path) ? path : `${path}/v1`;
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString().replace(/\/$/, "");
}

/** Probe the model catalog from the same network environment as Decomp's agent. No inference is requested. */
export async function probeDecompEngine(route: DecompMemexModelRoute): Promise<void> {
  const base = openAiBaseUrl(route.baseUrl);
  if (process.platform === "win32") {
    const script = [
      "import json,sys,urllib.request",
      "try:",
      " r=urllib.request.build_opener(urllib.request.ProxyHandler({})).open(sys.argv[1]+'/models',timeout=8)",
      " d=json.loads(r.read(1048576))",
      " print(json.dumps({'reachable':True,'available':any(m.get('id')==sys.argv[2] for m in d.get('data',[]))}))",
      "except Exception:",
      " print(json.dumps({'reachable':False}))",
    ].join("\n");
    const result = await new Promise<{ reachable?: boolean; available?: boolean }>((resolve) => {
      execFile("wsl.exe", ["-d", "decomp-wtf", "--exec", "python3", "-c", script, base, route.model],
        { windowsHide: true, timeout: 12000, maxBuffer: 65536 }, (error, stdout) => {
          if (error) return resolve({});
          try { resolve(JSON.parse(stdout)); } catch { resolve({}); }
        });
    });
    if (!result.reachable) throw new Error("Decomp's WSL environment cannot reach the assigned model engine. Set an engine address reachable from WSL in Model routing, then retry.");
    if (!result.available) throw new Error(`The assigned model ${route.model} is unavailable on this engine. Load or pull it in Memex, then retry.`);
    return;
  }
  const response = await fetch(`${base}/models`, { signal: AbortSignal.timeout(8000), redirect: "error" });
  if (!response.ok) throw new Error("The assigned model engine is unavailable. Check Model routing and retry.");
  const data = await response.json() as { data?: Array<{ id: string }> };
  if (!data.data?.some((model) => model.id === route.model)) throw new Error("The assigned model is unavailable on this engine. Load or pull it, then retry.");
}

/** Configure Decomp's built-in API agent to use the local model selected by Memex. */
export async function configureDecompMemexModel(
  route: DecompMemexModelRoute,
  fetchFn: typeof fetch = fetch,
  startFn: typeof startDecomp = startDecomp,
  probeFn: typeof probeDecompEngine = probeDecompEngine,
): Promise<DecompConfigureResult> {
  const model = route.model.trim();
  if (!model) return { status: "error", output: "The Memex coding route has no assigned model." };
  let baseUrl: string;
  try { baseUrl = openAiBaseUrl(route.baseUrl); }
  catch (error) { return { status: "error", output: error instanceof Error ? error.message : "The assigned model URL is invalid." }; }

  try {
    const api = await decompClient(fetchFn, startFn);
    await probeFn(route);
    const state = await api<DecompState>("/api/state");
    const existing = state.settings?.endpoints?.find((e) => e.name === "Memex Desktop");
    await api("/api/settings", { endpoint: {
      ...(existing?.id ? { id: existing.id } : {}),
      name: "Memex Desktop", provider: route.engineKind === "ollama" ? "ollama" : "llamacpp",
      base_url: baseUrl, model, max_sessions: 1, clear_key: true,
    } });
    return { status: "ok", output: `Saved ${model} from ${route.engineId}. In Decomp, add an API agent and choose Memex Desktop. Existing sessions keep their current model.` };
  } catch (error) { return commandError(error); }
}

/** Windows only: is the `decomp-wtf` WSL distribution registered? (wsl.exe missing counts as no.) */
function windowsDistroPresent(): Promise<boolean> {
  return new Promise((resolve) => {
    execFile("wsl.exe", ["-l", "-q"], { timeout: 20_000, windowsHide: true, encoding: "buffer" }, (err, stdout) => {
      resolve(!err && wslListHasDecomp(decodeWslOutput(stdout)));
    });
  });
}

async function run(args: string[], timeoutMs: number): Promise<DecompCommandResult> {
  if (process.platform === "win32" && !(await windowsDistroPresent())) return { status: "missing", output: "" };
  const cmd = decompInvocation(process.platform, args);
  return new Promise((resolve) => {
    execFile(cmd.file, cmd.args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      const output = `${stdout ?? ""}${stderr ? `\n${stderr}` : ""}`.trim();
      if (!err) return resolve({ status: "ok", output });
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return resolve({ status: "missing", output: "" });
      resolve({ status: "error", output: output || err.message });
    });
  });
}

/** Detect the CLI and start (or reuse) the app; `decomp url` prints the address. */
export async function startDecomp(timeoutMs = 90_000): Promise<DecompStartResult> {
  const result = await run(["url"], timeoutMs);
  if (result.status === "missing") return { status: "missing", canSetup: process.platform === "win32" };
  if (result.status === "error") return { status: "error", message: "decomp.wtf did not start. " + redactSecrets(result.output).slice(-400) };
  const url = parseDecompUrl(result.output);
  return url ? { status: "ready", url } : { status: "error", message: "decomp.wtf did not return a local address." };
}

/** `decomp connect` wires decomp.wtf's tools into Claude Code, Codex, Antigravity CLI and opencode. */
export async function connectDecompAgents(listOnly: boolean): Promise<DecompCommandResult> {
  const result = await run(listOnly ? ["connect", "--list"] : ["connect"], 60_000);
  return { ...result, output: redactSecrets(result.output) };
}
