import "server-only";

import { getServerEnv } from "@/lib/env";

// The VAPID key pair this server signs Web Push requests with (RFC 8292).
//
// Push is ON only when all three values are present and valid. Every caller
// treats `null` as "push does not exist in this deployment": the settings
// control says "not available yet", the fan-out raises no push row, the worker
// sends nothing. Generate the pair once with `npx web-push generate-vapid-keys`
// (docs/50-ops/53-env-credentials-checklist.md).

export interface PushConfig {
  /** Also what the browser passes to `pushManager.subscribe`. */
  readonly publicKey: string;
  readonly privateKey: string;
  /** `mailto:` or `https:` contact for the push service operator. */
  readonly subject: string;
}

/** Never throws: an unreadable env is "not configured". */
export function readPushConfig(): PushConfig | null {
  try {
    const env = getServerEnv();
    const publicKey = env.NEXT_PUBLIC_VAPID_PUBLIC_KEY;
    const privateKey = env.VAPID_PRIVATE_KEY;
    const subject = env.VAPID_SUBJECT;
    if (publicKey === undefined || privateKey === undefined || subject === undefined) return null;
    return { publicKey, privateKey, subject };
  } catch {
    return null;
  }
}

export function isPushConfigured(): boolean {
  return readPushConfig() !== null;
}
