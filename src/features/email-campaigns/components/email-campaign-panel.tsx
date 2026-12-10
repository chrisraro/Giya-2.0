"use client";

import * as React from "react";

import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PendingButton } from "@/components/ui/pending-button";
import { TextField } from "@/components/ui/text-field";

import {
  resumeEmailCampaignAction,
  sendEmailCampaignAction,
  sendTestEmailAction,
} from "../actions";
import {
  EMAIL_BODY_MAX,
  EMAIL_CAMPAIGNS_PER_WEEK,
  EMAIL_RECIPIENT_CAP,
  EMAIL_SUBJECT_MAX,
} from "../limits";
import { marketingEyebrow, marketingFooterLines } from "../marketing-email";

// The email composer on /business/marketing, and the list of what was sent.
//
// THE SCREEN NEVER HOLDS AN ADDRESS. It is given a count and per-send totals,
// which is all the server ever returns to a business (doc 15: a business sees
// only what the CRM needs).
//
// "NOT AVAILABLE YET" IS A STATE, NOT A DISABLED FORM. When the server says the
// feature cannot be used (the kill switch is off, email delivery is not set up,
// the shop is not approved), the composer is not rendered at all: one sentence
// says why. A greyed-out form invites typing a message that cannot be sent.
//
// SENDING TAKES TWO STEPS ON PURPOSE. An email cannot be recalled, and a shop
// gets two a week, so the Send button asks once more and names the number of
// people before anything leaves.
//
// A DOUBLE CLICK IS ONE SEND, twice over. The button is disabled while a send
// is in flight, and every attempt to send this form carries the same request
// id, which the database treats as a replay (0091). The id is minted on the
// first attempt and replaced only after a send is confirmed, so "try again"
// after a dropped connection cannot become a second campaign.
//
// THE PREVIEW IS BUILT FROM THE SAME WORDS AS THE EMAIL: the "A message from"
// line and the footer come from ../marketing-email.ts, which is what the worker
// renders with.

export interface EmailCampaignPanelCampaign {
  readonly id: string;
  readonly subject: string;
  readonly createdAt: string;
  readonly recipientCount: number;
  readonly queued: number;
  readonly sent: number;
  readonly failed: number;
  /** Rows still queued long after the send; decided on the server. */
  readonly stalled?: boolean;
}

export interface EmailCampaignPanelProps {
  readonly availability: { available: true } | { available: false; reason: string };
  /** null = the count could not be loaded. */
  readonly recipientCount: number | null;
  /** null = the list could not be loaded. */
  readonly campaigns: readonly EmailCampaignPanelCampaign[] | null;
  readonly businessName: string;
}

type Notice = { tone: "ok" | "error"; text: string } | null;

const SENT_DATE = new Intl.DateTimeFormat("en-PH", {
  timeZone: "Asia/Manila",
  // Date only. A time would render with a different space character on the
  // server and in some browsers, which is a hydration mismatch for no gain.
  dateStyle: "medium",
});

function people(count: number): string {
  return count === 1 ? "1 customer" : `${count.toLocaleString("en-PH")} customers`;
}

function recipientSentence(count: number | null): string {
  if (count === null) return "The number of recipients could not be loaded. Refresh the page to try again.";
  if (count === 0) {
    return "None of your customers have turned on marketing emails yet, so there is nobody to send to.";
  }
  return `This will go to ${people(count)} who turned on marketing emails.`;
}

