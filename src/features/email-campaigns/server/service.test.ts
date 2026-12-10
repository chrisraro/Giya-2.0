// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  getServerEnv: () => ({ REDEMPTION_TOKEN_SECRET: "a".repeat(48) }),
}));

import type { SupabaseClient } from "@supabase/supabase-js";

import type { SendEmailInput, SendEmailResult } from "@/lib/email/send";
import type { EnqueueInput, EnqueueResult } from "@/lib/queue/publish";
import type { RateLimitResult } from "@/lib/rate-limit";
import type { Database } from "@/lib/supabase/types";

import {
  getEmailCampaignAvailability,
  loadEmailCampaignScreen,
  resumeEmailCampaign,
  sendEmailCampaign,
  sendTestEmail,
  type EmailCampaignDeps,
} from "./service";

// The business side of email marketing sends. What these tests pin:
//   1. "not available yet" is decided on the server, says why in one sentence,
//      and QUEUES NOTHING - for the kill switch, for a database that does not
//      have migration 0091 yet, and for a server with no RESEND_API_KEY;
//   2. the send is one RPC (the database enforces the rules) followed by a
//      fan-out in batches with a dedupe key per batch;
//   3. a test send goes to the sender's own address and nowhere else.

const BUSINESS = "b1000000-0000-4000-8000-000000000001";
const ACTOR = "a1000000-0000-4000-8000-000000000001";
const CAMPAIGN = "c1000000-0000-4000-8000-000000000001";
const CONTEXT = { userId: ACTOR, businessId: BUSINESS, businessName: "Kape Diaria", businessStatus: "active" };
const INPUT = { subject: "Free ensaymada", body: "Come by before noon." };

interface RpcCall {
  name: string;
  args: Record<string, unknown>;
}

type RpcResult = { data: unknown; error: { code?: string; message: string } | null };

function sessionDouble(results: Record<string, RpcResult>, ownsCampaign = true) {
  const calls: RpcCall[] = [];
  const client = {
    // The ownership read behind "finish sending": RLS answers a row only for a
    // campaign of the caller's own business.
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            maybeSingle: async () => ({ data: ownsCampaign ? { id: CAMPAIGN } : null, error: null }),
          }),
        }),
      }),
    }),
    rpc: async (name: string, args: Record<string, unknown>) => {
      calls.push({ name, args });
      return results[name] ?? { data: null, error: { code: "PGRST202", message: "not found" } };
    },
  } as unknown as SupabaseClient<Database>;
  return { client, calls };
}

/** The service-role read of a campaign's recipient rows, paged like PostgREST. */
function serviceDouble(ids: string[], error: { message: string } | null = null) {
  const filters: [string, unknown][] = [];
  const chain = {
    eq(column: string, value: unknown) {
      filters.push([column, value]);
      return chain;
    },
    order: () => chain,
    range: async (from: number, to: number) =>
      error ? { data: null, error } : { data: ids.slice(from, to + 1).map((id) => ({ id })), error: null },
  };
  const client = { from: () => ({ select: () => chain }) } as unknown as SupabaseClient<Database>;
  return { client, filters };
}

function ids(count: number): string[] {
  return Array.from({ length: count }, (_, index) => `n${String(index).padStart(5, "0")}`);
}

