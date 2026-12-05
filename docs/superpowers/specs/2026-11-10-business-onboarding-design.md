# Business onboarding, sandbox and staff roles (design)

**Status: Draft, awaiting Christian's approval.** AI-written. Nothing here is built.
Supersedes nothing yet; on approval, docs 01 (role matrix), 31, 32 and `docs/20-data/` are
updated in the same change as each phase.

## Decisions already made (Christian, 2026-11-10)

1. Signup is admin-managed for now, by BOTH routes: the admin creates a business and hands
   the owner a login, and an owner can still apply through a form the admin approves.
2. The freemium period is a SANDBOX ONLY. A business that is exploring never awards real
   points to real consumers.
3. Two staff roles matter: **Cashier** scans to redeem customers' rewards. **Manager**
   verifies receipts that claim points, and steps in when OCR fails on the customer's side.
4. Later, not now: one-time paid registration. No pricing model exists yet.

## What exists today (verified in code)

- Business status: `draft -> pending_verification -> active`, plus `suspended` and `closed`
  with no writers. Table in `src/features/businesses/activation/status.ts`.
- Owner self-signup at `/business/signup`, a wizard at `/business/onboarding`, a
  `/business/pending-approval` screen, and admin approve/reject (`activate_business` RPC).
- `business_staff.role` is `owner | manager | marketing | staff`. Invite, re-invite, revoke
  and accept exist. Nobody can remove an ACTIVE member.
- Receipt review is already owner + manager only (`REVIEWER_ROLES`).
- `businesses.plan` exists (`free | starter | growth | enterprise`) and is unused.
- Consumers see only `active` businesses (RLS public read).

## Design

### 1. Roles: no new role values

"Cashier" is the existing `staff` role with a new label. No migration, no data change.

| Capability | Owner | Manager | Cashier (`staff`) |
|---|---|---|---|
| Scan a customer's code to redeem a reward | yes | yes | yes |
| Review receipts in the queue (approve / reject) | yes | yes | no |
| Enter a receipt by hand when the customer's scan failed | yes | yes | no |
| Invite and remove cashiers | yes | yes | no |
| Invite and remove managers, change roles | yes | no | no |
| Campaigns, rewards catalog, settings | yes | yes | no |

- A cashier's portal is one screen: the redeem scanner, plus their own profile. No
  dashboard, no navigation to things they cannot use.
- New: **remove an active member** (`active -> disabled`, one new edge in
  `staff/status.ts`, compare-and-set, audited). Owner removes anyone but themselves;
  manager removes cashiers only, matching the invite rule.
- `marketing` stays in the schema but is hidden from the invite screen until it is needed.

### 2. Manager fallback when OCR fails

Today a receipt the pipeline cannot read is routed to `review` or rejected. The new piece
is a manager-initiated entry: the customer shows the paper receipt and their Giya code at
the counter, the manager scans the code, types the receipt number, date and total, and
photographs the receipt.

- It creates an ordinary receipt row with `source` extended to include `staff_entry`
  (migration: one CHECK change), already in status `review`, with the manager recorded as
  submitter-on-behalf.
- It then goes through the SAME approval and award path as any reviewed receipt. No second
  way to mint points. Duplicate detection (receipt number + business) applies unchanged.
- A manager may not approve a receipt they entered for their own consumer account.
- This touches the money path, so it ships last, behind `act_above: 0.9` Jev gates, pgTAP
  and mutant runs.

### 3. Signup, both routes

**Route A, admin creates the business.** New admin screen: business name, category, city,
owner's email. It creates the business and an `owner` invite in one transaction and emails
the invite. The owner sets a password and lands in the wizard with the admin's fields
pre-filled. Because an admin vouched for it, document upload is skipped and the business
goes live on the admin's "Go live" click (`pending_verification -> active` through the
existing RPC; the admin's creation counts as the submission).

**Route B, owner applies.** The existing signup, wizard, documents and admin approval,
unchanged in logic. The public page is reworded from "Sign up" to "Apply to join" so the
wait for approval is expected, not a surprise.

Both routes end at the same state and the same go-live checklist.

### 4. Sandbox (the freemium period)

A flag, not a status: `businesses.is_sandbox boolean not null default false`.

- Every new business starts as a sandbox the moment its owner first signs in, on either
  route, so they can explore while waiting for approval.
- A sandbox business is never `active`, so it is invisible to consumers under the existing
  RLS rule. No new policy is needed for that.
- The portal works fully against the business's own data. To try the loop end to end, the
  only "customers" a sandbox can serve are its own staff accounts.
- A persistent banner in the portal says it is a sandbox and nothing reaches customers.
- **Going live does not convert the sandbox.** The points ledger is append-only, so sandbox
  entries can never be deleted. On go-live, a new business row is created from the
  sandbox's settings (profile, menu, earning rule, rewards catalog, staff), and the sandbox
  row is soft-deleted with its ledger left behind. Real balances start at zero.
- `plan` stays `free` for everyone until pricing exists. The one-time registration fee
  later becomes a gate on go-live; nothing in this design blocks that.

### 5. Wizard and portal

- The wizard drops to three steps: shop profile, earning rule, first reward. Hours, menu
  and documents move to the portal as optional checklist items.
- The portal adopts the new design system after the consumer app, in its productive
  profile: no glass on content, denser lists, same tokens.

## Progress

- Phase 1 built 2026-11-10 (branch `feat/onboarding-phase-1`), including the campaigns and menu role gates.
- Phase 2 built 2026-11-10 (branch `feat/onboarding-phase-2`). As built, route A needs no migration: the admin
  action inserts a `draft` business with the service role and then calls `inviteOwner`; if the invite fails the
  business is deleted. The owner lands in the portal on accepting (the portal does not gate on approval), so
  there is no separate pre-filled wizard, and the admin approves from the existing queue, which lists drafts.

## Phases (each is its own branch, TDD, CI green)

1. Cashier label, cashier-only portal home, remove active member. No migration.
2. Route A admin-created business with owner invite; reword route B.
3. Sandbox flag, banner, go-live copy. One migration, RLS and pgTAP tests.
4. Three-step wizard and go-live checklist.
5. Manager manual receipt entry. One migration; money path.
6. Portal visual pass on the new design system.

## Open questions

- May a sandbox owner invite staff who are not yet Giya users, or only existing accounts?
- Should an admin-created business (route A) still upload documents later, for the record?
- For manual entry, is a photo of the receipt mandatory, or optional when the camera fails?
- What happens to a sandbox nobody takes live: expire after N days, or keep indefinitely?
