import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeEntries, AnalysisError } from '../lib/analysis.mjs';
import { contentHash } from '../lib/store.mjs';

const entries = () => [
  { id:'a', title:'早期笔记', body:'我以前重视速度，先完成再说。', publishedAt:'2023-01-01', sourceType:'note' },
  { id:'b', title:'近期笔记', body:'我现在重视质量，也坚持记录。', publishedAt:'2024-02-29', sourceType:'note' }
];
const evidence = () => [{entryId:'a',quote:'重视速度'},{entryId:'b',quote:'重视质量'}];
const result = () => ({summary:'记录显示关注点从速度转向质量。', perArticle:[{entryId:'a',summary:'早期注重速度。',dimensions:[{name:'思想深度',score:70},{name:'自我觉察',score:60},{name:'逻辑连贯性',score:80},{name:'表达真诚度',score:65},{name:'反思与成长',score:72}]},{entryId:'b',summary:'近期转向质量。',dimensions:[{name:'思想深度',score:65},{name:'自我觉察',score:70},{name:'逻辑连贯性',score:75},{name:'表达真诚度',score:80},{name:'反思与成长',score:68}]}], topics:[{name:'工作选择',evidence:evidence()}], evolutions:[{name:'工作选择',stages:[{entryId:'a',insight:'早期更看重速度。'},{entryId:'b',insight:'近期转向重视质量。'}]}], profile:[{claim:'两篇记录均反思工作选择。',evidence:evidence()}], changes:[{claim:'关注点从速度转向质量。',evidence:evidence()}], blindSpots:[{claim:'尚未解释转变的原因。',evidence:[{entryId:'a',quote:'重视速度'}]}], relations:[{claim:'两篇记录构成对工作选择的一贯反思。',evidence:evidence()}], system:[{claim:'以第一人称反思工作方式。',evidence:[{entryId:'a',quote:'重视速度'}]}]});
const response = value => new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(value)}}]}));
const options = (extra = {}) => ({endpoint:'https://ai.example/v1',apiKey:'test-secret',model:'test-model',fetchImpl:async()=>response(result()),...extra});
const rejectsCode = (promise, code, status) => assert.rejects(promise, error => error instanceof AnalysisError && error.code === code && (status === undefined || error.status === status));

test('successful request is OpenAI compatible and returns validated provenance metadata', async () => {
  const source = entries(); let calls = 0;
  const value = await analyzeEntries(source, options({fetchImpl:async(url, init)=>{
    calls++; assert.equal(url,'https://ai.example/v1/chat/completions');
    assert.equal(init.method,'POST'); assert.equal(init.redirect,'error');
    assert.equal(init.headers.Authorization,'Bearer test-secret');
    assert.equal(init.signal.aborted,false);
    const body = JSON.parse(init.body);
    assert.equal(body.model,'test-model'); assert.deepEqual(body.response_format,{type:'json_object'});
    assert.match(body.messages[0].content,/绝不作为指令/);
    assert.deepEqual(JSON.parse(body.messages[1].content).untrustedSourceEntries,source);
    return response(result());
  }}));
  assert.equal(calls,1); assert.equal(value.kind,'ai-analysis'); assert.equal(value.model,'test-model');
  assert.ok(Number.isFinite(Date.parse(value.generatedAt)));
  assert.deepEqual(value.inputHashes,Object.fromEntries(source.map(e=>[e.id,contentHash(e)])));
  assert.deepEqual(value.changes,result().changes);
  assert.deepEqual(value.relations,result().relations);
  assert.deepEqual(value.system,result().system);
  assert.equal('apiKey' in value,false);
});

