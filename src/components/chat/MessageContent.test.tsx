// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { MessageContent } from "./MessageContent";

afterEach(cleanup);

it("preserves an existing code block when later streamed prose changes", () => {
  const prefix = "```python\nprint('example')\n```\n\n";
  const view = render(<MessageContent content={prefix + "Working"} />);
  const block = view.container.querySelector("pre")!;
  block.scrollLeft = 25;
  view.rerender(<MessageContent content={prefix + "Working through the next step"} />);
  expect(view.container.querySelector("pre")).toBe(block);
  expect(block.scrollLeft).toBe(25);
});
