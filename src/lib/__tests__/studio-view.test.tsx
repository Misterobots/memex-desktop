// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { OpenDesignPane, OPEN_DESIGN_DEFAULT_URL, StudioView, parseOpenDesignUrl } from "../../components/views/StudioView";
import { useStore } from "../store";

const pane = () => ({
  open: vi.fn().mockResolvedValue({ url: OPEN_DESIGN_DEFAULT_URL, title: "Open Design", canGoBack: false, canGoForward: false, loading: false }),
  navigate: vi.fn(), setBounds: vi.fn().mockResolvedValue(undefined), hide: vi.fn().mockResolvedValue(undefined),
  back: vi.fn(), forward: vi.fn(), reload: vi.fn(), stop: vi.fn(), getState: vi.fn(), onState: vi.fn(() => () => {}),
});
const install = (browserPane = pane()) => {
  (window as unknown as { memex: unknown }).memex = { browserPane, shell: { openExternal: vi.fn() } };
  return browserPane;
};

beforeEach(() => {
  class RO { observe() {} disconnect() {} unobserve() {} }
  (globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;
  localStorage.clear();
  useStore.setState({ studioKind: "prototype", featureFlags: null, sessions: [], activeSessionIds: {} });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); delete (window as unknown as { memex?: unknown }).memex; });

describe("Studio", () => {
  it("only accepts http(s) addresses for Open Design", () => {
    expect(parseOpenDesignUrl("http://127.0.0.1:7456")).toBe("http://127.0.0.1:7456/");
    expect(parseOpenDesignUrl("file:///c:/secret")).toBeNull();
    expect(parseOpenDesignUrl("javascript:alert(1)")).toBeNull();
    expect(parseOpenDesignUrl("not a url")).toBeNull();
  });

  it("shows what is being made as a choice, and each kind runs the mode that makes it", () => {
    render(<StudioView />);
    for (const label of ["Prototype", "Site", "Deck", "Image", "3D concept"]) expect(screen.getByText(label)).toBeTruthy();
    fireEvent.click(screen.getByText("Image"));
    expect(useStore.getState().studioKind).toBe("image");
    expect(screen.getByText("Create an image")).toBeTruthy();
    fireEvent.click(screen.getByText("Site"));
    expect(screen.getByText("Build a web site")).toBeTruthy();
  });

  it("offers only the kinds the backend allows", () => {
    useStore.setState({ featureFlags: { art: false } });
    render(<StudioView />);
    expect(screen.queryByText("Image")).toBeNull();
    expect(screen.queryByText("3D concept")).toBeNull();
    expect(screen.getByText("Prototype")).toBeTruthy();
  });

  it("without the desktop app there are no 3D & CAD or Print panels", () => {
    render(<StudioView />);
    expect(screen.queryByRole("tab", { name: /3D/ })).toBeNull();
    expect(screen.queryByRole("tab", { name: "Print" })).toBeNull();
    expect(screen.getByRole("button", { name: "Open Design" })).toBeTruthy();
  });

  it("explains an Open Design that isn't running, lets the address change, and can retry", async () => {
    install();
    const fetchMock = vi.fn().mockRejectedValueOnce(new Error("down")).mockResolvedValue({});
    vi.stubGlobal("fetch", fetchMock);
    render(<OpenDesignPane />);
    expect(await screen.findByText("Open Design isn't running at this address.")).toBeTruthy();
    const input = screen.getByLabelText("Address");
    fireEvent.change(input, { target: { value: "ftp://nope" } });
    expect(screen.getByRole("alert")).toBeTruthy();
    expect((screen.getByText("Retry") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(input, { target: { value: "http://127.0.0.1:9999" } });
    fireEvent.click(screen.getByText("Retry"));
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith("http://127.0.0.1:9999/", expect.objectContaining({ mode: "no-cors" })));
    expect(localStorage.getItem("memex.studio.openDesignUrl")).toBe("http://127.0.0.1:9999/");
  });

  it("opens Open Design in the sandboxed native pane once it answers", async () => {
    const browserPane = install();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({}));
    render(<OpenDesignPane />);
    await waitFor(() => expect(browserPane.open).toHaveBeenCalledWith(OPEN_DESIGN_DEFAULT_URL));
  });
});
