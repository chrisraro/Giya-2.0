// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/env", () => ({
  env: {},
  getServerEnv: () => ({ REDEMPTION_TOKEN_SECRET: "a".repeat(48) }),
}));

import type { SupabaseClient } from "@supabase/supabase-js";

import { verifyUnsubscribeToken } from "@/features/email-campaigns/unsubscribe";
import type { SendEmailInput, SendEmailResult } from "@/lib/email/send";
import type { Database } from "@/lib/supabase/types";

import { runNotifyEmail } from "./email";

// Marketing rows through the `notify.email` worker. Everything here is about
// the moment of sending, because that is the last point at which a message can
// still be stopped:
//   * the consumer's LATEST word wins (opt-out, email off, unsubscribe);
//   * suspended, deleted and unconfirmed accounts get nothing;
//   * the kill switch stops mail that is already queued;
//   * a replayed job sends nothing twice;
//   * no marketing email leaves without a working unsubscribe link.

const ORIGIN = "https://giya.example";
const USER = "91000000-0000-4000-8000-00000000000a";
const CAMPAIGN = "c1000000-0000-4000-8000-000000000001";
const JOB = "70000000-0000-4000-8000-000000000001";
const ROW_ID = "50000000-0000-4000-8000-000000000001";

interface Row {
  id: string;
  user_id: string;
  business_id: string | null;
  kind: string;
  channel: string;
  status: string;
  title: string;
  body: string;
  data: unknown;
}

function marketingRow(overrides: Partial<Row> = {}): Row {
  return {
    id: ROW_ID,
    user_id: USER,
    business_id: "biz-1",
    kind: "campaign_push",
    channel: "email",
    status: "pending",
    title: "Free ensaymada",
    // The row holds only the first 600 characters; the email must come from the
    // campaign, so the two are deliberately different here.
    body: "EXCERPT ONLY",
    data: { route: "/b/kape", params: { email_campaign_id: CAMPAIGN, business_id: "biz-1" } },
    ...overrides,
  };
}

interface Profile {
  is_suspended: boolean;
  deleted_at: string | null;
  consumers: { email_enabled: boolean; marketing_opt_in: boolean } | null;
}

interface Campaign {
  subject: string;
  body: string;
  businesses: { name: string; status: string; deleted_at: string | null } | null;
}

const PROFILE: Profile = {
  is_suspended: false,
  deleted_at: null,
  consumers: { email_enabled: true, marketing_opt_in: true },
};

const CAMPAIGN_ROW: Campaign = {
  subject: "Free ensaymada",
  body: "Come by before noon.\n\nShow this email at the counter.",
  businesses: { name: "Kape Diaria", status: "active", deleted_at: null },
};

interface DoubleOptions {
  rows?: Row[];
  profile?: Profile | null;
  profileError?: { message: string } | null;
  campaign?: Campaign | null;
  campaignError?: { message: string } | null;
}

function supabaseDouble(options: DoubleOptions = {}) {
  const updates: { id: string; patch: Record<string, unknown> }[] = [];
  const reads: string[] = [];

  const single = (data: unknown, error: { message: string } | null | undefined) => ({
    select: () => ({
      eq: () => ({
        maybeSingle: async () => (error ? { data: null, error } : { data, error: null }),
      }),
    }),
  });

  const client = {
    from(table: string) {
      reads.push(table);
      if (table === "profiles") {
        return single(options.profile === undefined ? PROFILE : options.profile, options.profileError);
      }
      if (table === "email_campaigns") {
        return single(options.campaign === undefined ? CAMPAIGN_ROW : options.campaign, options.campaignError);
      }
      return {
        select: () => {
          const chain = {
            in: () => chain,
            eq: () => chain,
            returns: async () => ({ data: options.rows ?? [marketingRow()], error: null }),
          };
          return chain;
        },
        update(patch: Record<string, unknown>) {
          let id = "";
          const chain = {
            eq(column: string, value: string) {
              if (column === "id") id = value;
              return chain;
            },
            then(resolve: (value: { error: null }) => unknown) {
              updates.push({ id, patch });
              return Promise.resolve({ error: null }).then(resolve);
            },
          };
          return chain;
        },
      };
    },
  } as unknown as SupabaseClient<Database>;

  return { client, updates, reads };
}

function sendDouble(result: SendEmailResult = { ok: true, id: "resend-1" }) {
  return vi.fn<(input: SendEmailInput) => Promise<SendEmailResult>>(async () => result);
}

interface RunOptions extends DoubleOptions {
  enabled?: boolean;
  origin?: string | null;
  address?: string | null;
  sendResult?: SendEmailResult;
}

async function run(options: RunOptions = {}) {
  const double = supabaseDouble(options);
  const send = sendDouble(options.sendResult);
  const resolveAddress = vi.fn(async () => (options.address === undefined ? "a@example.com" : options.address));

  const result = await runNotifyEmail(
    { job_id: JOB, notification_ids: [ROW_ID] },
    {
      supabase: double.client,
      send,
      origin: options.origin === undefined ? ORIGIN : options.origin,
      resolveAddress,
      isMarketingEnabled: async () => options.enabled ?? true,
    },
  );

  return { result, send, resolveAddress, ...double };
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "info").mockImplementation(() => {});
});

