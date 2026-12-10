import "server-only";

import { createClient } from "@/lib/supabase/server";

import { buildPushServiceDeps } from "./repo";
import { getPushAvailability, type PushAvailability } from "./service";

/**
 * Push availability for the signed-in visitor, for the settings page.
 *
 * Never throws: a failure to construct the client or read anything is "not
 * available", so a push problem can never take the settings screen (and the
 * account deletion control on it) down with it.
 */
export async function getMyPushAvailability(): Promise<PushAvailability> {
  try {
    const session = await createClient();
    // The probe and the config are all availability needs; no writes happen.
    return await getPushAvailability(buildPushServiceDeps({ session, service: null }));
  } catch {
    return { available: false };
  }
}
