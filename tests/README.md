# Automated smoke test

Start the local stack and run `node tests/smoke.mjs` on your host (Node 20+). It verifies unauthenticated API protection and confirms legacy password endpoints are disabled. Google and property lifecycle flows require live Google credentials and browser testing; this is not a substitute for Playwright or concurrency tests.
