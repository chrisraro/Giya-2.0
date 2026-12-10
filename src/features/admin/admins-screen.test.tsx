import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  add: vi.fn(),
  changeRole: vi.fn(),
  setActive: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock("./admins-actions", () => ({
  addAdminAction: mocks.add,
  changeAdminRoleAction: mocks.changeRole,
  setAdminActiveAction: mocks.setActive,
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));

import { AdminAdminsScreen } from "./admins-screen";
import type { PlatformAdminItem } from "./types";

const ROOT: PlatformAdminItem = {
  userId: "11111111-1111-4111-8111-111111111111",
  displayName: "Root Admin",
  email: "root@example.com",
  role: "super_admin",
  isActive: true,
  addedAt: "2026-07-01T00:00:00.000Z",
};

const HELPER: PlatformAdminItem = {
  userId: "33333333-3333-4333-8333-333333333333",
  displayName: "Support Person",
  email: null,
  role: "support",
  isActive: false,
  addedAt: "2026-07-02T00:00:00.000Z",
};

const REASON = "joined the ops team this week, approved by the founder";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("AdminAdminsScreen", () => {
  it("lists name, email, role and active state", () => {
    render(<AdminAdminsScreen items={[ROOT, HELPER]} canManage={false} selfId={ROOT.userId} />);

    const root = screen.getByRole("listitem", { name: "Root Admin" });
    expect(within(root).getByText("root@example.com")).toBeInTheDocument();
    expect(within(root).getByText("Super admin")).toBeInTheDocument();
    expect(within(root).getByText("Active")).toBeInTheDocument();

    const helper = screen.getByRole("listitem", { name: "Support Person" });
    expect(within(helper).getByText("Support")).toBeInTheDocument();
    expect(within(helper).getByText("Deactivated")).toBeInTheDocument();
    expect(within(helper).getByText("Not read")).toBeInTheDocument();
  });

  it("is read-only for an admin who is not a super_admin: no control is rendered", () => {
    render(<AdminAdminsScreen items={[ROOT, HELPER]} canManage={false} selfId={HELPER.userId} />);

    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByRole("note")).toHaveTextContent(/only a super admin/i);
  });

  it("does not read a failed load as an empty roster", () => {
    render(<AdminAdminsScreen items={null} canManage selfId={ROOT.userId} />);

    expect(screen.getByRole("alert")).toHaveTextContent(/cannot be loaded/i);
  });

  it("adds an admin by email with a role and a typed reason", async () => {
    mocks.add.mockResolvedValue({ ok: true, message: "new@example.com is now an admin." });
    render(<AdminAdminsScreen items={[ROOT]} canManage selfId={ROOT.userId} />);

    fireEvent.click(screen.getByRole("button", { name: "Add an admin" }));
    const submit = screen.getByRole("button", { name: "Confirm: add admin" });
    expect(submit).toBeDisabled();

    fireEvent.change(screen.getByLabelText(/email of an existing giya account/i), {
      target: { value: "new@example.com" },
    });
    fireEvent.change(screen.getByLabelText(/^role$/i), { target: { value: "support" } });
    fireEvent.change(screen.getByLabelText(/why/i), { target: { value: REASON } });
    fireEvent.click(submit);

    expect(await screen.findByRole("status")).toHaveTextContent("is now an admin");
    expect(mocks.add).toHaveBeenCalledWith({
      email: "new@example.com",
      role: "support",
      reason: REASON,
    });
    expect(mocks.refresh).toHaveBeenCalled();
  });

  it("changes a role only after a reason is typed", async () => {
    mocks.changeRole.mockResolvedValue({ ok: true, message: "Role changed." });
    render(<AdminAdminsScreen items={[ROOT, { ...HELPER, isActive: true }]} canManage selfId={ROOT.userId} />);

    const helper = within(screen.getByRole("listitem", { name: "Support Person" }));
    fireEvent.click(helper.getByRole("button", { name: "Change role" }));
    fireEvent.change(helper.getByLabelText(/new role/i), { target: { value: "admin" } });
    const confirm = helper.getByRole("button", { name: "Confirm: change role" });
    expect(confirm).toBeDisabled();

    fireEvent.change(helper.getByLabelText(/why/i), { target: { value: REASON } });
    fireEvent.click(confirm);

    expect(await helper.findByRole("status")).toHaveTextContent("Role changed.");
    expect(mocks.changeRole).toHaveBeenCalledWith({
      userId: HELPER.userId,
      role: "admin",
      reason: REASON,
    });
  });

  it("offers reactivate on a deactivated admin and deactivate on an active one", async () => {
    mocks.setActive.mockResolvedValue({ ok: true, message: "Reactivated." });
    render(<AdminAdminsScreen items={[ROOT, HELPER]} canManage selfId={ROOT.userId} />);

    const root = within(screen.getByRole("listitem", { name: "Root Admin" }));
    expect(root.getByRole("button", { name: "Deactivate" })).toBeInTheDocument();

    const helper = within(screen.getByRole("listitem", { name: "Support Person" }));
    fireEvent.click(helper.getByRole("button", { name: "Reactivate" }));
    fireEvent.change(helper.getByLabelText(/why/i), { target: { value: REASON } });
    fireEvent.click(helper.getByRole("button", { name: "Confirm: reactivate" }));

    expect(await helper.findByRole("status")).toHaveTextContent("Reactivated.");
    expect(mocks.setActive).toHaveBeenCalledWith({
      userId: HELPER.userId,
      active: true,
      reason: REASON,
    });
  });

  it("shows the service's refusal, such as the last super admin guard", async () => {
    mocks.setActive.mockResolvedValue({
      ok: false,
      code: "LAST_SUPER_ADMIN",
      message: "This is the last active super admin.",
    });
    render(<AdminAdminsScreen items={[ROOT]} canManage selfId={ROOT.userId} />);

    const root = within(screen.getByRole("listitem", { name: "Root Admin" }));
    fireEvent.click(root.getByRole("button", { name: "Deactivate" }));
    // Acting on your own row says so before you confirm.
    expect(root.getByText(/this is your own account/i)).toBeInTheDocument();
    fireEvent.change(root.getByLabelText(/why/i), { target: { value: REASON } });
    fireEvent.click(root.getByRole("button", { name: "Confirm: deactivate" }));

    expect(await root.findByRole("alert")).toHaveTextContent("last active super admin");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
});
