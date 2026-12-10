# 26 — Ratified Schema Amendments (v1.1)

Deltas surfaced while writing the module specs (`../30-modules/`), reviewed and **ratified for inclusion**. They will be merged into files `21`–`25` when the corresponding migrations are authored (README golden rule 8: docs and schema move together, same PR). **Until then, this file is part of the canonical schema** — module docs may rely on everything marked ACCEPTED below.

Conventions per `20-data-model.md` (`-- +audit` = standard audit + soft-delete columns; UUIDv7 PKs; RLS patterns P1–P4 per `../10-architecture/12-multi-tenancy-rls.md`). Each amendment lists **source doc · phase · status**. Enum additions ratified here are mirrored in the enum registry in `20-data-model.md`.

## Decision summary (optional / decide items)

| Item | Decision | Rationale (one line) |
|---|---|---|
| `notifications.kind_class` (30) | **DEFERRED** | Classification already lives in the `kinds.ts` code registry (25 registry note); a column duplicates code-owned data for a rare retention query. |
| `business_verifications.submitted_round` (31) | **DEFERRED** | Round number is cheaply derived by counting prior rows at admin-queue volumes; revisit only if queue queries show strain. |
| `moderation_requests` table (31) | **DEFERRED** | Support suspension-request flow is [V1]; MVP unaffected; `audit_logs` action `suspension.requested` suffices until V1 planning decides. |
| `ai_conversations.language` (38) | **ACCEPTED [V1]** | Cheap column; documented AI analytics segmentation (language mix) depends on it — re-classifying chats later is costlier. |
| `fraud_cases` table (37) | **DEFERRED** | Ring/case grouping via `fraud_signals.evidence` JSONB is sufficient until the [V1] admin queue demonstrably outgrows it. |
| `email_suppressions` table (42) | **DEFERRED** | Speculative re-registration edge case; `consumers.email_enabled` auto-off (bounce webhook) is the documented mechanism. |
| `promotion_redemptions` table (34) | **DEFERRED [SCALE]** | Counter-honored promos have no in-system redemption event at MVP/V1 by design; adds counter friction for near-zero pilot value. |
| `receipts` image columns nullable for non-scan sources (36) | **DEFERRED [SCALE]** | Only needed when POS/digital source adapters are built; check-constraint relaxation lands with that work. |
| `events` table (40) | **DEFERRED [SCALE]** | Only if product analytics outgrows Vercel Analytics + domain tables; sketch recorded below for partition-readiness. |

---

## Amendments to `21-schema-identity.md`

### A21.1 `profiles.birth_date_updated_at` — source `../30-modules/30-platform-core.md` · [MVP] · ACCEPTED

Enforces the editable-once-per-rolling-year birth-date rule (30 §4.3) without an `audit_logs` scan on the hot path.

```sql
alter table public.profiles
  add column birth_date_updated_at timestamptz;
-- set by the profile service whenever birth_date changes; null = never set/changed
```

### A21.2 New table `user_consents` — source `../30-modules/30-platform-core.md` · [MVP capture; re-consent flow V1] · ACCEPTED

Records who accepted which `cms_pages` version; required for the versioned re-consent hook (30 §6.4) — `cms_pages.version` exists in 25 but nothing recorded acceptance.

```sql
-- RLS: P2 (insert/read own); no update/delete grants (consent records are immutable).
create table public.user_consents (
  id           uuid primary key default uuid_generate_v7(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  page_slug    text not null,               -- cms_pages.slug ('terms', 'privacy', …)
  version      integer not null,            -- cms_pages.version accepted
  consented_at timestamptz not null default now(),
  ip           inet,
  unique (user_id, page_slug, version)
);
create index user_consents_user_idx on public.user_consents (user_id, page_slug, version desc);
```

As built: the only writer is the account itself, through `insertLegalAcceptance` in `src/features/identity/server/legal-acceptance.ts`, as `insert ... on conflict (user_id, page_slug, version) do nothing`. The unique key above is what makes recording idempotent, so no migration was needed to record consent at sign-in (30 §2.1). `version` is the integer in `LEGAL_PAGE_VERSIONS` (`src/features/identity/consents.ts`), not yet `cms_pages.version`.

### A21.3 `consumers.scan_blocked_until` — source `../30-modules/37-fraud-detection.md` · [MVP] · ACCEPTED

