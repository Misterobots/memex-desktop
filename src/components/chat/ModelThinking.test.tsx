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
