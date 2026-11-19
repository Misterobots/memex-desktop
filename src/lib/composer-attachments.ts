export const MAX_TEXT_ATTACHMENTS = 4;
export const MAX_TEXT_ATTACHMENT_BYTES = 128 * 1024;
export const MAX_TEXT_ATTACHMENT_TOTAL_BYTES = 384 * 1024;
export const MAX_IMAGE_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_ATTACHMENT_TOTAL_BYTES = 10 * 1024 * 1024;

const MIME_BY_EXTENSION: Record<string, string> = {
  txt: "text/plain", md: "text/markdown", markdown: "text/markdown",
  json: "application/json", jsonc: "application/json", yaml: "text/yaml", yml: "text/yaml",
  toml: "text/plain", csv: "text/csv", tsv: "text/tab-separated-values",
  ts: "text/plain", tsx: "text/plain", js: "text/plain", jsx: "text/plain",
  py: "text/plain", rs: "text/plain", go: "text/plain", java: "text/plain",
  c: "text/plain", h: "text/plain", cpp: "text/plain", cxx: "text/plain", hpp: "text/plain",
  cs: "text/plain", sh: "text/plain", ps1: "text/plain", bat: "text/plain",
  html: "text/html", htm: "text/html", css: "text/css", scss: "text/plain",
  sql: "text/plain", xml: "application/xml", ini: "text/plain", env: "text/plain", log: "text/plain",
};

const IMAGE_MIME_BY_EXTENSION: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif",
};

export interface ComposerAttachment {
  /** Local-only identity. It is never included in the runtime request. */
  id: string;
  name: string;
  mimeType: string;
  /** UTF-8 bytes as base64: this is the runtime's existing attachment contract. */
  data: string;
  size: number;
}

export type AttachmentPayload = Pick<ComposerAttachment, "name" | "mimeType" | "data" | "size">;

export function fileNameFromPath(path: string): string {
  return path.replace(/^.*[\\/]/, "") || "attachment.txt";
}

export function mimeTypeForTextPath(path: string): string | null {
  const name = fileNameFromPath(path);
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return MIME_BY_EXTENSION[extension] ?? null;
}

export function mimeTypeForImagePath(path: string): string | null {
  const name = fileNameFromPath(path);
  const extension = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
  return IMAGE_MIME_BY_EXTENSION[extension] ?? null;
}

export function formatAttachmentSize(bytes: number): string {
  return bytes < 1024 ? `${bytes} B` : `${Math.ceil(bytes / 1024)} KB`;
}

export function utf8Base64(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function makeTextAttachment(path: string, content: string, reportedSize: number): ComposerAttachment | null {
  const mimeType = mimeTypeForTextPath(path);
  const encodedBytes = new TextEncoder().encode(content).byteLength;
  if (!mimeType || reportedSize > MAX_TEXT_ATTACHMENT_BYTES || encodedBytes > MAX_TEXT_ATTACHMENT_BYTES) return null;
  return {
    id: `${path}:${reportedSize}`,
    name: fileNameFromPath(path),
    mimeType,
    data: utf8Base64(content),
    size: encodedBytes,
  };
}

export function makeImageAttachment(path: string, base64: string, size: number): ComposerAttachment | null {
  const mimeType = mimeTypeForImagePath(path);
  if (!mimeType || !base64 || size > MAX_IMAGE_ATTACHMENT_BYTES) return null;
  return { id: `${path}:${size}`, name: fileNameFromPath(path), mimeType, data: base64, size };
}

export function attachmentPayloads(attachments: ComposerAttachment[]): AttachmentPayload[] {
  return attachments.map(({ name, mimeType, data, size }) => ({ name, mimeType, data, size }));
}
