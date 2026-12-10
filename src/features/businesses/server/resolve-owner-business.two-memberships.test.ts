// One person, two shops: a cashier at shop A (joined first) and the owner of
// shop B. Every portal surface must land on the SAME membership in a request.
//
// Before this suite the role-gated resolvers filtered by role in SQL and THEN
// took the oldest row, so the answer depended on which roles a caller asked
// about: the layout's chrome came from shop A (role-agnostic, oldest), the
// cashier check matched shop A, and any owner/manager page (settings, staff,
// receipts, templates) resolved shop B. Shop A's name and rail around shop B's
// data.
//
// The rule now: ONE membership per request, picked in code over all of the
// caller's active rows - highest role first (owner, manager, marketing,
// staff), oldest as the tie-break - and a role gate is a question about that
// one row. Highest role rather than oldest, because an invited owner who was
// already a cashier elsewhere must not be locked out of the shop they own.
// The fake below applies `.in("role", ...)` faithfully, so a resolver that
// goes back to filtering by role in the query picks per-question again and
// these go red.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

type Row = Record<string, unknown>;

const mocks = vi.hoisted(() => {
  const USER = "user-1";
  const state = {
    user: { id: USER } as { id: string } | null,
    tables: {
      business_staff: [] as Row[],
      businesses: [] as Row[],
      profiles: [] as Row[],
    } as Record<string, Row[]>,
  };

  // Just enough of PostgREST to make the pick honest: equality and `in`
  // filters, multi-key ordering, limit, the awaited list read, and
  // maybeSingle's "0 or 1 row" answer.
  function from(table: string) {
    let rows = [...(state.tables[table] ?? [])];
    const orders: Array<[string, boolean]> = [];
    let limit: number | null = null;

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => {
        rows = rows.filter((row) => row[column] === value);
        return builder;
      },
      in: (column: string, values: unknown[]) => {
        rows = rows.filter((row) => values.includes(row[column]));
        return builder;
      },
      order: (column: string, options: { ascending: boolean }) => {
        orders.push([column, options.ascending]);
        return builder;
      },
      limit: (count: number) => {
        limit = count;
        return builder;
      },
      maybeSingle: async () => {
        const picked = result();
        if (picked.length > 1) return { data: null, error: { message: "multiple rows" } };
        return { data: picked[0] ?? null, error: null };
      },
      // Awaiting the builder itself is the list read (the membership query).
      then: (resolve: (value: { data: Row[]; error: null }) => unknown) =>
        Promise.resolve({ data: result(), error: null }).then(resolve),
    };
    function result(): Row[] {
      const sorted = [...rows].sort((a, b) => {
        for (const [column, ascending] of orders) {
          const left = String(a[column]);
          const right = String(b[column]);
          if (left !== right) return (left < right ? -1 : 1) * (ascending ? 1 : -1);
        }
        return 0;
      });
      return limit === null ? sorted : sorted.slice(0, limit);
    }
    return builder;
  }

  return { USER, state, from };
});

vi.mock("@/lib/supabase/server", () => ({
  createClient: vi.fn(async () => ({
    auth: { getUser: async () => ({ data: { user: mocks.state.user }, error: null }) },
    from: mocks.from,
  })),
}));

const { resolveOwnerBusiness, resolveStaffAccess, resolveStaffContext } = await import(
  "./resolve-owner-business"
);
const { resolvePortalContext } = await import("./portal-context");
const { resolveReviewerContext } = await import("@/features/receipts/review/access");

const SHOP_A = { id: "shop-a", slug: "shop-a", name: "Shop A", status: "active" };
const SHOP_B = { id: "shop-b", slug: "shop-b", name: "Shop B", status: "active" };

const OLDER = "2026-03-01T00:00:00Z";
const NEWER = "2026-06-01T00:00:00Z";

function membership(id: string, businessId: string, role: string, createdAt: string): Row {
  return {
    id,
    user_id: mocks.USER,
    business_id: businessId,
    role,
    status: "active",
    created_at: createdAt,
  };
}

beforeEach(() => {
  mocks.state.user = { id: mocks.USER };
  mocks.state.tables.businesses = [SHOP_A, SHOP_B];
  mocks.state.tables.profiles = [{ id: mocks.USER, display_name: "Dana Cruz" }];
  // Cashier at A first, invited to own B later.
  mocks.state.tables.business_staff = [
    membership("m-b", "shop-b", "owner", NEWER),
    membership("m-a", "shop-a", "staff", OLDER),
  ];
});

