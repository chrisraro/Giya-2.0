// Every outside company that receives personal or receipt data from Giya, what
// it receives, and why. Rendered by ./page.tsx.
//
// A separate module because a Next.js page file may only export the page and
// its route config, and page.test.tsx needs to read this list.
//
// THIS LIST IS DERIVED FROM THE CODE, AND HAS TO STAY THAT WAY. RA 10173
// section 16(c) entitles a data subject to know the recipients of their data,
// so an entry here is a factual claim. The `source` on each one is where the
// call is made; it is not rendered, it is how the next person checks the claim.
//
// ADDING AN INTEGRATION MEANS ADDING IT HERE, in the same change, and bumping
// LEGAL_PAGE_VERSIONS.privacy in src/features/identity/consents.ts - a new
// recipient is a material change to what people agreed to.
//
// DELIBERATELY ABSENT, because nothing sends them anything today:
//   * PayMongo - src/lib/integrations/paymongo.ts exists and nothing imports it.
//   * Firebase Cloud Messaging - `user_devices.fcm_token` is a column no code
//     writes. Push is standard Web Push (doc 41 section 5, 2026-12-10
//     amendment), which has no Firebase account behind it; what it does involve
//     is the browser maker's own push service, listed below.
//   * A self-hosted vLLM endpoint - src/lib/ai/vllm.ts has no caller.
//   * OpenStreetMap Nominatim - called only for a BUSINESS's own address in the
//     business portal (src/lib/maps/geocode.ts), so it is described under
//     "If you sign up as a business" on the page rather than listed here as a
//     recipient of consumer data.

export interface ServiceProvider {
  readonly name: string;
  /** What leaves Giya for this provider, in plain words. */
  readonly receives: string;
  /** The purpose. One provider, one job. */
  readonly why: string;
  /** Where in the repo the call is made. Not rendered. */
  readonly source: string;
}

export const SERVICE_PROVIDERS: readonly ServiceProvider[] = [
  {
    name: "Supabase",
    receives:
      "Everything in your account: your sign-in details, profile, preferences, receipts and receipt photos, points history, rewards and notifications.",
    why: "It is our database, sign-in system and file storage, and it runs the function that reads your receipts. All Giya data is stored there.",
    source: "src/lib/supabase, supabase/functions/ocr",
  },
  {
    name: "Google Cloud Vision",
    receives:
      "The photo of each receipt you scan. Not your name, email address or account details.",
    why: "To read the printed text on the receipt.",
    source: "supabase/functions/ocr/index.ts",
  },
  {
    name: "Groq",
    receives:
      "The text read from a receipt, which includes whatever is printed on it. Not the photo, and not your name, email address or account details.",
    why: "An AI model that helps pick out the store, date and total when our own rules cannot. It suggests; it never awards points on its own.",
    source: "src/lib/ai/llm.ts, src/features/receipts/extract.ts",
  },
  {
    name: "Hugging Face",
    receives:
      "An outline of the receipt text with the amounts, dates, times and reference numbers replaced by placeholders. Not the photo, and not your account details.",
    why: "To recognize which store's receipt format we are looking at, so it can be read correctly.",
    source: "src/features/receipts/embed.ts",
  },
  {
    name: "Upstash",
    receives:
      "Your account ID or IP address as a counter, short-lived copies of some responses we sent you, and background task messages that carry record IDs only.",
    why: "To limit how fast any one person can make requests, to stop the same action being applied twice, and to queue background work such as processing a receipt.",
    source: "src/lib/redis.ts, src/lib/rate-limit.ts, src/lib/queue/publish.ts",
  },
  {
    name: "Resend",
    receives: "Your email address and the content of the email we are sending you.",
    why: "To deliver the emails Giya sends you about your account, such as a notice that a receipt needs another photo. If you turn on marketing emails from shops you visit, it also delivers those: Giya sends them for the shop, and the shop never receives your email address.",
    source: "src/lib/email/send.ts, src/workers/notify/email.ts, src/workers/notify/marketing.ts",
  },
  {
    name: "hCaptcha",
    receives:
      "Your IP address and information about your browser and how you interact with the check, sent directly from your browser.",
    why: "To tell people from automated sign-ups on the sign-up, sign-in and password reset forms, when the check is turned on.",
    source: "src/components/auth/captcha.tsx",
  },
  {
    name: "MapTiler",
    receives:
      "Your IP address and which area of the map you are viewing, sent directly from your browser when a page shows a map. Not your account or your device location.",
    why: "To draw the map images on business and discovery pages.",
    source: "src/lib/maps/tile-source.ts",
  },
  {
    name: "Meta (Facebook)",
    receives:
      "If you choose Continue with Facebook, Meta signs you in and tells us your name, email address and profile picture. Separately, when you open the page of a business that shows its Facebook Page, your browser loads that content from Facebook, which receives your IP address and can read its own cookies.",
    why: "To let you sign in with Facebook if you choose to, and to show a business's own Facebook Page on its Giya page.",
    source: "src/app/(auth)/signup/page.tsx, facebook-page-embed.tsx",
  },
  {
    name: "Google sign-in",
    receives:
      "If you choose Continue with Google, Google signs you in and tells us your name, email address and profile picture. Google learns that you signed in to Giya.",
    why: "To let you sign in with Google instead of a password, only if you choose to.",
    source: "src/app/(auth)/signup/page.tsx",
  },
  {
    name: "Sentry",
    receives:
      "Only if error monitoring is turned on: a technical report of an error, which can include your internal account ID and the address of the page. We strip email addresses, IP addresses, cookies and the contents of requests before it is sent.",
    why: "To find and fix errors.",
    source: "src/lib/observability/sentry.ts",
  },
  // Web Push. NOT a company Giya has an account with: every browser delivers
  // push through its maker's service, and the browser picks it when the person
  // turns push on. Listed because it is still a recipient of a transmission
  // (RA 10173 section 16(c)). The message is encrypted to keys only that
  // browser holds (RFC 8291), so "cannot read it" is a property of the
  // protocol and not a promise about anyone's conduct.
  //
  // OWNER DECISION PENDING: this entry was added WITHOUT bumping
  // LEGAL_PAGE_VERSIONS.privacy. A bump sends every existing account through
  // /accept-terms again, and push stays off until VAPID keys are set and
  // migration 0092 is applied. Bump it in the change that turns push on.
  {
    name: "Your browser's push service",
    receives:
      "Only if you turn on push notifications on a device: an encrypted message for that browser, sent through the service run by the browser's maker (Google, Mozilla, Apple or Microsoft). It cannot read the message. It can see that Giya sent one, when, and to which browser.",
    why: "To deliver a push notification to a device where you turned push on. Browsers only accept push through their maker's own service, so Giya does not choose it.",
    source: "src/lib/push/send.ts, src/workers/notify/push.ts",
  },
];
