"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

import { addAdminAction, changeAdminRoleAction, setAdminActiveAction } from "./admins-actions";
import type { AdminRosterActionResult } from "./admins-actions";
import { MAX_REASON_LENGTH, reasonProblem } from "./presenter";

// ===========================================================================
// The roster controls: the client islands of `/admin/admins`.
//
// RENDERED ONLY FOR A SUPER_ADMIN. The screen does not mount these for anyone
// else, so an `admin` or `support` gets a list and no control at all - not a
// disabled one. That is a courtesy, not the fence: every action behind these
// buttons re-checks super_admin against `platform_admins` on the server.
//
// Same rule as every other write in this portal (doc 31 section 11): a button
// opens a reason box, and only a typed reason enables the control that acts.
// Nothing updates optimistically. These buttons hand out and take away
// platform-wide authority; the row changes when the server says it did, by
// re-reading the page.
// ===========================================================================

/** Value and label kept here, not imported from `access.ts`: that module is server-only. */
const ROLE_OPTIONS = [
  { value: "support", label: "Support (read-only)" },
  { value: "admin", label: "Admin" },
  { value: "super_admin", label: "Super admin" },
] as const;

type RoleValue = (typeof ROLE_OPTIONS)[number]["value"];

const FIELD_CLASS =
  "w-full rounded-md3-xs border border-outline bg-surface p-2 text-body-m text-on-surface outline-none focus-visible:ring-2 focus-visible:ring-primary";

function ReasonField({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
}) {
  return (
    <>
      <label htmlFor={id} className="text-label-m text-on-surface">
        Why are you doing this? Required.
      </label>
      <textarea
        id={id}
        value={value}
        disabled={disabled}
        maxLength={MAX_REASON_LENGTH}
        onChange={(event) => onChange(event.target.value)}
        rows={2}
        placeholder="Who asked for this and why. This is the record."
        className={FIELD_CLASS}
      />
      <p className="text-label-s text-on-surface-variant">
        Recorded in the audit log against your name.
      </p>
    </>
  );
}

function Outcome({ result }: { result: AdminRosterActionResult | null }) {
  if (result === null || result.ok) return null;
  return (
    <p role="alert" className="text-body-s text-error">
      {result.message}
    </p>
  );
}

// ---------------------------------------------------------------------------
// Add an admin
// ---------------------------------------------------------------------------

