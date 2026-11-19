// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";

const getMyPermissions = vi.fn();
vi.mock("../user-permissions", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../user-permissions")>()),
  getMyPermissions: (...a: unknown[]) => getMyPermissions(...a),
}));
vi.mock("../../components/views/UserPermissionsView", () => ({ UserPermissionsView: () => <div>PERMISSION EDITOR</div> }));
import { AdminSection } from "../../components/views/SettingsView";
import { IDENTITY_CHANGED_EVENT } from "../user-permissions";

beforeEach(() => { getMyPermissions.mockReset(); }); // not returned: a returned function would be run as teardown
afterEach(cleanup);

describe("Settings → administrator section", () => {
  it("is absent for an ordinary user", async () => {
    getMyPermissions.mockResolvedValue({ owner_id: "bob", features: {}, is_admin: false });
    const { container } = render(<AdminSection />);
    await waitFor(() => expect(getMyPermissions).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("is absent when permissions cannot be read", async () => {
    getMyPermissions.mockRejectedValue(new Error("offline"));
    const { container } = render(<AdminSection />);
    await waitFor(() => expect(getMyPermissions).toHaveBeenCalled());
    expect(container.innerHTML).toBe("");
  });

  it("shows the permission editor to an administrator", async () => {
    getMyPermissions.mockResolvedValue({ owner_id: "root", features: {}, is_admin: true });
    render(<AdminSection />);
    expect(await screen.findByText("User permissions (administrator)")).toBeTruthy();
    expect(screen.getByText("PERMISSION EDITOR")).toBeTruthy();
  });

  it("re-checks after the identity changes, and hides itself if the new user is not an admin", async () => {
    getMyPermissions.mockResolvedValueOnce({ owner_id: "root", features: {}, is_admin: true })
      .mockResolvedValue({ owner_id: "bob", features: {}, is_admin: false });
    render(<AdminSection />);
    await screen.findByText("PERMISSION EDITOR");
    await act(async () => { window.dispatchEvent(new Event(IDENTITY_CHANGED_EVENT)); });
    await waitFor(() => expect(screen.queryByText("PERMISSION EDITOR")).toBeNull());
  });
});