describe("a cashier at shop A (older) who is also the owner of shop B (newer)", () => {
  it("CRITICAL: resolves to shop B as owner, not to the older cashier row", async () => {
    await expect(resolveOwnerBusiness()).resolves.toMatchObject({ id: "shop-b" });
    await expect(resolveStaffContext(["owner", "manager"])).resolves.toMatchObject({
      businessId: "shop-b",
      businessName: "Shop B",
      role: "owner",
      userId: mocks.USER,
    });
  });

  it("CRITICAL: is not a cashier anywhere in the portal (no redeem-only rail, no shop A)", async () => {
    // Filtering by role in the query would find the shop A row here.
    await expect(resolveStaffContext(["staff"])).resolves.toBeNull();
    await expect(resolveStaffAccess(["staff"])).resolves.toEqual({ ok: false, reason: "no_access" });
  });

  it("the receipt-review resolver agrees: shop B's queue, as owner", async () => {
    await expect(resolveReviewerContext()).resolves.toEqual({
      userId: mocks.USER,
      businessId: "shop-b",
      businessName: "Shop B",
      role: "owner",
    });
  });

  it("gives the layout one business and that membership's role", async () => {
    await expect(resolvePortalContext()).resolves.toEqual({
      business: SHOP_B,
      role: "owner",
      displayName: "Dana Cruz",
    });
  });

  it("every resolver names the same business, whatever it was asked", async () => {
    const seen = new Set<string>();
    seen.add((await resolveOwnerBusiness())?.id ?? "none");
    seen.add((await resolvePortalContext())?.business.id ?? "none");
    for (const roles of [["staff"], ["owner", "manager"], ["owner", "manager", "marketing"]] as const) {
      const context = await resolveStaffContext(roles);
      if (context !== null) seen.add(context.businessId);
    }
    const reviewer = await resolveReviewerContext();
    if (reviewer !== null) seen.add(reviewer.businessId);

    expect([...seen]).toEqual(["shop-b"]);
  });

  it("the same answer with the memberships the other way round in time", async () => {
    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "staff", NEWER),
      membership("m-b", "shop-b", "owner", OLDER),
    ];
    await expect(resolvePortalContext()).resolves.toMatchObject({ business: SHOP_B, role: "owner" });
    await expect(resolveStaffContext(["staff"])).resolves.toBeNull();
  });
});

describe("the pick: highest role, then oldest", () => {
  it("two owner rows resolve to the older one", async () => {
    mocks.state.tables.business_staff = [
      membership("m-b", "shop-b", "owner", NEWER),
      membership("m-a", "shop-a", "owner", OLDER),
    ];
    await expect(resolveOwnerBusiness()).resolves.toMatchObject({ id: "shop-a" });
  });

  it("two owner rows stamped in the same instant resolve by id", async () => {
    mocks.state.tables.business_staff = [
      membership("m-2", "shop-b", "owner", OLDER),
      membership("m-1", "shop-a", "owner", OLDER),
    ];
    await expect(resolveOwnerBusiness()).resolves.toMatchObject({ id: "shop-a" });
  });

  it("manager beats cashier, even when the cashier row is older", async () => {
    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "staff", OLDER),
      membership("m-b", "shop-b", "manager", NEWER),
    ];
    await expect(resolveStaffContext(["owner", "manager"])).resolves.toMatchObject({
      businessId: "shop-b",
      role: "manager",
    });
  });

  it("owner beats manager, and marketing beats cashier", async () => {
    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "manager", OLDER),
      membership("m-b", "shop-b", "owner", NEWER),
    ];
    await expect(resolveOwnerBusiness()).resolves.toMatchObject({ id: "shop-b" });

    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "staff", OLDER),
      membership("m-b", "shop-b", "marketing", NEWER),
    ];
    await expect(resolveOwnerBusiness()).resolves.toMatchObject({ id: "shop-b" });
  });

  it("a role this code does not know ranks below every known one, and passes no gate", async () => {
    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "superuser", OLDER),
      membership("m-b", "shop-b", "staff", NEWER),
    ];
    await expect(resolveStaffContext(["staff"])).resolves.toMatchObject({ businessId: "shop-b" });

    mocks.state.tables.business_staff = [membership("m-a", "shop-a", "superuser", OLDER)];
    await expect(resolveStaffContext(["owner", "manager", "marketing", "staff"])).resolves.toBeNull();
  });
});

describe("what did not change", () => {
  it("an inactive higher-role membership is skipped, not chosen", async () => {
    mocks.state.tables.business_staff = [
      membership("m-a", "shop-a", "staff", OLDER),
      { ...membership("m-b", "shop-b", "owner", NEWER), status: "revoked" },
    ];
    await expect(resolveStaffContext(["staff"])).resolves.toMatchObject({ businessId: "shop-a" });
    await expect(resolveStaffContext(["owner", "manager"])).resolves.toBeNull();
  });

  it("a suspended business still refuses with its own reason", async () => {
    mocks.state.tables.businesses = [SHOP_A, { ...SHOP_B, status: "suspended" }];
    await expect(resolveStaffAccess(["owner"])).resolves.toEqual({ ok: false, reason: "suspended" });
    await expect(resolveStaffContext(["owner"])).resolves.toBeNull();
  });

  it("no session resolves to null everywhere", async () => {
    mocks.state.user = null;
    await expect(resolveOwnerBusiness()).resolves.toBeNull();
    await expect(resolveStaffContext(["owner"])).resolves.toBeNull();
    await expect(resolvePortalContext()).resolves.toBeNull();
    await expect(resolveReviewerContext()).resolves.toBeNull();
  });

  it("no active membership resolves to null", async () => {
    mocks.state.tables.business_staff = [];
    await expect(resolveOwnerBusiness()).resolves.toBeNull();
    await expect(resolvePortalContext()).resolves.toBeNull();
  });
});
