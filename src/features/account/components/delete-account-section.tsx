"use client";

import * as React from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import { TextField } from "@/components/ui/text-field";
import { GENERIC_FAILURE, reportThrown } from "@/features/identity/messages";
import { purgeDeviceAfterAccountDeletion } from "@/features/pwa/account-purge";

import { deleteMyAccount } from "../actions";
import { DELETE_CONFIRMATION_WORD, isDeleteConfirmation } from "../confirmation";

// Delete my account, on /profile/settings.
//
// THE COPY IS PART OF THE CONTROL. This cannot be undone, so the screen says
// what goes AND what stays before the field is ever typed in - in particular
// that the points history is kept without a name on it, which is the one thing
// a person reading "delete" would not expect. It mirrors the privacy policy's
// "Deleting your account" section; if one changes, change the other.
//
// The typed word is a speed bump for a thumb, not the authorization: the server
// action re-checks it, and re-checks who is asking from the session.

export function DeleteAccountSection() {
  const router = useRouter();

  const [confirmation, setConfirmation] = React.useState("");
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);

  const confirmed = isDeleteConfirmation(confirmation);

  async function handleSubmit(event: React.FormEvent): Promise<void> {
    event.preventDefault();
    // The disabled attribute already stops a second tap; this stops the Enter
    // key, which submits a form whatever the button says.
    if (!confirmed || pending) return;

    setPending(true);
    setError(null);

    try {
      const result = await deleteMyAccount(confirmation);

      if (!result.ok) {
        // `||`, not `??`: an empty server message must not render an empty box.
        setError(result.message || GENERIC_FAILURE);
        setPending(false);
        return;
      }

      // `pending` is deliberately left true: the account no longer exists, and
      // re-enabling the button for the moment before the page changes would
      // offer an action that can only fail.
      //
      // The same device purge a logout does, plus this account's queued
      // receipts, which can never be replayed now. Not awaited: nothing on the
      // phone may hold somebody on the screen of an account that is gone.
      void purgeDeviceAfterAccountDeletion(
        typeof navigator === "undefined" ? undefined : navigator.serviceWorker,
      );

      router.replace("/login");
      router.refresh();
    } catch (thrown) {
      setError(reportThrown("delete account threw", thrown));
      setPending(false);
    }
  }

  return (
    <section className="flex flex-col gap-3" aria-labelledby="delete-account-heading">
      <h2 id="delete-account-heading" className="text-title-m text-on-surface">
        Delete your account
      </h2>

      <div className="flex flex-col gap-3 rounded-md3-md border border-error bg-surface-container p-4">
        <p className="text-body-m text-on-surface">
          This cannot be undone. You will be signed out and will not be able to sign in again.
        </p>
        <ul className="list-disc space-y-1 pl-5 text-body-s text-on-surface-variant">
          <li>
            We erase your name, phone number, photo, city and birthday, and remove your devices,
            favorites, notifications and the receipt photos you submitted.
          </li>
          <li>
            Your points history and the details read from your receipts are kept without your name,
            because businesses and our own records rely on them staying accurate. Any unused points and unclaimed rewards are
            lost.
          </li>
          <li>The record that you accepted our terms and privacy policy is kept.</li>
        </ul>

        <form className="flex flex-col gap-3" onSubmit={handleSubmit} noValidate>
          <TextField
            id="delete-confirmation"
            label={`Type ${DELETE_CONFIRMATION_WORD} to confirm`}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={confirmation}
            onChange={(event) => {
              setConfirmation(event.target.value);
              if (error !== null) setError(null);
            }}
          />

          {error !== null ? (
            <p role="alert" className="text-body-s text-error">
              {error}
            </p>
          ) : null}

          <Button
            type="submit"
            variant="outlined"
            size="touch"
            className="w-full border-error text-error"
            disabled={!confirmed || pending}
          >
            {pending ? "Deleting your account..." : "Delete my account"}
          </Button>
        </form>
      </div>
    </section>
  );
}
