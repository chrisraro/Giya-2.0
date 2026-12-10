import type { Metadata } from "next";

import { Button } from "@/components/ui/button";

// Where the unsubscribe link in a marketing email lands (/api/unsubscribe
// forwards a GET here). THIS PAGE ASKS; IT DOES NOT ACT. Opening it changes
// nothing, which is the point: mail scanners and link previewers open every
// link, and must not be able to opt anyone out. Only the button does, by
// POSTing the token back to /api/unsubscribe.
//
// A plain HTML form, so it works with JavaScript off and on a device that has
// never signed in. No session is read.
//
// IT LOOKS THE SAME FOR EVERY TOKEN. The token is not checked here: a real
// link, a forged one and no token at all render this same page, and the POST
// answers them all alike, so nothing reveals whether an account exists.

export const metadata: Metadata = {
  title: "Stop marketing emails | Giya",
  description: "Turn off marketing emails from shops on Giya.",
  robots: { index: false, follow: false },
  // The token is in this page's address; keep it out of any Referer header.
  referrer: "no-referrer",
};

export default async function UnsubscribePage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}) {
  const { token } = await searchParams;
  const value = typeof token === "string" ? token : "";

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 px-4 py-16">
      <h1 className="text-headline-m text-on-surface">Stop marketing emails from shops on Giya?</h1>
      <p className="text-body-l text-on-surface-variant">
        This turns off marketing emails from every shop on Giya for the account this link belongs
        to, not only the shop that sent the email.
      </p>
      <p className="text-body-m text-on-surface-variant">
        You will still get emails about your own account, such as a receipt that needs another
        photo. Your points and rewards are not affected, and you can turn marketing emails back on
        in Giya under Profile, then Preferences.
      </p>
      <form method="POST" action={`/api/unsubscribe?token=${encodeURIComponent(value)}`}>
        <input type="hidden" name="confirm" value="1" />
        <Button type="submit" size="touch">
          Stop marketing emails
        </Button>
      </form>
    </main>
  );
}
