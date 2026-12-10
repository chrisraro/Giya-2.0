import { z } from "zod";

// Client-safe environment schema. Only NEXT_PUBLIC_* keys belong here since
// this module can be imported from browser code; Next.js statically inlines
// these at build time, so reads must be direct property accesses (not a
// dynamic key loop) for the inlining to work.
const envSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.string().url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(20),
  // Optional: when unset, the captcha widget does not render and auth calls
  // omit captchaToken. Build and dev must both work without it.
  NEXT_PUBLIC_HCAPTCHA_SITE_KEY: z.string().optional(),
  // NEXT_PUBLIC_MAPTILER_KEY is deliberately NOT declared here. It is read
  // directly in src/lib/maps/tile-source.ts, and that file explains why: the
  // whole contract of the map surfaces is that an absent key degrades to the
  // address text, so the function that answers "is a basemap available" must
  // never be able to throw - and every read through this module can, because
  // this schema fails as a unit. A missing Supabase URL must not present itself
  // as a broken map.
});

function loadEnv() {
  const parsed = envSchema.safeParse({
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    NEXT_PUBLIC_HCAPTCHA_SITE_KEY: process.env.NEXT_PUBLIC_HCAPTCHA_SITE_KEY,
  });

  if (!parsed.success) {
    const missing = parsed.error.issues
      .map((issue) => issue.path.join("."))
      .join(", ");
    throw new Error(
      `Invalid or missing environment variables: ${missing}. Check .env.local.`,
    );
  }

  return parsed.data;
}

export const env = loadEnv();

