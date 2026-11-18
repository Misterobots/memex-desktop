import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { memo } from "react";
import type { Components } from "react-markdown";

const markdownComponents: Components = {
  a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer" className="text-accent underline">{children}</a>,
  pre: ({ children }) => <pre className="my-3 overflow-x-auto rounded-lg border border-border bg-terminal p-3 font-mono [font-size:var(--memex-code-font-size,0.8928rem)]">{children}</pre>,
  table: ({ children }) => <div className="my-3 overflow-x-auto"><table className="w-full border-collapse text-sm">{children}</table></div>,
};

/** Markdown is rendered as React elements; raw model-authored HTML stays inert. */
export const MessageContent = memo(function MessageContent({ content }: { content: string }) {
  return <div className="message-markdown memex-conversation-text text-text leading-relaxed break-words">
    <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{content}</Markdown>
  </div>;
});
