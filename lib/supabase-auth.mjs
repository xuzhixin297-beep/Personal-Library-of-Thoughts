const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_BYTES = 64 * 1024;
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export class SupabaseAuthError extends Error {
  constructor(code, status = 0) { super(`Supabase auth: ${code}`); this.name = 'SupabaseAuthError'; this.code = code; this.status = status; }
}
const fail = (code, status) => { throw new SupabaseAuthError(code, status); };
function rejectAdmin(value, code) {
  if (/^(sb_secret_|service_role)/i.test(value)) fail(code);
  const parts = value.split('.');
  if (parts.length === 3) {
    let payload;
    try { payload = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return; }
    // This untrusted decode rejects obvious privileged credentials; it authenticates nothing.
    if (payload?.role === 'service_role') fail(code);
  }
}
function cancel(body) { try { Promise.resolve(body?.cancel()).catch(() => {}); } catch {} }

/** Proves an Auth user identity only. Library ownership remains a database RLS decision. */
export function createSupabaseAuthVerifier(options = {}) {
  if (!object(options) || Object.keys(options).some(key => !['origin', 'publishableKey', 'fetchImpl', 'timeoutMs'].includes(key))) fail('invalid_config');
  const { origin, publishableKey, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = options;
  let base;
  if (typeof origin !== 'string') fail('invalid_origin');
  try { base = new URL(origin); } catch { fail('invalid_origin'); }
  if (base.username || base.password || base.search || base.hash || base.pathname !== '/' || !(base.protocol === 'https:' || (base.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname)))) fail('invalid_origin');
  if (typeof publishableKey !== 'string' || publishableKey.length > 16384 || !/^sb_publishable_[A-Za-z0-9_-]+$/.test(publishableKey)) fail('invalid_credentials');
  rejectAdmin(publishableKey, 'invalid_credentials');
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 10000) fail('invalid_config');
  const url = new URL('/auth/v1/user', base).href;
  return Object.freeze({
    async verify(accessToken) {
      if (typeof accessToken !== 'string' || accessToken.length > 16384) fail('invalid_token');
      rejectAdmin(accessToken, 'invalid_token');
      if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(accessToken)) fail('invalid_token');
      const controller = new AbortController();
      let timer;
      const timeout = new Promise((_, reject) => { timer = setTimeout(() => { reject(new SupabaseAuthError('timeout')); controller.abort(); }, timeoutMs); });
      const operation = async () => {
        const response = await fetchImpl(url, { method: 'GET', redirect: 'error', signal: controller.signal, headers: { apikey: publishableKey, Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } });
        if (controller.signal.aborted) { cancel(response.body); fail('timeout'); }
        if (response.redirected || response.status !== 200) {
          cancel(response.body);
          if (response.status === 401 || response.status === 403) fail('unauthorized', response.status);
          fail('upstream_error', response.status);
        }
        const invalid = code => { cancel(response.body); fail(code); };
        if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) invalid('invalid_response');
        const length = response.headers.get('content-length');
        if (length !== null && (!/^\d+$/.test(length) || Number(length) > MAX_BYTES)) invalid('response_too_large');
        if (!response.body?.getReader) invalid('invalid_response');
        const reader = response.body.getReader();
        const abort = () => cancel(reader);
        controller.signal.addEventListener('abort', abort, { once: true });
        const chunks = []; let size = 0;
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (controller.signal.aborted) fail('timeout');
            if (done) break;
            size += value.byteLength;
            if (size > MAX_BYTES) { cancel(reader); fail('response_too_large'); }
            chunks.push(value);
          }
        } finally { controller.signal.removeEventListener('abort', abort); reader.releaseLock(); }
        let user;
        try { user = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('invalid_response'); }
        if (!object(user) || typeof user.id !== 'string' || !UUID.test(user.id)) fail('invalid_response');
        return { id: user.id.toLowerCase() };
      };
      try { return await Promise.race([operation(), timeout]); }
      catch (error) { if (error instanceof SupabaseAuthError) throw error; fail(controller.signal.aborted ? 'timeout' : 'network_error'); }
      finally { clearTimeout(timer); controller.abort(); }
    }
  });
}
