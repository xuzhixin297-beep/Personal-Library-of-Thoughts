import { writeFile } from 'node:fs/promises';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

const urls = [
  'https://mp.weixin.qq.com/s/Z9sUsRqvFn6mxt2wEXd7kw',
  'https://mp.weixin.qq.com/s/9nJHsV92jHyED4YUkIQzKg',
  'https://mp.weixin.qq.com/s/Xk3j-TLftHm-K0KwugtSTA',
  'https://mp.weixin.qq.com/s/eihe9K3k0y-UXbRtSWOQeA',
  'https://mp.weixin.qq.com/s/9DzJlRH9sqTSciZ-zep6aA',
  'https://mp.weixin.qq.com/s/YszhU7LgP9QfjSzQ-BpZUA',
  'https://mp.weixin.qq.com/s/HwvAZvkVQpT0H4DNNzDhPw',
  'https://mp.weixin.qq.com/s/2b-U5uMGUQFzXv3UxxO20A',
  'https://mp.weixin.qq.com/s/EcIrvMepN_uYe-SJ8biJBw',
  'https://mp.weixin.qq.com/s/ASdsSSyTYg2LZT8hZWiUKw',
  'https://mp.weixin.qq.com/s/SUz8wi9qyXRSNV2mxzxlYg',
  'https://mp.weixin.qq.com/s/mjAXyRgPyI25jvHnaaUgLQ',
  'https://mp.weixin.qq.com/s/9tmFDQZwClyvWfZ_HTDC7w',
  'https://mp.weixin.qq.com/s/uBsaitHrv6FP7RyjImsHlg',
  'https://mp.weixin.qq.com/s/shcVcFyaXpXPaobYwXQ4KA',
  'https://mp.weixin.qq.com/s/mI4wc0EnHNh4paoe-i8Nhw',
  'https://mp.weixin.qq.com/s/THzgCdiblg7hnsMQxD_1Wg',
  'https://mp.weixin.qq.com/s/Tqv7hYXoxivSyShgsBIx-g',
  'https://mp.weixin.qq.com/s/NaPQzNawbnHtpi8LfXa1wQ',
  'https://mp.weixin.qq.com/s/3Awx3Sq3moIu0SZvDPUvWQ',
  'https://mp.weixin.qq.com/s/-pvHBaamGiCFKKBrNT7CsA',
  'https://mp.weixin.qq.com/s/20yNq23m36kKC_7gk7Cbbg',
];

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&nbsp;/g, ' ');
}
function stripHtml(html) {
  return decodeEntities(html
    .replace(/<script[\s\S]*?<\/script>/gi, '')
    .replace(/<style[\s\S]*?<\/style>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n')
    .replace(/<\/section>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/\n{3,}/g, '\n\n'))
    .trim();
}
// Extract an element's inner HTML by matching nested <div> depth from its id attribute.
function extractById(html, id) {
  const start = html.search(new RegExp('id=["\']' + id + '["\']', 'i'));
  if (start < 0) return '';
  const open = html.indexOf('>', start) + 1;
  let depth = 1, i = open;
  while (i < html.length && depth > 0) {
    const openTag = html.indexOf('<div', i);
    const closeTag = html.indexOf('</div>', i);
    if (closeTag === -1) break;
    if (openTag !== -1 && openTag < closeTag) { depth++; i = openTag + 4; }
    else { depth--; i = closeTag + 6; }
  }
  return depth === 0 ? html.slice(open, i - 6) : html.slice(open);
}
function extractTitle(html) {
  const h1 = html.match(/<h1[^>]*class="rich_media_title[^>]*"[^>]*>([\s\S]*?)<\/h1>/i);
  if (h1) return stripHtml(h1[1]);
  const t = html.match(/<title>([\s\S]*?)<\/title>/i);
  return t ? stripHtml(t[1]) : '';
}
function extractDate(html) {
  const em = html.match(/<em[^>]*id="publish_time"[^>]*>([^<]*)<\/em>/i);
  if (em && em[1].trim()) return em[1].trim();
  const og = html.match(/property="og:article:published_time"[^>]*content="([^"]+)"/i);
  if (og) return og[1].slice(0, 10);
  const ct = html.match(/var\s+(?:ct|createTime|create_time|msg_create_time)\s*=\s*["'](\d{9,13})["']/i);
  if (ct) { const n = +ct[1]; const ms = n < 1e12 ? n * 1000 : n; return new Date(ms).toISOString().slice(0, 10); }
  const meta = html.match(/id="meta_content"[^>]*>([^<]*)/i);
  if (meta) { const m = meta[1].match(/(\d{4})年(\d{1,2})月(\d{1,2})日/); if (m) return `${m[1]}-${String(+m[2]).padStart(2, '0')}-${String(+m[3]).padStart(2, '0')}`; }
  return '';
}

async function fetchArticle(url) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' }, redirect: 'follow' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const html = await res.text();
  const title = extractTitle(html);
  const date = extractDate(html);
  const body = stripHtml(extractById(html, 'js_content'));
  if (!title || !body) throw new Error('title/body missing (len=' + html.length + ')');
  return { title, date, body, sourceUrl: url };
}

const out = [];
for (const url of urls) {
  try {
    const a = await fetchArticle(url);
    out.push(a);
    console.log(`OK  ${url.slice(-12)}  | ${a.date || '????-??-??'} | ${a.body.length} ch | ${a.title.slice(0, 40)}`);
  } catch (e) {
    out.push({ title: '', date: '', body: '', sourceUrl: url, error: String(e.message || e) });
    console.log(`FAIL ${url.slice(-12)}  | ${e.message || e}`);
  }
}
await writeFile('scripts/wechat-fetched.json', JSON.stringify(out, null, 2));
const ok = out.filter(x => x.body).length;
console.log(`\n${ok}/${urls.length} fetched. Wrote scripts/wechat-fetched.json`);
