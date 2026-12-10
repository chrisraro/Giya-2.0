"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { reportThrown } from "@/features/identity/messages";

// "Download my data", on /profile/settings. Calls GET /api/v1/me/export.
//
// WHY A FETCH AND NOT `<a href download>`. A link with `download` saves
// whatever the server answers. That endpoint is limited to three calls an hour,
// so the fourth tap would save a 429 error envelope to the Downloads folder
// under a filename that says it is the person's data. Fetching first means a
// refusal becomes a sentence on the screen and only a real export becomes a
// file.

const EXPORT_ENDPOINT = "/api/v1/me/export";
const FALLBACK_FILENAME = "giya-data-export.json";

const EXPORT_FAILED = "We could not prepare your data just now. Please try again.";

/** The name the route put in Content-Disposition, or a safe default. */
function filenameFrom(response: Response): string {
  const match = /filename="([A-Za-z0-9._-]+)"/.exec(response.headers.get("Content-Disposition") ?? "");
  return match?.[1] ?? FALLBACK_FILENAME;
}

/** Retry-After comes from the limiter's real remaining TTL (handler.ts). */
function rateLimitedMessage(response: Response): string {
  const seconds = Number.parseInt(response.headers.get("Retry-After") ?? "", 10);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return "You have downloaded your data several times recently. Please try again later.";
  }
  const minutes = Math.max(1, Math.ceil(seconds / 60));
  return `You have downloaded your data several times recently. Try again in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`;
}

function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  // The export is one person's whole account; do not leave a live handle to it
  // on the page.
  URL.revokeObjectURL(url);
}

export function ExportDataButton() {
  const [pending, setPending] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [done, setDone] = React.useState(false);

  async function handleClick(): Promise<void> {
    if (pending) return;

    setPending(true);
    setError(null);
    setDone(false);

    try {
      const response = await fetch(EXPORT_ENDPOINT, {
        method: "GET",
        credentials: "same-origin",
        cache: "no-store",
        headers: { Accept: "application/json" },
      });

      if (response.status === 429) {
        setError(rateLimitedMessage(response));
        return;
      }
      if (!response.ok) {
        setError(EXPORT_FAILED);
        return;
      }

      saveBlob(await response.blob(), filenameFrom(response));
      setDone(true);
    } catch (thrown) {
      reportThrown("data export threw", thrown);
      setError(EXPORT_FAILED);
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 rounded-md3-md border border-outline-variant bg-surface-container p-4">
      <div className="flex flex-col gap-1">
        <span className="text-label-l text-on-surface">Download a copy of your data</span>
        <span className="text-body-s text-on-surface-variant">
          A JSON file with your profile, preferences, devices, receipts, points history, reward
          claims, favorites, loyalty cards and notifications.
        </span>
      </div>

      <Button
        type="button"
        variant="tonal"
        size="touch"
        className="w-full"
        disabled={pending}
        onClick={() => void handleClick()}
      >
        {pending ? "Preparing your data..." : "Download my data"}
      </Button>

      {error !== null ? (
        <p role="alert" className="text-body-s text-error">
          {error}
        </p>
      ) : null}
      {done ? (
        <p role="status" className="text-body-s text-on-surface-variant">
          Your download has started.
        </p>
      ) : null}
    </div>
  );
}
