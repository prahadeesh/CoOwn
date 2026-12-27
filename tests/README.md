# Automated smoke test

Start the local stack with `docker compose up -d --build` and run `node tests/smoke.mjs` on your host (Node 20+). It creates isolated test users and a property. It checks approvals, obligations, payment allocation, reimbursement correction, reporting and rejection. It is **not** a substitute for Playwright browser tests or concurrency tests.
