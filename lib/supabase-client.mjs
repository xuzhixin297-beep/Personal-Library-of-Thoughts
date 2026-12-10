import { validateEntry, contentHash, duplicateKey, MAX_BATCH } from './store.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COLUMNS = 'id,title,body,source_type,source_url,published_at,topics,images,content_hash,imported_at,updated_at,revisions';
const FIELDS = new Set(['title', 'body', 'sourceType', 'sourceUrl', 'publishedAt', 'topics', 'images']);
const IMAGE_ID = /^[0-9a-f]{32}$/i;
const IMAGE_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const imageId = value => { if (typeof value !== 'string' || !IMAGE_ID.test(value)) fail('invalid_id'); return value.toLowerCase(); };
export class SupabaseAdapterError extends Error {
  constructor(code, status = 0) { super(`Supabase adapter: ${code}`); this.name = 'SupabaseAdapterError'; this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new SupabaseAdapterError(code, status); };
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
function rejectAdmin(value) {
  if (/^(sb_secret_|service_role)/i.test(value)) fail('invalid_credentials');
  const parts = value.split('.');
  if (parts.length === 3) {
    let payload;
    try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return; }
    if (payload?.role === 'service_role') fail('invalid_credentials');
  }
}
function id(value) { if (typeof value !== 'string' || !UUID.test(value)) fail('invalid_id'); return value.toLowerCase(); }
function timestamp(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(value) || !Number.isFinite(Date.parse(value))) fail('invalid_response');
  return value;
}
function decode(row, revisionId) {
  if (!object(row)) fail('invalid_response');
  const entryId = id(row.id);
  if (revisionId && entryId !== revisionId) fail('invalid_response');
  // Revisions in the existing store are camelCase snapshots; table rows are snake_case.
  const fields = revisionId ? { title: row.title, body: row.body, sourceType: row.sourceType, sourceUrl: row.sourceUrl, publishedAt: row.publishedAt, topics: row.topics, images: row.images ?? [] }
    : { title: row.title, body: row.body, sourceType: row.source_type, sourceUrl: row.source_url, publishedAt: row.published_at === null ? '' : row.published_at, topics: row.topics, images: row.images ?? [] };
  if (Object.values(fields).some(v => v === undefined) || typeof fields.title !== 'string' || typeof fields.body !== 'string') fail('invalid_response');
  let clean;
  try { clean = validateEntry(fields); } catch { fail('invalid_response'); }
  // Reject altered originals rather than silently trimming or normalizing provider data.
  if (JSON.stringify(clean) !== JSON.stringify(fields)) fail('invalid_response');
  const hash = revisionId ? row.hash : row.content_hash;
  if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash) || contentHash(clean) !== hash) fail('invalid_response');
  const result = { ...clean, id: entryId, hash, importedAt: timestamp(revisionId ? row.importedAt : row.imported_at), updatedAt: timestamp(revisionId ? row.updatedAt : row.updated_at) };
  if (!revisionId) {
    if (!Array.isArray(row.revisions) || row.revisions.length > 1000) fail('invalid_response');
    result.revisions = row.revisions.map(r => decode(r, entryId));
  }
  return result;
}