// Server-only environment schema. These keys must never be referenced at
// module scope (that would pull them into any bundle that imports this
// file, including client bundles) so evaluation is deferred to first call
// of getServerEnv() and memoized from then on.
//
// Validation is split by criticality, NOT parsed as one unit. The three keys in
// REQUIRED_SERVER_KEYS validate together and throw, because nothing works
// without them. Every other key is optional and is validated INDEPENDENTLY by
// getServerEnv(): an invalid optional value degrades to `undefined` with one
// console.warn naming the key (never the value). Parsing the lot as a unit made
// a single truncated advisory credential (GROQ_API_KEY, QSTASH_URL ...) throw
// for every caller, and callers catch that and degrade - src/lib/rate-limit.ts
// failed open and meta.ts reported "not configured" - so an LLM-key typo
// silently disabled rate limiting. The "a refinement here would throw for every
// getServerEnv() caller" comments below describe that old behaviour; they now
// hold only for the required trio, and the per-feature pairing rules still live
// in the feature modules for the reasons given.
const serverEnvSchema = z.object({
  UPSTASH_REDIS_REST_URL: z.string().url(),
  UPSTASH_REDIS_REST_TOKEN: z.string().min(20),
  REDEMPTION_TOKEN_SECRET: z.string().min(32),
  // Optional: the OCR container (docs/30-modules/36-receipt-ocr-pipeline.md
  // Stage 4) and its credentials arrive at the end of the build. With
  // OCR_SERVICE_URL unset the receipts pipeline selects the deterministic
  // stub provider, so the whole app runs, builds and tests without either
  // key. Setting both switches to the real container with no code change.
  //
  // The pair is deliberately NOT cross-validated here. A refinement on this
  // schema would make an OCR misconfiguration throw for every getServerEnv()
  // caller, taking down auth and rewards over a receipts-only problem. The
  // pairing rule ("URL without token is a misconfiguration") is enforced in
  // src/features/receipts/server/ocr/provider.ts, where the blast radius is
  // exactly the pipeline that needs it.
  OCR_SERVICE_URL: z.string().url().optional(),
  OCR_SERVICE_TOKEN: z.string().min(1).optional(),
  // The Supabase Edge Function OCR path (spec section 2.1), the second choice
  // in the same selection ladder and optional for the same reasons. The URL is
  // the function endpoint itself, e.g.
  // https://{ref}.supabase.co/functions/v1/ocr.
  //
  // OCR_FUNCTION_SECRET is the shared secret the function authenticates on. It
  // is deliberately NOT the service role key: the function needs no database
  // access at all (doc 36 Stage 4: "stateless, no DB access, no business
  // logic"), so authenticating it with the database god-key would spread our
  // highest-privilege credential across every OCR request for a capability the
  // function cannot use. A leaked OCR_FUNCTION_SECRET costs Hugging Face
  // credits and rotates with one command.
  //
  // Not cross-validated here, exactly like the OCR_SERVICE pair above: the
  // pairing rule lives in provider.ts where its blast radius is the receipts
  // pipeline and not every getServerEnv() caller.
  SUPABASE_EDGE_OCR_URL: z.string().url().optional(),
  OCR_FUNCTION_SECRET: z.string().min(1).optional(),
  // Optional for the same reason: the service-role key is a credential and
  // credentials land at the end of the build. Server-side readers that need
  // it (the receipt settings loader, later the processing orchestrator)
  // degrade to documented defaults and log rather than throwing, so a
  // key-less dev environment still runs the pipeline.
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(20).optional(),
  // Optional, and optional for the same "credentials land last" reason as the
  // OCR pair above. HF_TOKEN authenticates two Hugging Face calls: the VLM
  // transcription and the template layout embedding. With it unset,
  // src/features/receipts/embed.ts returns null from embedText and template
  // retrieval falls back to the existing heuristic selection, so the scan
  // still completes. An embedding outage must never fail a receipt.
  HF_TOKEN: z.string().min(1).optional(),
  // Optional override for the embedding model. The DEFAULT lives in
  // src/features/receipts/embed.ts, next to EMBEDDING_DIMENSIONS, because the
  // model and the vector width are one decision and not two: setting this to a
  // model with a different output dimension invalidates every embedding
  // already stored in the vector(384) column. See that file's header.
  HF_EMBED_MODEL: z.string().min(1).optional(),
  // Optional, and it must stay optional. src/lib/ai/llm.ts is the single LLM
  // entry point (docs/30-modules/38-ai-rag-platform.md section 1) and it fails
  // soft by contract: with no key it returns null and the receipt pipeline's
  // deterministic parse tiers stand alone, exactly as they do today. Making
  // this required would take down auth, rewards and the whole app over a
  // missing credential for an advisory feature, and would invert the one
  // safety property that keeps the LLM from being load-bearing.
  //
  // Not cross-validated against GROQ_MODEL, for the same reason the OCR pair
  // above is not: a refinement here throws for every getServerEnv() caller.
  GROQ_API_KEY: z.string().min(20).optional(),
  // The model id. Validated against the registry in src/lib/ai/models.ts
  // rather than here: this schema has no business knowing which models exist,
  // and an unregistered value there degrades to the task default with a
  // warning instead of throwing. An unregistered model has no price, so
  // accepting one silently would mean an unmetered call.
  GROQ_MODEL: z.string().min(1).optional(),

  // ---------------------------------------------------------------------
  // Queue (QStash) and email (Resend). All optional, all for the same
  // reason every credential above is: docs/30-modules/39-background-jobs.md
  // makes Postgres the truth and QStash merely the delivery, so an app with
  // none of these set still writes `jobs` rows, still raises in-app
  // notifications and still serves every screen. What it loses is delivery
  // and speed, which is exactly the degradation doc 39 designs for.
  //
  // src/lib/queue/publish.ts and src/lib/email/client.ts both fail soft on
  // absence, so nothing here needs a cross-field refinement - and a
  // refinement would be actively wrong for the reason the OCR pair states
  // above: it would make a queue misconfiguration throw for every
  // getServerEnv() caller, taking down auth and rewards over it.
  // ---------------------------------------------------------------------

  // The QStash REST base. REGIONAL, not global: `https://qstash.upstash.io`
  // answers 404 on this account, while `https://qstash-us-east-1.upstash.io`
  // serves /v2/publish, /v2/schedules and /v2/topics. Verified live
  // 2026-07-26. There is no default baked into the code precisely because the
  // obvious default is the one that does not work.
  QSTASH_URL: z.string().url().optional(),
  QSTASH_TOKEN: z.string().min(10).optional(),

  // The two signing keys, and they are a PAIR rather than a primary and a
  // spare. Upstash rotates by promoting `next` to `current`, so a request
  // signed either side of a rotation must verify, and src/lib/queue/verify.ts
  // tries both. Configuring only one is legal and halves the rotation window;
  // configuring neither means no request can be verified, which verify.ts
  // treats as "reject everything" rather than "accept everything". See its
  // header: this is the one place in this codebase where absence of a
  // credential must NOT degrade to permissive.
  QSTASH_CURRENT_SIGNING_KEY: z.string().min(10).optional(),
  QSTASH_NEXT_SIGNING_KEY: z.string().min(10).optional(),

  // The public origin the worker callbacks are published to, e.g.
  // https://giya.example. Absent means enqueue writes the `jobs` row and
  // skips the publish, because a callback URL that is not reachable from the
  // internet is not a callback. Localhost during development is exactly that
  // case, which is why this is optional rather than defaulted.
  QSTASH_CALLBACK_ORIGIN: z.string().url().optional(),

  // The app's own public origin, used to turn the app-relative hrefs the copy
  // matrix carries (`/scan/{id}`) into links that work in an email client.
  //
  // A separate key from QSTASH_CALLBACK_ORIGIN even though a real deployment
  // sets both to the same string, because they are two different requirements
  // that only happen to coincide: the callback origin must be reachable BY
  // QSTASH, and this one must be reachable by a person reading their mail. They
  // diverge the moment a tunnel is used for local worker testing. The email
  // renderer falls back from this to the callback origin, and with neither set
  // it drops the link rather than rendering a relative href that goes nowhere.
  APP_ORIGIN: z.string().url().optional(),

  RESEND_API_KEY: z.string().min(10).optional(),

  // ---------------------------------------------------------------------
  // Meta Business (docs/30-modules/42-integrations.md, "Meta Business
  // OAuth"). Both optional, and they are the reason the whole integration is
  // built DORMANT: the Meta app does not exist yet, and Meta requires app
  // review before most Page permissions work against a real account.
  //
  // With these unset every Meta surface degrades honestly and nothing throws:
  // src/lib/integrations/meta.ts reports itself unconfigured, the connect
  // action refuses with a message that names the missing variables, the
  // callback route answers 503 DEPENDENCY_UNAVAILABLE, the webhook rejects
  // (it cannot verify a signature without the secret, and rule 1 of the
  // webhook is fail-closed), and the portal renders a "not configured" card
  // instead of a Connect button that would open a broken consent dialog.
  //
  // Setting both activates the whole flow with NO code change. That is the
  // src/features/receipts/server/ocr/provider.ts contract, applied to an
  // OAuth integration.
  //
  // Deliberately NOT cross-validated here, for the reason every optional pair
  // above states: a refinement on this schema would make a Meta
  // misconfiguration throw for every getServerEnv() caller, taking down auth
  // and rewards over an integration nobody has connected yet. The pairing rule
  // ("an app id without its secret is a misconfiguration") is enforced in
  // src/lib/integrations/meta.ts, where the blast radius is the integration
  // that needs it.
  META_APP_ID: z.string().min(1).optional(),
  META_APP_SECRET: z.string().min(1).optional(),

  // The shared token Meta echoes during the webhook registration handshake
  // (`hub.verify_token`). An addition to doc 42's env registry table, which
  // lists only the app id and secret; the registry has been updated alongside
  // this line, per that doc's own "Adding a new integration" checklist item 3.
  //
  // A SEPARATE VARIABLE, not META_APP_SECRET reused. The verify token is typed
  // into Meta's app dashboard, so it is disclosed to everyone who can see that
  // console; the app secret signs every webhook and mints every token
  // exchange. One value for both means a screenshot of the console compromises
  // the signature scheme. Different blast radii, different secrets.
  //
  // Unset means the GET handshake is refused. That is the correct dormant
  // behaviour: nobody can complete a webhook registration for an app that does
  // not exist, and an endpoint that echoes any challenge presented to it is an
  // open redirect for whoever wants to register our URL against their app.
  META_WEBHOOK_VERIFY_TOKEN: z.string().min(1).optional(),

  // The AES-256-GCM key (or key list) for the `integration_connections` token
  // columns. Optional here for one specific reason: it is read straight from
  // process.env by src/lib/crypto/token-cipher.ts, which validates it far more
  // thoroughly than a length check can (32 bytes after decoding, the key-id
  // grammar, no duplicate ids), and which must be able to answer "is a key
  // configured" without throwing. It is declared anyway so this schema stays
  // the single inventory of server variables that doc 42's env registry can be
  // checked against.
  //
  // Format, per that file's header: `<material>` or `<id>:<material>` or a
  // comma-separated list whose FIRST entry is the active key.
  INTEGRATION_TOKEN_AES_KEY: z.string().min(32).optional(),

  // The From header. Configurable and defaulted in src/lib/email/client.ts to
  // Resend's shared `onboarding@resend.dev` sandbox sender, which is a
  // PLACEHOLDER: no domain is verified on this account yet, and the key in
  // use is send-scoped so it cannot even read the domains API to find out.
  // Once a domain is verified this becomes something like
  // `Giya <no-reply@giya.ph>` and nothing else changes.
  EMAIL_FROM: z.string().min(3).optional(),

  // The bearer token that gates GET /api/internal/metrics
  // (docs/50-ops/52-monitoring-observability.md, "the metrics probe").
  // Optional, and it has to stay that way even though this is a security
  // control and not a degrade-gracefully integration credential like the
  // pairs above: the route itself (src/app/api/internal/metrics/route.ts)
  // treats an absent token as "this deployment has not turned the probe on"
  // and answers 404, never as an open endpoint - so there is no unsafe state
  // for "optional" to produce here, only "not enabled yet".
  //
  // Declared here anyway, for the same reason INTEGRATION_TOKEN_AES_KEY is:
  // it keeps this schema the single inventory of server variables. The route
  // does NOT read it through getServerEnv() though - it reads
  // `process.env.METRICS_TOKEN` directly, exactly like
  // src/lib/supabase/service.ts reads SUPABASE_SERVICE_ROLE_KEY. That file's
  // header documents why at length: getServerEnv() validates this whole
  // object as a unit and throws naming every missing key, so a deployment
  // missing an unrelated required variable (UPSTASH_REDIS_REST_URL,
  // REDEMPTION_TOKEN_SECRET) would take the metrics probe down too - and
  // doc 52 has a QStash schedule invoking this probe every minute, so that
  // failure mode would page on a schedule. Reading process.env directly means
  // an absent or broken METRICS_TOKEN can only ever affect this one route.
  //
  // DELIBERATELY NO `.min()` HERE, unlike most of the optional secrets above.
  // A `.min(16)` would not only fail to protect this route (which never goes
  // through getServerEnv()) - it would actively endanger every OTHER caller
  // of getServerEnv(): src/lib/redis.ts (rate limiting and the idempotency
  // gate behind most of /api/v1), src/features/rewards/server/token.ts
  // (redemption signing), and src/lib/queue/publish.ts all call it, and
  // getServerEnv() throws for the WHOLE object the moment any one field
  // fails its schema. A truncated or typo'd METRICS_TOKEN paste - a field
  // those callers never read - would take all of them down, which is exactly
  // the "took out all eight business portal routes at once" incident
  // src/lib/supabase/service.ts's header warns about, just triggered by a
  // different field. The strength floor belongs next to the one reader that
  // actually enforces it: readMetricsToken() in
  // src/app/api/internal/metrics/route.ts, mirroring how service.ts
  // re-validates SUPABASE_SERVICE_ROLE_KEY's length locally instead of
  // trusting a schema no code path for it goes through.
  METRICS_TOKEN: z.string().optional(),

  // The ops recipient for src/lib/alerts/job-health.ts (task 2.5's "alert a
  // human when a scheduled job fails"): a bare email address, no `.min()`,
  // for the exact METRICS_TOKEN reason stated immediately above - a length
  // or format floor here would make getServerEnv() throw its whole object
  // for every OTHER caller (REDEMPTION_TOKEN_SECRET, UPSTASH_REDIS_REST_URL,
  // the queue publisher) on a truncated or malformed value of a variable
  // those callers never read. Declared here anyway so this schema stays the
  // single inventory of server variables, and NOT read through
  // getServerEnv() by its one consumer - job-health.ts reads
  // `process.env.OPS_ALERT_EMAIL` directly and validates the address shape
  // locally, mirroring readMetricsToken() in
  // src/app/api/internal/metrics/route.ts. Optional, and it has to stay
  // that way: with it unset the check still runs, still reads
  // sweep_job_health, still logs every incident it finds - it only sends no
  // mail, which is the documented dormant state every credential in this
  // file degrades to.
  OPS_ALERT_EMAIL: z.string().optional(),
  // Web Push (doc 41 section 5 as amended; src/lib/push/config.ts). All three
  // optional, and push is on only when all three are present and valid: with
  // any missing, the settings control says "not available yet", the fan-out
  // skips the push channel and nothing throws. Generate the pair once with
  // `npx web-push generate-vapid-keys`.
  //
  // The PUBLIC key is read here, on the server, and handed to the browser as a
  // prop by the settings page. It is deliberately NOT in the client schema
  // above: that schema fails as a unit, and a malformed push key must not be
  // able to present itself as a missing Supabase URL.
  //
  // Shapes are the encodings web-push itself insists on (base64url, no
  // padding: a 65-byte uncompressed P-256 point and a 32-byte scalar). Checked
  // here so a truncated paste degrades to "not available yet" with one warning
  // naming the key, instead of throwing inside a job.
  NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().regex(/^[A-Za-z0-9_-]{87}$/).optional(),
  VAPID_PRIVATE_KEY: z.string().regex(/^[A-Za-z0-9_-]{43}$/).optional(),
  // RFC 8292's `sub` claim: how a push service can reach the sender.
  VAPID_SUBJECT: z.string().regex(/^(mailto:.+@.+|https:\/\/.+)$/).optional(),
});

