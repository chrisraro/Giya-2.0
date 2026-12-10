import { z } from "zod";

import { EMAIL_BODY_MAX, EMAIL_SUBJECT_MAX } from "./limits";

// The composer's input, validated on the server before anything else happens.
// The same bounds are checks on `email_campaigns` (0091) and are re-tested
// inside public.send_email_campaign; this is the layer that turns them into a
// sentence.

/** Windows line endings count as two characters here and one in a textarea, so
 * they are folded before the length is measured. */
function normalizeNewlines(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

export const emailCampaignSchema = z.object({
  subject: z
    .string()
    .trim()
    .min(1, "Add a subject.")
    .max(EMAIL_SUBJECT_MAX, `Keep the subject to ${EMAIL_SUBJECT_MAX} characters or fewer.`)
    // A line break in a subject is how a mail header gets injected.
    .refine((value) => !/[\r\n]/.test(value), "The subject has to fit on one line."),
  body: z
    .string()
    .transform(normalizeNewlines)
    .pipe(
      z
        .string()
        .trim()
        .min(1, "Write your message.")
        .max(EMAIL_BODY_MAX, `Keep the message to ${EMAIL_BODY_MAX} characters or fewer.`),
    ),
});

export type EmailCampaignInput = z.infer<typeof emailCampaignSchema>;