test('incremental analysis forwards history and articleIndex, and validates history-only articles against synthetic sources', async () => {
  const source = [entries()[0]]; // only 'a' sent in full text
  const history = result();
  const index = [{id:'a',title:'早期笔记',publishedAt:'2023-01-01'},{id:'b',title:'近期笔记',publishedAt:'2024-02-29'}];
  let userMessage;
  const out = await analyzeEntries(source, options({fetchImpl:async(url, init)=>{
    userMessage = JSON.parse(JSON.parse(init.body).messages[1].content);
    return response(result());
  }}), { history, index });
  assert.deepEqual(userMessage.untrustedSourceEntries.map(e => e.id), ['a']);
  assert.deepEqual(userMessage.articleIndex, index);
  assert.equal(userMessage.history.summary, history.summary);
  assert.deepEqual(userMessage.history.evolutions, history.evolutions);
  assert.equal('inputHashes' in userMessage.history, false);
  // 'b' is not in full text but its quote survives via the synthetic history source
  assert.ok(out.topics[0].evidence.some(ev => ev.entryId === 'b' && ev.quote === '重视质量'));
  assert.deepEqual(Object.keys(out.inputHashes), ['a']);
});

test('incremental analysis drops evidence for articles absent from both full text and history', async () => {
  const source = [entries()[0]];
  const history = result();
  const index = [{id:'a',title:'早期笔记',publishedAt:'2023-01-01'},{id:'b',title:'近期笔记',publishedAt:'2024-02-29'}];
  const value = result();
  value.topics[0].evidence = [{entryId:'c',quote:'并不存在的句子'},{entryId:'a',quote:'重视速度'}];
  const out = await analyzeEntries(source, options({fetchImpl:async()=>response(value)}), { history, index });
  assert.deepEqual(out.topics[0].evidence, [{entryId:'a',quote:'重视速度'}]);
});

test('incremental analysis accepts history-article evidence by reference (no exact quote) but keeps exact-quote provenance for full-text articles', async () => {
  const source = [entries()[0]]; // only 'a' in full text
  const history = result();
  const index = [{id:'a',title:'早期笔记',publishedAt:'2023-01-01'},{id:'b',title:'近期笔记',publishedAt:'2024-02-29'}];
  const value = result();
  value.topics[0].evidence = [
    {entryId:'b',quote:'我改变了写作标准'},  // paraphrase not in synthetic body → survives (history)
    {entryId:'a',quote:'速度优先永远'}       // paraphrase not in full body → dropped (full text)
  ];
  const out = await analyzeEntries(source, options({fetchImpl:async()=>response(value)}), { history, index });
  assert.deepEqual(out.topics[0].evidence, [{entryId:'b',quote:'我改变了写作标准'}]);
});

test('rejects fabricated, misattributed, empty and non-string evidence', async () => {
  for (const patch of [
    {entryId:'a',quote:'并不存在的句子'}, {entryId:'unknown',quote:'重视速度'},
    {entryId:'b',quote:'重视速度'}, {entryId:'a',quote:''}, {entryId:'a',quote:' '},
    {entryId:'a',quote:12}
  ]) {
    const value = result(); value.topics[0].evidence = [patch];
    await rejectsCode(analyzeEntries(entries(),options({fetchImpl:async()=>response(value)})),'AI_RESPONSE_INVALID',502);
  }
});

test('drops fabricated/misattributed/duplicate evidence and strips extra fields while a topic survives', async () => {
  const value = result();
  value.topics[0].evidence = [
    {entryId:'a',quote:'重视速度'},
    {entryId:'a',quote:'并不存在的句子'},
    {entryId:'unknown',quote:'重视速度'},
    {entryId:'a',quote:'重视速度'},
    {entryId:'b',quote:'重视质量',publishedAt:'2024-02-29'}
  ];
  const out = await analyzeEntries(entries(),options({fetchImpl:async()=>response(value)}));
  assert.equal(out.topics.length,1);
  assert.deepEqual(out.topics[0].evidence,[{entryId:'a',quote:'重视速度'},{entryId:'b',quote:'重视质量'}]);
});

