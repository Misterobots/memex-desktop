/**
 * Getting a model onto an Ollama engine: pull a tag, or import a GGUF / Modelfile.
 *
 * Electron-free like the rest of the engine code: the filesystem and fetch are passed in,
 * so the whole thing is testable. Callers name a stored engine id and main resolves the
 * address from the routing table (`resolveStoredEngine`), so no renderer-supplied URL is
 * ever fetched from here.
 *
 * Only Ollama lanes can take a model this way. A llama.cpp lane is launched pinned to one
 * GGUF, so there is nothing to add to it at runtime.
 */
import type { FetchLike } from "./engine-registry";

export const MODEL_NAME_PATTERN = /^[a-zA-Z0-9._:/-]+$/;

export interface TransferProgress {
  status: string;
  completed?: number;
  total?: number;
}

export interface ParsedModelfile {
  /** `FROM <model>` when it names a model rather than a file. */
  from?: string;
  /** `FROM <path>` resolved against the Modelfile's folder. */
  fromPath?: string;
  system?: string;
  template?: string;
  parameters: Record<string, string | number | Array<string | number>>;
  /** Directives this importer does not carry over, so the UI can say so instead of dropping them silently. */
  unsupported: string[];
}

const looksLikePath = (value: string) =>
  /\.(gguf|bin|safetensors)$/i.test(value) || /^([a-zA-Z]:)?[\\/]/.test(value) || value.startsWith("./") || value.startsWith("../") || value.startsWith(".\\") || value.startsWith("..\\");

const unquote = (value: string) => {
  const triple = value.match(/^"""([\s\S]*)"""$/);
  if (triple) return triple[1].replace(/^\n/, "").replace(/\n$/, "");
  const single = value.match(/^"([\s\S]*)"$/);
  return single ? single[1] : value;
};

function resolvePath(dir: string, value: string): string {
  if (/^([a-zA-Z]:)?[\\/]/.test(value)) return value;
  return `${dir.replace(/[\\/]+$/, "")}/${value.replace(/^\.[\\/]/, "")}`;
}

/** The directives of an Ollama Modelfile that a create request can express. */
export function parseModelfile(text: string, dir: string): ParsedModelfile {
  const out: ParsedModelfile = { parameters: {}, unsupported: [] };
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.startsWith("#")) continue;
    const match = line.match(/^([A-Za-z]+)\s+([\s\S]*)$/);
    if (!match) continue;
    const directive = match[1].toUpperCase();
    let value = match[2].trim();
    // A multi-line value opens with """ and closes with a line carrying the next """.
    if (value.startsWith('"""') && !(value.length >= 6 && value.endsWith('"""'))) {
      const parts = [value];
      while (++i < lines.length) {
        parts.push(lines[i]);
        if (lines[i].trimEnd().endsWith('"""')) break;
      }
      value = parts.join("\n");
    }
    switch (directive) {
      case "FROM": {
        const target = unquote(value);
        if (looksLikePath(target)) out.fromPath = resolvePath(dir, target);
        else out.from = target;
        break;
      }
      case "SYSTEM": out.system = unquote(value); break;
      case "TEMPLATE": out.template = unquote(value); break;
      case "PARAMETER": {
        const [key, ...rest] = value.split(/\s+/);
        const raw = unquote(rest.join(" "));
        if (!key || !raw) break;
        const parsed: string | number = raw !== "" && !Number.isNaN(Number(raw)) ? Number(raw) : raw;
        const existing = out.parameters[key];
        out.parameters[key] = existing === undefined ? parsed : [...(Array.isArray(existing) ? existing : [existing]), parsed];
        break;
      }
      default: out.unsupported.push(directive);
    }
  }
  return out;
}

/**
 * Node's fetch rejects with the bare text "fetch failed" and keeps the real reason
 * (ECONNREFUSED, a timeout, a DNS miss) on `error.cause`. Say what failed and where.
 */
export function explainFetchFailure(error: unknown, baseUrl: string): Error {
  const cause = (error as { cause?: { code?: string; message?: string } } | null)?.cause;
  const code = cause?.code;
  const reason = code === "ECONNREFUSED" ? "nothing is listening there, so Ollama is not running on that address"
    : code === "ENOTFOUND" || code === "EAI_AGAIN" ? "the host name could not be found"
    : code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT" ? "the connection timed out"
    : code === "ECONNRESET" || code === "UND_ERR_SOCKET" ? "the connection was dropped"
    : cause?.message || (error instanceof Error ? error.message : "") || "unknown error";
  return new Error(`Could not reach Ollama at ${baseUrl}: ${reason}${code ? ` (${code})` : ""}. If you have more than one engine, choose a running one under "Add to".`);
}