type ServerEnv = z.infer<typeof serverEnvSchema>;

// The keys whose absence or malformation must stop the process. Everything else
// in serverEnvSchema is optional and degrades alone (see the schema header).
const REQUIRED_SERVER_KEYS = [
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "REDEMPTION_TOKEN_SECRET",
] as const;
type RequiredServerKey = (typeof REQUIRED_SERVER_KEYS)[number];

function emptyToUndefined(value: string | undefined): string | undefined {
  return value === undefined || value.trim().length === 0 ? undefined : value;
}

let cachedServerEnv: ServerEnv | undefined;

export function getServerEnv(): ServerEnv {
  if (cachedServerEnv) {
    return cachedServerEnv;
  }

  const raw: Record<string, string | undefined> = {
    UPSTASH_REDIS_REST_URL: process.env.UPSTASH_REDIS_REST_URL,
    UPSTASH_REDIS_REST_TOKEN: process.env.UPSTASH_REDIS_REST_TOKEN,
    REDEMPTION_TOKEN_SECRET: process.env.REDEMPTION_TOKEN_SECRET,
    // An empty string is how a platform dashboard records "set but blank";
    // for an optional key that must read as absent, not as an invalid URL.
    OCR_SERVICE_URL: emptyToUndefined(process.env.OCR_SERVICE_URL),
    OCR_SERVICE_TOKEN: emptyToUndefined(process.env.OCR_SERVICE_TOKEN),
    SUPABASE_EDGE_OCR_URL: emptyToUndefined(process.env.SUPABASE_EDGE_OCR_URL),
    OCR_FUNCTION_SECRET: emptyToUndefined(process.env.OCR_FUNCTION_SECRET),
    SUPABASE_SERVICE_ROLE_KEY: emptyToUndefined(process.env.SUPABASE_SERVICE_ROLE_KEY),
    HF_TOKEN: emptyToUndefined(process.env.HF_TOKEN),
    HF_EMBED_MODEL: emptyToUndefined(process.env.HF_EMBED_MODEL),
    GROQ_API_KEY: emptyToUndefined(process.env.GROQ_API_KEY),
    GROQ_MODEL: emptyToUndefined(process.env.GROQ_MODEL),
    QSTASH_URL: emptyToUndefined(process.env.QSTASH_URL),
    QSTASH_TOKEN: emptyToUndefined(process.env.QSTASH_TOKEN),
    QSTASH_CURRENT_SIGNING_KEY: emptyToUndefined(process.env.QSTASH_CURRENT_SIGNING_KEY),
    QSTASH_NEXT_SIGNING_KEY: emptyToUndefined(process.env.QSTASH_NEXT_SIGNING_KEY),
    QSTASH_CALLBACK_ORIGIN: emptyToUndefined(process.env.QSTASH_CALLBACK_ORIGIN),
    APP_ORIGIN: emptyToUndefined(process.env.APP_ORIGIN),
    RESEND_API_KEY: emptyToUndefined(process.env.RESEND_API_KEY),
    META_APP_ID: emptyToUndefined(process.env.META_APP_ID),
    META_APP_SECRET: emptyToUndefined(process.env.META_APP_SECRET),
    META_WEBHOOK_VERIFY_TOKEN: emptyToUndefined(process.env.META_WEBHOOK_VERIFY_TOKEN),
    INTEGRATION_TOKEN_AES_KEY: emptyToUndefined(process.env.INTEGRATION_TOKEN_AES_KEY),
    EMAIL_FROM: emptyToUndefined(process.env.EMAIL_FROM),
    METRICS_TOKEN: emptyToUndefined(process.env.METRICS_TOKEN),
    OPS_ALERT_EMAIL: emptyToUndefined(process.env.OPS_ALERT_EMAIL),
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: emptyToUndefined(process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY),
    VAPID_PRIVATE_KEY: emptyToUndefined(process.env.VAPID_PRIVATE_KEY),
    VAPID_SUBJECT: emptyToUndefined(process.env.VAPID_SUBJECT),
  };

  const requiredShape = Object.fromEntries(
    REQUIRED_SERVER_KEYS.map((key) => [key, true as const]),
  ) as Record<RequiredServerKey, true>;
  const required = serverEnvSchema.pick(requiredShape).safeParse(raw);

  if (!required.success) {
    const missing = required.error.issues
      .map((issue) => issue.path.join("."))
      .join(", ");
    throw new Error(
      `Invalid or missing server environment variables: ${missing}. Check .env.local.`,
    );
  }

  const result: Record<string, unknown> = { ...required.data };
  const requiredKeys = new Set<string>(REQUIRED_SERVER_KEYS);
  for (const [key, schema] of Object.entries(serverEnvSchema.shape)) {
    if (requiredKeys.has(key)) continue;
    const parsed = schema.safeParse(raw[key]);
    if (parsed.success) {
      result[key] = parsed.data;
    } else {
      // Key name only: the value is a credential or a near-miss of one.
      console.warn(
        `[env] ${key} is set but invalid; treating it as unset so unrelated features keep working. Check .env.local.`,
      );
      result[key] = undefined;
    }
  }

  cachedServerEnv = result as ServerEnv;
  return cachedServerEnv;
}
