import test from 'node:test';
import assert from 'node:assert/strict';
import { createSupabaseClient, SupabaseAdapterError } from '../lib/supabase-client.mjs';
import { contentHash } from '../lib/store.mjs';
const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const fields = { title: '标题', body: '原文内容', sourceType: 'wechat', sourceUrl: 'https://example.com/a', publishedAt: '2026-12-07', topics: ['思想'] };
const row = (id = ID) => ({ id, owner_id: 'hidden', title: fields.title, body: fields.body, source_type: fields.sourceType, source_url: fields.sourceUrl, published_at: fields.publishedAt, topics: fields.topics, content_hash: contentHash(fields), imported_at: '2026-12-07T00:00:00Z', updated_at: '2026-12-07T00:00:00Z', revisions: [], unknown: 'hidden' });
const json = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
const client = (fetch, extra = {}) => createSupabaseClient({ origin: 'https://demo.supabase.co', publishableKey: 'sb_publishable_example', accessToken: 'user-token', fetch, ...extra });
const code = expected => error => error instanceof SupabaseAdapterError && error.code === expected;

test('configuration rejects unsafe origins and privileged keys', () => {
  for (const origin of ['http://example.com', 'https://u:p@example.com', 'https://example.com/path', 'https://example.com/?x=1']) assert.throws(() => client(() => {}, { origin }), code('invalid_origin'));
  for (const accessToken of ['sb_secret_secret', 'service_role', `x.${Buffer.from(JSON.stringify({ role: 'service_role' })).toString('base64url')}.x`, 'bad\nheader']) assert.throws(() => client(() => {}, { accessToken }), code('invalid_credentials'));
  assert.throws(() => client(() => {}, { publishableKey: 'anon-old-key' }), code('invalid_credentials'));
  assert.throws(() => client(() => {}, { serviceRoleKey: 'forbidden' }), code('invalid_config'));
  assert.throws(() => client(() => {}, { secretKey: 'forbidden' }), code('invalid_config'));
  assert.doesNotThrow(() => client(() => {}, { origin: 'http://localhost:54321' }));
});
test('get maps only known fields and preserves source and validated revision snapshots', async () => {
  const data = row(); data.revisions = [{ ...fields, id: ID, hash: contentHash(fields), importedAt: data.imported_at, updatedAt: data.updated_at, unknown: 'omit' }];
  const entry = await client(async (url, options) => {
    assert.equal(options.redirect, 'error'); assert.equal(options.headers.apikey, 'sb_publishable_example');
    assert.equal(options.headers.Authorization, 'Bearer user-token'); assert.equal(new URL(url).searchParams.get('id'), `eq.${ID}`);
    return json([data]);
  }).getEntry(ID);
  assert.equal(entry.sourceUrl, fields.sourceUrl); assert.equal(entry.body, fields.body); assert.equal(entry.revisions[0].body, fields.body);
  assert.equal('owner_id' in entry, false); assert.equal('unknown' in entry, false); assert.equal('unknown' in entry.revisions[0], false);
  assert.equal(await client(async () => json([])).getEntry(ID), null);
});
test('create validates and hashes canonical fields without owner/id/revisions', async () => {
  let called = 0;
  const api = client(async (_, options) => { called++; const body = JSON.parse(options.body); assert.deepEqual(Object.keys(body).sort(), ['title', 'body', 'source_type', 'source_url', 'published_at', 'topics', 'content_hash'].sort()); assert.equal(body.content_hash, contentHash(fields)); return json([row()], 201); });
  assert.equal((await api.createEntry(fields)).id, ID);
  for (const extra of [{ owner_id: ID }, { ownerId: ID }, { id: ID }, { revisions: [] }, { hash: 'forged' }]) await assert.rejects(api.createEntry({ ...fields, ...extra }), code('invalid_input'));
  await assert.rejects(api.createEntry({ ...fields, body: '' }), code('invalid_input')); assert.equal(called, 1);
  assert.equal('updateEntry' in api, true);
});
test('update appends a revision snapshot and gates on the read updated_at', async () => {
  const before = row();
  const next = { ...fields, body: '更新后的正文' };
  const snapshot = { id: ID, title: fields.title, body: fields.body, sourceType: fields.sourceType, sourceUrl: fields.sourceUrl, publishedAt: fields.publishedAt, topics: fields.topics, hash: contentHash(fields), importedAt: before.imported_at, updatedAt: before.updated_at };
  const after = { ...before, body: next.body, content_hash: contentHash(next), revisions: [snapshot], updated_at: '2026-12-07T01:00:00Z' };
  let calls = 0;
  const api = client(async (url, options) => {
    calls++;
    const query = new URL(url).searchParams;
    if (calls === 1) { assert.equal(options.method, 'GET'); assert.equal(query.get('id'), `eq.${ID}`); return json([before]); }
    assert.equal(options.method, 'PATCH'); assert.equal(query.get('id'), `eq.${ID}`); assert.equal(query.get('updated_at'), `eq.${before.updated_at}`);
    const body = JSON.parse(options.body);
    assert.equal(body.body, next.body); assert.equal(body.content_hash, contentHash(next)); assert.equal(body.revisions.length, 1);
    assert.equal(body.revisions[0].body, fields.body); assert.equal('owner_id' in body, false); assert.ok(body.updated_at);
    return json([after]);
  });
  const entry = await api.updateEntry(ID, next);
  assert.equal(entry.body, next.body); assert.equal(entry.revisions.length, 1); assert.equal(entry.revisions[0].body, fields.body); assert.equal(calls, 2);
});
test('update with unchanged fields bumps updated_at without a new revision', async () => {
  let calls = 0;
  const api = client(async (_, options) => { calls++; if (calls === 1) return json([row()]); assert.equal(options.method, 'PATCH'); assert.deepEqual(JSON.parse(options.body).revisions, []); return json([{ ...row(), updated_at: '2026-12-07T01:00:00Z' }]); });
  const entry = await api.updateEntry(ID, fields);
  assert.equal(entry.revisions.length, 0); assert.equal(calls, 2);
});
test('update rejects missing entry, stale rows, bad ids and over-full revisions', async () => {
  await assert.rejects(client(async () => json([])).updateEntry(ID, fields), code('not_found'));
  let calls = 0;
  await assert.rejects(client(async () => { calls++; return calls === 1 ? json([row()]) : json([]); }).updateEntry(ID, { ...fields, body: 'x' }), code('conflict'));
  await assert.rejects(client(async () => json([row()])).updateEntry('bad', fields), code('invalid_id'));
  await assert.rejects(client(async () => json([row()])).updateEntry(ID, { ...fields, body: '' }), code('invalid_input'));
  const full = row(); full.revisions = Array.from({ length: 1000 }, () => ({ id: ID, ...fields, hash: contentHash(fields), importedAt: full.imported_at, updatedAt: full.updated_at }));
  await assert.rejects(client(async () => json([full])).updateEntry(ID, { ...fields, body: 'changed' }), code('revisions_limit'));
});
test('pagination uses stable cursor ordering and does not claim short pages are complete', async () => {
  const result = await client(async url => { const query = new URL(url).searchParams; assert.equal(query.get('order'), 'id.asc'); assert.equal(query.get('limit'), '2'); return json([row(), row(ID2)]); }).listEntries({ limit: 1 });
  assert.equal(result.hasMore, true); assert.equal(result.nextCursor, ID); assert.equal(result.entries.length, 1);
  const last = await client(async url => { assert.equal(new URL(url).searchParams.get('id'), `gt.${ID}`); return json([row(ID2)]); }).listEntries({ limit: 1, cursor: ID });
  assert.equal(last.hasMore, null); assert.equal(last.nextCursor, ID2);
  assert.deepEqual(await client(async () => json([])).listEntries(), { entries: [], hasMore: null, nextCursor: null });
  for (const rows of [[row(), row()], [row(ID2), row()], [row(), row(ID2), row(ID2)]]) await assert.rejects(client(async () => json(rows)).listEntries({ limit: 1 }), code('invalid_response'));
  await assert.rejects(client(async () => json([row()])).listEntries({ cursor: ID }), code('invalid_response'));
  for (const options of [{ limit: 0 }, { limit: 101 }, { cursor: 'bad' }]) await assert.rejects(client(async () => json([])).listEntries(options));
});
test('permission, provider and network errors reveal no body or token', async () => {
  for (const status of [401, 403, 409, 500, 302]) {
    await assert.rejects(client(async () => json({ message: 'user-token secret provider body' }, status)).getEntry(ID), error => error.status === status && !/user-token|secret|provider body/.test(error.message));
  }
  await assert.rejects(client(async () => { throw new Error('user-token'); }).getEntry(ID), code('network_error'));
  await assert.rejects(client(() => new Promise(() => {}), { timeoutMs: 10 }).getEntry(ID), code('timeout'));
});
test('response validation rejects malformed originals, hashes, IDs, revisions and cardinality', async () => {
  const patches = [{ body: 'changed' }, { content_hash: 'x'.repeat(64) }, { id: 'bad' }, { title: ' padded ' }, { source_type: 'other' }, { source_url: 'javascript:alert(1)' }, { published_at: '2026-02-30' }, { topics: ['a', 'a'] }, { revisions: [{}] }, { imported_at: 'bad' }, { body: undefined }];
  for (const patch of patches) await assert.rejects(client(async () => json([{ ...row(), ...patch }])).getEntry(ID));
  for (const rows of [[row(ID2)], [row(), row()], {}]) await assert.rejects(client(async () => json(rows)).getEntry(ID), code('invalid_response'));
  await assert.rejects(client(async () => json([{ ...row(), title: 'different' }])).createEntry(fields), code('invalid_response'));
  await assert.rejects(client(async () => json([])).getEntry('bad'), code('invalid_id'));
});
test('response size limits apply to both header and streamed bytes, including slow bodies', async () => {
  await assert.rejects(client(async () => json([row()]), { maxResponseBytes: 20 }).getEntry(ID), code('response_too_large'));
  await assert.rejects(client(async () => new Response('[]', { headers: { 'content-type': 'application/json', 'content-length': '9999' } }), { maxResponseBytes: 20 }).getEntry(ID), code('response_too_large'));
  await assert.rejects(client(async () => new Response('[]', { headers: { 'content-type': 'text/html' } })).getEntry(ID), code('invalid_response'));
  await assert.rejects(client(async () => new Response('{', { headers: { 'content-type': 'application/json' } })).getEntry(ID), code('invalid_response'));
  await assert.rejects(client(async () => new Response(new ReadableStream({ start() {} }), { headers: { 'content-type': 'application/json' } }), { timeoutMs: 10 }).getEntry(ID), code('timeout'));
});