/** Newline-delimited JSON, as Ollama streams pull / create progress. */
async function readProgress(response: Response, onProgress?: (p: TransferProgress) => void): Promise<void> {
  if (!response.body) return;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let failure = "";
  const handle = (line: string) => {
    if (!line.trim()) return;
    let event: Record<string, unknown>;
    try { event = JSON.parse(line); } catch { return; }
    if (typeof event.error === "string") { failure = event.error; return; }
    onProgress?.({
      status: typeof event.status === "string" ? event.status : "",
      completed: typeof event.completed === "number" ? event.completed : undefined,
      total: typeof event.total === "number" ? event.total : undefined,
    });
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    lines.forEach(handle);
  }
  handle(buffer);
  if (failure) throw new Error(failure);
}

export async function pullOllamaModel(
  baseUrl: string,
  model: string,
  fetchFn: FetchLike,
  onProgress?: (p: TransferProgress) => void,
): Promise<void> {
  if (!MODEL_NAME_PATTERN.test(model)) throw new Error("Invalid model name");
  const response = await fetchFn(`${baseUrl}/api/pull`, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model, stream: true }),
  }).catch((error) => { throw explainFetchFailure(error, baseUrl); });
  if (!response.ok) throw new Error((await response.text()).slice(0, 500) || `Ollama answered ${response.status}`);
  await readProgress(response, onProgress);
}

export interface ImportDeps {
  fetchFn: FetchLike;
  readText(path: string): string;
  dirname(path: string): string;
  exists(path: string): boolean;
  /** sha256 hex of the file, streamed. */
  hashFile(path: string): Promise<string>;
  /** A fresh body stream for the file, for the blob upload. */
  openBody(path: string): BodyInit;
}

export interface ImportRequest {
  baseUrl: string;
  /** What the model will be called on the engine. */
  name: string;
  /** A `.gguf` file or an Ollama `Modelfile`. */
  path: string;
}

const isModelfile = (path: string) => !/\.(gguf|bin)$/i.test(path);

async function uploadBlob(baseUrl: string, path: string, deps: ImportDeps, onProgress?: (p: TransferProgress) => void): Promise<string> {
  onProgress?.({ status: "hashing file" });
  const digest = `sha256:${await deps.hashFile(path)}`;
  const exists = await deps.fetchFn(`${baseUrl}/api/blobs/${digest}`, { method: "HEAD" }).catch(() => null);
  if (exists?.ok) return digest;
  onProgress?.({ status: "uploading file" });
  const response = await deps.fetchFn(`${baseUrl}/api/blobs/${digest}`, {
    method: "POST", body: deps.openBody(path), duplex: "half",
  } as RequestInit);
  if (!response.ok) throw new Error((await response.text()).slice(0, 500) || `The engine refused the upload (${response.status})`);
  return digest;
}

/** Import a GGUF or a Modelfile into an Ollama engine as `name`. Returns directives that were not carried over. */
export async function importOllamaModel(
  request: ImportRequest,
  deps: ImportDeps,
  onProgress?: (p: TransferProgress) => void,
): Promise<{ unsupported: string[] }> {
  if (!MODEL_NAME_PATTERN.test(request.name)) throw new Error("Invalid model name");
  const rawFetch = deps.fetchFn;
  deps = { ...deps, fetchFn: (url, init) => rawFetch(url, init).catch((error) => { throw explainFetchFailure(error, request.baseUrl); }) };
  if (!deps.exists(request.path)) throw new Error("That file no longer exists");

  const body: Record<string, unknown> = { model: request.name, stream: true };
  let unsupported: string[] = [];

  if (isModelfile(request.path)) {
    const parsed = parseModelfile(deps.readText(request.path), deps.dirname(request.path));
    unsupported = parsed.unsupported;
    if (parsed.fromPath) {
      if (!deps.exists(parsed.fromPath)) throw new Error(`The Modelfile's FROM file was not found: ${parsed.fromPath}`);
      const digest = await uploadBlob(request.baseUrl, parsed.fromPath, deps, onProgress);
      body.files = { [parsed.fromPath.split(/[\\/]/).pop() ?? "model.gguf"]: digest };
    } else if (parsed.from) {
      body.from = parsed.from;
    } else {
      throw new Error("The Modelfile has no FROM line");
    }
    if (parsed.system) body.system = parsed.system;
    if (parsed.template) body.template = parsed.template;
    if (Object.keys(parsed.parameters).length) body.parameters = parsed.parameters;
  } else {
    const digest = await uploadBlob(request.baseUrl, request.path, deps, onProgress);
    body.files = { [request.path.split(/[\\/]/).pop() ?? "model.gguf"]: digest };
  }

  onProgress?.({ status: "creating model" });
  const response = await deps.fetchFn(`${request.baseUrl}/api/create`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error((await response.text()).slice(0, 500) || `Ollama answered ${response.status}`);
  await readProgress(response, onProgress);
  return { unsupported };
}

/** A default model name from a file name: `Qwen3-8B-Q4_K_M.gguf` → `qwen3-8b-q4_k_m`. */
export function suggestModelName(path: string): string {
  const file = path.split(/[\\/]/).pop() ?? "";
  const stem = file.replace(/\.(gguf|bin|modelfile)$/i, "");
  const base = /^modelfile$/i.test(stem) ? "" : stem;
  return base.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}
