/**
 * Plain-language wording for raw transport and provider errors.
 *
 * Display only: the raw string is returned untouched as `detail` so callers can
 * keep it behind a "Details" disclosure or a title attribute. Nothing here
 * decides what happens next (retry, routing, recovery).
 */
export interface FriendlyError {
  /** What happened, in plain words. */
  message: string;
  /** What the user can do about it. Empty when there is no useful suggestion. */
  action: string;
  /** The original text, minus a leading "Error:" prefix. */
  detail: string;
  /** Short machine-ish label for tests and styling; "unknown" when nothing matched. */
  kind:
    | "ollama-unreachable" | "unreachable" | "timeout" | "dns" | "auth" | "model-not-found"
    | "not-found" | "rate-limit" | "too-large" | "server" | "cancelled" | "unknown";
}

const RULES: Array<{ kind: FriendlyError["kind"]; test: RegExp; message: string; action: string }> = [
  {
    kind: "ollama-unreachable",
    test: /ollama.*(econnrefused|unreachable|not running|connect|fetch failed|failed to fetch|refused)|(econnrefused|connect).*:11434/i,
    message: "Memex couldn't reach Ollama, the local model service.",
    action: "Start Ollama (or pick a different model), then try again.",
  },
  {
    kind: "model-not-found",
    test: /model\b.*\b(not found|not installed|does not exist|unknown|unavailable)|\bno such model\b|try pulling it first|\b(not found|does not exist)\b.*\bmodel\b/i,
    message: "The selected model isn't available.",
    action: "Choose another model from the model picker, or install this one first.",
  },
  {
    kind: "timeout",
    test: /timed? ?out|etimedout|esockettimedout|\b408\b|\b504\b|deadline exceeded|gateway time-?out/i,
    message: "The request took too long and was stopped.",
    action: "Try again. If it keeps happening, pick a smaller or faster model.",
  },
  {
    kind: "dns",
    test: /enotfound|eai_again|getaddrinfo|name not resolved|could not resolve host/i,
    message: "Memex couldn't find that server's address.",
    action: "Check the address in Settings and your network connection.",
  },
  {
    kind: "unreachable",
    test: /failed to fetch|networkerror|network error|load failed|fetch failed|econnrefused|econnreset|epipe|socket hang up|connection (refused|reset|closed|lost)|err_connection|err_network|\bnetwork request failed/i,
    message: "Memex couldn't reach its runtime.",
    action: "Check that Memex is running (the status pill shows what's connected), then try again.",
  },
  {
    kind: "auth",
    test: /\b(401|403)\b|unauthori[sz]ed|forbidden|invalid api key|incorrect api key|authentication/i,
    message: "The provider rejected the credentials.",
    action: "Check the API key for this model provider in Settings.",
  },
  {
    kind: "rate-limit",
    test: /\b429\b|rate.?limit|too many requests|quota|insufficient[_ ]credit|credit balance/i,
    message: "The provider is limiting requests or your quota has run out.",
    action: "Wait a moment and try again, or switch to another model.",
  },
  {
    kind: "too-large",
    test: /\b413\b|context (length|window)|maximum context|too many tokens|payload too large|prompt is too long/i,
    message: "The conversation is too long for this model.",
    action: "Start a new chat, or pick a model with a larger context window.",
  },
  {
    kind: "not-found",
    test: /\b404\b|not found/i,
    message: "The service doesn't have what was asked for.",
    action: "Check the server address in Settings, then try again.",
  },
  {
    kind: "server",
    test: /\b50[0-9]\b|internal server error|bad gateway|service unavailable|overloaded/i,
    message: "The model service had a problem on its side.",
    action: "Try again in a moment, or switch to another model.",
  },
  {
    kind: "cancelled",
    test: /abort(ed)?\b|cancel(l)?ed/i,
    message: "The request was cancelled.",
    action: "",
  },
];

export function friendlyError(raw: string | null | undefined): FriendlyError {
  const detail = String(raw ?? "").replace(/^\s*(Error:\s*)+/i, "").trim();
  for (const rule of RULES) {
    if (rule.test.test(detail)) return { kind: rule.kind, message: rule.message, action: rule.action, detail };
  }
  return {
    kind: "unknown",
    message: detail && detail.length <= 160 && !/\n/.test(detail) ? detail : "Something went wrong while running this request.",
    action: "Try again. If it keeps happening, open Details and share them when asking for help.",
    detail,
  };
}

/** "message action" as one sentence pair, for places that have no room for a disclosure. */
export function friendlyErrorText(raw: string | null | undefined): string {
  const f = friendlyError(raw);
  return f.action ? `${f.message} ${f.action}` : f.message;
}

/** Only a recognised failure; null when nothing matched, so callers can keep unfamiliar text as it was. */
export function knownFriendlyError(raw: string | null | undefined): FriendlyError | null {
  const f = friendlyError(raw);
  return f.kind === "unknown" ? null : f;
}

/** Plain-language wording followed by the original text in parentheses; an unrecognised error is returned unchanged. */
export function friendlyErrorWithDetail(raw: string | null | undefined): string {
  const f = knownFriendlyError(raw);
  if (!f) return String(raw ?? "").replace(/^\s*(Error:\s*)+/i, "").trim();
  return `${f.action ? `${f.message} ${f.action}` : f.message} (Details: ${f.detail})`;
}

/** An Error that carries its plain-language reading; `message` stays the raw text. */
export type FriendlyStreamError = Error & { friendly: FriendlyError };

export function withFriendly(err: Error): FriendlyStreamError {
  const target = err as Partial<FriendlyStreamError>;
  target.friendly = friendlyError(err.message);
  return target as FriendlyStreamError;
}
