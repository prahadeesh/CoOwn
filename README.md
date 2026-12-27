# CoOwn — local Docker development application

This is a **development build**, not a production-ready financial system. It uses React, NestJS, PostgreSQL, and Mailpit. All monetary database values are integer minor units (cents/paise); UI inputs are major units.

## Start from scratch

1. Install Docker Desktop with Docker Compose.
2. Copy `.env.example` to `.env`, set the Google OAuth client ID and client secret, and replace the example secrets.
3. Since old development data need not be preserved, run `docker compose down -v` only when you explicitly approve erasing the previous CoOwn database and uploaded files.
4. Run `docker compose up --build -d`.
5. Open http://localhost:3000; Mailpit: http://localhost:8025.
6. Configure a Google OAuth web client with `http://localhost:3000` as an authorized JavaScript origin and `http://localhost:3000/auth/callback` as an authorized redirect URI. Set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then sign in as `coownprop@gmail.com` to activate the bootstrap administrator. Invite additional users from User Management.

## Main flows

- Create property: choose EUR (default), USD, INR or AED; choose sole ownership or add co-owners totaling 100%, then set the approval threshold.
- Submit an installment or payment; joint-owner properties use independent approval. Sole-owner properties post validated financial actions directly with an audit event. Each owner's obligation is snapshotted at posting time.
- Allocate payment across multiple installments; independent approval posts all lines atomically.
- Record reimbursement from debtor to creditor, independently approved.
- Correct a payment, reimbursement or allocation through a proposed change. Allocated payments must first have their allocations reversed/reassigned.
- Change ownership percentages with all other owners' approval; existing installment obligations remain unchanged.
- A co-owner proposes a property invitation; after approval, the recipient must complete platform onboarding with Google and separately accept the property invitation.
- Reminders check due installments every hour and send email to Mailpit. Delivery history is visible in Reminders.

## Automated smoke check

With Docker running, execute `node tests/smoke.mjs` using Node 20+. The smoke check verifies unauthenticated API protection and that legacy password endpoints are disabled.

## Important known limitations

- Not production-ready. Google sign-in requires a configured OAuth web client and browser testing with permitted Google accounts.
- Invitations add new members at 0% ownership; change ownership separately after acceptance.
- Approval posting now uses property-scoped PostgreSQL advisory transaction locks. New change requests use an `Idempotency-Key` header. Concurrency behavior still requires a live PostgreSQL stress test.
- Payment corrections now reverse dependent allocations and create replacement allocations atomically; correction chains still need database regression coverage.
- Payment proofs can be linked to approved payments and downloaded with property authorization. Antivirus scanning and production hardening are not included.
- Contribution period/as-of filters are implemented. Full browser and historical correction regression remain unverified.
- SMTP delivery is best effort; a crash after SMTP accepts an email can cause duplicate sends on retry.

## Troubleshooting

`docker compose logs -f api` and `docker compose logs -f web` show startup/build errors. The PostgreSQL initialization SQL runs only when the database volume is empty. `docker compose down -v` irreversibly removes local data.