export function AddAdminForm() {
  const router = useRouter();
  const [open, setOpen] = React.useState(false);
  const [email, setEmail] = React.useState("");
  const [role, setRole] = React.useState<RoleValue>("support");
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<AdminRosterActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  // A shape check only, to keep the button honest; the server validates.
  const emailLooksRight = /^\S+@\S+\.\S+$/.test(email.trim());
  const invalid = !emailLooksRight || reasonProblem(reason) !== null;

  function toggle(): void {
    setResult(null);
    setOpen((current) => !current);
  }

  function submit(): void {
    startTransition(async () => {
      const outcome = await addAdminAction({ email: email.trim(), role, reason: reason.trim() });
      setResult(outcome);
      if (outcome.ok) {
        setOpen(false);
        setEmail("");
        setReason("");
        setRole("support");
        router.refresh();
      }
    });
  }

  return (
    <section
      aria-labelledby="add-admin-heading"
      className="flex flex-col gap-3 rounded-md3-md border border-outline-variant bg-surface-container-lowest p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="add-admin-heading" className="text-title-m font-semibold text-on-surface">
            Add someone
          </h2>
          <p className="text-body-s text-on-surface-variant">
            They must already have a Giya account. This does not create one or send an invite.
          </p>
        </div>
        <Button type="button" size="sm" variant="tonal" aria-expanded={open} onClick={toggle}>
          {open ? "Cancel" : "Add an admin"}
        </Button>
      </div>

      {result !== null && result.ok && (
        <p role="status" className="text-body-s text-primary">
          {result.message}
        </p>
      )}

      {open && (
        <div className="flex flex-col gap-2">
          <label htmlFor="add-admin-email" className="text-label-m text-on-surface">
            Email of an existing Giya account
          </label>
          <input
            id="add-admin-email"
            type="email"
            value={email}
            disabled={pending}
            autoComplete="off"
            onChange={(event) => setEmail(event.target.value)}
            className={FIELD_CLASS}
          />

          <label htmlFor="add-admin-role" className="text-label-m text-on-surface">
            Role
          </label>
          <select
            id="add-admin-role"
            value={role}
            disabled={pending}
            onChange={(event) => setRole(event.target.value as RoleValue)}
            className={FIELD_CLASS}
          >
            {ROLE_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>

          <ReasonField id="add-admin-reason" value={reason} disabled={pending} onChange={setReason} />
          <Outcome result={result} />

          <div>
            <Button type="button" size="sm" variant="filled" disabled={pending || invalid} onClick={submit}>
              {pending ? "Working" : "Confirm: add admin"}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Per-admin controls
// ---------------------------------------------------------------------------

type RowAction = "role" | "active";

export interface AdminRowControlsProps {
  userId: string;
  role: string;
  isActive: boolean;
  /** The signed-in admin's own row: allowed, but said out loud before they confirm. */
  isSelf: boolean;
}

export function AdminRowControls({ userId, role, isActive, isSelf }: AdminRowControlsProps) {
  const router = useRouter();
  const otherRoles = ROLE_OPTIONS.filter((option) => option.value !== role);
  const [open, setOpen] = React.useState<RowAction | null>(null);
  const [nextRole, setNextRole] = React.useState<RoleValue>(otherRoles[0]?.value ?? "support");
  const [reason, setReason] = React.useState("");
  const [result, setResult] = React.useState<AdminRosterActionResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const reasonInvalid = reasonProblem(reason) !== null;
  const activeLabel = isActive ? "Deactivate" : "Reactivate";

  function toggle(action: RowAction): void {
    setResult(null);
    setReason("");
    setOpen((current) => (current === action ? null : action));
  }

  function submit(action: RowAction): void {
    startTransition(async () => {
      const outcome =
        action === "role"
          ? await changeAdminRoleAction({ userId, role: nextRole, reason: reason.trim() })
          : await setAdminActiveAction({ userId, active: !isActive, reason: reason.trim() });
      setResult(outcome);
      if (outcome.ok) {
        setOpen(null);
        setReason("");
        router.refresh();
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="tonal"
          aria-expanded={open === "role"}
          onClick={() => toggle("role")}
        >
          {open === "role" ? "Cancel" : "Change role"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant={isActive ? "outlined" : "tonal"}
          aria-expanded={open === "active"}
          onClick={() => toggle("active")}
          className={cn(isActive && "border-error text-error")}
        >
          {open === "active" ? "Cancel" : activeLabel}
        </Button>
      </div>

      {result !== null && result.ok && (
        <p role="status" className="text-body-s text-primary">
          {result.message}
        </p>
      )}

      {open !== null && (
        <div className="flex flex-col gap-2 rounded-md3-sm border border-outline-variant p-3">
          {isSelf && (
            <p className="rounded-md3-xs bg-error-container p-2 text-body-s text-on-error-container">
              This is your own account. If you go through with this you may lose access to this
              screen the moment it saves.
            </p>
          )}

          {open === "role" ? (
            <>
              <label htmlFor={`role-${userId}`} className="text-label-m text-on-surface">
                New role
              </label>
              <select
                id={`role-${userId}`}
                value={nextRole}
                disabled={pending}
                onChange={(event) => setNextRole(event.target.value as RoleValue)}
                className={FIELD_CLASS}
              >
                {otherRoles.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </>
          ) : (
            <p className="text-body-s text-on-surface-variant">
              {isActive
                ? "They lose admin access on their next request. Their row and their audit history stay."
                : "They get admin access back, with the role shown on this row."}
            </p>
          )}

          <ReasonField
            id={`reason-${userId}-${open}`}
            value={reason}
            disabled={pending}
            onChange={setReason}
          />
          <Outcome result={result} />

          <div>
            <Button
              type="button"
              size="sm"
              variant={open === "active" && isActive ? "outlined" : "filled"}
              disabled={pending || reasonInvalid}
              onClick={() => submit(open)}
              className={cn(open === "active" && isActive && "border-error text-error")}
            >
              {pending
                ? "Working"
                : open === "role"
                  ? "Confirm: change role"
                  : `Confirm: ${activeLabel.toLowerCase()}`}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
