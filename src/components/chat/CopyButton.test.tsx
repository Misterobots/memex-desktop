// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MessageContent } from "./MessageContent";

afterEach(() => cleanup());

describe("copying commands", () => {
  it("gives every code block in an answer a copy button that copies just the code", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    render(<MessageContent content={"Run this command:\n\n```bash\nnpm run package\n```\n"} />);
    fireEvent.click(screen.getByRole("button", { name: "Copy code" }));
    expect(writeText).toHaveBeenCalledWith("npm run package");
    expect(await screen.findByText("Copied")).toBeTruthy();
  });
});