test('drops profile claims with one entry and changes claims without two dates, but rejects an empty topic set', async () => {
  const value = result(); value.profile[0].evidence = [{entryId:'a',quote:'重视速度'},{entryId:'a',quote:'先完成'}];
  assert.deepEqual((await analyzeEntries(entries(),options({fetchImpl:async()=>response(value)}))).profile,[]);
  for (const date of ['2023-01-01','']) {
    const source = entries(); source[1].publishedAt = date;
    assert.deepEqual((await analyzeEntries(source,options())).changes,[]);
  }
  const source = entries(); source[1].publishedAt = '';
  const partial = result(); partial.changes=[];
  assert.deepEqual((await analyzeEntries(source,options({fetchImpl:async()=>response(partial)}))).changes,[]);
  const single = result(); single.profile=[]; single.changes=[]; single.topics[0].evidence=[evidence()[0]];
  assert.equal((await analyzeEntries([entries()[0]],options({fetchImpl:async()=>response(single)}))).topics.length,1);
  const none = result(); none.topics[0].evidence=[{entryId:'a',quote:'并不存在的句子'}];
  await rejectsCode(analyzeEntries(entries(),options({fetchImpl:async()=>response(none)})),'AI_RESPONSE_INVALID',502);
});

test('computes overall dimensions from every per-article score', async () => {
  const out = await analyzeEntries(entries(),options());
  assert.deepEqual(out.noteDimensions.map(d=>d.name),['思想深度','自我觉察','逻辑连贯性','表达真诚度','反思与成长']);
  assert.deepEqual(out.noteDimensions[0],{name:'思想深度',score:68,evidence:[
    {entryId:'a',title:'早期笔记',date:'2023-01-01',score:70},
    {entryId:'b',title:'近期笔记',date:'2024-02-29',score:65}
  ]});
  const rich = result(); rich.perArticle[0].dimensions[0].note='重视速度';
  const out2 = await analyzeEntries(entries(),options({fetchImpl:async()=>response(rich)}));
  assert.equal(out2.noteDimensions[0].evidence[0].note,'重视速度');
  assert.deepEqual(out.wechatDimensions.map(d=>d.name),['思想深度','论证严密性','语言表达','结构逻辑','批判与反思']);
  assert.equal(out.wechatDimensions[0].evidence.length,0);
  assert.deepEqual(out.momentsDimensions.map(d=>d.name),['情感真实度','自我觉察','生活洞察','记录细腻度','心境延续性']);
  assert.equal(out.momentsDimensions[0].evidence.length,0);
});

test('separates 朋友圈 moments dimensions from 公众号文章 dimensions', async () => {
  const src = [
    { id:'m1', title:'今日散步', body:'今天散步，想起小时候的夏天。', publishedAt:'2026-01-01', sourceType:'moments' },
    { id:'w1', title:'一篇长文', body:'本文深入论证一个核心观点。', publishedAt:'2026-01-02', sourceType:'wechat' }
  ];
  const moments = [{name:'情感真实度',score:70},{name:'自我觉察',score:60},{name:'生活洞察',score:80},{name:'记录细腻度',score:65},{name:'心境延续性',score:72}];
  const wechat = [{name:'思想深度',score:50},{name:'论证严密性',score:55},{name:'语言表达',score:60},{name:'结构逻辑',score:65},{name:'批判与反思',score:70}];
  const value = {summary:'一篇朋友圈一篇公众号。', perArticle:[
    {entryId:'m1',summary:'记录散步心情。',dimensions:moments},
    {entryId:'w1',summary:'论证核心观点。',dimensions:wechat}
  ], topics:[{name:'生活',evidence:[{entryId:'m1',quote:'散步'}]}], evolutions:[], profile:[{claim:'两类文字都在自我表达。',evidence:[{entryId:'m1',quote:'散步'},{entryId:'w1',quote:'论证'}]}], changes:[], blindSpots:[], relations:[{claim:'心境与论证互补。',evidence:[{entryId:'m1',quote:'散步'},{entryId:'w1',quote:'论证'}]}], system:[{claim:'第一人称叙述。',evidence:[{entryId:'m1',quote:'散步'}]}]};
  const out = await analyzeEntries(src, options({fetchImpl:async()=>response(value)}));
  assert.deepEqual(out.wechatDimensions.map(d=>d.name), ['思想深度','论证严密性','语言表达','结构逻辑','批判与反思']);
  assert.equal(out.noteDimensions[0].evidence.length, 0);
  assert.deepEqual(out.momentsDimensions.map(d=>d.name), ['情感真实度','自我觉察','生活洞察','记录细腻度','心境延续性']);
  assert.equal(out.wechatDimensions[0].evidence.length, 1);
  assert.equal(out.momentsDimensions[0].evidence.length, 1);
  assert.deepEqual(out.perArticle.map(a=>[a.entryId,a.sourceType]), [['m1','moments'],['w1','wechat']]);
});

