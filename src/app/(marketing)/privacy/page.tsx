import type { Metadata } from "next";
import { LegalPage, LegalSection } from "@/components/marketing/legal-page";

import { SERVICE_PROVIDERS } from "./service-providers";

const TITLE = "Privacy Policy | Giya";
const DESCRIPTION = "How Giya collects, uses, and protects your personal data under the Philippine Data Privacy Act.";

export const metadata: Metadata = {
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, type: "website" },
};

// EVERY SENTENCE ON THIS PAGE IS A CLAIM ABOUT THE CODE.
//
// Three sections in particular describe behaviour and must change with it:
//   * "Who receives your data" renders ./service-providers.ts, which is derived
//     from the outbound calls in the codebase and says where each one is made.
//   * "Getting a copy of your data" describes GET /api/v1/me/export
//     (src/features/account/server/export.ts).
//   * "Deleting your account" describes src/features/account/server/
//     delete-account.ts step for step, INCLUDING what is kept. It says the
//     receipt photos are deleted (step 2b) and that a Google or Facebook link
//     is removed (the `anonymize_auth_user` RPC, migration 0088). The second
//     is worded as "can take a few days" on purpose: the code ships before
//     0088 is applied, and until then that step is skipped and the migration's
//     backfill does it. Do not tighten that sentence to "immediately" without
//     checking the function exists on the live database.
//
// A material change here means bumping LEGAL_PAGE_VERSIONS.privacy in
// src/features/identity/consents.ts, which is the version a new account's
// consent record names.

