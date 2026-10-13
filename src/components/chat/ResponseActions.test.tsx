// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ResponseActions } from "./ResponseActions";

afterEach(cleanup);

describe("ResponseActions", () => {
  it("prefills the originating request for an explicit retry without sending it", () => {
    const received: string[] = [];
    const listener = (event: Event) => received.push((event as CustomEvent<string>).detail);
    window.addEventListener("chat:prefill", listener);
    render(<ResponseActions content="Earlier answer" retryPrompt="Original request" />);

    fireEvent.click(screen.getByRole("button", { name: "Retry with the original request" }));

    expect(received).toEqual(["Original request"]);
    window.removeEventListener("chat:prefill", listener);
  });

  it("does not offer a retry when the originating request is unavailable", () => {
    render(<ResponseActions content="Earlier answer" />);

    expect((screen.getByRole("button", { name: "Retry unavailable: original request is unavailable" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("does not pretend an unavailable conversation branch succeeded", () => {
    render(<ResponseActions content="Earlier answer" />);

    expect((screen.getByRole("button", { name: "Branch unavailable: conversation branching is not available" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
