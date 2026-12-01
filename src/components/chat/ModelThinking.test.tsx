import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ModelThinking } from "./ModelThinking";

it("retains local thinking in a closed disclosure and excludes answer deltas", () => {
  const html = renderToStaticMarkup(<ModelThinking events={[
    { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "First " } },
    { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "second" } },
    { type: "log", content: "", data: { type: "generation_delta", channel: "text", text: "answer only" } },
  ]} />);
  expect(html).toContain("First second");
  expect(html).not.toContain("answer only");
  expect(html).not.toMatch(/<details[^>]*\sopen/);
  expect(html).not.toContain("border");
});


it("retains nested provider deltas and worker thinking events", () => {
  const html = renderToStaticMarkup(<ModelThinking inline events={[
    { type: "log", content: "", data: { type: "generation_delta", data: { channel: "thinking", text: "Nested output." } } },
    { type: "agent_event", content: "Worker output.", data: { event_type: "thinking", worker_id: "worker-1" } },
  ]} />);
  expect(html).toContain("Nested output.");
  expect(html).toContain("Worker output.");
});


it("renders live model thinking stream while active and thinking", async () => {
  const { MessageBubble } = await import("./MessageBubble");
  const events = [
    { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: "Analyzing the binary..." } },
    { type: "log", content: "", data: { type: "generation_delta", channel: "thinking", text: " Found 13 instruction sites." } },
  ];
  const html = renderToStaticMarkup(
    <MessageBubble message={{ id: "msg-1", role: "assistant", content: "", events: events as any } as any} isActive />
  );
  expect(html).toContain('aria-label="Live model thinking"');
  expect(html).toContain("Analyzing the binary... Found 13 instruction sites.");
});
