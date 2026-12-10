// ===========================================================================
// A recording fake of the Supabase client, for the admin readers' unit tests.
//
// TEST SUPPORT ONLY: nothing outside a `*.test.ts` file imports this. It is the
// same family as the fake inside `consequences.test.ts`, lifted into a module
// because the consumers, audit and admins suites all need the same builder and
// three copies would drift.
//
// It records every query as an `Op` (table, verb, filters, values) and answers
// from a responder the test supplies, so a test asserts on WHAT WAS ASKED - the
// `limit`, the `ilike` pattern, the audit row - and not on a re-implementation
// of PostgREST.
// ===========================================================================

export interface FakeOp {
  table: string;
  op: "select" | "insert" | "update" | "delete";
  filters: Array<{ method: string; args: unknown[] }>;
  values?: Record<string, unknown>;
  single: boolean;
}

export interface FakeResult {
  data: unknown;
  /** `code` is PostgREST's (`PGRST202`) or Postgres's (`42883`) when a test needs one. */
  error: { message: string; code?: string } | null;
}

export type FakeResponder = (op: FakeOp) => FakeResult;

const FILTER_METHODS = [
  "eq",
  "neq",
  "in",
  "is",
  "ilike",
  "like",
  "or",
  "lt",
  "order",
  "limit",
] as const;

class FakeQuery implements PromiseLike<FakeResult> {
  readonly record: FakeOp;

  constructor(
    table: string,
    private readonly respond: FakeResponder,
    private readonly log: (op: FakeOp) => void,
  ) {
    this.record = { table, op: "select", filters: [], single: false };
    for (const method of FILTER_METHODS) {
      (this as unknown as Record<string, unknown>)[method] = (...args: unknown[]) => {
        this.record.filters.push({ method, args });
        return this;
      };
    }
  }

  /** `.insert(...).select()` must stay an insert, so select never resets the verb. */
  select(): this {
    return this;
  }
  insert(values: Record<string, unknown>): this {
    this.record.op = "insert";
    this.record.values = values;
    return this;
  }
  update(values: Record<string, unknown>): this {
    this.record.op = "update";
    this.record.values = values;
    return this;
  }
  delete(): this {
    this.record.op = "delete";
    return this;
  }
  maybeSingle(): this {
    this.record.single = true;
    return this;
  }

  then<T1 = FakeResult, T2 = never>(
    onFulfilled?: ((value: FakeResult) => T1 | PromiseLike<T1>) | null,
    onRejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null,
  ): PromiseLike<T1 | T2> {
    return Promise.resolve()
      .then(() => {
        this.log(this.record);
        const result = this.respond(this.record);
        if (!this.record.single || result.error !== null) return result;
        const data = Array.isArray(result.data) ? (result.data[0] ?? null) : result.data;
        return { data, error: null };
      })
      .then(onFulfilled, onRejected);
  }
}

export interface FakeClientOptions {
  /** Answers `supabase.rpc(name, args)`. Defaults to an empty result. */
  rpc?: (name: string, args: Record<string, unknown>) => FakeResult;
  /** `auth.users` addresses by user id, read through `auth.admin.getUserById`. */
  emails?: Record<string, string>;
}

export interface FakeClient {
  /** Cast to `SupabaseClient<Database>` at the call site. */
  client: unknown;
  ops: FakeOp[];
  rpcs: Array<{ name: string; args: Record<string, unknown> }>;
  /** Every recorded op against `table` with the given verb. */
  opsOn(table: string, op: FakeOp["op"]): FakeOp[];
  /** The first argument list of `method` on an op, or undefined. */
  filterArgs(op: FakeOp, method: string): unknown[] | undefined;
}

export function createFakeClient(
  respond: FakeResponder,
  options: FakeClientOptions = {},
): FakeClient {
  const ops: FakeOp[] = [];
  const rpcs: Array<{ name: string; args: Record<string, unknown> }> = [];

  const client = {
    from: (table: string) => new FakeQuery(table, respond, (op) => ops.push(op)),
    rpc: (name: string, args: Record<string, unknown>) => {
      rpcs.push({ name, args });
      return Promise.resolve(options.rpc?.(name, args) ?? { data: [], error: null });
    },
    auth: {
      admin: {
        getUserById: (id: string) => {
          const email = options.emails?.[id];
          return Promise.resolve(
            email === undefined
              ? { data: { user: null }, error: { message: "User not found" } }
              : { data: { user: { id, email } }, error: null },
          );
        },
      },
    },
  };

  return {
    client,
    ops,
    rpcs,
    opsOn: (table, op) => ops.filter((entry) => entry.table === table && entry.op === op),
    filterArgs: (op, method) => op.filters.find((filter) => filter.method === method)?.args,
  };
}