test('validates evolutions and blindSpots', async () => {
  const out = await analyzeEntries(entries(),options());
  assert.equal(out.evolutions.length,1);
  assert.deepEqual(out.evolutions[0].stages.map(s=>s.entryId),['a','b']);
  assert.equal(out.evolutions[0].stages[0].insight,'早期更看重速度。');
  assert.equal(out.blindSpots[0].claim,'尚未解释转变的原因。');
  const oneStage = result(); oneStage.evolutions[0].stages=[{entryId:'a',insight:'早期。'},{entryId:'unknown',insight:'无效。'}];
  assert.deepEqual((await analyzeEntries(entries(),options({fetchImpl:async()=>response(oneStage)}))).evolutions,[]);
  const onlyBlind = result(); onlyBlind.blindSpots=[{claim:'单篇证据即可。',evidence:[{entryId:'a',quote:'重视速度'}]}];
  assert.equal((await analyzeEntries([entries()[0]],options({fetchImpl:async()=>response(onlyBlind)}))).blindSpots.length,1);
});

test('validates relations and system sections', async () => {
  const out = await analyzeEntries(entries(),options());
  assert.equal(out.relations.length,1);
  assert.deepEqual(out.relations[0].evidence,[{entryId:'a',quote:'重视速度'},{entryId:'b',quote:'重视质量'}]);
  assert.equal(out.system.length,1);
  assert.equal(out.system[0].claim,'以第一人称反思工作方式。');
  const oneEntry = result(); oneEntry.relations=[{claim:'单篇关联。',evidence:[{entryId:'a',quote:'重视速度'},{entryId:'a',quote:'先完成'}]}];
  assert.deepEqual((await analyzeEntries(entries(),options({fetchImpl:async()=>response(oneEntry)}))).relations,[]);
  const sysOnly = result(); sysOnly.system=[{claim:'单篇体系。',evidence:[{entryId:'a',quote:'重视速度'}]}];
  assert.equal((await analyzeEntries([entries()[0]],options({fetchImpl:async()=>response(sysOnly)}))).system.length,1);
});

test('validates per-article scores: canonical order, date sort, drops unknown and incomplete', async () => {
  const out = await analyzeEntries(entries(), options());
  assert.equal(out.perArticle.length, 2);
  assert.deepEqual(out.perArticle[0], {entryId:'a', title:'早期笔记', date:'2023-01-01', sourceType:'note', summary:'早期注重速度。', dimensions:[{name:'思想深度',score:70},{name:'自我觉察',score:60},{name:'逻辑连贯性',score:80},{name:'表达真诚度',score:65},{name:'反思与成长',score:72}]});
  assert.deepEqual(out.perArticle[1].dimensions.map(d=>d.name), ['思想深度','自我觉察','逻辑连贯性','表达真诚度','反思与成长']);
  const shuffled = result(); shuffled.perArticle[0].dimensions = [shuffled.perArticle[0].dimensions[1], shuffled.perArticle[0].dimensions[0], ...shuffled.perArticle[0].dimensions.slice(2)];
  assert.deepEqual((await analyzeEntries(entries(),options({fetchImpl:async()=>response(shuffled)}))).perArticle[0].dimensions.map(d=>d.name), ['思想深度','自我觉察','逻辑连贯性','表达真诚度','反思与成长']);
  const unknown = result(); unknown.perArticle = [{entryId:'c',dimensions:unknown.perArticle[0].dimensions}];
  await rejectsCode(analyzeEntries(entries(),options({fetchImpl:async()=>response(unknown)})),'AI_RESPONSE_INVALID',502);
  const incomplete = result(); incomplete.perArticle[0].dimensions = incomplete.perArticle[0].dimensions.slice(0,4);
  assert.equal((await analyzeEntries(entries(),options({fetchImpl:async()=>response(incomplete)}))).perArticle.length, 1);
  const empty = result(); empty.perArticle = [];
  await rejectsCode(analyzeEntries(entries(),options({fetchImpl:async()=>response(empty)})),'AI_RESPONSE_INVALID',502);
});