/** Independent REST adapter. JWT decoding is only a local admin-token rejection, never authentication. */
export function createSupabaseClient(options = {}) {
  if (!object(options) || Object.keys(options).some(key => !['origin', 'publishableKey', 'accessToken', 'fetch', 'timeoutMs', 'maxResponseBytes'].includes(key))) fail('invalid_config');
  const { origin, publishableKey, accessToken, fetch: fetchImpl, timeoutMs = 10000, maxResponseBytes = 4 * 1024 * 1024 } = options;
  let base;
  try { base = new URL(origin); } catch { fail('invalid_origin'); }
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/' || !(['https:'].includes(base.protocol) || (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) fail('invalid_origin');
  for (const credential of [publishableKey, accessToken]) {
    if (typeof credential !== 'string' || !credential || credential.length > 16384 || /[\s\x00-\x1f\x7f]/.test(credential)) fail('invalid_credentials');
    rejectAdmin(credential);
  }
  if (!publishableKey.startsWith('sb_publishable_')) fail('invalid_credentials');
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000 || !Number.isSafeInteger(maxResponseBytes) || maxResponseBytes < 1 || maxResponseBytes > 16 * 1024 * 1024) fail('invalid_config');
  async function request(query, body, method = body ? 'POST' : 'GET', table = 'library_entries') {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new SupabaseAdapterError('timeout')); }, timeoutMs); });
    const operation = async () => {
      const url = new URL('/rest/v1/' + table, base);
      url.search = new URLSearchParams({ select: COLUMNS, ...query }).toString();
      const response = await fetchImpl(url.href, { method, redirect: 'error', signal: controller.signal, headers: { apikey: publishableKey, Authorization: `Bearer ${accessToken}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json', Prefer: 'return=representation' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
      if (response.status < 200 || response.status >= 300 || response.redirected) { await response.body?.cancel(); fail('http_error', response.status); }
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) fail('invalid_response');
      const length = response.headers.get('content-length');
      if (length && (!/^\d+$/.test(length) || Number(length) > maxResponseBytes)) { await response.body?.cancel(); fail('response_too_large'); }
      if (!response.body?.getReader) fail('invalid_response');
      const reader = response.body.getReader();
      const cancel = () => { reader.cancel().catch(() => {}); };
      controller.signal.addEventListener('abort', cancel, { once: true });
      if (controller.signal.aborted) cancel();
      const chunks = []; let size = 0;
      try {
        while (true) {
          const { done, value } = await reader.read(); if (done) break;
          size += value.byteLength;
          if (size > maxResponseBytes) { await reader.cancel(); fail('response_too_large'); }
          chunks.push(value);
        }
      } finally { controller.signal.removeEventListener('abort', cancel); reader.releaseLock(); }
      let rows;
      try { rows = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('invalid_response'); }
      if (!Array.isArray(rows)) fail('invalid_response');
      return rows;
    };
    try { return await Promise.race([operation(), timeout]); }
    catch (error) { if (error instanceof SupabaseAdapterError) throw error; fail(controller.signal.aborted ? 'timeout' : 'network_error'); }
    finally { clearTimeout(timer); controller.abort(); }
  }
  /** Call a PostgREST RPC that returns a scalar JSONB value (or null). */
  async function rpc(name, body) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new SupabaseAdapterError('timeout')); }, timeoutMs); });
    const operation = (async () => {
      const url = new URL('/rest/v1/rpc/' + name, base);
      const response = await fetchImpl(url.href, { method: 'POST', redirect: 'error', signal: controller.signal, headers: { apikey: publishableKey, Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body ?? {}) });
      if (response.status < 200 || response.status >= 300 || response.redirected) { await response.body?.cancel(); fail('http_error', response.status); }
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) fail('invalid_response');
      if (!response.body?.getReader) fail('invalid_response');
      const reader = response.body.getReader();
      const chunks = []; let size = 0;
      try {
        while (true) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > maxResponseBytes) { await reader.cancel(); fail('response_too_large'); } chunks.push(value); }
      } finally { reader.releaseLock(); }
      let parsed; try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { fail('invalid_response'); }
      return parsed;
    })();
    try { return await Promise.race([operation, timeout]); }
    catch (error) { if (error instanceof SupabaseAdapterError) throw error; fail(controller.signal.aborted ? 'timeout' : 'network_error'); }
    finally { clearTimeout(timer); controller.abort(); }
  }
  return Object.freeze({
    async listEntries({ limit = 50, cursor } = {}) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('invalid_pagination');
      const after = cursor === undefined ? undefined : id(cursor);
      const rows = await request({ order: 'id.asc', limit: String(limit + 1), ...(after ? { id: `gt.${after}` } : {}) });
      if (rows.length > limit + 1) fail('invalid_response');
      const entries = rows.map(row => decode(row));
      let previous = after;
      for (const entry of entries) { if (previous && entry.id <= previous) fail('invalid_response'); previous = entry.id; }
      const page = entries.slice(0, limit);
      return { entries: page, nextCursor: page.at(-1)?.id ?? null, hasMore: entries.length > limit ? true : null };
    },
    async getEntry(entryId) {
      const expected = id(entryId);
      const rows = await request({ id: `eq.${expected}`, limit: '2' });
      if (!rows.length) return null;
      if (rows.length !== 1) fail('invalid_response');
      const entry = decode(rows[0]); if (entry.id !== expected) fail('invalid_response'); return entry;
    },
    async createEntry(value) {
      if (!object(value) || Object.keys(value).some(key => !FIELDS.has(key))) fail('invalid_input');
      let entry; try { entry = validateEntry(value); } catch { fail('invalid_input'); }
      const rows = await request({}, { title: entry.title, body: entry.body, source_type: entry.sourceType, source_url: entry.sourceUrl, published_at: entry.publishedAt || null, topics: entry.topics, images: entry.images, content_hash: contentHash(entry) });
      if (rows.length !== 1) fail('invalid_response');
      const saved = decode(rows[0]);
      for (const key of FIELDS) if (JSON.stringify(saved[key]) !== JSON.stringify(entry[key])) fail('invalid_response');
      if (saved.revisions.length) fail('invalid_response');
      return saved;
    },
    async updateEntry(entryId, value) {
      const expected = id(entryId);
      if (!object(value) || Object.keys(value).some(key => !FIELDS.has(key))) fail('invalid_input');
      let entry; try { entry = validateEntry(value); } catch { fail('invalid_input'); }
      // Read-modify-write with optimistic concurrency on the row's updated_at,
      // so a stale editor can never silently overwrite a newer save.
      const current = await this.getEntry(expected);
      if (!current) fail('not_found', 404);
      const snapshot = { id: current.id, title: current.title, body: current.body, sourceType: current.sourceType, sourceUrl: current.sourceUrl, publishedAt: current.publishedAt, topics: current.topics, images: current.images, hash: current.hash, importedAt: current.importedAt, updatedAt: current.updatedAt };
      const changed = [...FIELDS].some(key => JSON.stringify(current[key]) !== JSON.stringify(entry[key]));
      const revisions = changed ? [...current.revisions, snapshot] : current.revisions;
      if (revisions.length > 1000) fail('revisions_limit', 409);
      const rows = await request({ id: `eq.${expected}`, updated_at: `eq.${current.updatedAt}` }, { title: entry.title, body: entry.body, source_type: entry.sourceType, source_url: entry.sourceUrl, published_at: entry.publishedAt || null, topics: entry.topics, images: entry.images, content_hash: contentHash(entry), revisions, updated_at: new Date().toISOString() }, 'PATCH');
      if (!rows.length) fail('conflict', 409);
      if (rows.length !== 1) fail('invalid_response');
      const saved = decode(rows[0]);
      for (const key of FIELDS) if (JSON.stringify(saved[key]) !== JSON.stringify(entry[key])) fail('invalid_response');
      if (saved.revisions.length !== revisions.length) fail('invalid_response');
      return saved;
    },
    async listAllEntries() {
      const all = [];
      let cursor;
      while (true) {
        const page = await this.listEntries({ limit: 100, cursor });
        all.push(...page.entries);
        if (!page.hasMore) break;
        cursor = page.nextCursor;
      }
      return all;
    },
    async previewImport(payload) {
      const values = Array.isArray(payload) ? payload : payload?.entries;
      if (!Array.isArray(values) || values.length > MAX_BATCH || !values.length) fail('invalid_input');
      const existing = await this.listAllEntries();
      const seenHashes = new Set(existing.map(duplicateKey));
      const seenUrls = new Set(existing.map(e => e.sourceUrl).filter(Boolean));
      const items = values.map((value, index) => {
        let entry; try { entry = validateEntry(value); } catch { fail('invalid_input'); }
        const key = duplicateKey(entry);
        const duplicate = seenHashes.has(key) || (entry.sourceUrl && seenUrls.has(entry.sourceUrl));
        seenHashes.add(key); if (entry.sourceUrl) seenUrls.add(entry.sourceUrl);
        return { index, status: duplicate ? 'duplicate' : 'new', entry };
      });
      return { total: items.length, accepted: items.filter(i => i.status === 'new').length, duplicates: items.filter(i => i.status === 'duplicate').length, items };
    },
    async importEntries(payload) {
      const values = Array.isArray(payload) ? payload : payload?.entries;
      if (!Array.isArray(values) || values.length > MAX_BATCH || !values.length) fail('invalid_input');
      const preview = await this.previewImport(payload);
      const restore = !Array.isArray(payload) && payload.version === 1;
      const rows = preview.items.filter(i => i.status === 'new').map(i => {
        const entry = i.entry;
        const row = { title: entry.title, body: entry.body, source_type: entry.sourceType, source_url: entry.sourceUrl, published_at: entry.publishedAt || null, topics: entry.topics, images: entry.images, content_hash: contentHash(entry) };
        if (restore) {
          const original = values[i.index];
          if (typeof original.id !== 'string' || !UUID.test(original.id)) fail('invalid_input');
          row.id = original.id.toLowerCase();
          const ts = value => { if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) fail('invalid_input'); return new Date(value).toISOString(); };
          row.imported_at = ts(original.importedAt);
          row.updated_at = ts(original.updatedAt);
          if (!Array.isArray(original.revisions) || original.revisions.length > 1000) fail('invalid_input');
          row.revisions = original.revisions.map(revision => { const fields = validateEntry(revision); return { ...fields, id: row.id, hash: contentHash(fields), importedAt: ts(revision.importedAt), updatedAt: ts(revision.updatedAt) }; });
        }
        return row;
      });
      if (!rows.length) return { imported: 0, duplicates: preview.duplicates, entries: [] };
      const inserted = await request({}, rows, 'POST');
      if (inserted.length !== rows.length) fail('invalid_response');
      const entries = inserted.map(row => decode(row));
      return { imported: entries.length, duplicates: preview.duplicates, entries };
    },
    async saveAnalysis(analysis) {
      if (!object(analysis) || analysis.kind !== 'ai-analysis' || !text(analysis.model, 200) || !Number.isFinite(Date.parse(analysis.generatedAt)) || !object(analysis.inputHashes)) fail('invalid_input');
      const inserted = await request({ select: 'id' }, { kind: 'ai-analysis', model: analysis.model, generated_at: new Date(analysis.generatedAt).toISOString(), result: analysis }, 'POST', 'library_analyses');
      if (inserted.length !== 1) fail('invalid_response');
      const analysisId = id(inserted[0].id);
      const inputs = [];
      for (const [entryId, hash] of Object.entries(analysis.inputHashes)) {
        if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) fail('invalid_input');
        inputs.push({ analysis_id: analysisId, entry_id: id(entryId), input_hash: hash });
      }
      if (inputs.length) await request({ select: 'analysis_id' }, inputs, 'POST', 'library_analysis_inputs');
      return analysisId;
    },
    async getAnalysis() {
      const rows = await request({ select: 'result', order: 'generated_at.desc', limit: '1' }, undefined, 'GET', 'library_analyses');
      if (!rows.length) return null;
      const result = rows[0]?.result;
      if (!object(result) || result.kind !== 'ai-analysis') fail('invalid_response');
      return result;
    },
    async uploadImage(value) {
      if (!object(value) || Object.keys(value).some(key => !['id', 'mime', 'data'].includes(key))) fail('invalid_input');
      const imageIdValue = imageId(value.id);
      if (!IMAGE_MIMES.has(value.mime)) fail('invalid_input');
      if (!text(value.data, 3 * 1024 * 1024) || !/^[0-9A-Za-z+/]+={0,2}$/.test(value.data)) fail('invalid_input');
      let size; try { size = Buffer.from(value.data, 'base64').length; } catch { fail('invalid_input'); }
      if (size < 1 || size > 2 * 1024 * 1024) fail('invalid_input');
      const rows = await request({ select: 'id' }, { id: imageIdValue, mime: value.mime, data: value.data, size }, 'POST', 'library_images');
      if (rows.length !== 1) fail('invalid_response');
      return { id: imageId(rows[0].id) };
    },
    async getImage(imageIdValue) {
      const expected = imageId(imageIdValue);
      const rows = await request({ select: 'id,mime,data,size', id: `eq.${expected}`, limit: '2' }, undefined, 'GET', 'library_images');
      if (!rows.length) return null;
      if (rows.length !== 1) fail('invalid_response');
      const row = rows[0];
      if (typeof row.mime !== 'string' || !IMAGE_MIMES.has(row.mime) || typeof row.data !== 'string' || !Number.isSafeInteger(row.size)) fail('invalid_response');
      return { id: imageId(row.id), mime: row.mime, data: row.data, size: row.size };
    },
    async createShare(entryId, token) {
      const expected = id(entryId);
      if (typeof token !== 'string' || !/^[0-9a-f]{32}$/i.test(token)) fail('invalid_input');
      const rows = await request({ id: `eq.${expected}`, select: 'id' }, { share_token: token.toLowerCase() }, 'PATCH');
      if (rows.length !== 1) fail('invalid_response');
      return token.toLowerCase();
    },
    async getSharedEntry(token) {
      if (typeof token !== 'string' || !/^[0-9a-f]{32}$/i.test(token)) fail('invalid_id');
      const result = await rpc('shared_entry', { p_token: token.toLowerCase() });
      if (result === null || result === undefined) return null;
      if (!object(result) || !object(result.entry)) fail('invalid_response');
      return result;
    },
    async getSharedImage(token, imageIdValue) {
      if (typeof token !== 'string' || !/^[0-9a-f]{32}$/i.test(token)) fail('invalid_id');
      const expected = imageId(imageIdValue);
      const result = await rpc('shared_image', { p_token: token.toLowerCase(), p_image_id: expected });
      if (result === null || result === undefined) return null;
      if (!object(result) || typeof result.mime !== 'string' || !IMAGE_MIMES.has(result.mime) || typeof result.data !== 'string') fail('invalid_response');
      return result;
    }
  });
}