Durable cooldown for the consequences ladder step 2 (Redis is the fast path; Postgres is truth per D4).

```sql
alter table public.consumers
  add column scan_blocked_until timestamptz;
-- submit during cooldown → 403 CONSUMER_SCAN_BLOCKED (37)
```

### A21.4 `businesses.rating_avg` + `businesses.rating_count` — source `../30-modules/33-consumer-pwa.md` · [V1] · ACCEPTED · migration `0090_reviews.sql` (written 2026-12-10, applied by the owner)

Denormalized review aggregates, so business cards and ISR pages show ratings without aggregating `reviews` per render.

**As built, one change from the sentence this replaced ("maintained by the review service"):** the columns are maintained by the trigger `reviews_refresh_business_rating` on `public.reviews`, in the same transaction as the write, and never by application code. A service that reads the rows and then writes an average has a race between two concurrent reviews; the trigger takes the business row lock (`FOR NO KEY UPDATE`, which does not block foreign-key inserts) and only then recomputes from the rows, so the second writer always sees the first. It recomputes rather than increments, so a value that was ever wrong heals on the next write. Only `published`, not-deleted reviews count.

```sql
alter table public.businesses
  add column rating_avg   numeric(3,2) check (rating_avg between 1.00 and 5.00),
  add column rating_count integer not null default 0 check (rating_count >= 0);
```

### A21.5 `business_verifications.submitted_round` — source `../30-modules/31-admin-portal.md` · DEFERRED

See decision summary. No DDL ratified.

---

### A21.6 New tables `push_subscriptions` + `push_deliveries` (Web Push instead of FCM) — source `../30-modules/41-pwa-offline.md` §5 amendment · [MVP] · migration `0092_push_subscriptions.sql` (written 2026-12-10, applied by the owner)

**Deviation from v1.0.** Docs 21, 39, 41 and 42 chose Firebase Cloud Messaging and reserved `user_devices.fcm_token` for it. No Firebase project exists, so push is built as standard Web Push with VAPID keys (reasons and the full design in doc 41 §5). A Web Push subscription is an endpoint plus two keys and is not a device/session row, so it gets its own table. `user_devices.fcm_token` is left in place, unused, so a later move to FCM needs no undo.

```sql
create table public.push_subscriptions (
  id           uuid primary key default private.uuid_generate_v7(),
  user_id      uuid not null references public.profiles(id) on delete cascade,
  endpoint     text not null unique,          -- https only, <= 2048; the subscription's identity
  p256dh       text not null,                 -- RFC 8291 public key, base64url
  auth         text not null,                 -- RFC 8291 auth secret, base64url
  user_agent   text,                          -- label only
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- Idempotency ledger for notify.push: claimed BEFORE each send.
create table public.push_deliveries (
  notification_id uuid not null references public.notifications(id) on delete cascade,
  subscription_id uuid not null references public.push_subscriptions(id) on delete cascade,
  created_at      timestamptz not null default now(),
  primary key (notification_id, subscription_id)
);
```

