"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { TextField } from "@/components/ui/text-field";

import { createBusinessAction } from "./business-actions";
import type { RefOption } from "./types";

// Route A of business signup (onboarding spec 2026-11-10, section 3). Four
// fields and nothing else: everything a shop needs beyond these is the
// owner's to fill in once they accept the invite.

const SELECT_CLASS =
  "h-12 w-full rounded-md3-xs border border-outline bg-surface px-3 text-body-l text-on-surface outline-none focus:border-primary focus:ring-1 focus:ring-primary";

export function BusinessCreateForm({ types, cities }: { types: RefOption[]; cities: RefOption[] }) {
  const [open, setOpen] = React.useState(false);
  const [name, setName] = React.useState("");
  const [typeId, setTypeId] = React.useState(types[0]?.id ?? "");
  const [cityId, setCityId] = React.useState("");
  const [email, setEmail] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState<string | null>(null);

  function show() {
    setName("");
    setEmail("");
    setCityId("");
    setTypeId(types[0]?.id ?? "");
    setError(null);
    setDone(null);
    setOpen(true);
  }

  function close() {
    setOpen(false);
    setPending(false);
  }

  async function submit() {
    setPending(true);
    setError(null);

    const result = await createBusinessAction({
      name,
      businessTypeId: typeId,
      cityId: cityId === "" ? null : cityId,
      ownerEmail: email,
    });

    setPending(false);
    if (!result.ok) {
      setError(result.message);
      return;
    }
    setDone(result.message);
    close();
  }

  const incomplete = name.trim().length < 2 || email.trim().length === 0 || typeId === "";

  return (
    <div className="flex flex-col items-start gap-2 sm:items-end">
      <Button type="button" variant="filled" size="md" onClick={show}>
        Add a business
      </Button>
      {done ? (
        <p role="status" className="max-w-[40ch] text-body-s text-on-surface-variant sm:text-right">
          {done}
        </p>
      ) : null}

      <Dialog open={open} onClose={close} title="Add a business">
        <div className="flex flex-col gap-4">
          <p className="text-body-m text-on-surface-variant">
            The owner gets an email invite and finishes the setup. Customers cannot see the business until you approve
            it.
          </p>

          <TextField
            id="create-business-name"
            label="Business name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            autoComplete="off"
          />

          <div className="flex flex-col gap-1.5">
            <label htmlFor="create-business-type" className="text-label-l text-on-surface">
              Business type
            </label>
            <select
              id="create-business-type"
              value={typeId}
              onChange={(event) => setTypeId(event.target.value)}
              className={SELECT_CLASS}
            >
              {types.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-col gap-1.5">
            <label htmlFor="create-business-city" className="text-label-l text-on-surface">
              City (optional)
            </label>
            <select
              id="create-business-city"
              value={cityId}
              onChange={(event) => setCityId(event.target.value)}
              className={SELECT_CLASS}
            >
              <option value="">Not set yet</option>
              {cities.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
          </div>

          <TextField
            id="create-business-owner-email"
            label="Owner email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="off"
          />

          {error ? (
            <p role="alert" className="text-body-s text-error">
              {error}
            </p>
          ) : null}

          <Button type="button" variant="filled" size="touch" disabled={pending || incomplete} onClick={submit}>
            {pending ? "Creating..." : "Create and send invite"}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}
