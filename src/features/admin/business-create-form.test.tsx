import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./business-actions", () => ({ createBusinessAction: vi.fn() }));

import * as actions from "./business-actions";
import { BusinessCreateForm } from "./business-create-form";

const TYPES = [
  { id: "t1", name: "Cafe" },
  { id: "t2", name: "Bakery" },
];
const CITIES = [{ id: "c1", name: "Naga" }];

function open() {
  render(<BusinessCreateForm types={TYPES} cities={CITIES} />);
  fireEvent.click(screen.getByRole("button", { name: "Add a business" }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("BusinessCreateForm", () => {
  it("sends the form to the action, with no city when none is picked", async () => {
    vi.mocked(actions.createBusinessAction).mockResolvedValue({ ok: true, message: "Created." });
    open();

    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Kape Isarog" } });
    fireEvent.change(screen.getByLabelText("Owner email"), { target: { value: "owner@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Create and send invite" }));

    await waitFor(() =>
      expect(actions.createBusinessAction).toHaveBeenCalledWith({
        name: "Kape Isarog",
        businessTypeId: "t1",
        cityId: null,
        ownerEmail: "owner@example.com",
      }),
    );
    expect(await screen.findByRole("status")).toHaveTextContent("Created.");
  });

  it("keeps the dialog open and shows the refusal when the action fails", async () => {
    vi.mocked(actions.createBusinessAction).mockResolvedValue({
      ok: false,
      code: "INVITE_FAILED",
      message: "The invite could not be sent.",
    });
    open();

    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Kape Isarog" } });
    fireEvent.change(screen.getByLabelText("Owner email"), { target: { value: "owner@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Create and send invite" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("The invite could not be sent.");
    expect(screen.getByLabelText("Business name")).toBeInTheDocument();
  });

  it("cannot be submitted a second time while the first create is still in flight", async () => {
    // The server-side repeat guard (business-create.ts) is a read-then-write
    // and cannot stop two requests that start in the same instant. This button
    // is what covers that case, so it is pinned rather than assumed.
    let finish!: (value: { ok: true; message: string }) => void;
    vi.mocked(actions.createBusinessAction).mockReturnValue(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    open();

    fireEvent.change(screen.getByLabelText("Business name"), { target: { value: "Kape Isarog" } });
    fireEvent.change(screen.getByLabelText("Owner email"), { target: { value: "owner@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Create and send invite" }));

    const busy = await screen.findByRole("button", { name: "Creating..." });
    expect(busy).toBeDisabled();
    fireEvent.click(busy);
    expect(actions.createBusinessAction).toHaveBeenCalledTimes(1);

    finish({ ok: true, message: "Created." });
    expect(await screen.findByRole("status")).toHaveTextContent("Created.");
  });

  it("cannot be submitted without a name and an email", () => {
    open();
    expect(screen.getByRole("button", { name: "Create and send invite" })).toBeDisabled();
  });
});