export function EmailCampaignPanel({
  availability,
  recipientCount,
  campaigns,
  businessName,
}: EmailCampaignPanelProps) {
  const [subject, setSubject] = React.useState("");
  const [body, setBody] = React.useState("");
  const [showPreview, setShowPreview] = React.useState(false);
  const [confirming, setConfirming] = React.useState(false);
  const [pending, setPending] = React.useState<"test-send" | "full-send" | "resume" | null>(null);
  const [notice, setNotice] = React.useState<Notice>(null);
  // One id per compose form. A ref, not state: it is never rendered, and it
  // must not change between two clicks.
  const requestId = React.useRef<string | null>(null);

  const hasMessage = subject.trim().length > 0 && body.trim().length > 0;
  const canSend = hasMessage && recipientCount !== null && recipientCount > 0;

  async function handleTest(): Promise<void> {
    if (pending !== null) return;
    setPending("test-send");
    setNotice(null);
    try {
      const result = await sendTestEmailAction({ subject, body });
      setNotice(
        result.ok
          ? { tone: "ok", text: "A test email is on its way to your own address." }
          : { tone: "error", text: result.message },
      );
    } catch {
      setNotice({ tone: "error", text: "The test email could not be sent. Please try again." });
    } finally {
      setPending(null);
    }
  }

  async function handleSend(): Promise<void> {
    if (pending !== null) return;
    setPending("full-send");
    setNotice(null);
    try {
      requestId.current ??= crypto.randomUUID();
      const result = await sendEmailCampaignAction({ subject, body, requestId: requestId.current });
      if (!result.ok) {
        setNotice({ tone: "error", text: result.message });
      } else if (result.unscheduledBatches > 0) {
        // Saved but not fully scheduled. Said plainly: the merchant must not
        // be told an email is on its way when part of it is not.
        setNotice({
          tone: "error",
          text: `Your email was saved for ${people(result.recipientCount)}, but part of it could not be scheduled. Please contact Giya support so we can finish the send.`,
        });
      } else {
        setNotice({
          tone: "ok",
          text: `Your email is queued for ${people(result.recipientCount)}. Progress shows under Sent emails.`,
        });
        setSubject("");
        setBody("");
        setShowPreview(false);
        // That form is sent. The next email is a new request.
        requestId.current = null;
      }
    } catch {
      setNotice({
        tone: "error",
        text: "We could not confirm the send. Check Sent emails below before trying again.",
      });
    } finally {
      setPending(null);
      setConfirming(false);
    }
  }

  async function handleResume(campaignId: string): Promise<void> {
    if (pending !== null) return;
    setPending("resume");
    setNotice(null);
    try {
      const result = await resumeEmailCampaignAction(campaignId);
      if (!result.ok) {
        setNotice({ tone: "error", text: result.message });
      } else if (result.unscheduledBatches > 0) {
        setNotice({
          tone: "error",
          text: "Part of this email still could not be scheduled. Please contact Giya support.",
        });
      } else {
        setNotice({ tone: "ok", text: "The rest of this email is scheduled and will go out shortly." });
      }
    } catch {
      setNotice({ tone: "error", text: "The rest of this email could not be scheduled. Please try again." });
    } finally {
      setPending(null);
    }
  }

  return (
    <Card variant="outlined" className="flex flex-col gap-4 p-4 sm:p-6">
      <div className="flex flex-col gap-2">
        <h2 className="text-title-m text-on-surface">Email your customers</h2>
        <p className="text-body-m text-on-surface-variant">
          Send a plain-text email to customers who turned on marketing emails from shops they
          visit. You see how many people it goes to, never their addresses.
        </p>
      </div>

      {!availability.available ? (
        <p
          role="status"
          className="rounded-md3-md border border-outline-variant bg-surface-container p-4 text-body-m text-on-surface-variant"
        >
          {availability.reason}
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <p className="text-body-s text-on-surface-variant">
            You can send {EMAIL_CAMPAIGNS_PER_WEEK} emails in any 7 days, to up to{" "}
            {EMAIL_RECIPIENT_CAP.toLocaleString("en-PH")} customers each time (your most recent
            visitors first). Every email names your shop and carries an unsubscribe link.
          </p>

          <p className="text-body-m text-on-surface">{recipientSentence(recipientCount)}</p>

          <TextField
            id="email-campaign-subject"
            label="Subject"
            value={subject}
            maxLength={EMAIL_SUBJECT_MAX}
            onChange={(event) => setSubject(event.target.value)}
            helperText={`${subject.length} of ${EMAIL_SUBJECT_MAX} characters`}
          />

          <div className="flex flex-col gap-2">
            <label htmlFor="email-campaign-body" className="text-label-l text-on-surface">
              Message
            </label>
            <textarea
              id="email-campaign-body"
              value={body}
              rows={8}
              maxLength={EMAIL_BODY_MAX}
              aria-describedby="email-campaign-body-helper"
              onChange={(event) => setBody(event.target.value)}
              className="rounded-md3-xs border border-outline bg-surface px-4 py-3 text-body-l text-on-surface outline-none transition-colors duration-200 ease-standard placeholder:text-on-surface-variant focus:border-primary focus:ring-1 focus:ring-primary"
            />
            <p id="email-campaign-body-helper" className="text-body-s text-on-surface-variant">
              {body.length} of {EMAIL_BODY_MAX} characters. Plain text only: links and formatting
              are sent as you type them.
            </p>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              variant="text"
              aria-expanded={showPreview}
              aria-controls="email-campaign-preview"
              onClick={() => setShowPreview((current) => !current)}
            >
              {showPreview ? "Hide preview" : "Preview"}
            </Button>
            <PendingButton
              type="button"
              variant="outlined"
              pending={pending === "test-send"}
              disabled={!hasMessage || pending !== null}
              pendingLabel="Sending test"
              onClick={() => void handleTest()}
            >
              Send a test to myself
            </PendingButton>
            {!confirming ? (
              <Button
                type="button"
                disabled={!canSend || pending !== null}
                onClick={() => {
                  setNotice(null);
                  setConfirming(true);
                }}
              >
                {recipientCount !== null && recipientCount > 0
                  ? `Send to ${people(recipientCount)}`
                  : "Send"}
              </Button>
            ) : null}
          </div>

          {confirming && recipientCount !== null ? (
            <div
              role="group"
              aria-label="Confirm send"
              className="flex flex-col gap-3 rounded-md3-md border border-outline-variant bg-surface-container p-4"
            >
              <p className="text-body-m text-on-surface">
                Send this email to {people(recipientCount)} now? It cannot be recalled, and it
                counts as one of your {EMAIL_CAMPAIGNS_PER_WEEK} emails for these 7 days.
              </p>
              <div className="flex flex-wrap gap-2">
                <PendingButton
                  type="button"
                  pending={pending === "full-send"}
                  pendingLabel="Sending"
                  onClick={() => void handleSend()}
                >
                  Send now
                </PendingButton>
                <Button
                  type="button"
                  variant="text"
                  disabled={pending !== null}
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </Button>
              </div>
            </div>
          ) : null}

          {showPreview ? (
            <section
              id="email-campaign-preview"
              aria-label="Email preview"
              className="flex flex-col gap-3 rounded-md3-md border border-outline-variant bg-surface-container-low p-4"
            >
              <p className="text-body-s text-on-surface-variant">{marketingEyebrow(businessName)}</p>
              <p className="text-title-m text-on-surface">
                {subject.trim().length > 0 ? subject : "Your subject appears here"}
              </p>
              <p className="whitespace-pre-wrap break-words text-body-m text-on-surface">
                {body.trim().length > 0 ? body : "Your message appears here."}
              </p>
              <p className="text-body-s text-on-surface-variant">{businessName}, through Giya</p>
              <div className="flex flex-col gap-1 border-t border-outline-variant pt-3">
                {marketingFooterLines(businessName).map((line) => (
                  <p key={line} className="text-body-s text-on-surface-variant">
                    {line}
                  </p>
                ))}
                <p className="text-body-s text-on-surface-variant">
                  Unsubscribe from marketing emails (a link that works without signing in)
                </p>
              </div>
            </section>
          ) : null}
        </div>
      )}

      {notice !== null ? (
        <p
          role={notice.tone === "error" ? "alert" : "status"}
          className={notice.tone === "error" ? "text-body-m text-error" : "text-body-m text-on-surface"}
        >
          {notice.text}
        </p>
      ) : null}

      <section className="flex flex-col gap-3" aria-labelledby="sent-emails-heading">
        <h3 id="sent-emails-heading" className="text-title-s text-on-surface">
          Sent emails
        </h3>
        {campaigns === null ? (
          <p role="alert" className="text-body-m text-on-surface-variant">
            Your sent emails could not be loaded. Refresh the page to try again.
          </p>
        ) : campaigns.length === 0 ? (
          <p className="text-body-m text-on-surface-variant">You have not sent any emails yet.</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {campaigns.map((campaign) => (
              <li
                key={campaign.id}
                className="flex flex-col gap-1 rounded-md3-md border border-outline-variant bg-surface-container p-4"
              >
                <span className="break-words text-label-l text-on-surface">{campaign.subject}</span>
                <span className="text-body-s text-on-surface-variant">
                  {SENT_DATE.format(new Date(campaign.createdAt))} to {people(campaign.recipientCount)}
                </span>
                <span className="text-body-s text-on-surface-variant">
                  Queued {campaign.queued}, sent {campaign.sent}, failed {campaign.failed}
                </span>
                {campaign.stalled === true ? (
                  <div className="flex flex-col items-start gap-2 pt-1">
                    <span className="text-body-s text-on-surface">
                      Some of these emails have been waiting longer than they should.
                    </span>
                    <PendingButton
                      type="button"
                      variant="tonal"
                      size="sm"
                      pending={pending === "resume"}
                      disabled={pending !== null}
                      pendingLabel="Scheduling"
                      onClick={() => void handleResume(campaign.id)}
                    >
                      Finish sending
                    </PendingButton>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </Card>
  );
}