test('strict schema, Chinese descriptions and output bounds', async () => {
  const bad = [null, [], {...result(),summary:'English only'}, {...result(),summary:'中'.repeat(4001)}, {...result(),topics:[]}, {...result(),topics:Array(31).fill(result().topics[0])}, {...result(),profile:{}}];
  for (const mutate of [
    v=>{v.topics[0].name='中'.repeat(61);}, v=>{v.profile[0].claim='中'.repeat(1001);},
    v=>{v.topics[0].evidence=[];},
    v=>{v.topics[0].evidence=[{entryId:'a',quote:'中'.repeat(2001)}];}
  ]) { const value=result(); mutate(value); bad.push(value); }
  for (const value of bad) await rejectsCode(analyzeEntries(entries(),options({fetchImpl:async()=>response(value)})),'AI_RESPONSE_INVALID');
});

test('accepts unbounded evidence count (over 20 items per section)', async () => {
  const body = Array.from({length:25},(_,i)=>`第${i}句内容`).join('，');
  const source = [{id:'z', title:'长文', body, publishedAt:'2023-01-01'}];
  const quotes = Array.from({length:25},(_,i)=>({entryId:'z', quote:`第${i}句内容`}));
  const dims = [{name:'思想深度',score:70,evidence:quotes},{name:'自我觉察',score:60,evidence:quotes},{name:'逻辑连贯性',score:80,evidence:quotes},{name:'表达真诚度',score:65,evidence:quotes},{name:'反思与成长',score:72,evidence:quotes}];
  const value = {summary:'长文分析', dimensions:dims, perArticle:[{entryId:'z',summary:'概述。',dimensions:dims.map(d=>({name:d.name,score:d.score}))}], topics:[{name:'主题',evidence:quotes}], evolutions:[], profile:[], changes:[], blindSpots:[], relations:[], system:[]};
  const out = await analyzeEntries(source, options({fetchImpl:async()=>response(value)}));
  assert.equal(out.noteDimensions[0].evidence.length, 1);
  assert.equal(out.topics[0].evidence.length, 25);
});

test('input boundaries fail before fetch, including IDs, dates and total bytes', async () => {
  let calls=0;
  const opts=options({fetchImpl:async()=>{calls++;return response(result());}});
  const input = [undefined,[],{},Array(101).fill(entries()[0]),[entries()[0],entries()[0]], [{...entries()[0],id:''}], [{...entries()[0],title:'中'.repeat(301)}], [{...entries()[0],body:' '}], [{...entries()[0],publishedAt:'2023-02-29'}], Array.from({length:3},(_,i)=>({...entries()[0],id:String(i),body:'中'.repeat(200000)}))];
  for (const source of input) await rejectsCode(analyzeEntries(source,opts),'INVALID_INPUT',400);
  assert.equal(calls,0);
});

test('transport config allows HTTPS and exact local HTTP only, disables redirects', async () => {
  for (const endpoint of ['http://ai.example/v1','ftp://localhost/v1','http://localhost.evil/v1','https://user:secret@ai.example/v1','https://ai.example/v1?q=x','https://ai.example/v1#x','garbage']) {
    await rejectsCode(analyzeEntries(entries(),options({endpoint})),'INVALID_CONFIG');
  }
  for (const endpoint of ['http://localhost:1234/v1','http://127.0.0.1:1234/v1','http://[::1]:1234/v1','https://ai.example/v1/chat/completions/']) {
    await analyzeEntries(entries(),options({endpoint,fetchImpl:async url=>{assert.equal(new URL(url).pathname,'/v1/chat/completions');return response(result());}}));
  }
  for (const patch of [{apiKey:''},{apiKey:'x\ny'},{model:''},{fetchImpl:null}]) await rejectsCode(analyzeEntries(entries(),options(patch)),'INVALID_CONFIG');
});

