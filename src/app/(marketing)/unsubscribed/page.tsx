import type { Metadata } from "next";
import Link from "next/link";

// The page /api/unsubscribe sends a reader to after they press the button on
// /unsubscribe (the link in a marketing email lands there first, and only the
// button's POST unsubscribes).
//
// IT SAYS THE SAME THING TO EVERYONE. The route redirects here for a real link
// and for a forged one alike, and this page is told nothing about which it was,
// so it cannot be used to learn whether an account exists. The one variation is
// `?status=retry`, set only when a valid link's change could not be saved.
//
// No session is read and none is needed: the reader may be on a device they
// have never signed in on.

export const metadata: Metadata = {
  title: "Unsubscribed | Giya",
  description: "Marketing emails from shops on Giya have been turned off.",
  robots: { index: false, follow: false },
};

export default async function UnsubscribedPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string | string[] }>;
}) {
  const { status } = await searchParams;
  const retry = status === "retry";

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-16">
      {retry ? (
        <>
          <h1 className="text-headline-m text-on-surface">We could not save that just now</h1>
          <p role="alert" className="text-body-l text-on-surface-variant">
            Your request to stop marketing emails did not go through. Please open the link in your
            email again in a few minutes.
          </p>
        </>
      ) : (
        <>
          <h1 className="text-headline-m text-on-surface">You are unsubscribed</h1>
          <p className="text-body-l text-on-surface-variant">
            Marketing emails from shops on Giya are now turned off for the account this link belongs
            to. This covers every shop, not only the one that sent the email.
          </p>
          <p className="text-body-m text-on-surface-variant">
            You will still get emails about your own account, such as a receipt that needs another
            photo. Your points and rewards are not affected.
          </p>
        </>
      )}
      <p className="text-body-m text-on-surface-variant">
        You can turn marketing emails on or off at any time in Giya under Profile, then Preferences.{" "}
        <Link href="/profile/settings" className="text-primary hover:underline">
          Open Preferences
        </Link>
      </p>
    </main>
  );
}
