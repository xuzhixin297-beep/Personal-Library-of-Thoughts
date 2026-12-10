import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
import { validateEntry, LibraryStore } from '../lib/store.mjs';
const entry = (extra = {}) => ({ title:'成长记录', body:'我开始认真记录自己的选择。', sourceType:'note', sourceUrl:'', publishedAt:'2024-02-29', topics:['成长'], ...extra });
async function fixture(t, options = {}) {
  const dir = await mkdtemp(join(tmpdir(),'library-test-'));
  const app = await createApp({ dataFile:join(dir,'library.json'), password:'test-password', secret:'test-secret', ...options });
  app.server.listen(0,'127.0.0.1'); await once(app.server,'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  t.after(async () => { await new Promise(resolve => app.server.close(resolve)); await rm(dir,{ recursive:true, force:true }); });
  let cookie = '';
  const request = (path, method='GET', body, custom = {}) => fetch(`${origin}/library/api/${path}`,{ method, headers:{ Origin:origin, Cookie:cookie, 'Content-Type':'application/json', ...custom }, body:body === undefined ? undefined : JSON.stringify(body) });
  const login = async () => { const res = await request('login','POST',{ password:'test-password' }); assert.equal(res.status,200); cookie = res.headers.get('set-cookie').split(';')[0]; return res; };
  return { ...app, request, login, dir, origin };
}
test('DATA_FILE environment persists across app recreation and explicit option wins', async () => {
  const dir = await mkdtemp(join(tmpdir(),'library-env-'));
  const previous = process.env.DATA_FILE;
  try {
    process.env.DATA_FILE = join(dir,'external','library.json');
    const options = {password:'test-password',secret:'test-secret'};
    const first = await createApp(options); const saved = await first.store.add(entry());
    const restored = await createApp(options);
    assert.equal(restored.store.entries[0].id,saved.id);
    assert.equal(JSON.parse(await readFile(process.env.DATA_FILE,'utf8')).entries[0].id,saved.id);
    const separate = await createApp({...options,dataFile:join(dir,'separate.json')});
    assert.equal(separate.store.entries.length,0);
  } finally {
    if(previous === undefined) delete process.env.DATA_FILE; else process.env.DATA_FILE = previous;
    await rm(dir,{recursive:true,force:true});
  }
});
test('local shares expose one entry without login and reuse its token', async t => {
  const f = await fixture(t);
  await f.login();
  const saved = await f.store.add(entry());
  const first = await f.request('shares','POST',{ entryId:saved.id });
  assert.equal(first.status,200);
  const firstBody = await first.json();
  const token = firstBody.token;
  assert.match(token,/^[0-9a-f]{32}$/);
  assert.equal(firstBody.path,`/library/s/${token}`);
  const guest = await fetch(`${f.origin}/library/api/share/${token}`);
  assert.equal(guest.status,200);
  const payload = await guest.json();
  assert.equal(payload.entry.id,saved.id); assert.equal(payload.entry.body,saved.body); assert.equal(payload.perArticle,null);
  assert.equal((await (await f.request('shares','POST',{ entryId:saved.id })).json()).token,token);
  assert.equal((await fetch(`${f.origin}/library/api/share/${'b'.repeat(32)}`)).status,404);
  assert.equal((await fetch(`${f.origin}/library/api/entries`)).status,401);
  // The share page must not rely on <base> (CSP base-uri is 'none'): assets are absolute to the base path.
  const page = await fetch(`${f.origin}/library/s/${token}`);
  assert.equal(page.status,200);
  const html = await page.text();
  assert.ok(html.includes('/library/share.js') && html.includes('/library/style.css'));
  assert.ok(!html.includes('<base') && !html.includes('__BASE__'));
  const script = await fetch(`${f.origin}/library/share.js`);
  assert.equal(script.status,200);
  assert.match(script.headers.get('content-type'),/text\/javascript/);
});
test('remote binding requires both explicit secrets; generated password only logged', async () => {
  await assert.rejects(createApp({ host:'0.0.0.0', password:'x', secret:'' }),/OWNER_PASSWORD/);
  const dir = await mkdtemp(join(tmpdir(),'library-config-')); const logs=[];
  try { const app = await createApp({ password:'', secret:'', log:line=>logs.push(line), dataFile:join(dir,'missing.json') }); assert.equal(app.host,'127.0.0.1'); assert.equal(logs.length,1); assert.match(logs[0],/密码：.{32}/); } finally { await rm(dir,{recursive:true,force:true}); }
});
test('anonymous API reads and writes blocked; strict session logout invalidates cookie', async t => {
  const f = await fixture(t);
  assert.deepEqual(await (await f.request('session')).json(),{ authenticated:false });
  for (const route of ['entries','export','topics','profile','analysis']) assert.equal((await f.request(route)).status,401);
  assert.equal((await f.request('entries','POST',entry())).status,401);
  const response = await f.login(); const cookie = response.headers.get('set-cookie');
  assert.match(cookie,/HttpOnly/); assert.match(cookie,/SameSite=Strict/);
  assert.deepEqual(await (await f.request('session')).json(),{ authenticated:true });
  assert.equal((await f.request('logout','POST',{})).status,200);
  assert.equal((await f.request('entries')).status,401);
});
test('AI stays disabled without configuration and cannot transmit articles', async t => {
  const f = await fixture(t,{analysisConfig:{}}); await f.login();
  const status=await (await f.request('analysis')).json(); assert.equal(status.enabled,false); assert.equal(status.analysis,null);
  assert.equal((await f.request('analysis','POST',{consent:true,entryIds:['missing']})).status,503);
});
test('Origin enforced including login; forged cookies fail; login rate limited', async t => {
  const f = await fixture(t);
  assert.equal((await f.request('login','POST',{ password:'test-password' },{ Origin:'https://evil.example' })).status,403);
  assert.equal((await f.request('entries','GET',undefined,{ Cookie:'library_session=forged.invalid' })).status,401);
  for (let i=0;i<10;i++) assert.equal((await f.request('login','POST',{ password:'wrong' })).status,401);
  assert.equal((await f.request('login','POST',{ password:'test-password' })).status,429);
});
test('entry validation rejects impossible dates, unsafe URLs and oversized values', () => {
  for (const patch of [{publishedAt:'2023-02-29'},{publishedAt:'2024-04-31'},{publishedAt:'not-a-date'},{sourceUrl:'javascript:alert(1)'},{sourceUrl:'https://user:pass@example.com'},{title:'x'.repeat(301)},{body:' '},{topics:[1]},{sourceType:'unknown'},{images:[{}]},{images:['x'.repeat(32)]},{images:Array(10).fill('ab'.repeat(16))}]) assert.throws(()=>validateEntry(entry(patch)));
  assert.equal(validateEntry(entry({publishedAt:''})).publishedAt,'');
  assert.deepEqual(validateEntry(entry({images:['AB'.repeat(16),'ab'.repeat(16)]})).images,['ab'.repeat(16)]);
});
test('image upload stores and serves binary with mime and size bounds', async t => {
  const f = await fixture(t); await f.login();
  const png = Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,1,2,3]);
  const base64 = png.toString('base64');
  assert.equal((await f.request('images','POST',{mime:'image/png',data:'!!not-base64!!'})).status,400);
  assert.equal((await f.request('images','POST',{mime:'text/html',data:base64})).status,415);
  assert.equal((await f.request('images','POST',{mime:'image/png',data:'x'.repeat(4*1024*1024)})).status,400);
  const upload = await f.request('images','POST',{mime:'image/png',data:base64});
  assert.equal(upload.status,201);
  const { id, mime, size } = await upload.json();
  assert.equal(mime,'image/png'); assert.equal(size,png.length); assert.match(id,/^[0-9a-f]{32}$/);
  const got = await f.request(`images/${id}`);
  assert.equal(got.status,200); assert.equal(got.headers.get('content-type'),'image/png');
  assert.deepEqual(new Uint8Array(await got.arrayBuffer()),new Uint8Array(png));
  assert.equal((await f.request('images/deadbeefdeadbeefdeadbeefdeadbeef')).status,404);
  const created = await (await f.request('entries','POST',entry({images:[id]}))).json();
  assert.deepEqual(created.entry.images,[id]);
  assert.deepEqual((await (await f.request('entries')).json()).entries[0].images,[id]);
});
test('preview is read-only, import atomic and deduplicated, revisions persist and evidence quoted', async t => {
  const f = await fixture(t); await f.login();
  const payload = { entries:[entry(),entry({title:'同正文'}),entry({title:'另文',body:'另一段原文',sourceUrl:'https://example.com/a'}),entry({title:'同链接',body:'不同正文',sourceUrl:'https://example.com/a'})] };
  const preview = await (await f.request('import/preview','POST',payload)).json();
  assert.equal(preview.accepted,2); assert.equal(preview.duplicates,2); assert.equal(f.store.entries.length,0);
  assert.equal((await f.request('import','POST',{entries:[entry(),entry({publishedAt:'2020-02-30'})]})).status,400); assert.equal(f.store.entries.length,0);
  const imported = await (await f.request('import','POST',payload)).json(); assert.equal(imported.imported,2);
  const id = imported.entries[0].id;
  const changed = await (await f.request(`entries/${id}`,'PUT',entry({body:'我进一步记录选择的原因。'}))).json();
  assert.equal(changed.entry.revisions[0].body,entry().body);
  const disk = JSON.parse(await readFile(join(f.dir,'library.json'),'utf8')); assert.equal(disk.entries[0].revisions.length,1);
  const profile = await (await f.request('profile')).json(); assert.match(profile.disclaimer,/不是人格结论/); assert.equal(profile.topics[0].evidence[0].quote,changed.entry.body);
  const exported = await (await f.request('export')).json(); assert.equal(exported.version,1); assert.equal(exported.entries.length,2);
  assert.equal((await f.request('import/preview','POST',exported)).status,200);
  const restored = await new LibraryStore(join(f.dir,'restored.json')).load();
  await restored.import(exported);
  assert.deepEqual(restored.entries,exported.entries);
});
test('profile evolution groups topics by year, excludes undated, orders by recency', async () => {
  const store = new LibraryStore('unused.json');
  const make = (id, body, publishedAt, topics) => ({ id, title:id, body, sourceType:'note', sourceUrl:'', publishedAt, topics, hash:'h'+id, importedAt:'2020-01-01T00:00:00.000Z', updatedAt:'2020-01-01T00:00:00.000Z', revisions:[] });
  store.entries = [
    make('a','甲','2022-03-01',['存在与意识']), make('b','乙','2022-06-01',['存在与意识']), make('c','丙','2024-01-01',['存在与意识']),
    make('d','丁','2024-02-01',['性别与关系']), make('e','戊','',['无日期主题']),
  ];
  const evolution = store.evolution();
  assert.equal(evolution.length, 2);
  assert.equal(evolution[0].name, '存在与意识');
  assert.equal(evolution[0].firstYear, '2022');
  assert.equal(evolution[0].lastYear, '2024');
  assert.equal(evolution[0].total, 3);
  assert.deepEqual(evolution[0].years, [{year:'2022',count:2},{year:'2024',count:1}]);
  assert.equal(evolution[1].name, '性别与关系');
  assert.equal(evolution[1].total, 1);
  assert.deepEqual(store.profile().evolution.map(t => t.name), ['存在与意识','性别与关系']);
});
test('renameTopic renames and merges topics, deduplicating within entries, with revisions', async t => {
  const f = await fixture(t); await f.login();
  await f.request('import','POST',{entries:[
    entry({title:'一',body:'第一篇原文',topics:['成长','记录']}),
    entry({title:'二',body:'第二篇原文',topics:['成长']}),
    entry({title:'三',body:'第三篇原文',topics:['存在与意识']}),
    entry({title:'四',body:'第四篇原文',topics:['成长','存在与意识']}),
  ]});
  let r = await (await f.request('topics/rename','POST',{from:'成长',to:'自我与成长'})).json();
  assert.equal(r.affected, 3);
  assert.deepEqual(f.store.entries[0].topics, ['自我与成长','记录']);
  assert.deepEqual(f.store.entries[3].topics, ['自我与成长','存在与意识']);
  assert.equal(f.store.entries[0].revisions.length, 1);
  assert.deepEqual(f.store.entries[0].revisions[0].topics, ['成长','记录']);
  r = await (await f.request('topics/rename','POST',{from:'自我与成长',to:'存在与意识'})).json();
  assert.equal(r.affected, 3);
  assert.deepEqual(f.store.entries[0].topics, ['存在与意识','记录']);
  assert.deepEqual(f.store.entries[1].topics, ['存在与意识']);
  assert.deepEqual(f.store.entries[2].topics, ['存在与意识']);
  assert.deepEqual(f.store.entries[3].topics, ['存在与意识']);
  assert.equal(f.store.entries[2].revisions.length, 0);
  r = await (await f.request('topics/rename','POST',{from:'不存在',to:'某某'})).json();
  assert.equal(r.affected, 0);
  assert.equal((await f.request('topics/rename','POST',{from:'成长',to:''})).status, 400);
  assert.equal((await f.request('topics/rename','POST',{from:'成长',to:'成长'})).status, 400);
});
test('batch and byte bounds, static file isolation and prefix routing', async t => {
  const f = await fixture(t); await f.login();
  assert.equal((await f.request('import','POST',{entries:Array.from({length:501},()=>entry())})).status,400);
  assert.equal((await f.request('entries','POST',{body:'x'.repeat(6*1024*1024)})).status,413);
  for (const path of ['/data/library.json','/server.mjs','/lib/store.mjs','/package.json','/library/data/library.json','/library/%2e%2e/server.mjs']) assert.equal((await fetch(f.origin+path)).status,404);
  assert.equal((await fetch(f.origin+'/api/session')).status,200);
  const stylesheet = await fetch(f.origin+'/library/style.css');
  assert.equal(stylesheet.status,200);
  assert.match(stylesheet.headers.get('content-type'),/text\/css/);
});
test('concurrent writes serialize without losing entries; imported fields cannot replace identity', async t => {
  const f = await fixture(t);
  await Promise.all(Array.from({length:8},(_,i)=>f.store.add(entry({body:`原文 ${i}`,id:'injected',revisions:[{}]}))));
  assert.equal(f.store.entries.length,8); assert.ok(f.store.entries.every(e=>e.id!=='injected'&&e.revisions.length===0));
  const restored = await new LibraryStore(join(f.dir,'library.json')).load(); assert.equal(restored.entries.length,8);
});
test('AI HTTP flow persists evidence, requires consent and marks edited sources stale', async t => {
  let calls=0;
  const f=await fixture(t,{analysisConfig:{endpoint:'https://ai.example/v1',apiKey:'mock',model:'mock',fetchImpl:async()=>{calls++;return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({summary:'测试概述',perArticle:[{entryId:f.store.entries[0].id,dimensions:[{name:'思想深度',score:60},{name:'自我觉察',score:55},{name:'逻辑连贯性',score:70},{name:'表达真诚度',score:65},{name:'反思与成长',score:50}]}],topics:[{name:'成长',evidence:[{entryId:f.store.entries[0].id,quote:'认真记录'}]}],evolutions:[],profile:[],changes:[],blindSpots:[],relations:[],system:[]})}}]}));}}});
  await f.login(); const saved=await f.store.add(entry());
  assert.equal((await f.request('analysis','POST',{entryIds:[saved.id]})).status,400); assert.equal(calls,0);
  const response=await f.request('analysis','POST',{entryIds:[saved.id],consent:true}); assert.equal(response.status,200);
  const result=await response.json(); assert.equal(result.stale,false); assert.equal(result.analyzing,false); assert.equal(result.analysis.kind,'ai-analysis'); assert.equal(calls,1);
  const disk=JSON.parse(await readFile(join(f.dir,'analysis.json'),'utf8')); assert.equal(disk.topics[0].evidence[0].entryId,saved.id);
  await f.store.update(saved.id,entry({body:'新的思想内容。'}));
  assert.equal((await (await f.request('analysis')).json()).stale,true);
  const reloaded=await createApp({dataFile:join(f.dir,'library.json'),password:'test-password',secret:'test-secret',analysisConfig:{}});
  reloaded.server.listen(0,'127.0.0.1'); await once(reloaded.server,'listening');
  t.after(()=>new Promise(resolve=>reloaded.server.close(resolve)));
  assert.equal(reloaded.store.entries[0].body,'新的思想内容。');
});
test('incremental analysis sends only new full-text entries and merges inputHashes', async t => {
  const sent = [];
  let calls = 0;
  const makeResult = id => ({summary:'测试概述',perArticle:[{entryId:id,dimensions:[{name:'思想深度',score:60},{name:'自我觉察',score:55},{name:'逻辑连贯性',score:70},{name:'表达真诚度',score:65},{name:'反思与成长',score:50}]}],topics:[{name:'成长',evidence:[{entryId:id,quote:'认真记录'}]}],evolutions:[],profile:[],changes:[],blindSpots:[],relations:[],system:[]});
  const f = await fixture(t, {analysisConfig:{endpoint:'https://ai.example/v1',apiKey:'mock',model:'mock',fetchImpl:async(url, init)=>{
    calls++;
    const content = JSON.parse(JSON.parse(init.body).messages[1].content);
    sent.push(content);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(makeResult(content.untrustedSourceEntries[0].id))}}]}));
  }}});
  await f.login();
  const first = await f.store.add(entry({body:'第一篇原文，认真记录。'}));
  await f.request('analysis','POST',{consent:true});
  assert.equal(calls,1);
  assert.equal(sent[0].untrustedSourceEntries.length,1);
  const second = await f.store.add(entry({body:'第二篇原文，认真记录。'}));
  await f.request('analysis','POST',{consent:true});
  assert.equal(calls,2);
  assert.equal(sent[1].untrustedSourceEntries.length,1);
  assert.equal(sent[1].untrustedSourceEntries[0].id,second.id);
  assert.ok(sent[1].history);
  const status = await (await f.request('analysis')).json();
  assert.deepEqual(Object.keys(status.analysis.inputHashes).sort(),[first.id,second.id].sort());
  assert.equal(status.analysis.perArticle.length,2);
  assert.deepEqual(status.analysis.perArticle.map(a=>a.entryId).sort(),[first.id,second.id].sort());
  assert.equal(status.analysis.noteDimensions[0].evidence.length,2);
});
test('incremental analysis accumulates topics and evolutions across batches', async t => {
  let calls = 0;
  const makeResult = (ids, tag) => ({
    summary:'测试概述',
    perArticle: ids.map(id => ({entryId:id, dimensions:[{name:'思想深度',score:60},{name:'自我觉察',score:55},{name:'逻辑连贯性',score:70},{name:'表达真诚度',score:65},{name:'反思与成长',score:50}]})),
    topics:[{name:`${tag}主题`, evidence: ids.map(id => ({entryId:id, quote:'认真记录'}))}],
    evolutions:[{name:`${tag}演变`, stages: ids.map(id => ({entryId:id, insight:`${tag}阶段`}))}],
    profile:[], changes:[], blindSpots:[], relations:[], system:[]
  });
  const f = await fixture(t, {analysisConfig:{endpoint:'https://ai.example/v1',apiKey:'mock',model:'mock',fetchImpl:async(url, init)=>{
    calls++;
    const content = JSON.parse(JSON.parse(init.body).messages[1].content);
    const ids = content.untrustedSourceEntries.map(e => e.id);
    return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(makeResult(ids, calls===1 ? '早期' : '近期'))}}]}));
  }}});
  await f.login();
  const a1 = await f.store.add(entry({body:'第一批第一篇，认真记录。'}));
  const a2 = await f.store.add(entry({body:'第一批第二篇，认真记录。'}));
  await f.request('analysis','POST',{consent:true});
  const b1 = await f.store.add(entry({body:'第二批第一篇，认真记录。'}));
  const b2 = await f.store.add(entry({body:'第二批第二篇，认真记录。'}));
  await f.request('analysis','POST',{consent:true});
  const status = await (await f.request('analysis')).json();
  assert.equal(calls,2);
  assert.deepEqual(status.analysis.topics.map(x=>x.name).sort(),['早期主题','近期主题']);
  assert.deepEqual(status.analysis.evolutions.map(x=>x.name).sort(),['早期演变','近期演变']);
  const early = status.analysis.evolutions.find(x=>x.name==='早期演变');
  assert.equal(early.stages.length,2);
  assert.deepEqual(early.stages.map(s=>s.entryId).sort(),[a1.id,a2.id].sort());
});
test('production cookies are Secure', async t => {
  const f = await fixture(t,{production:true});
  const response = await f.request('login','POST',{password:'test-password'},{Origin:f.origin.replace('http:','https:')});
  assert.equal(response.status,200); assert.match(response.headers.get('set-cookie'),/; Secure/);
});