- **RLS.** `push_subscriptions`: owner `select` and `delete` only (`user_id = auth.uid()`). No client `insert`/`update` grant: registration is a server write under the service role, because re-registering an endpoint another account still holds must **move** the row (a shared phone changed hands) and RLS must not let one user do that to another's row. `p256dh` and `auth` are not readable by any client role (column grants). `push_deliveries`: RLS on, no policies, service role only.
- **Hard delete** (golden rule 7's exception): a subscription is a delivery credential, not business data. Removed on "turn off", on a 404/410 from the push service, and on account deletion. No audit columns, no `deleted_at`.
- **Not exported** in the account data export: the row is nothing but a live credential.
- Structural pgTAP: `supabase/tests/push_subscriptions_0092_smoke.sql`.

## Amendments to `22-schema-catalog.md`

No amendments proposed against the catalog schema in v1.1.

---

## Amendments to `23-schema-campaigns.md`

### A23.1 `points_rules.expires_after_days` — source `../30-modules/35-points-engine.md` · [MVP] · ACCEPTED

The earn pipeline must stamp `points_transactions.expires_at` (MVP roadmap: "expiry dates set"), but no schema location stored the business's expiry policy. Configured on the **base** rule (null = points never expire); the pipeline stamps `receipt_date + expires_after_days`. Portal warns on shortening the TTL (35 §7 FIFO monotonicity caveat).

```sql
alter table public.points_rules
  add column expires_after_days integer check (expires_after_days > 0);
```

### A23.2 Partial unique index `pt_referral_once` — source `../30-modules/35-points-engine.md` · [V1] · ACCEPTED

DB-enforces one referral grant per side per triggering receipt (35 §10); referrer and referee take different pair locks, so a service guard alone is race-prone.

```sql
create unique index pt_referral_once
  on public.points_transactions (consumer_id, receipt_id)
  where type = 'referral_bonus';
```

### A23.3 Partial unique index `pt_reverses_once` — source `../30-modules/35-points-engine.md` · [V1] · ACCEPTED

At most one `clawback`/`reversal` per original ledger row (35 §9); cheap to make structural on an immutable table.

```sql
create unique index pt_reverses_once
  on public.points_transactions (reverses_id)
  where reverses_id is not null;
```

### A23.4 `rewards.value_centavos` — source `../30-modules/40-analytics.md` · [V1] · ACCEPTED

Business-declared peso value of a reward; enables the honest consumer savings estimate and reward-cost reporting (no invented peso values).

```sql
alter table public.rewards
  add column value_centavos integer check (value_centavos >= 0);
```

---

## Amendments to `24-schema-receipts-ai.md`

### A24.1 `ocr_results.error` — source `../30-modules/36-receipt-ocr-pipeline.md` · [MVP] · ACCEPTED

Persists the failure reason on unsuccessful OCR attempts (previously only `jobs.last_error`, which is per-job, not per-attempt).

```sql
alter table public.ocr_results
  add column error text;
```

### A24.2 `receipts.parse_meta` — source `../30-modules/36-receipt-ocr-pipeline.md` · [MVP] · ACCEPTED

Per-field extraction provenance for the review UI chips: `{field: {tier: 'template'|'heuristic'|'llm', conf}}` — previously reconstructable only from logs.

```sql
alter table public.receipts
  add column parse_meta jsonb;
```

### A24.3 `fraud_signal_type` additions — sources `../30-modules/37-fraud-detection.md` · ACCEPTED

New values (check-constraint migration + `constants.ts` + the enum registry in `20-data-model.md`, one PR):

- `staff_self_scan` **[MVP]** — proper home for the S9 staff self-scanning guard (interim encoding under `velocity` retires with this migration).
- `referral_abuse` **[V1]** — ring-sweep referral-abuse cases as first-class signal rows.
- `device_shared` **[V1]** — ring-sweep shared-device cases as first-class signal rows.

```sql
alter table public.fraud_signals drop constraint fraud_signals_signal_check;
alter table public.fraud_signals add constraint fraud_signals_signal_check check (signal in
  ('image_hash_dup','ocr_similarity_dup','receipt_number_dup','velocity',
   'timestamp_anomaly','gps_mismatch','amount_anomaly','ai_confidence_low',
   'staff_self_scan',                       -- [MVP v1.1]
   'referral_abuse','device_shared'));      -- [V1 v1.1]
```

### A24.4 Trigram index on `ocr_results.raw_text` — source `../30-modules/37-fraud-detection.md` · [V1] · ACCEPTED

For S2 `ocr_similarity_dup` candidate search (`pg_trgm` `similarity()`); a normalized-text companion column may be added at migration time if index bloat demands.

```sql
create index ocr_results_rawtext_trgm
  on public.ocr_results using gin (raw_text gin_trgm_ops);
```

### A24.5 New table `business_knowledge` — source `../30-modules/38-ai-rag-platform.md` · [V1] · ACCEPTED

Tenant-authored FAQs, policies, and documents — the source rows for `embeddings.source_type` values `faq`, `policy`, `document` (the `faqs` table in 25 is platform CMS, admin-authored, not tenant content). Writes emit the `ai.embed_refresh` trigger (38 §2).

```sql
-- RLS pattern: P1 (owner/manager write; staff read own tenant). No public read path —
-- consumers see this content only through the assistant; retrieval runs service-role
-- against embeddings (RLS deny-all), per 24.
create table public.business_knowledge (
  id           uuid primary key default uuid_generate_v7(),
  business_id  uuid not null references public.businesses(id) on delete cascade,
  kind         text not null check (kind in ('faq','policy','document')),
  title        text,                        -- policy/document title
  question     text,                        -- kind='faq'
  body         text,                        -- faq answer / policy section body
  storage_path text,                        -- kind='document' uploads; bucket: business-documents
  status       text not null default 'draft' check (status in ('draft','published')),
  check (kind <> 'faq' or question is not null),
  check (kind <> 'document' or storage_path is not null)
  -- +audit, +deleted_at
);
create index business_knowledge_biz_idx
  on public.business_knowledge (business_id, kind)
  where status = 'published' and deleted_at is null;
```

### A24.6 `embeddings.search_tsv` generated column + GIN index — source `../30-modules/38-ai-rag-platform.md` · [V1] · ACCEPTED

The FTS leg of hybrid retrieval (38 §3) in one SQL statement over the single embeddings table (per-source FTS was rejected: one query per source type).

```sql
alter table public.embeddings
  add column search_tsv tsvector
    generated always as (to_tsvector('simple', unaccent(content))) stored;
create index embeddings_tsv_idx on public.embeddings using gin (search_tsv);
```

### A24.7 `ai_conversations.language` — source `../30-modules/38-ai-rag-platform.md` · [V1] · ACCEPTED (see decision summary)

Detected on first message; lets analytics segment language mix without re-classifying chats.

```sql
alter table public.ai_conversations
  add column language text check (language in ('en','tl','taglish'));
```

### A24.8 `receipts` image columns nullable for non-scan sources — source `../30-modules/36-receipt-ocr-pipeline.md` · [SCALE] · DEFERRED

Relax `image_path`/`image_hash`/`sha256` to nullable **only** when `source <> 'scan'` (e.g. `check (source = 'scan' or image_path is not null)` per column) — lands with the POS/digital source adapters. No DDL ratified now.

### A24.9 `fraud_cases` table — source `../30-modules/37-fraud-detection.md` · [V1] · DEFERRED

See decision summary. Ring cases remain grouped evidence in the admin fraud queue.

---

## Amendments to `25-schema-platform.md`

### A25.1 `notifications.kind_class` — source `../30-modules/30-platform-core.md` · DEFERRED

Decision: **fold into the kind registry** — transactional/marketing classification lives on the kind entry in `src/features/notifications/kinds.ts` (30 §5.4), as that doc itself recommends. Retention/reporting SQL uses a generated kind list from the registry.

### A25.2 `jobs.qstash_message_id` + `jobs.heartbeat_at` + dead-jobs partial index — source `../30-modules/39-background-jobs.md` · [MVP] · ACCEPTED

Transport-level correlation with the QStash DLQ, durable heartbeat mirror for reclaim decisions when Redis was flushed, and the admin Queue Status dead-list index.

```sql
alter table public.jobs
  add column qstash_message_id text,        -- set on publish; DLQ correlation + transport dedup
  add column heartbeat_at      timestamptz; -- durable mirror of the Redis heartbeat (Redis stays the hot path)
create index jobs_dead_idx on public.jobs (queue, finished_at desc)
  where status = 'dead';
```

### A25.3 `analytics_daily_business` additions — sources `../30-modules/40-analytics.md`, `../30-modules/33-consumer-pwa.md` · ACCEPTED

- `visits` **[MVP]** — the canon visit rule (distinct consumer × Manila day); `receipts_approved` cannot serve.
- `receipts_submitted` **[MVP]** — per-tenant scan-funnel denominator (auto-approval rate per business).
- `favorites_added` **[V1]** — daily new `favorites` rows per business; required input for the trending score (33).

```sql
alter table public.analytics_daily_business
  add column visits             integer not null default 0,
  add column receipts_submitted integer not null default 0,
  add column favorites_added    integer not null default 0;   -- [V1]
```

### A25.4 New table `analytics_daily_platform` — source `../30-modules/40-analytics.md` · [V1] · ACCEPTED

Platform-wide daily rollup so admin dashboards avoid full scans over per-business rollups. Written by the nightly rollup orchestrator; RLS: admin read only (service writes).

```sql
create table public.analytics_daily_platform (
  day                       date primary key,
  businesses_active         integer not null default 0,
  businesses_verified_total integer not null default 0,
  consumers_new             integer not null default 0,
  wasc                      integer not null default 0,
  receipts_submitted        integer not null default 0,
  receipts_approved         integer not null default 0,
  receipts_rejected         integer not null default 0,
  gross_sales_centavos      bigint  not null default 0,
  points_earned             integer not null default 0,
  points_redeemed           integer not null default 0,
  ai_cost_micros            bigint  not null default 0,
  ocr_cost_micros           bigint  not null default 0
);
```

### A25.5 `notifications.opened_at` — sources `../30-modules/40-analytics.md`, `../30-modules/42-integrations.md` · [V1] · ACCEPTED

Deep-link open tracking (push open beacon) to close the push→visit attribution gap.

```sql
alter table public.notifications
  add column opened_at timestamptz;
```

### A25.6 New table `integration_connections` — source `../30-modules/42-integrations.md` · [V1] · ACCEPTED

Tenant OAuth connections (Meta Business at V1). A typed row beats an opaque `settings` JSONB: per-row encryption, expiry tracking, status lifecycle, uniqueness per external account, admin visibility. Tokens AES-256-GCM app-layer encrypted (`../10-architecture/15-security.md`), never logged, never selected by client-reachable query paths.

```sql
-- RLS: P1 owner/manager read own tenant (token columns excluded from client DTOs); writes service-only.
create table public.integration_connections (
  id                 uuid primary key default uuid_generate_v7(),
  business_id        uuid not null references public.businesses(id) on delete cascade,
  provider           text not null check (provider in ('meta_business','google_business')), -- extend by migration
  status             text not null default 'connected'
                       check (status in ('connected','expired','revoked','error')),
  external_account_id text not null,            -- FB Page ID / IG business account ID
  external_account_name text,
  scopes             text[] not null default '{}',
  access_token_encrypted  bytea not null,       -- AES-256-GCM app-layer
  refresh_token_encrypted bytea,
  token_expires_at   timestamptz,
  last_synced_at     timestamptz,
  error              text,
  unique (business_id, provider, external_account_id)
  -- +audit, +deleted_at
);
create index integration_connections_biz_idx
  on public.integration_connections (business_id, provider);
```

### A25.7 `email_suppressions` table — source `../30-modules/42-integrations.md` · DEFERRED

See decision summary; `consumers.email_enabled` remains the sole suppression mechanism.

### A25.8 `events` table — source `../30-modules/40-analytics.md` · [SCALE] · DEFERRED

Sketch recorded for partition-readiness (monthly `PARTITION BY RANGE (created_at)` per `20-data-model.md`); built only if product analytics outgrows Vercel Analytics + domain tables:

```sql
-- [SCALE] sketch — NOT ratified for migration
create table public.events (
  id          uuid primary key default uuid_generate_v7(),
  user_id     uuid,
  business_id uuid,
  name        text not null,
  props       jsonb not null default '{}',
  created_at  timestamptz not null default now()
);
```

### A25.9 Email marketing sends — sources `../30-modules/32-business-portal.md` §11.1, `../30-modules/39-background-jobs.md` (`notify.email`), `../30-modules/42-integrations.md` (Resend) · [V1] · migration `0091_email_marketing_sends.sql` (written 2026-12-10, applied by the owner)

Email marketing sends from the business portal. The canonical DDL is the migration; this entry records what it adds and where it departs from docs 23 and 25.

**New tables**

```sql
-- One row per send. Immutable. Owner and manager of the business read their own rows (RLS);
-- the only writer is public.send_email_campaign.
create table public.email_campaigns (
  id               uuid primary key default uuid_generate_v7(),
  business_id      uuid not null references public.businesses(id) on delete cascade,
  subject          text not null,     -- 1..120 characters, one line
  body             text not null,     -- 1..2000 characters, plain text
  recipient_count  integer not null,  -- 1..2000, the per-send cap
  created_by       uuid references auth.users(id) on delete set null,
  request_id       text not null,     -- the composer's id for this send; unique (business_id, request_id)
  created_at       timestamptz not null default now()
);

-- Append-only record of every change to consumers.marketing_opt_in, written by a trigger
-- on consumers. The owner of the row reads it (RLS); nobody edits it. Same idea as user_consents.
create table public.marketing_consent_events (
  id          uuid primary key default uuid_generate_v7(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  opted_in    boolean not null,
  source      text not null check (source in ('settings','unsubscribe_link')),
  created_at  timestamptz not null default now()
);
```

**Changes to `notifications`**

- `email_campaign_id uuid references email_campaigns(id) on delete cascade`, immutable after insert.
- Unique index on `(email_campaign_id, user_id)` where `email_campaign_id is not null`. This is the per-campaign, per-recipient idempotency key: a campaign can hold one row per recipient, and the worker sends only rows still `pending`.
- `kind` gains `campaign_push`. A `campaign_push` row always has `channel = 'email'` and always names its campaign (check constraint).

**Functions** (all `SECURITY DEFINER`, `search_path = ''`, grants pinned in `supabase/tests/email_marketing_sends_0091_smoke.sql`)

| Function | Caller | What it does |
|---|---|---|
| `send_email_campaign(business, subject, body, request_id)` | `authenticated` | One transaction, **idempotent on `request_id`**: the composer mints one id per form, and a second call with the same id (a double click, a retry) returns the first campaign with `replay: true` and writes nothing. Otherwise: caller is an active owner or manager; business is `active`; flag `email_marketing` is on; fewer than 2 sends in the last 7 days (serialized by a `FOR NO KEY UPDATE` lock on the business row, which does not block receipts or points for that shop); resolve the audience; insert the campaign, one `pending` `notifications` row per recipient, and one `audit_logs` row (`email_campaign.sent`). |
| `email_campaign_audience_count(business)` | `authenticated` | The size of the audience. A number, never a list. |
| `email_campaign_summaries(business)` | `authenticated` | The business's last 20 sends with queued, sent and failed counts. |
| `unsubscribe_marketing(user)` | `service_role` | Sets `consumers.marketing_opt_in = false`. Idempotent; called by a `POST` to `/api/unsubscribe` after it verifies the signed link (a `GET` never calls it). |

**The audience rule** (`private.email_campaign_audience`): a `business_customers` row for the business that is not `blacklisted`; `consumers.marketing_opt_in` and `consumers.email_enabled` both true; at least one recorded opt-in in `marketing_consent_events`; profile not suspended and not soft-deleted; auth user not deleted, not banned, with a confirmed email address. Capped at 2,000 per send, most recent visitors first.

**Deviations from the canonical docs**

1. `25-schema-platform.md` sketches `notifications.campaign_id → campaigns`, and `32-business-portal.md` §11.1 attaches an ad-hoc message to a `promotion` campaign with `offer_kind = 'announcement'`. This build does neither: a send is an `email_campaigns` row and the link column is `notifications.email_campaign_id`. Reason: `campaigns` is the public offer model, with a lifecycle and earning rules, and rows in it appear on the business's public page. A one-off email is a message, not an offer. If the composer in §11.1 is built later, `email_campaigns` can gain a `campaign_id`.
2. `39-background-jobs.md` batches 500 notifications per `notify.email` job. Marketing sends use 100, which is what one worker run sends comfortably in the queue's 60 second budget. The dedupe key is `{email_campaign_id}:{batch_no}` as doc 39 says.
3. An opt-in that predates this migration has no row in `marketing_consent_events`, so it is not in any audience until the consumer confirms it. This is deliberate: the consent wording changed to name email from shops, and a preference with no recorded timestamp is not a recorded consent. The preferences screen agrees with the audience: for such a consumer the switch is shown off with one line asking them to turn it on again, and turning marketing on is always written as off then on so the trigger records it.
4. Unsubscribe is global (it clears `consumers.marketing_opt_in`), as `42-integrations.md` specifies. There is no per-business opt-out.
5. `30-platform-core.md` §5.3 gives `campaign_push` the channels push, in_app and email. Only email is written. The consent is worded for email, so there is no inbox copy.

---

### A25.10 Reviews as built — sources `25-schema-platform.md` (reviews), `../30-modules/33-consumer-pwa.md` "Reviews" · [V1] · migration `0090_reviews.sql` (written 2026-12-10, applied by the owner)

The `reviews` block in 25 now shows the table as built. What differs from v1.0, and why:

| Topic | v1.0 (25 / 33) | As built | Why |
|---|---|---|---|
| Who may review | Any signed-in consumer; `is_verified_customer` is a badge | Only a consumer holding at least one `earn` ledger row at that business that came from a receipt and has not been clawed back or reversed. Not suspended. Not on the business's team (`business_staff` invited or active, any role). Enforced in `private.review_block_reason`, called by `submit_review`. | Owner decision 2026-12-10: reviews serve discovery, so a review must come from a real purchase. `is_verified_customer` is therefore always `true` on write; the column stays so the rule can be relaxed without a schema change. |
| A business reporting a review | `status = 'flagged'`, invisible to the public | The report is stored in `flagged_reason` / `flagged_by` / `flagged_at` and the status stays `published` until an admin decides | Wiring a merchant's report to an invisible status lets a shop take down any review by reporting it. `flagged` stays in the check constraint for a future automated hold; nothing writes it. |
| Moderation columns | `flagged_reason` only | plus `flagged_by`, `flagged_at`, `removed_reason`, `removed_by`, `removed_at`, `edited_at` | Who reported and when; who hid it and why; and a timestamp that means "the author edited" (`updated_at` also moves on a reply or a report). |
| Reply and report length | unbounded | 1 to 1000 characters each | A bound on public text and on a form field. |
| Photos | max 3 | not built; `photos` stays `'[]'` | Out of scope for the first version. |
| Public read | RLS "public read published" | No anon table access. `list_business_reviews` (SECURITY DEFINER, granted to anon) returns rating, comment, dates, the reply and the reviewer's first name only, for `active` businesses only | `profiles` is not publicly readable and a policy cannot expose one derived column. The published name is the first word of `display_name`, or "Giya member" when the display name is blank, contains `@`, or equals the local part of the account's `auth.users` email (which is what `private.handle_new_user` stores when a signup carries no name); a soft-deleted profile reads "Former member". The admin screen applies the same rule in `moderationAuthorName` and shows "Giya member" when the address cannot be read. |
| Writes | RLS "consumer CRUD own" | No client DML at all. `submit_review`, `delete_my_review`, `reply_to_review`, `report_review` (authenticated, identity from `auth.uid()`), `admin_moderate_review` (service_role) | Eligibility, the 30-day edit window and the audit row cannot be expressed in a policy and must share the write's transaction. |
| Delete then re-post | not specified | The same row is revived and the re-post **is an edit**: original `created_at` kept, `edited_at` set, status, reply and open report untouched, audited as `review.reposted`. The 30-day window runs from the original `created_at` for live and deleted rows alike | Otherwise deleting and re-posting sheds an admin's `removed`, clears a report, jumps to the top of the list and defeats doc 33's edit window. Consequence: a consumer who deletes a review older than 30 days cannot review that business again; `my_review_state` reports `WINDOW_CLOSED` and the page says so instead of offering a form. |
| Suspended staff | not specified | `reply_to_review` and `report_review` refuse an account whose profile is suspended or deleted (`REVIEW_ACTOR_SUSPENDED`), even with an active `business_staff` row | `private.is_active_staff` does not look at the account's own standing. |
| Lock order | not specified | Every review write takes the business row lock (`FOR NO KEY UPDATE`) before the review row | The order `purge_business` takes them in, so the two queue instead of deadlocking. |
| Account deletion | not specified | The deletion flow soft-deletes the account's reviews and blanks their comments (`removeReviews` in `src/features/account/server/delete-account-deps.ts`) | Free text under a first name is personal data (doc 15, RA 10173). |

Audit actions written (`entity_type = 'review'`): `review.created`, `review.updated`, `review.reposted`, `review.deleted` (actor_kind `user`, role `consumer`; the rating only, never the comment), `review.replied`, `review.reply_edited`, `review.reported` (actor_kind `user`, the staff role; the report reason in `reason`), `review.hidden`, `review.restored`, `review.report_dismissed` (actor_kind `admin`, reason required; `before` keeps the business's report).

Role gating not in doc 01's matrix (it has no reviews row), derived in `src/features/reviews/roles.ts`: reply and report are owner and manager; hide, restore and dismiss are `admin` and `super_admin`, with `support` read-only.

---

## Non-DDL registrations (data, not schema)

**Feature flag** (row in `feature_flags`, seeded by `0091`): `email_marketing`, off by default. The kill switch for email marketing sends. Read by the business portal (to show "not available yet"), by `send_email_campaign` (to refuse the send) and by the `notify.email` worker (to stop mail already queued).

`../30-modules/36-receipt-ocr-pipeline.md` also registers **settings keys** (rows in `settings`, not DDL): `receipts.max_age_days` (business scope), `ocr.approve_threshold`, `ocr.review_threshold`, `ocr.max_attempts` (platform scope). Fraud threshold keys are registered in `../30-modules/37-fraud-detection.md`.
