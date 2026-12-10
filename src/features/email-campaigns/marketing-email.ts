import { renderEmail, type RenderedEmail } from "@/lib/email/render";

// What a marketing email says around the merchant's own words.
//
// Pure, and shared by the three places that need to agree: the worker that
// sends the real thing (src/workers/notify/marketing.ts), the "send a test to
// myself" action, and the composer's preview. One function, so the preview
// cannot promise a footer the email does not carry.
//
// THE MERCHANT WRITES TEXT, NOT HTML. Subject, body and the shop's own name go
// through src/lib/email/render.ts, which escapes every one of them. There is no
// image and no remote resource, so nothing in the message can report an open.

export interface MarketingEmailInput {
  readonly subject: string;
  readonly body: string;
  readonly businessName: string;
  /** Absolute. Built by ./unsubscribe.ts; an email is never rendered without one. */
  readonly unsubscribeUrl: string;
}

/** The line above the subject: who this is from, before anything else. */
export function marketingEyebrow(businessName: string): string {
  return `A message from ${businessName}`;
}

/** Why the reader is getting this, and who carried it. */
export function marketingFooterLines(businessName: string): string[] {
  return [
    `You are getting this because you are a customer of ${businessName} and you turned on marketing emails from shops you visit.`,
    "Sent by Giya, the rewards app, on the shop's behalf. The shop does not see your email address.",
  ];
}

export function renderMarketingEmail(input: MarketingEmailInput): RenderedEmail {
  return renderEmail({
    // No in-app link: the message is the merchant's, and the only link in it is
    // the one that turns these emails off.
    origin: null,
    businessName: input.businessName,
    eyebrow: marketingEyebrow(input.businessName),
    copy: { title: input.subject, body: input.body },
    footer: {
      lines: marketingFooterLines(input.businessName),
      unsubscribeUrl: input.unsubscribeUrl,
    },
  });
}
