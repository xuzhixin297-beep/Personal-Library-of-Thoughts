import { lookup } from 'node:dns/promises';
import { AppError } from './store.mjs';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const BLOCKED_HOSTS = new Set(['localhost', 'localhost.localdomain', 'ip6-localhost', 'ip6-loopback', '0.0.0.0', '127.0.0.1', '::1']);

function isPrivateAddress(address) {
  const lower = address.toLowerCase();
  if (lower.includes(':')) {
    return lower === '::1' || lower === '::' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe8') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb');
  }
  const octets = lower.split('.').map(Number);
  if (octets.length !== 4 || octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = octets;
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
}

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
  const og = html.match(/property="og:title"[^>]*content="([^"]+)"/i);
  if (og) return stripHtml(og[1]);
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

/**
 * Fetch a public article URL server-side and extract title/body/publishedAt.
 * SSRF-guarded: only http/https, no credentials, hostname must resolve to a
 * public address. Bounded response size and timeout. WeChat (mp.weixin.qq.com)
 * extraction via #js_content / rich_media_title / publish_time; generic pages
 * fall back to <title> only (body requires #js_content, so non-WeChat pages
 * that lack it are rejected with a clear error).
 */
export async function fetchArticle(url, { fetchImpl = fetch, maxBytes = 2 * 1024 * 1024, timeoutMs = 15000 } = {}) {
  let target;
  try { target = new URL(url); } catch { throw new AppError('链接无效', 400); }
  if (!['http:', 'https:'].includes(target.protocol)) throw new AppError('仅支持 http/https 链接', 400);
  if (target.username || target.password) throw new AppError('链接不能包含用户名或密码', 400);
  const hostname = target.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (BLOCKED_HOSTS.has(hostname) || hostname.endsWith('.local') || hostname.endsWith('.internal') || hostname.endsWith('.localhost') || hostname.endsWith('.home.arpa')) throw new AppError('不允许访问本机或内网地址', 403);
  try {
    const results = await lookup(hostname, { all: true });
    if (!results.length || results.some(({ address }) => isPrivateAddress(address))) throw new AppError('不允许访问本机或内网地址', 403);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('无法解析链接域名', 502);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let response;
  try {
    response = await fetchImpl(target.href, { headers: { 'User-Agent': UA, 'Accept': 'text/html,application/xhtml+xml' }, redirect: 'follow', signal: controller.signal });
  } catch (error) {
    clearTimeout(timer);
    if (error?.name === 'AbortError') throw new AppError('抓取超时，请稍后重试', 504);
    throw new AppError('抓取失败：目标无法访问', 502);
  }
  clearTimeout(timer);
  if (!response.ok) throw new AppError(`抓取失败：目标返回 HTTP ${response.status}`, 502);
  let html;
  if (response.body?.getReader) {
    const reader = response.body.getReader(); const chunks = []; let bytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read(); if (done) break;
        bytes += value.byteLength;
        if (bytes > maxBytes) { await reader.cancel(); throw new AppError('抓取内容超过大小上限', 413); }
        chunks.push(value);
      }
      html = Buffer.concat(chunks).toString('utf8');
    } finally { reader.releaseLock(); }
  } else {
    html = await response.text();
    if (Buffer.byteLength(html) > maxBytes) throw new AppError('抓取内容超过大小上限', 413);
  }
  const title = extractTitle(html);
  const date = extractDate(html);
  const body = stripHtml(extractById(html, 'js_content'));
  if (!title || !body) throw new AppError('未能从该链接识别文章正文（可能不是公开可见的文章页面）', 422);
  return { title, publishedAt: date, body: body.slice(0, 200000), sourceUrl: target.href };
}