export default function PrivacyPage() {
  return (
    <LegalPage title="Privacy Policy">
      <LegalSection heading="Who we are">
        <p>
          Giya operates a loyalty and rewards platform that connects consumers with participating food and retail
          businesses in the Philippines. This policy explains what personal data we collect, why we collect it, and
          how we protect it when you use the Giya app or website. If you have questions about this policy or how we
          handle your data, contact us at teamocsph@gmail.com.
        </p>
      </LegalSection>

      <LegalSection heading="What we collect">
        <p>
          When you create an account, we collect your name and email address, and optionally your phone number,
          birth date, city and a profile photo. When you scan a receipt, we collect the receipt image and the
          purchase details read from it, such as the store, date, items, and amount. We also record the devices you
          sign in from, such as the browser and device type, to keep the service working and secure. When you agree
          to our terms and this policy at sign-up, we record which version you agreed to and when. If you sign up
          as a business, we collect the business documents needed to verify that the business is real and eligible
          to join.
        </p>
      </LegalSection>

      <LegalSection heading="Why we collect it">
        <p>
          We use your data to award points accurately for genuine purchases and to run the loyalty programs that
          businesses publish in the app. We also use it to prevent fraud, including checking receipts for
          authenticity and applying velocity limits to catch unusual scanning activity. We will only use your data
          to send you marketing communications if you have separately opted in to receive them.
        </p>
      </LegalSection>

      <LegalSection heading="Consent and marketing">
        <p>
          You agree to our Terms of Service and this Privacy Policy by ticking a box when you create your account;
          the box is never ticked for you. Marketing communications, such as promotional emails or notifications
          about offers, are a separate choice, are always opt-in, and are never part of that agreement. Using Giya
          does not require you to receive marketing messages. You can withdraw your marketing consent at any time
          from Profile, then Preferences in the app, and we will stop sending those messages once your preference is
          updated.
        </p>
      </LegalSection>

      <LegalSection heading="Who can see your data">
        <p>
          The businesses you scan receipts at can see your activity with them, such as your display name, visit
          history, and points balance, so they can run their loyalty program and honor your rewards. Businesses do
          not see your contact details, such as your email or phone number, unless you separately choose to share
          them. We do not sell your personal data to anyone.
        </p>
      </LegalSection>

      <LegalSection heading="Who receives your data">
        <p>
          Giya runs on services provided by other companies. These are all of the companies that receive personal
          or receipt data from us or directly from your browser, what each one receives, and why. Most of them
          process data on servers outside the Philippines.
        </p>
        <ul aria-label="Service providers" className="list-disc space-y-3 pl-6">
          {SERVICE_PROVIDERS.map((provider) => (
            <li key={provider.name}>
              <strong className="text-on-surface">{provider.name}.</strong> {provider.receives} {provider.why}
            </li>
          ))}
        </ul>
        <p>
          We use automated tools, including the AI services above, to read receipts. A receipt that cannot be read
          with confidence, or that our fraud checks flag, is sent to a person for review.
        </p>
      </LegalSection>

      <LegalSection heading="If you sign up as a business">
        <p>
          When a business sets its location, the address it types is sent to OpenStreetMap&apos;s Nominatim service
          to find it on the map. Business verification documents are kept in private storage with Supabase.
        </p>
      </LegalSection>

      <LegalSection heading="Your rights (RA 10173)">
        <p>
          Under the Data Privacy Act of 2012 (Republic Act 10173), you have the right to be informed about how your
          data is used, to access it, to correct it, to object to its use, to have it erased, and to receive a copy
          of it in a portable format. You can correct your profile and change your consents in the app at any time,
          and the next two sections explain how to get a copy of your data and how to delete your account. For
          anything else, email teamocsph@gmail.com. If you believe we have not handled your data properly, you may
          also file a complaint with the National Privacy Commission.
        </p>
      </LegalSection>

      <LegalSection heading="Getting a copy of your data">
        <p>
          You can download your data yourself, at any time, from Profile, then Preferences, under &quot;Your
          data&quot;. The download is a JSON file containing your profile, your preferences, the terms you
          accepted, your devices, your receipts and their details, your points history, your reward claims, your
          favorites, your loyalty cards, your notifications and your balance at each business. It contains only
          your own records. It does not include the internal notes and scores our fraud checks produce, or the
          receipt photos themselves; email us if you need a copy of a photo you submitted. To protect your account,
          you can download your data up to three times an hour.
        </p>
      </LegalSection>

      <LegalSection heading="Deleting your account">
        <p>
          You can delete your account yourself from Profile, then Preferences, by typing a confirmation word. It
          takes effect immediately and cannot be undone. When you delete your account:
        </p>
        <ul className="list-disc space-y-3 pl-6">
          <li>
            <strong className="text-on-surface">We erase</strong> your name, phone number, photo, city and birthday
            from your profile, turn off all of your notification and marketing preferences, and delete your
            registered devices, your favorites and your notifications. We delete the receipt photos you
            submitted. We replace your email address in our sign-in system with a placeholder that cannot receive
            mail, and we remove your password and your signed-in sessions. If you signed up with Google or
            Facebook, we also remove the link to that account and the details the provider gave us; that last step
            can take a few days to finish.
          </li>
          <li>
            <strong className="text-on-surface">We keep, without your name,</strong> your points history, your
            reward claims, your loyalty card progress and the details read from your receipts, such as the
            business, date and total. Points live in an append-only ledger that keeps our financial records and
            each business&apos;s records accurate, and those receipt details are the evidence behind the points, so
            these records are disconnected from your identity instead of being erased. Any unused points and unclaimed rewards are lost.
          </li>
          <li>
            <strong className="text-on-surface">We keep</strong> the record that you accepted our terms and this
            policy, and a record that the account was deleted and when.
          </li>
          <li>
            <strong className="text-on-surface">You cannot sign in again.</strong> You are signed out, and the
            sign-in record is permanently disabled rather than removed, so that the kept records above stay intact.
          </li>
        </ul>
        <p>
          If your account is on the team of a business, or is a Giya administrator account, it cannot be deleted
          until that role is removed, because other people&apos;s records depend on it. The app will tell you if
          this applies to you.
        </p>
      </LegalSection>

      <LegalSection heading="Retention and security">
        <p>
          We keep your personal data only for as long as your account is active, plus any additional period required
          by law, such as tax or accounting rules; what stays after you delete your account is described above. We
          protect data with encryption both while it is being transmitted and while it is stored. Sensitive
          identifiers, such as a business&apos;s tax identification number or government-issued IDs submitted for
          verification, are stored encrypted.
        </p>
      </LegalSection>

      <LegalSection heading="Location data">
        <p>
          Giya does not track your location in the background. GPS coordinates are attached to a receipt scan only
          when you opt in to share your location, and we use that location solely to help our fraud checks confirm
          that a scan is genuine.
        </p>
      </LegalSection>

      <LegalSection heading="Changes to this policy">
        <p>
          We may update this privacy policy from time to time as our services change or as the law requires. If we
          make material changes, we will announce them in the app before they take effect. Continuing to use Giya
          after an updated policy&apos;s effective date means you accept the changes.
        </p>
      </LegalSection>
    </LegalPage>
  );
}
