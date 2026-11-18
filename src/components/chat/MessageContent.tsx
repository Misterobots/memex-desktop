import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { memo } from "react";
import type { Components } from "react-markdown";
import { CopyButton } from "./CopyButton";

/** Plain text of a rendered markdown node (a code block), for copying. */
function nodeText(node: unknown): string {
  const n = node as { type?: string; value?: string; children?: unknown[] } | undefined;
  if (!n) return "";
  if (n.type === "text") return n.value ?? "";
  return (n.children ?? []).map(nodeText).join("");
}

const markdownComponents: Components = {
  a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline">{children}</a>,
  // Every code block (commands to run, snippets) gets its own copy button.
  pre: ({ children, node }) => <div className="group relative my-3">
    <pre className="overflow-x-auto rounded-lg border border-border bg-terminal p-3 pr-16 font-mono [font-size:var(--memex-code-font-size,0.8928rem)]">{children}</pre>
    <CopyButton text={nodeText(node).replace(/\n$/, "")} label="Copy code" className="absolute right-1.5 top-1.5 bg-terminal/90" />
  </div>,
  table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-sm">{children}</table></div>,
};

/** Markdown is rendered as React elements; raw model-authored HTML stays inert. */
export const MessageContent = memo(function MessageContent({ content }: { content: string }) {
  return <div className="message-markdown memex-conversation-text text-text leading-relaxed break-words">
    <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</Markdown>
  </div>;
});
