// Email rendering: clean HTML + plain text generator.

export interface EmailCopy {
  readonly title: string;
  readonly body: string;
  readonly action?: { readonly label: string; readonly href: string };
}

export interface RenderedEmail {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

export interface RenderEmailInput {
  readonly copy: EmailCopy;
  readonly origin: string | null;
  readonly businessName?: string | null;
  /**
   * One short line above the title. Marketing sends use it to name the shop
   * the message is from before anything else is read.
   */
  readonly eyebrow?: string | null;
  /**
   * Lines under the signature, then an unsubscribe link. Marketing sends only:
   * a transactional email has nothing to unsubscribe from.
   */
  readonly footer?: EmailFooter | null;
}

export interface EmailFooter {
  readonly lines: readonly string[];
  /** ABSOLUTE http(s) URL. Anything else is dropped rather than shipped. */
  readonly unsubscribeUrl: string;
}

/** An absolute http(s) URL, or null. The footer link is built by our own code,
 * and it is still checked here because this is the last stop before an inbox. */
function httpUrl(value: string): string | null {
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * The body as paragraphs. A blank line starts a new paragraph and a single
 * line break stays a line break, so plain text a merchant typed keeps its
 * shape. A body with no line breaks renders exactly as it always has.
 */
function bodyParagraphs(body: string): string[] {
  return body
    .replace(/\r\n?/g, "\n")
    .split(/\n{2,}/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function absoluteUrl(href: string, origin: string | null): string | null {
  if (origin === null) return null;
  if (!href.startsWith("/") || href.startsWith("//")) return null;
  try {
    return new URL(href, origin).toString();
  } catch {
    return null;
  }
}

const FONT_STACK =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif";

const MAX_WIDTH = "36rem";

export function renderEmail(input: RenderEmailInput): RenderedEmail {
  const { copy, origin } = input;
  const actionUrl = copy.action ? absoluteUrl(copy.action.href, origin) : null;
  const signature =
    input.businessName === undefined || input.businessName === null
      ? "Giya"
      : `${input.businessName}, through Giya`;

  const preheader = firstSentence(copy.body);
  const paragraphs = bodyParagraphs(copy.body);
  const eyebrow = input.eyebrow ?? null;
  const footer = input.footer ?? null;
  const unsubscribeUrl = footer === null ? null : httpUrl(footer.unsubscribeUrl);

  const html = [
    "<!doctype html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(copy.title)}</title>`,
    "</head>",
    `<body style="margin:0;padding:1.5rem;font-family:${FONT_STACK};font-size:1rem;line-height:1.6;">`,
    `<div style="display:none;max-height:0;overflow:hidden;">${escapeHtml(preheader)}</div>`,
    `<main style="max-width:${MAX_WIDTH};margin:0 auto;">`,
    ...(eyebrow === null
      ? []
      : [`<p style="margin:0 0 0.5rem;font-size:0.875rem;">${escapeHtml(eyebrow)}</p>`]),
    `<h1 style="font-size:1.25rem;line-height:1.4;margin:0 0 1rem;">${escapeHtml(copy.title)}</h1>`,
    ...paragraphs.map(
      (paragraph) =>
        `<p style="margin:0 0 1.5rem;">${paragraph.split("\n").map(escapeHtml).join("<br>")}</p>`,
    ),
    ...(copy.action && actionUrl !== null
      ? [
          `<p style="margin:0 0 1.5rem;"><a href="${escapeHtml(actionUrl)}">${escapeHtml(copy.action.label)}</a></p>`,
        ]
      : []),
    `<p style="margin:0;font-size:0.875rem;">${escapeHtml(signature)}</p>`,
    ...(footer === null
      ? []
      : [
          '<hr style="margin:1.5rem 0;border:0;border-top:1px solid;">',
          ...footer.lines.map(
            (line) => `<p style="margin:0 0 0.5rem;font-size:0.8125rem;">${escapeHtml(line)}</p>`,
          ),
          ...(unsubscribeUrl === null
            ? []
            : [
                `<p style="margin:0;font-size:0.8125rem;"><a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe from marketing emails</a></p>`,
              ]),
        ]),
    "</main>",
    "</body>",
    "</html>",
  ].join("\n");

  const text = [
    ...(eyebrow === null ? [] : [eyebrow, ""]),
    copy.title,
    "",
    copy.body,
    ...(copy.action && actionUrl !== null ? ["", `${copy.action.label}: ${actionUrl}`] : []),
    "",
    signature,
    ...(footer === null
      ? []
      : [
          "",
          "--",
          ...footer.lines,
          ...(unsubscribeUrl === null ? [] : [`Unsubscribe from marketing emails: ${unsubscribeUrl}`]),
        ]),
    "",
  ].join("\n");

  return { subject: copy.title, html, text };
}

function firstSentence(body: string): string {
  const match = /^[^.!?]*[.!?]/.exec(body.trim());
  return (match?.[0] ?? body).trim();
}
