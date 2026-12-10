import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server.mjs';
const ID = '00000000-0000-4000-8000-000000000001';
const TOKEN = 'user.valid.signature';
const PASSWORD = 'private-password-marker';
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers:{ 'Content-Type':'application/json' } });
async function fixture(t, remote, timeoutMs = 1000) {
  const calls = [];
  const app = await createApp({ supabase:{ origin:'https://demo.supabase.co', publishableKey:'sb_publishable_example', timeoutMs, fetchImpl:async (url, init) => { calls.push({url,init}); return remote(new URL(url),init); } } });
  app.server.listen(0,'127.0.0.1'); await once(app.server,'listening');
  const origin = `http://127.0.0.1:${app.server.address().port}`;
  t.after(() => new Promise(resolve=>app.server.close(resolve)));
  return { calls, request:(body = {email:'owner@example.com',password:PASSWORD}, headers = {}) => fetch(`${origin}/library/api/cloud-login`, {method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)}), refreshRequest:(body = {refreshToken:'refresh-old'}, headers = {}) => fetch(`${origin}/library/api/cloud-refresh`, {method:'POST',headers:{Origin:origin,'Content-Type':'application/json',...headers},body:JSON.stringify(body)}) };
}
test('cloud login uses fixed password endpoint and verifies token; returns only minimal fields', async t => {
  const f = await fixture(t, (url, init) => {
    assert.equal(init.redirect,'error'); assert.equal(init.headers.apikey,'sb_publishable_example');
    if(url.pathname === '/auth/v1/token') {
      assert.equal(url.search,'?grant_type=password');assert.equal(init.method,'POST');
      assert.deepEqual(JSON.parse(init.body),{email:'owner@example.com',password:PASSWORD});
      return json({access_token:TOKEN,expires_in:3600,refresh_token:'refresh-private',user:{id:ID,email:'secret-email'}});
    }
    assert.equal(url.pathname,'/auth/v1/user');assert.equal(init.headers.Authorization,`Bearer ${TOKEN}`);
    return json({id:ID,email:'secret-email',password:PASSWORD});
  });
  const response=await f.request();assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{accessToken:TOKEN,refreshToken:'refresh-private',expiresIn:3600,user:{id:ID}});
  assert.equal(f.calls.length,2);assert.equal(response.headers.get('set-cookie'),null);
});
test('password failures are generic and do not leak upstream secrets',async t=>{
  const f=await fixture(t,()=>json({error:PASSWORD,refresh_token:'refresh-private',access_token:TOKEN},400));
  const r=await f.request();assert.equal(r.status,401);assert.doesNotMatch(await r.text(),/private-password|refresh-private|user\.valid|upstream|demo\.supabase/);assert.equal(f.calls.length,1);
});
test('cross-origin and custom endpoints rejected before upstream; attempts limited by socket address',async t=>{
  const f=await fixture(t,()=>json({},400));
  assert.equal((await f.request(undefined,{Origin:'https://evil.example'})).status,403);assert.equal(f.calls.length,0);
  assert.equal((await f.request({email:'a@b.c',password:PASSWORD,endpoint:'https://evil.example'})).status,400);assert.equal(f.calls.length,0);
  for(let i=0;i<9;i++)assert.equal((await f.request(undefined,{'X-Forwarded-For':`192.0.2.${i}`})).status,401);
  assert.equal((await f.request()).status,429);assert.equal(f.calls.length,9);
});
test('cloud refresh exchanges a refresh token without verifying the new access token', async t => {
  const f = await fixture(t, (url, init) => {
    assert.equal(url.pathname,'/auth/v1/token'); assert.equal(url.search,'?grant_type=refresh_token');
    assert.equal(init.method,'POST'); assert.equal(init.redirect,'error'); assert.equal(init.headers.apikey,'sb_publishable_example');
    assert.deepEqual(JSON.parse(init.body),{refresh_token:'refresh-old'});
    return json({access_token:TOKEN,expires_in:3600,refresh_token:'refresh-new'});
  });
  const response = await f.refreshRequest();
  assert.equal(response.status,200);
  assert.deepEqual(await response.json(),{accessToken:TOKEN,refreshToken:'refresh-new',expiresIn:3600});
  assert.equal(f.calls.length,1);
  assert.equal((await f.refreshRequest({refreshToken:''})).status,400);
  assert.equal((await f.refreshRequest({refreshToken:'x'.repeat(8193)})).status,400);
});
test('verification failure, redirects, oversized streaming response, network and deadline fail safely',async t=>{
  for(const mode of ['verify','verify-denied','verify-timeout','redirect','size','length','network','timeout','stream-timeout']) {
    const f=await fixture(t,(url)=>{
      if(mode==='verify')return url.pathname.endsWith('/token')?json({access_token:TOKEN,expires_in:30}):json({id:'invalid',password:PASSWORD});
      if(mode==='verify-denied'||mode==='verify-timeout')return url.pathname.endsWith('/token')?json({access_token:TOKEN,expires_in:30}):mode==='verify-denied'?json({password:PASSWORD},403):new Promise(()=>{});
      if(mode==='stream-timeout')return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('{'));}}),{headers:{'Content-Type':'application/json'}});
      if(mode==='redirect')return new Response(null,{status:302,headers:{Location:'https://evil.example'}});
      if(mode==='size')return new Response(new ReadableStream({start(c){c.enqueue(new TextEncoder().encode('x'.repeat(65537)));c.close();}}),{headers:{'Content-Type':'application/json'}});
      if(mode==='length')return new Response('{}',{headers:{'Content-Type':'application/json','Content-Length':'65537'}});
      if(mode==='network')throw Error(PASSWORD);
      return new Promise(()=>{});
    },30);
    const r=await f.request();assert.equal(r.status,mode.includes('timeout')?504:mode==='verify-denied'?401:502,mode);assert.doesNotMatch(await r.text(),/private-password|refresh-private|user\.valid|demo\.supabase/);
  }
});