describe("a marketing email that may be sent", () => {
  it("sends the CAMPAIGN'S subject and full body, not the row's excerpt", async () => {
    const { result, send } = await run();

    expect(result).toEqual({ sent: 1, skipped: 0, failedTerminal: 0, failedRetryable: 0 });
    const sent = send.mock.calls[0]?.[0];
    expect(sent?.to).toBe("a@example.com");
    expect(sent?.subject).toBe("Free ensaymada");
    expect(sent?.text).toContain("Show this email at the counter.");
    expect(sent?.text).not.toContain("EXCERPT ONLY");
  });

  it("names the business as the sender in the body", async () => {
    const { send } = await run();

    expect(send.mock.calls[0]?.[0].text).toContain("A message from Kape Diaria");
  });

  it("CRITICAL: carries a one-click unsubscribe link for THIS recipient, in the body and the headers", async () => {
    const { send } = await run();

    const sent = send.mock.calls[0]?.[0];
    const header = sent?.headers?.["List-Unsubscribe"] ?? "";
    const url = header.slice(1, -1);

    expect(header).toMatch(/^<https:\/\/giya\.example\/api\/unsubscribe\?token=.+>$/);
    expect(sent?.headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
    expect(sent?.text).toContain(url);
    expect(sent?.html).toContain("Unsubscribe from marketing emails");
    expect(verifyUnsubscribeToken(new URL(url).searchParams.get("token") ?? "")).toBe(USER);
  });

  it("CRITICAL: asks the provider to de-duplicate on the recipient row", async () => {
    const { send } = await run();

    expect(send.mock.calls[0]?.[0].idempotencyKey).toBe(ROW_ID);
  });

  it("asks for a CONFIRMED address only", async () => {
    const { resolveAddress } = await run();

    expect(resolveAddress).toHaveBeenCalledWith(USER, { confirmedOnly: true });
  });

  it("marks the row sent", async () => {
    const { updates } = await run();

    expect(updates).toHaveLength(1);
    expect(updates[0]?.id).toBe(ROW_ID);
    expect(updates[0]?.patch.status).toBe("sent");
  });
});

describe("CRITICAL: a marketing email that must not be sent", () => {
  async function expectSuppressed(options: RunOptions, reason: RegExp) {
    const { result, send, updates } = await run(options);

    expect(send).not.toHaveBeenCalled();
    expect(result.sent).toBe(0);
    expect(result.failedRetryable).toBe(0);
    expect(updates).toHaveLength(1);
    expect(updates[0]?.patch.status).toBe("failed");
    expect(String(updates[0]?.patch.error)).toMatch(reason);
  }

  it("the kill switch is off", async () => {
    await expectSuppressed({ enabled: false }, /turned off/);
  });

  it("the recipient opted out after the send was queued", async () => {
    await expectSuppressed(
      { profile: { ...PROFILE, consumers: { email_enabled: true, marketing_opt_in: false } } },
      /marketing/,
    );
  });

  it("the recipient turned email off", async () => {
    await expectSuppressed(
      { profile: { ...PROFILE, consumers: { email_enabled: false, marketing_opt_in: true } } },
      /email turned off/,
    );
  });

  it("the recipient is suspended", async () => {
    await expectSuppressed({ profile: { ...PROFILE, is_suspended: true } }, /suspended/);
  });

  it("the account was deleted", async () => {
    await expectSuppressed({ profile: { ...PROFILE, deleted_at: "2026-12-01T00:00:00Z" } }, /deleted/);
    await expectSuppressed({ profile: null }, /no profile/);
  });

  it("the address was never confirmed", async () => {
    await expectSuppressed({ address: null }, /confirmed/);
  });

  it("the business is no longer active", async () => {
    await expectSuppressed(
      { campaign: { ...CAMPAIGN_ROW, businesses: { name: "Kape Diaria", status: "suspended", deleted_at: null } } },
      /not active/,
    );
  });

  it("the campaign is gone", async () => {
    await expectSuppressed({ campaign: null }, /campaign/);
  });

  it("the row does not name a campaign", async () => {
    await expectSuppressed({ rows: [marketingRow({ data: {} })] }, /campaign/);
  });

  it("there is no public origin, so no unsubscribe link could be built", async () => {
    await expectSuppressed({ origin: null }, /unsubscribe/);
  });
});

describe("failures that should be tried again", () => {
  it("leaves the row pending when the preferences cannot be read", async () => {
    const { result, send, updates } = await run({ profileError: { message: "timeout" } });

    expect(send).not.toHaveBeenCalled();
    expect(result.failedRetryable).toBe(1);
    expect(updates).toEqual([]);
  });

  it("leaves the row pending when the campaign cannot be read", async () => {
    const { result, send, updates } = await run({ campaignError: { message: "timeout" } });

    expect(send).not.toHaveBeenCalled();
    expect(result.failedRetryable).toBe(1);
    expect(updates).toEqual([]);
  });

  it("leaves the row pending when the provider is briefly down", async () => {
    const { result, updates } = await run({
      sendResult: { ok: false, retryable: true, reason: "resend was unreachable" },
    });

    expect(result.failedRetryable).toBe(1);
    expect(updates).toEqual([]);
  });
});

describe("a replayed job", () => {
  it("CRITICAL: sends nothing for a row that is no longer pending", async () => {
    // The worker's query asks for `status = 'pending'` rows only, so a row
    // already sent simply does not come back.
    const { result, send } = await run({ rows: [] });

    expect(send).not.toHaveBeenCalled();
    expect(result).toEqual({ sent: 0, skipped: 1, failedTerminal: 0, failedRetryable: 0 });
  });
});
