# CoOwn — local Docker development application

This is a **development build**, not a production-ready financial system. It uses React, NestJS, PostgreSQL, and Mailpit. All monetary database values are integer minor units (cents/paise); UI inputs are major units.

## Start from scratch

1. Install Docker Desktop with Docker Compose.
2. Copy `.env.example` to `.env` and change both secrets.
3. Since old development data need not be preserved, run `docker compose down -v` **only if you want to erase your previous CoOwn database and uploaded files**.
4. Run `docker compose up --build -d`.
5. Open http://localhost:3000; Mailpit: http://localhost:8025.
6. Register two or three separate users (use different browser profiles), then create a property with those registered users and ownership totaling 100%. The creator cannot approve their own requests.

## Main flows

- Create property: choose EUR (default), USD, INR or AED; enter value, co-owners and approval threshold.
- Submit an installment; another owner approves it. Each owner's obligation is snapshotted at posting time.
- Record payment; another owner approves it. It then appears as approved funding.
- Allocate payment across multiple installments; independent approval posts all lines atomically.
- Record reimbursement from debtor to creditor, independently approved.
- Correct a payment, reimbursement or allocation through a proposed change. Allocated payments must first have their allocations reversed/reassigned.
- Change ownership percentages with all other owners' approval; existing installment obligations remain unchanged.
- Invite a member by email: invitation request needs approval; link arrives in Mailpit. Recipient must register/sign in with the invited address and click Accept invitation.
- Reminders check due installments every hour and send email to Mailpit. Delivery history is visible in Reminders.

## Automated smoke check

With Docker running, execute `node tests/smoke.mjs` using Node 20+. The script registers disposable test accounts and checks approvals, split allocations, reimbursement correction and reporting. This test has not been executed in the generation environment.

## Important known limitations

- Not production-ready. Docker runtime, PostgreSQL integration and browser E2E tests have **not** been executed in the generation environment.
- Invitations add new members at 0% ownership; change ownership separately after acceptance.
- Approval posting now uses property-scoped PostgreSQL advisory transaction locks. New change requests use an `Idempotency-Key` header. Concurrency behavior still requires a live PostgreSQL stress test.
- Payment corrections now reverse dependent allocations and create replacement allocations atomically; correction chains still need database regression coverage.
- Payment proofs can be linked to approved payments and downloaded with property authorization. Antivirus scanning and production hardening are not included.
- Contribution period/as-of filters and Mailpit password reset are implemented. Full browser and historical correction regression remain unverified.
- SMTP delivery is best effort; a crash after SMTP accepts an email can cause duplicate sends on retry.

## Troubleshooting

`docker compose logs -f api` and `docker compose logs -f web` show startup/build errors. The PostgreSQL initialization SQL runs only when the database volume is empty. `docker compose down -v` irreversibly removes local data.