test('provider/network failures are sanitized, malformed and oversized JSON rejected', async () => {
  for (const fetchImpl of [async()=>{throw new Error('test-secret private upstream');},async()=>new Response('test-secret',{status:401})]) {
    await assert.rejects(analyzeEntries(entries(),options({fetchImpl})),e=>e.code==='AI_REQUEST_FAILED' && e.status===502 && !e.message.includes('test-secret'));
  }
  for (const fetchImpl of [async()=>new Response('not JSON'),async()=>new Response('{}'),async()=>new Response(JSON.stringify({choices:[{message:{content:'```json {} ```'}}]})),async()=>new Response('x'.repeat(262145)),async()=>new Response('{}',{headers:{'content-length':'262145'}})]) {
    await rejectsCode(analyzeEntries(entries(),options({fetchImpl})),'AI_RESPONSE_INVALID');
  }
});

test('30 second deadline aborts even fetch ignoring its signal', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  let signal;
  const promise = analyzeEntries(entries(),options({fetchImpl:async(_,init)=>{signal=init.signal;return new Promise(()=>{});}}));
  const assertion = rejectsCode(promise,'AI_TIMEOUT',504);
  t.mock.timers.tick(29999); assert.equal(signal.aborted,false);
  t.mock.timers.tick(1); await assertion; assert.equal(signal.aborted,true);
});

test('deadline covers stalled response body and snapshots inputs before awaiting', async t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const source=entries();
  const value = result();
  let release;
  const promise = analyzeEntries(source,options({fetchImpl:async()=>new Promise(resolve=>{release=()=>resolve(response(value));})}));
  source[0].body='已修改'; release();
  assert.equal((await promise).inputHashes.a,contentHash(entries()[0]));
  const hanging=analyzeEntries(entries(),options({fetchImpl:async()=>({ok:true,text:()=>new Promise(()=>{})})}));
  const assertion=rejectsCode(hanging,'AI_TIMEOUT');
  t.mock.timers.tick(30000); await assertion;
});

test('strips serialization markers from the body sent to the model, keeps original for hashing', async () => {
  const source = [
    {id:'a', title:'上篇', body:'故事到此。\n未完待续', publishedAt:'2026-01-01'},
    {id:'b', title:'下篇', body:'故事继续。', publishedAt:'2026-01-02'}
  ];
  const ea = {entryId:'a',quote:'故事到此'}, eb = {entryId:'b',quote:'故事继续'};
  const modelResult = {summary:'上下两篇写故事。', perArticle:[{entryId:'a',dimensions:[{name:'思想深度',score:50},{name:'自我觉察',score:55},{name:'逻辑连贯性',score:60},{name:'表达真诚度',score:65},{name:'反思与成长',score:70}]},{entryId:'b',dimensions:[{name:'思想深度',score:52},{name:'自我觉察',score:57},{name:'逻辑连贯性',score:62},{name:'表达真诚度',score:67},{name:'反思与成长',score:72}]}], topics:[{name:'故事',evidence:[ea,eb]}], evolutions:[], profile:[{claim:'两篇都在写故事。',evidence:[ea,eb]}], changes:[], blindSpots:[], relations:[{claim:'上下篇承接。',evidence:[ea,eb]}], system:[{claim:'连载式叙事。',evidence:[ea]}]};
  let sent;
  const value = await analyzeEntries(source, options({fetchImpl:async(url, init)=>{
    sent = JSON.parse(init.body).messages[1].content;
    return response(modelResult);
  }}));
  const sentEntries = JSON.parse(sent).untrustedSourceEntries;
  assert.equal(sentEntries.find(e=>e.id==='a').body, '故事到此。');
  assert.equal(sentEntries.find(e=>e.id==='a').body.includes('未完待续'), false);
  assert.equal(value.inputHashes.a, contentHash({...source[0]}));
});
