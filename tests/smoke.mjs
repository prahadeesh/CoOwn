// Run after Docker Compose starts: node tests/smoke.mjs
import assert from 'node:assert/strict';

const root = process.env.COOWN_API || 'http://localhost:3001';

async function request(path, method = 'GET', body) {
  const response = await fetch(root + path, {
    method,
    headers: {'Content-Type': 'application/json'},
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return {status: response.status, body: await response.json()};
}

const protectedRequest = await request('/properties');
assert.equal(protectedRequest.status, 401);
const ownerDirectory = await request('/users/eligible-owners');
assert.equal(ownerDirectory.status, 401, 'eligible property owners must require authentication');

for (const path of ['/auth/register', '/auth/login', '/auth/request-reset', '/auth/reset']) {
  const response = await request(path, 'POST', {});
  assert.equal(response.status, 404, `${path} must be disabled`);
}

const config = await request('/auth/config');
assert.equal(config.status, 200);
assert.equal(typeof config.body.google_oauth_ready, 'boolean');
assert.equal(typeof config.body.google_redirect_uri, 'string');

if (!config.body.google_oauth_ready) {
  const unavailable = await request('/auth/google/code', 'POST', {});
  assert.equal(unavailable.status, 400);
  assert.match(unavailable.body.error, /Google OAuth code flow is not configured/);
}

console.log('PASS: protected API rejects unauthenticated access, legacy password endpoints are disabled, and Google OAuth readiness is reported');
