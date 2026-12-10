import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { contentHash } from '../lib/store.mjs';
const ID = '00000000-0000-4000-8000-000000000001';
const ID2 = '00000000-0000-4000-8000-000000000002';
const TOKEN = 'user.valid.signature';
const fields = { title:'原文', body:'保留原文内容', sourceType:'note', sourceUrl:'', publishedAt:'', topics:[] };
const row = (id = ID) => ({ id, title:fields.title, body:fields.body, source_type:fields.sourceType, source_url:'', published_at:null, topics:[], content_hash:contentHash(fields), imported_at:'2026-12-07T00:00:00Z', updated_at:'2026-12-07T00:00:00Z', revisions:[] });
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers:{ 'Content-Type':'application/json' } });
async function fixture(t, remote, extra = {}) {
  const dir = await mkdtemp(join(tmpdir(),'supabase-http-'));
  // Invalid local JSON and an analysis directory make accidental startup reads fail.
  await writeFile(join(dir,'library.json'),'invalid local JSON');
  await mkdir(join(dir,'analysis.json'));
  const calls = [];
  const app = await createApp({ dataFile:join(dir,'library.json'), log:()=>assert.fail('no local password'), supabase:{ origin:'https://demo.supabase.co', publishableKey:'sb_publishable_example', fetchImpl:async (url, options) => { calls.push({ url:new URL(url), options }); return remote(new URL(url), options); }, ...extra } });
  assert.equal(app.store,null);
  app.server.listen(0,'127.0.0.1'); await once(app.server,'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await new Promise(resolve=>app.server.close(resolve)); await rm(dir,{recursive:true,force:true}); });
  const request = (path, { method='GET', token=TOKEN, headers={}, body } = {}) => fetch(`${origin}/library/api/${path}`, { method, headers:{ ...(token === null ? {} : { Authorization:`Bearer ${token}` }), Origin:origin, 'Content-Type':'application/json', ...headers }, ...(body === undefined ? {} : {body:JSON.stringify(body)}) });
  return { ...app, request, calls, dir };
}
const auth = url => url.pathname === '/auth/v1/user';
test('HTTP bearer authentication and session expose identity status only, never configuration or ownership', async t => {
  const f = await fixture(t, (url, options) => auth(url) ? json(options.headers.Authorization === `Bearer ${TOKEN}` ? { id:ID } : { secret:TOKEN }, options.headers.Authorization === `Bearer ${TOKEN}` ? 200 : 401) : json([]));
  assert.deepEqual(await (await f.request('session',{token:null})).json(),{ authenticated:false, mode:'supabase' });
  assert.equal((await f.request('entries',{token:null})).status,401); assert.equal(f.calls.length,0);
  for (const token of ['not-jwt','fake.token.signature','sb_secret_unsafe']) {
    const res = await f.request('entries',{token}); assert.equal(res.status,401); assert.doesNotMatch(await res.text(),new RegExp(TOKEN));
  }
  assert.deepEqual(await (await f.request('session')).json(),{ authenticated:true, mode:'supabase' });
  assert.deepEqual(await (await f.request('entries')).json(),{ entries:[], nextCursor:null, hasMore:null });
  assert.equal((await f.request(`entries/${ID}`)).status,404);
  assert.ok(f.calls.every(call=>call.options.headers.apikey === 'sb_publishable_example'));
});
test('HTTP lists paginated adapter results, reads and creates with the exact verified bearer', async t => {
  const f = await fixture(t, (url, options) => {
    assert.equal(options.headers.Authorization,`Bearer ${TOKEN}`);
    if (auth(url)) return json({ id:ID });
    if (options.method === 'POST') { assert.equal(JSON.parse(options.body).body,fields.body); return json([row()],201); }
    if (url.searchParams.get('id') === `eq.${ID}`) return json([row()]);
    assert.equal(url.searchParams.get('limit'),'2');
    assert.equal(url.searchParams.get('id'),`gt.${ID}`);
    return json([row(ID2)]);
  });
  const list = await f.request(`entries?limit=1&cursor=${ID}`); assert.equal(list.status,200);
  const page = await list.json(); assert.equal(page.entries[0].id,ID2); assert.equal(page.nextCursor,ID2); assert.equal(page.hasMore,null);
  assert.equal((await (await f.request(`entries/${ID}`)).json()).entry.body,fields.body);
  const created = await f.request('entries',{method:'POST',body:fields}); assert.equal(created.status,201); assert.equal((await created.json()).entry.id,ID);
  assert.deepEqual(f.calls.map(call=>call.url.pathname),Array.from({length:3},()=>['/auth/v1/user','/rest/v1/library_entries']).flat());
  for (const query of ['limit=0','limit=101','limit=no','cursor=bad']) assert.equal((await f.request(`entries?${query}`)).status,400);
  assert.equal((await f.request('entries/not-uuid')).status,400);
});
test('HTTP updates an entry with a revision snapshot and optimistic gating', async t => {
  const next = { ...fields, body: '修订后的原文' };
  const snapshot = { id: ID, title: fields.title, body: fields.body, sourceType: fields.sourceType, sourceUrl: fields.sourceUrl, publishedAt: fields.publishedAt, topics: fields.topics, hash: contentHash(fields), importedAt: '2026-12-07T00:00:00Z', updatedAt: '2026-12-07T00:00:00Z' };
  const updated = { ...row(), body: next.body, content_hash: contentHash(next), revisions: [snapshot], updated_at: '2026-12-07T01:00:00Z' };
  const f = await fixture(t, (url, options) => {
    if (auth(url)) return json({ id: ID });
    if (options.method === 'PATCH') { assert.equal(url.searchParams.get('updated_at'), 'eq.2026-12-07T00:00:00Z'); assert.equal(JSON.parse(options.body).body, next.body); return json([updated]); }
    return json([row()]);
  });
  const res = await f.request(`entries/${ID}`, { method: 'PUT', body: next });
  assert.equal(res.status, 200);
  const { entry } = await res.json();
  assert.equal(entry.body, next.body); assert.equal(entry.revisions.length, 1); assert.equal(entry.revisions[0].body, fields.body);
  // A stale optimistic condition surfaces as a 409 conflict to the caller.
  const conflict = await fixture(t, (url, options) => auth(url) ? json({ id: ID }) : options.method === 'PATCH' ? json([]) : json([row()]));
  assert.equal((await conflict.request(`entries/${ID}`, { method: 'PUT', body: next })).status, 409);
});
test('Origin, JSON content type and 5 MiB bound reject before a database write', async t => {
  const f = await fixture(t, url => { assert.ok(auth(url)); return json({ id:ID }); });
  for (const Origin of ['https://evil.example','null','']) assert.equal((await f.request('entries',{method:'POST',body:fields,headers:{Origin}})).status,403);
  assert.equal((await f.request('entries',{method:'POST',body:fields,headers:{'Content-Type':'text/plain'}})).status,415);
  assert.equal((await f.request('entries',{method:'POST',body:{body:'x'.repeat(5*1024*1024)}})).status,413);
  assert.equal((await f.request('entries',{method:'POST',body:{...fields,owner_id:ID}})).status,400);
});
test('unsupported APIs return 501 and never touch local library or analysis state', async t => {
  const f = await fixture(t, url => { assert.ok(auth(url)); return json({ id:ID }); });
  for (const [path,method] of [['login','POST'],['logout','POST'],['entries','DELETE'],['unknown','GET']]) assert.equal((await f.request(path,{method,body:method === 'POST' ? {} : undefined})).status,501);
  assert.equal(await readFile(join(f.dir,'library.json'),'utf8'),'invalid local JSON');
  assert.deepEqual(await readdir(f.dir),['analysis.json','library.json']);
  assert.deepEqual(await readdir(join(f.dir,'analysis.json')),[]);
});
test('HTTP safely maps Auth and REST failures without leaking provider payloads or credentials', async t => {
  for (const phase of ['auth','rest']) for (const [failure,status] of [[401,401],[403,403],[500,502],['network',502],['invalid',502],['timeout',504]]) {
    const f = await fixture(t, url => {
      if (auth(url) && phase === 'rest') return json({ id:ID });
      if (failure === 'network') throw new Error(`${TOKEN} sb_publishable_example`);
      if (failure === 'timeout') return new Promise(()=>{});
      if (failure === 'invalid') return json({ secret:TOKEN });
      return json({ message:TOKEN },failure);
    }, { timeoutMs:10 });
    const response = await f.request('entries'); assert.equal(response.status,status,`${phase} ${failure}`);
    assert.doesNotMatch(await response.text(),/user\.valid\.signature|sb_publishable_example|demo\.supabase/);
  }
});
test('HTTP serves cloud export, topics and profile from adapter entries', async t => {
  const f = await fixture(t, url => auth(url) ? json({ id:ID }) : json([row()]));
  const exported = await f.request('export'); assert.equal(exported.status,200);
  const data = await exported.json(); assert.equal(data.version,1); assert.equal(data.entries.length,1); assert.equal(data.entries[0].id,ID);
  assert.equal(exported.headers.get('content-disposition'),'attachment; filename="library-export.json"');
  assert.deepEqual(await (await f.request('topics')).json(),{ topics:[] });
  const profile = await (await f.request('profile')).json(); assert.equal(profile.kind,'topic-statistics'); assert.equal(profile.entryCount,1);
});
test('HTTP imports new entries in cloud mode with app-level dedup', async t => {
  const fresh = { title:'新文', body:'全新的正文', sourceType:'note', sourceUrl:'', publishedAt:'2026-01-02', topics:['新'] };
  const f = await fixture(t, (url, options) => {
    if (auth(url)) return json({ id:ID });
    if (options.method === 'POST') { const body = JSON.parse(options.body); assert.equal(body.length,1); assert.equal(body[0].title,'新文'); return json([{ id:ID2, title:fresh.title, body:fresh.body, source_type:'note', source_url:'', published_at:fresh.publishedAt, topics:fresh.topics, content_hash:contentHash(fresh), imported_at:'2026-12-07T00:00:00Z', updated_at:'2026-12-07T00:00:00Z', revisions:[] }],201); }
    return json([row()]);
  });
  const preview = await (await f.request('import/preview',{method:'POST',body:[{ ...fields, title:'重复' },fresh]})).json();
  assert.equal(preview.total,2); assert.equal(preview.accepted,1); assert.equal(preview.duplicates,1);
  const result = await (await f.request('import',{method:'POST',body:[{ ...fields, title:'重复' },fresh]})).json();
  assert.equal(result.imported,1); assert.equal(result.duplicates,1); assert.equal(result.entries[0].id,ID2);
});
test('HTTP reports cloud analysis disabled without AI config and rejects POST', async t => {
  const f = await fixture(t, url => { if (auth(url)) return json({ id:ID }); if (url.pathname.endsWith('/library_analyses')) return json([]); return json([row()]); });
  assert.deepEqual(await (await f.request('analysis')).json(),{ enabled:false, model:null, analyzing:false, analysis:null, stale:false });
  assert.equal((await f.request('analysis',{method:'POST',body:{ consent:true, entryIds:[ID] }})).status,503);
});
test('HTTP validates cloud topic rename and counts affected entries', async t => {
  const f = await fixture(t, url => { if (auth(url)) return json({ id:ID }); return json([row()]); });
  assert.equal((await f.request('topics/rename',{method:'POST',body:{ from:'', to:'x' }})).status,400);
  assert.equal((await f.request('topics/rename',{method:'POST',body:{ from:'a', to:'a' }})).status,400);
  assert.deepEqual(await (await f.request('topics/rename',{method:'POST',body:{ from:'不存在', to:'新' }})).json(),{ from:'不存在', to:'新', affected:0 });
});
test('HTTP uploads an image to the adapter and serves its bytes back', async t => {
  const png = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3]);
  const base64 = png.toString('base64');
  const imgId = 'a'.repeat(32);
  const posted = [];
  const f = await fixture(t, (url, options) => {
    if (auth(url)) return json({ id:ID });
    if (url.pathname.endsWith('/library_images')) {
      if (options.method === 'POST') { posted.push(JSON.parse(options.body)); return json([{ id:imgId }], 201); }
      return json([{ id:imgId, mime:'image/png', data:base64, size:png.length }]);
    }
    return json([]);
  });
  assert.equal((await f.request('images',{method:'POST',body:{ mime:'text/html', data:base64 }})).status,415);
  assert.equal((await f.request('images',{method:'POST',body:{ mime:'image/png', data:'!!' }})).status,400);
  const upload = await f.request('images',{method:'POST',body:{ mime:'image/png', data:base64 }});
  assert.equal(upload.status,201);
  const { id, mime, size } = await upload.json();
  assert.match(id,/^[0-9a-f]{32}$/); assert.equal(mime,'image/png'); assert.equal(size,png.length);
  assert.equal(posted.length,1); assert.equal(posted[0].mime,'image/png'); assert.equal(posted[0].data,base64); assert.equal(posted[0].size,png.length); assert.match(posted[0].id,/^[0-9a-f]{32}$/);
  const got = await f.request(`images/${id}`);
  assert.equal(got.status,200); assert.equal(got.headers.get('content-type'),'image/png');
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()), new Uint8Array(png));
  assert.equal((await f.request(`images/${id}`,{token:null})).status,401);
});
test('HTTP shares one entry publicly and reads it without a bearer', async t => {
  const f = await fixture(t, (url, options) => {
    if (auth(url)) return json({ id: ID });
    if (url.pathname.endsWith('/library_entries') && options.method === 'PATCH') return json([{ id: ID }]);
    if (url.pathname.endsWith('/rpc/shared_entry')) return json({ entry: { id: ID, title: '标题', body: '原文内容', topics: [], publishedAt: '2026-12-07', sourceType: 'note', sourceUrl: '', images: [] }, perArticle: { entryId: ID, dimensions: [] } });
    if (url.pathname.endsWith('/rpc/shared_image')) return json({ mime: 'image/png', data: 'aGVsbG8=' });
    return json([row()]);
  });
  const created = await f.request('shares', { method: 'POST', body: { entryId: ID } });
  assert.equal(created.status, 200);
  const { token, path } = await created.json();
  assert.match(token, /^[0-9a-f]{32}$/); assert.equal(path, `/library/s/${token}`);
  const guest = await f.request(`share/${token}`, { token: null });
  assert.equal(guest.status, 200);
  const payload = await guest.json();
  assert.equal(payload.entry.id, ID); assert.equal(payload.perArticle.entryId, ID);
  const image = await f.request(`share/${token}/image/${'a'.repeat(32)}`, { token: null });
  assert.equal(image.status, 200); assert.equal(image.headers.get('content-type'), 'image/png');
  assert.deepEqual(new Uint8Array(await image.arrayBuffer()), new Uint8Array(Buffer.from('aGVsbG8=', 'base64')));
  const missing = await fixture(t, url => auth(url) ? json({ id: ID }) : json(null));
  assert.equal((await missing.request(`share/${'b'.repeat(32)}`, { token: null })).status, 404);
});
