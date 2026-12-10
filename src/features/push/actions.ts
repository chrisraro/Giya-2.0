"use server";

import { headers } from "next/headers";

import { createClient } from "@/lib/supabase/server";
import { createServiceRoleClient } from "@/lib/supabase/service";

import {
  PUSH_FAILED_MESSAGE,
  PUSH_SIGNED_OUT_MESSAGE,
  PUSH_UNAVAILABLE_MESSAGE,
  PUSH_UNSUPPORTED_SERVICE_MESSAGE,
} from "./messages";
import { buildPushServiceDeps } from "./server/repo";
import {
  checkOwnSubscription,
  registerSubscription,
  removeSubscription,
} from "./server/service";

// Server actions for the push opt-in control on /profile/settings.
//
// Actions rather than /api/v1 routes for the same reason the consent toggles
// beside them are: they are called only by this app's own settings screen, and
// Next's origin check on actions is the CSRF control (doc 15). They hold no
// rules - those are in ./server/service.ts. Each resolves WHO is asking from
// the verified session, never from an argument.

export type PushActionResult = { ok: true } | { ok: false; message: string };

async function context() {
  const session = await createClient();
  const {
    data: { user },
  } = await session.auth.getUser();
  if (!user) return null;
  return {
    userId: user.id,
    deps: buildPushServiceDeps({ session, service: createServiceRoleClient() }),
  };
}

/** Stores the subscription this browser just created for the signed-in user. */
export async function savePushSubscription(input: unknown): Promise<PushActionResult> {
  const ctx = await context();
  if (ctx === null) return { ok: false, message: PUSH_SIGNED_OUT_MESSAGE };

  const userAgent = (await headers()).get("user-agent");
  const result = await registerSubscription(ctx.deps, { userId: ctx.userId, input, userAgent });

  if (result.ok) return { ok: true };
  if (result.reason === "invalid") return { ok: false, message: PUSH_UNSUPPORTED_SERVICE_MESSAGE };
  return { ok: false, message: PUSH_UNAVAILABLE_MESSAGE };
}

/** Deletes this browser's subscription row for the signed-in user. */
export async function removePushSubscription(endpoint: unknown): Promise<PushActionResult> {
  const ctx = await context();
  if (ctx === null) return { ok: false, message: PUSH_SIGNED_OUT_MESSAGE };

  const result = await removeSubscription(ctx.deps, { userId: ctx.userId, endpoint });
  return result.ok ? { ok: true } : { ok: false, message: PUSH_FAILED_MESSAGE };
}

/** Whether the subscription this browser holds belongs to the signed-in user. */
export async function isMyPushSubscription(endpoint: unknown): Promise<boolean> {
  const ctx = await context();
  if (ctx === null) return false;
  return checkOwnSubscription(ctx.deps, { userId: ctx.userId, endpoint });
}
