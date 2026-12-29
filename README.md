# CoOwn

CoOwn is an invite-only property ledger for friends. Each property has its own owners, shares, installments, payments, reimbursements, and decision history.

## Run locally

Requirements: Node.js 20.9 or newer, PostgreSQL, and a Google OAuth web client.

1. Run `docker compose up -d` for local PostgreSQL, or use an existing PostgreSQL database.
2. Copy `.env.example` to `.env.local`. Set `DATABASE_URL`, `AUTH_SECRET`, `AUTH_GOOGLE_ID`, `AUTH_GOOGLE_SECRET`, and `COOWN_INITIAL_USERS`. Generate the Auth.js secret with `openssl rand -base64 32`.
3. Register `http://localhost:3000/api/auth/callback/google` as an authorized Google OAuth redirect URI.
4. Run `npm ci` and `npm run dev`, then open http://localhost:3000. Sign in with a verified Google account listed in `COOWN_INITIAL_USERS`. Use a comma-separated list for multiple initial users.

CoOwn initializes its tables on first database access. This branch uses fresh tables and does not import existing CoOwn records. Use a separate database for the new app.

## Ownership and review

A new property starts at 100% ownership for its creator. To add a co-owner, edit ownership, enter the friend's Google account email, and set shares totaling 100%. Share the CoOwn URL with the friend after the change is approved. Google verifies the email, CoOwn shows the invitation after sign-in, and ownership takes effect after the incoming owners accept. Viewer invitations use the same acceptance flow. Former owners keep viewer access so they can see historical records and settle outstanding reimbursements.

- A sole owner posts installments and payments directly. A shared installment or change to its amount, due date, or obligation requires all other owners to approve.
- A shared external payment and its initial allocations post together after one eligible owner verifies them. The payer and submitter cannot serve as verifier. The same check applies to reallocations, reversals, and corrected payments. If a friend already recorded the full amount of an installment, approval of another allocation against it fails without posting either the vote or the transaction.
- A reimbursement is a transfer between two participants. The recipient confirms an entry from the payer, or the payer confirms an entry from the recipient. A payment up to the payer’s own installment obligation creates no reimbursement. Only the excess funds other owners’ shares. A reimbursement settles that balance while preserving the amount paid towards the property.
- The Activity tab shows submitted details, supporting files, the review outcome, and who confirmed it. Returned requests remain in the history. Submit a separate request to try again.
- Ownership changes invalidate pending decisions. Existing installments retain their original share snapshots. Verified payments are the only entries counted as paid. CSV export includes balances and activity.

Receipt uploads accept PDF, PNG, or JPEG up to 2 MB. Downloads require property access and are served as attachments. Files are stored in PostgreSQL alongside the corresponding decisions. CoOwn records transfers that happened elsewhere.

## Deploy

Set `AUTH_URL` to the deployed HTTPS origin and register its `/api/auth/callback/google` URL with Google. Use a PostgreSQL connection string supplied by your host, a fresh Auth.js secret, and a database with backups enabled. Run `npm ci`, `npm run build`, and `npm start`.

To send optional reminders, configure `RESEND_API_KEY`, `COOWN_REMINDER_FROM` (a verified sender), and `AUTH_URL` in your job environment. Schedule `npm run reminders` daily. It sends one reminder per owner and due date for posted installments due in the next seven days that still have an outstanding balance.

## Verify

Use `npm test` for ledger rules and `npm run build` for TypeScript and the production bundle.
