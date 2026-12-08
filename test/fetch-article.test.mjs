import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchArticle } from '../lib/fetch-article.mjs';

const textRes = (html, { ok = true, status = 200 } = {}) => ({ ok, status, text: async () => html });
const streamRes = (html, chunkSize = 1024) => {
  const buf = Buffer.from(html, 'utf8'); let pos = 0;
  return { ok: true, status: 200, body: { getReader() { return { read: async () => pos >= buf.length ? { done: true } : { done: false, value: buf.subarray(pos, pos += chunkSize) }, cancel: async () => {}, releaseLock() {} }; } } };
};
const rejectsStatus = (promise, status) => assert.rejects(promise, (e) => e.status === status);

function wechatHtml(title, date, body) {
  return `<!doctype html><html><head><meta property="og:title" content="${title}"><meta property="og:article:published_time" content="${date}T00:00:00+08:00"></head><body><h1 class="rich_media_title" id="activity-name">${title}</h1><em id="publish_time">${date}</em><div id="js_content"><p>第一段</p><p>${body}</p></div></body></html>`;
}

test('rejects invalid urls, non-http schemes and credentials before any fetch', async () => {
  let called = 0; const fetchImpl = async () => { called++; return textRes(''); };
  await rejectsStatus(fetchArticle('not a url', { fetchImpl }), 400);
  await rejectsStatus(fetchArticle('ftp://1.1.1.1/x', { fetchImpl }), 400);
  await rejectsStatus(fetchArticle('http://user:pass@1.1.1.1/x', { fetchImpl }), 400);
  assert.equal(called, 0);
});

test('blocks localhost and internal-name suffixes without resolving or fetching', async () => {
  let called = 0; const fetchImpl = async () => { called++; return textRes(''); };
  for (const u of ['http://localhost/x', 'http://127.0.0.1/x', 'http://[::1]/x', 'http://foo.local/x', 'http://foo.internal/x', 'http://foo.home.arpa/x', 'http://foo.localhost/x']) {
    await rejectsStatus(fetchArticle(u, { fetchImpl }), 403);
  }
  assert.equal(called, 0);
});

test('blocks private IP literals via the DNS-resolved branch without fetching', async () => {
  let called = 0; const fetchImpl = async () => { called++; return textRes(''); };
  for (const u of ['http://10.0.0.1/x', 'http://192.168.1.1/x', 'http://172.16.0.1/x', 'http://169.254.169.254/x', 'http://0.0.0.0/x', 'http://[fe80::1]/x']) {
    await rejectsStatus(fetchArticle(u, { fetchImpl }), 403);
  }
  assert.equal(called, 0);
});

test('extracts WeChat title, date and body from rich_media_title / publish_time / js_content', async () => {
  const a = await fetchArticle('https://1.1.1.1/s/abc', { fetchImpl: async () => textRes(wechatHtml('测试标题', '2026-12-07', '第二段正文')) });
  assert.equal(a.title, '测试标题');
  assert.equal(a.publishedAt, '2026-12-07');
  assert.equal(a.body, '第一段\n第二段正文');
  assert.equal(a.sourceUrl, 'https://1.1.1.1/s/abc');
});

test('reads streamed bodies too, falling back to og:title and decoding entities', async () => {
  const html = '<html><head><meta property="og:title" content="A &amp; B"><meta property="og:article:published_time" content="2026-11-29T08:00:00Z"></head><body><div id="js_content">正文 &lt;标签&gt; &#39;引号&#39;</div></body></html>';
  const a = await fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => streamRes(html) });
  assert.equal(a.title, 'A & B');
  assert.equal(a.publishedAt, '2026-11-29');
  assert.equal(a.body, '正文 <标签> \'引号\'');
});

test('rejects a page with no title or no js_content as unreadable (422)', async () => {
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => textRes('<html><body>no article</body></html>') }), 422);
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => textRes(wechatHtml('', '2026-12-07', '正文')) }), 422);
});

test('enforces the response size cap on both text and streamed bodies (413)', async () => {
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => textRes('x'.repeat(500)), maxBytes: 100 }), 413);
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => streamRes('x'.repeat(500)), maxBytes: 100 }), 413);
});

test('maps non-ok responses and network failures to 502 without leaking bodies', async () => {
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => textRes('', { ok: false, status: 500 }) }), 502);
  await rejectsStatus(fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => { throw new Error('boom'); } }), 502);
});

test('truncates extracted body to 200000 characters', async () => {
  const a = await fetchArticle('https://1.1.1.1/a', { fetchImpl: async () => textRes(wechatHtml('标题', '2026-12-07', '长'.repeat(210000))) });
  assert.equal(a.body.length, 200000);
});
