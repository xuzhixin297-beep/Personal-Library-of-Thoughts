import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseAuthVerifier, SupabaseAuthError } from '../lib/supabase-auth.mjs';
const ID = 'ABCDEF00-0000-4000-8000-000000000001';
const jwt = payload => `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify(payload)).toString('base64url')}.fake`;
const TOKEN = jwt({ sub: ID, role: 'authenticated' });
const json = (value, status = 200, headers = {}) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json', ...headers } });
const verifier = (fetchImpl, extra = {}) => createSupabaseAuthVerifier({ origin: 'https://demo.supabase.co', publishableKey: 'sb_publishable_example', fetchImpl, ...extra });
const code = expected => error => error instanceof SupabaseAuthError && error.code === expected;

test('Auth success uses fixed URL and returns only canonical user ID', async () => {
  const api = verifier(async (url, options) => {
    assert.equal(url, 'https://demo.supabase.co/auth/v1/user');
    assert.equal(options.method, 'GET'); assert.equal(options.redirect, 'error');
    assert.deepEqual(options.headers, { apikey: 'sb_publishable_example', Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' });
    assert.ok(options.signal instanceof AbortSignal);
    return json({ id: ID, email: 'private@example.com', user_metadata: { secret: 'hidden' }, app_metadata: { role: 'owner' } });
  });
  assert.deepEqual(await api.verify(TOKEN), { id: ID.toLowerCase() });
  assert.deepEqual(Object.keys(api), ['verify']);
});
test('untrusted locally decoded user JWT still requires upstream authorization', async () => {
  for (const status of [401, 403]) {
    let called = 0;
    await assert.rejects(verifier(async () => { called++; return json({ message: TOKEN }, status); }).verify(TOKEN), error => code('unauthorized')(error) && error.status === status && !error.message.includes(TOKEN));
    assert.equal(called, 1);
  }
});
test('malformed and obvious admin tokens are rejected before fetch', async () => {
  let called = 0; const api = verifier(async () => { called++; return json({ id: ID }); });
  for (const token of [undefined, null, '', 'user-token', 'Bearer a.b.c', 'a.b.c\n', 'a.b.c?x=1', 'a..c', 'a.b.c.d', 'sb_secret_secret', 'service_role', jwt({ role: 'service_role' }), 'x'.repeat(16385)]) await assert.rejects(api.verify(token), code('invalid_token'));
  assert.equal(called, 0);
});
test('unsafe origins and invalid verifier configuration are rejected', () => {
  for (const origin of ['http://example.com', 'https://u:p@example.com', 'https://demo.supabase.co/path', 'https://demo.supabase.co/?x=1', 'https://demo.supabase.co/#x', 'file:///']) assert.throws(() => verifier(() => {}, { origin }), code('invalid_origin'));
  for (const origin of ['http://localhost:54321', 'http://127.0.0.1:54321', 'http://[::1]:54321', 'https://demo.supabase.co']) assert.doesNotThrow(() => verifier(() => {}, { origin }));
  for (const timeoutMs of [0, 10001, NaN, 1.5]) assert.throws(() => verifier(() => {}, { timeoutMs }), code('invalid_config'));
  for (const publishableKey of ['service_role', 'sb_secret_secret', TOKEN, 'sb_publishable_bad\n']) assert.throws(() => verifier(() => {}, { publishableKey }), code('invalid_credentials'));
  assert.throws(() => verifier(null), code('invalid_config'));
  assert.throws(() => verifier(() => {}, { accessToken: TOKEN }), code('invalid_config'));
});
test('timeouts cover both hanging fetch and response stream and abort them', async () => {
  let signal;
  await assert.rejects(verifier((_, options) => { signal = options.signal; return new Promise(() => {}); }, { timeoutMs: 10 }).verify(TOKEN), code('timeout'));
  assert.equal(signal.aborted, true);
  let cancelled = false;
  await assert.rejects(verifier(async () => new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/json' } }), { timeoutMs: 10 }).verify(TOKEN), code('timeout'));
  assert.equal(cancelled, true);
});
test('64 KiB bound applies to content length and streamed bytes', async () => {
  await assert.rejects(verifier(async () => json({ id: ID }, 200, { 'content-length': '65537' })).verify(TOKEN), code('response_too_large'));
  let cancelled = false;
  await assert.rejects(verifier(async () => new Response(new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(32768)); controller.enqueue(new Uint8Array(32769)); }, cancel() { cancelled = true; } }), { headers: { 'content-type': 'application/json' } })).verify(TOKEN), code('response_too_large'));
  assert.equal(cancelled, true);
  const exact = JSON.stringify({ id: ID });
  assert.deepEqual(await verifier(async () => new Response(exact.padEnd(65536), { headers: { 'content-type': 'application/json' } })).verify(TOKEN), { id: ID.toLowerCase() });
});
test('invalid user and response formats never become identities', async () => {
  for (const user of [null, [], {}, { id: 7 }, { id: 'bad' }, { id: `${ID} ` }, { id: ID.replaceAll('-', '') }]) await assert.rejects(verifier(async () => json(user)).verify(TOKEN), code('invalid_response'));
  for (const response of [new Response('{', { headers: { 'content-type': 'application/json' } }), new Response('{}', { headers: { 'content-type': 'text/html' } }), new Response(new Uint8Array([255]), { headers: { 'content-type': 'application/json' } })]) await assert.rejects(verifier(async () => response).verify(TOKEN), code('invalid_response'));
});
test('network and upstream errors are safe and redirects never succeed', async () => {
  await assert.rejects(verifier(async () => { throw new Error(`secret ${TOKEN}`); }).verify(TOKEN), error => code('network_error')(error) && !error.message.includes(TOKEN) && error.cause === undefined);
  for (const status of [302, 429, 500]) await assert.rejects(verifier(async () => json({ secret: TOKEN }, status)).verify(TOKEN), error => code('upstream_error')(error) && error.status === status && !error.message.includes(TOKEN));
  const response = json({ id: ID }); Object.defineProperty(response, 'redirected', { value: true });
  await assert.rejects(verifier(async () => response).verify(TOKEN), code('upstream_error'));
});