function harness(
  options: {
    flag?: boolean;
    provider?: boolean;
    queue?: boolean;
    origin?: string | null;
    rpc?: Record<string, RpcResult>;
    recipientIds?: string[];
    readError?: { message: string } | null;
    enqueueResults?: EnqueueResult[];
    sendResult?: SendEmailResult;
    rateLimit?: RateLimitResult;
    ownsCampaign?: boolean;
  } = {},
) {
  const service = serviceDouble(options.recipientIds ?? ids(250), options.readError ?? null);
  const session = sessionDouble(
    options.rpc ?? {
      send_email_campaign: {
        data: { campaign_id: CAMPAIGN, recipient_count: 250, replay: false },
        error: null,
      },
      email_campaign_audience_count: { data: 250, error: null },
      email_campaign_summaries: { data: [], error: null },
    },
    options.ownsCampaign ?? true,
  );
  const enqueueResults = [...(options.enqueueResults ?? [])];
  const enqueue = vi.fn<(input: EnqueueInput) => Promise<EnqueueResult>>(
    async () => enqueueResults.shift() ?? { status: "enqueued", jobId: "j", published: true, messageId: "m" },
  );
  const send = vi.fn<(input: SendEmailInput) => Promise<SendEmailResult>>(
    async () => options.sendResult ?? { ok: true, id: "resend-1" },
  );
  const rateLimit = vi.fn(
    async (): Promise<RateLimitResult> => options.rateLimit ?? { ok: true, remaining: 4, resetSeconds: 3600 },
  );

  const deps: EmailCampaignDeps = {
    session: session.client,
    service: service.client,
    isFlagEnabled: async () => options.flag ?? true,
    hasEmailProvider: () => options.provider ?? true,
    isQueueConfigured: () => options.queue ?? true,
    origin: () => (options.origin === undefined ? "https://giya.example" : options.origin),
    enqueue,
    send,
    rateLimit,
  };

  return { deps, session, service, enqueue, send, rateLimit };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

describe("availability", () => {
  it("is available when the switch is on and the server can send, queue and link", async () => {
    const { deps } = harness();

    expect(await getEmailCampaignAvailability("active", deps)).toEqual({ available: true });
  });

  it("CRITICAL: is not available while the kill switch is off, and says why", async () => {
    const { deps } = harness({ flag: false });

    const result = await getEmailCampaignAvailability("active", deps);

    expect(result.available).toBe(false);
    expect(!result.available && result.reason).toMatch(/not available yet/i);
    expect(!result.available && result.reason).toMatch(/has not turned this feature on/i);
  });

  it("CRITICAL: is not available without RESEND_API_KEY, and says why", async () => {
    const { deps } = harness({ provider: false });

    const result = await getEmailCampaignAvailability("active", deps);

    expect(result.available).toBe(false);
    expect(!result.available && result.reason).toMatch(/not available yet/i);
    expect(!result.available && result.reason).toMatch(/email delivery is not set up/i);
  });

  it("is not available when the queue or the public address is missing", async () => {
    const noQueue = await getEmailCampaignAvailability("active", harness({ queue: false }).deps);
    const noOrigin = await getEmailCampaignAvailability("active", harness({ origin: null }).deps);

    expect(noQueue.available).toBe(false);
    expect(noOrigin.available).toBe(false);
  });

  it("is not available to a business that is not active", async () => {
    const result = await getEmailCampaignAvailability("draft", harness().deps);

    expect(result.available).toBe(false);
    expect(!result.available && result.reason).toMatch(/approved/i);
  });
});

describe("sending a campaign", () => {
  it("makes one RPC call with the caller's business, then fans out in batches of 100", async () => {
    const { deps, session, enqueue } = harness();

    const result = await sendEmailCampaign({ subject: "  Free ensaymada ", body: " Come by before noon. " }, CONTEXT, deps, "req-1");

    expect(result).toEqual({ ok: true, recipientCount: 250, batches: 3, unscheduledBatches: 0, replay: false });
    expect(session.calls).toEqual([
      {
        name: "send_email_campaign",
        args: {
          p_business_id: BUSINESS,
          p_subject: "Free ensaymada",
          p_body: "Come by before noon.",
          p_request_id: "req-1",
        },
      },
    ]);
    expect(enqueue).toHaveBeenCalledTimes(3);
    const sizes = enqueue.mock.calls.map(([input]) => (input.payload.notification_ids as string[]).length);
    expect(sizes).toEqual([100, 100, 50]);
  });

  it("CRITICAL: gives every batch its own dedupe key and the business's flow-control key", async () => {
    const { deps, enqueue } = harness();

    await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(enqueue.mock.calls.map(([input]) => input.dedupeKey)).toEqual([
      `${CAMPAIGN}:0`,
      `${CAMPAIGN}:1`,
      `${CAMPAIGN}:2`,
    ]);
    for (const [input] of enqueue.mock.calls) {
      expect(input.queue).toBe("notify.email");
      expect(input.businessId).toBe(BUSINESS);
    }
  });

  it("never puts a recipient in two batches", async () => {
    const { deps, enqueue } = harness({ recipientIds: ids(1500) });

    await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    const all = enqueue.mock.calls.flatMap(([input]) => input.payload.notification_ids as string[]);
    expect(all).toHaveLength(1500);
    expect(new Set(all).size).toBe(1500);
  });

  it("CRITICAL: with the kill switch off, nothing is written and nothing is queued", async () => {
    const { deps, session, enqueue } = harness({ flag: false });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/not available yet/i);
    expect(session.calls).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: without RESEND_API_KEY, nothing is written and nothing is queued", async () => {
    const { deps, session, enqueue } = harness({ provider: false });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/email delivery is not set up/i);
    expect(session.calls).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: when the database does not have the send function yet, it is 'not available yet' and nothing is queued", async () => {
    // The flag read came back on (say, from the 30s cache) but migration 0091
    // is not there: PostgREST answers PGRST202 for the missing function.
    const { deps, enqueue } = harness({ rpc: {} });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(result.ok).toBe(false);
    expect(!result.ok && result.message).toMatch(/not available yet/i);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("reports the database's kill-switch refusal the same way", async () => {
    const { deps, enqueue } = harness({
      rpc: { send_email_campaign: { data: null, error: { code: "P0001", message: "EMAIL_MARKETING_DISABLED" } } },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(!result.ok && result.message).toMatch(/not available yet/i);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("explains the weekly limit in a sentence and queues nothing", async () => {
    const { deps, enqueue } = harness({
      rpc: { send_email_campaign: { data: null, error: { code: "P0001", message: "EMAIL_CAMPAIGN_LIMIT" } } },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(!result.ok && result.message).toMatch(/2 emails in the last 7 days/i);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("explains an empty audience and queues nothing", async () => {
    const { deps, enqueue } = harness({
      rpc: { send_email_campaign: { data: null, error: { code: "P0001", message: "NO_RECIPIENTS" } } },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(!result.ok && result.message).toMatch(/nobody to send to/i);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("tells a cashier's forged call that only an owner or manager can send", async () => {
    const { deps } = harness({
      rpc: { send_email_campaign: { data: null, error: { code: "42501", message: "FORBIDDEN" } } },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(!result.ok && result.message).toMatch(/owner or a manager/i);
  });

  it("never shows a raw database error", async () => {
    const { deps } = harness({
      rpc: {
        send_email_campaign: {
          data: null,
          error: { code: "23514", message: 'new row violates check constraint "email_campaigns_body_check"' },
        },
      },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(!result.ok && result.message).not.toMatch(/constraint|violates/i);
  });

  it("refuses input outside the limits before calling the database", async () => {
    const { deps, session } = harness();

    const result = await sendEmailCampaign({ subject: "x".repeat(121), body: "x" }, CONTEXT, deps, "req-1");

    expect(result.ok).toBe(false);
    expect(session.calls).toEqual([]);
  });

  it("says so, honestly, when a batch could not be scheduled", async () => {
    const { deps } = harness({
      enqueueResults: [
        { status: "enqueued", jobId: "j1", published: true, messageId: "m1" },
        { status: "failed", reason: "no service-role client" },
      ],
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(result).toEqual({ ok: true, recipientCount: 250, batches: 3, unscheduledBatches: 1, replay: false });
  });

  it("counts every batch as unscheduled when the recipient rows cannot be read back", async () => {
    const { deps, enqueue } = harness({ readError: { message: "boom" } });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "req-1");

    expect(result).toEqual({ ok: true, recipientCount: 250, batches: 3, unscheduledBatches: 3, replay: false });
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("CRITICAL: a double click is one campaign", () => {
  it("passes the composer's request id to the database, which is what makes a repeat a replay", async () => {
    const { deps, session } = harness();

    await sendEmailCampaign(INPUT, CONTEXT, deps, "form-1");
    await sendEmailCampaign(INPUT, CONTEXT, deps, "form-1");

    expect(session.calls.map((call) => call.args.p_request_id)).toEqual(["form-1", "form-1"]);
  });

  it("schedules nothing for a replay: the first call already did, and nobody is emailed twice", async () => {
    const { deps, enqueue } = harness({
      rpc: {
        send_email_campaign: {
          data: { campaign_id: CAMPAIGN, recipient_count: 250, replay: true },
          error: null,
        },
      },
    });

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "form-1");

    expect(result).toEqual({ ok: true, recipientCount: 250, batches: 0, unscheduledBatches: 0, replay: true });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses a send that carries no request id, before the database is asked", async () => {
    const { deps, session } = harness();

    const result = await sendEmailCampaign(INPUT, CONTEXT, deps, "   ");

    expect(result.ok).toBe(false);
    expect(session.calls).toEqual([]);
  });
});

describe("finishing a send that was saved but not fully scheduled", () => {
  it("re-schedules only the rows still waiting, in batches, with the campaign's dedupe keys", async () => {
    const { deps, enqueue, service } = harness({ recipientIds: ids(130) });

    const result = await resumeEmailCampaign(CAMPAIGN, CONTEXT, deps);

    expect(result).toEqual({ ok: true, rescheduled: 130, unscheduledBatches: 0 });
    expect(service.filters).toContainEqual(["email_campaign_id", CAMPAIGN]);
    expect(service.filters).toContainEqual(["status", "pending"]);
    expect(enqueue.mock.calls.map(([input]) => input.dedupeKey)).toEqual([`${CAMPAIGN}:0`, `${CAMPAIGN}:1`]);
    expect(enqueue.mock.calls.map(([input]) => input.businessId)).toEqual([BUSINESS, BUSINESS]);
  });

  it("CRITICAL: refuses a campaign that is not the caller's business's", async () => {
    const { deps, enqueue } = harness({ ownsCampaign: false });

    const result = await resumeEmailCampaign(CAMPAIGN, CONTEXT, deps);

    expect(result.ok).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: schedules nothing while email sends are not available", async () => {
    const { deps, enqueue } = harness({ flag: false });

    const result = await resumeEmailCampaign(CAMPAIGN, CONTEXT, deps);

    expect(!result.ok && result.message).toMatch(/not available yet/i);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("is a no-op when nothing is waiting", async () => {
    const { deps, enqueue } = harness({ recipientIds: [] });

    expect(await resumeEmailCampaign(CAMPAIGN, CONTEXT, deps)).toEqual({
      ok: true,
      rescheduled: 0,
      unscheduledBatches: 0,
    });
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("refuses an id that is not a campaign id", async () => {
    const { deps, enqueue } = harness();

    expect((await resumeEmailCampaign("not-a-uuid", CONTEXT, deps)).ok).toBe(false);
    expect(enqueue).not.toHaveBeenCalled();
  });
});

describe("sending a test to myself", () => {
  const ME = { ...CONTEXT, email: "owner@example.com" };

  it("sends one email to the sender's own address, marked as a test", async () => {
    const { deps, send, enqueue, session } = harness();

    const result = await sendTestEmail(INPUT, ME, deps);

    expect(result).toEqual({ ok: true });
    expect(send).toHaveBeenCalledTimes(1);
    const sent = send.mock.calls[0]?.[0];
    expect(sent?.to).toBe("owner@example.com");
    expect(sent?.subject).toBe("[Test] Free ensaymada");
    expect(sent?.text).toContain("A message from Kape Diaria");
    // A test is not a campaign: no row, no job.
    expect(session.calls).toEqual([]);
    expect(enqueue).not.toHaveBeenCalled();
  });

  it("CRITICAL: carries a working unsubscribe link and both one-click headers", async () => {
    const { deps, send } = harness();

    await sendTestEmail(INPUT, ME, deps);

    const sent = send.mock.calls[0]?.[0];
    const header = sent?.headers?.["List-Unsubscribe"] ?? "";
    expect(header).toMatch(/^<https:\/\/giya\.example\/api\/unsubscribe\?token=.+>$/);
    expect(sent?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent?.text).toContain(header.slice(1, -1));
  });

  it("CRITICAL: sends nothing while the kill switch is off or the provider is missing", async () => {
    const off = harness({ flag: false });
    const noKey = harness({ provider: false });

    expect((await sendTestEmail(INPUT, ME, off.deps)).ok).toBe(false);
    expect((await sendTestEmail(INPUT, ME, noKey.deps)).ok).toBe(false);
    expect(off.send).not.toHaveBeenCalled();
    expect(noKey.send).not.toHaveBeenCalled();
  });

  it("is rate limited per person", async () => {
    const { deps, send } = harness({ rateLimit: { ok: false, remaining: 0, resetSeconds: 1800 } });

    const result = await sendTestEmail(INPUT, ME, deps);

    expect(!result.ok && result.message).toMatch(/try again/i);
    expect(send).not.toHaveBeenCalled();
  });

  it("needs an address to send to", async () => {
    const { deps, send } = harness();

    const result = await sendTestEmail(INPUT, { ...ME, email: null }, deps);

    expect(result.ok).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("CRITICAL: a failed test never repeats the address back or into the log", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const { deps } = harness({
      sendResult: { ok: false, retryable: false, reason: "resend 422: owner@example.com is invalid" },
    });

    const result = await sendTestEmail(INPUT, ME, deps);

    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain("owner@example.com");
    expect(JSON.stringify(error.mock.calls)).not.toContain("owner@example.com");
  });
});

describe("the screen's data", () => {
  it("CRITICAL: asks the database nothing while the feature is switched off", async () => {
    // This is also the state before migration 0091 is applied: the flag row is
    // missing, so it reads as off, and the functions below would not exist.
    const { deps, session } = harness({ flag: false });

    const screen = await loadEmailCampaignScreen(CONTEXT, deps);

    expect(screen.availability.available).toBe(false);
    expect(screen.recipientCount).toBeNull();
    expect(screen.campaigns).toEqual([]);
    expect(session.calls).toEqual([]);
  });

  it("returns the audience size and the sent list, and never an address", async () => {
    const { deps } = harness({
      rpc: {
        email_campaign_audience_count: { data: 412, error: null },
        email_campaign_summaries: {
          data: [
            {
              id: CAMPAIGN,
              subject: "Free ensaymada",
              created_at: "2026-12-01T02:00:00Z",
              recipient_count: 412,
              queued: 0,
              sent: 410,
              failed: 2,
            },
          ],
          error: null,
        },
      },
    });

    const screen = await loadEmailCampaignScreen(CONTEXT, deps);

    expect(screen.recipientCount).toBe(412);
    expect(screen.campaigns).toEqual([
      {
        id: CAMPAIGN,
        subject: "Free ensaymada",
        createdAt: "2026-12-01T02:00:00Z",
        recipientCount: 412,
        queued: 0,
        sent: 410,
        failed: 2,
        stalled: false,
      },
    ]);
    expect(JSON.stringify(screen)).not.toContain("@");
  });

  it("marks a send as stalled when rows are still queued long after it was made", async () => {
    const old = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const fresh = new Date(Date.now() - 60 * 1000).toISOString();
    const row = { subject: "x", recipient_count: 10, sent: 0, failed: 0 };
    const { deps } = harness({
      rpc: {
        email_campaign_audience_count: { data: 1, error: null },
        email_campaign_summaries: {
          data: [
            { ...row, id: "old-queued", created_at: old, queued: 10 },
            { ...row, id: "fresh-queued", created_at: fresh, queued: 10 },
            { ...row, id: "old-done", created_at: old, queued: 0 },
          ],
          error: null,
        },
      },
    });

    const screen = await loadEmailCampaignScreen(CONTEXT, deps);

    expect(screen.campaigns?.map((campaign) => [campaign.id, campaign.stalled])).toEqual([
      ["old-queued", true],
      ["fresh-queued", false],
      ["old-done", false],
    ]);
  });

  it("shows an unknown count as unknown, never as zero", async () => {
    const { deps } = harness({
      rpc: {
        email_campaign_audience_count: { data: null, error: { message: "boom" } },
        email_campaign_summaries: { data: null, error: { message: "boom" } },
      },
    });

    const screen = await loadEmailCampaignScreen(CONTEXT, deps);

    expect(screen.recipientCount).toBeNull();
    expect(screen.campaigns).toBeNull();
  });
});
