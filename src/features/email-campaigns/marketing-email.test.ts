import { describe, expect, it } from "vitest";

import { emailCampaignSchema } from "./schemas";
import { renderMarketingEmail } from "./marketing-email";

const INPUT = {
  subject: "Free ensaymada this Friday",
  body: "Come by before noon.\n\nShow this email at the counter.\nOne per customer.",
  businessName: "Kape Diaria",
  unsubscribeUrl: "https://giya.example/api/unsubscribe?token=abc",
};

describe("the marketing email", () => {
  it("uses the merchant's subject as the subject", () => {
    expect(renderMarketingEmail(INPUT).subject).toBe(INPUT.subject);
  });

  it("names the business as the sender in the body, in both parts", () => {
    const { html, text } = renderMarketingEmail(INPUT);

    expect(html).toContain("A message from Kape Diaria");
    expect(text).toContain("A message from Kape Diaria");
    expect(text).toContain("Kape Diaria, through Giya");
  });

  it("carries Giya's footer and says why the reader is getting it", () => {
    const { text } = renderMarketingEmail(INPUT);

    expect(text).toContain("you are a customer of Kape Diaria");
    expect(text).toContain("Sent by Giya");
  });

  it("CRITICAL: carries the unsubscribe link in both parts", () => {
    const { html, text } = renderMarketingEmail(INPUT);

    expect(html).toContain('<a href="https://giya.example/api/unsubscribe?token=abc">');
    expect(text).toContain("https://giya.example/api/unsubscribe?token=abc");
  });

  it("keeps the merchant's paragraphs and line breaks", () => {
    const { html } = renderMarketingEmail(INPUT);

    expect((html.match(/<p style="margin:0 0 1\.5rem;">/g) ?? []).length).toBe(2);
    expect(html).toContain("Show this email at the counter.<br>One per customer.");
  });

  it("CRITICAL: treats everything the merchant typed as text, never as HTML", () => {
    const { html } = renderMarketingEmail({
      ...INPUT,
      subject: "<b>Sale</b>",
      body: '<script>alert(1)</script> <a href="https://evil.example">win</a>',
      businessName: "<i>Shop</i>",
    });

    expect(html).not.toContain("<script>");
    expect(html).not.toContain("<b>Sale</b>");
    expect(html).not.toContain("<i>Shop</i>");
    expect(html).not.toContain('href="https://evil.example"');
    expect(html).toContain("&lt;script&gt;");
  });

  it("loads nothing remote: no images, so nothing can track an open", () => {
    const { html } = renderMarketingEmail(INPUT);

    expect(html).not.toContain("<img");
    expect(html).not.toContain("<link");
  });
});

describe("the composer's input rules", () => {
  it("accepts a subject and a body inside the limits, trimmed", () => {
    const parsed = emailCampaignSchema.safeParse({ subject: "  Hello  ", body: "  Come by.  " });

    expect(parsed.success && parsed.data).toEqual({ subject: "Hello", body: "Come by." });
  });

  it("refuses an empty subject or body", () => {
    expect(emailCampaignSchema.safeParse({ subject: "   ", body: "x" }).success).toBe(false);
    expect(emailCampaignSchema.safeParse({ subject: "x", body: "   " }).success).toBe(false);
  });

  it("refuses a subject over 120 characters and a body over 2000", () => {
    expect(emailCampaignSchema.safeParse({ subject: "x".repeat(121), body: "x" }).success).toBe(false);
    expect(emailCampaignSchema.safeParse({ subject: "x", body: "x".repeat(2001) }).success).toBe(false);
    expect(emailCampaignSchema.safeParse({ subject: "x".repeat(120), body: "x".repeat(2000) }).success).toBe(true);
  });

  it("CRITICAL: refuses a line break in the subject", () => {
    expect(emailCampaignSchema.safeParse({ subject: "Hello\nBcc: x@example.com", body: "x" }).success).toBe(false);
  });

  it("stores Windows line endings as plain ones, so the count matches the database", () => {
    const parsed = emailCampaignSchema.safeParse({ subject: "x", body: "a\r\nb" });

    expect(parsed.success && parsed.data.body).toBe("a\nb");
  });
});
