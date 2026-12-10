import { cache } from "react";

import { createClient } from "@/lib/supabase/server";

// `supabase.auth.getUser()` is a network round trip to Supabase Auth: it sends
// the access token to be verified, it does not read a cookie. One portal page
// render used to make that trip four or five times - the layout, the portal
// context, the membership resolver, the reviewer resolver - each asking the
// same question about the same request.
//
// React's `cache` memoizes per server render, so every caller below one render
// shares one trip. It is NOT a cross-request cache: nothing here can carry one
// caller's session into another caller's render, and a new request always
// asks Supabase Auth again.
//
// WHAT IT RETURNS: the `getUser()` response itself, untouched - same `data`,
// same `error`. No narrowing, no defaulting. A caller that authorizes on
// `data.user` is authorizing on exactly what it authorized on before.
//
// WHERE TO USE IT: server components, layouts, and the resolvers they call.
//
// WHERE NOT TO: route handlers (`defineHandler` does its own check), server
// actions, and src/proxy.ts. Each of those is one call that must verify the
// session at the moment it runs, and none of them repeats the check enough for
// sharing it to buy anything. Outside a server render `cache` does not
// memoize at all, so a resolver that uses this and is ALSO reached from a
// route handler still gets a fresh `getUser()` there.
//
// No `import "server-only"` here, on purpose and against the usual rule: the
// tenancy resolvers that import this are loaded by dozens of suites that mock
// only `@/lib/supabase/server`, and the marker throws under Vitest. The module
// is server-only anyway, the same way server.ts is - it cannot be bundled for
// the browser because `createClient` reads `next/headers`.
export const getRequestUser = cache(async function getRequestUser() {
  const supabase = await createClient();
  return supabase.auth.getUser();
});
