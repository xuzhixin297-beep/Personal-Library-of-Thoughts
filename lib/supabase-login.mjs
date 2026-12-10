import { createSupabaseAuthVerifier, SupabaseAuthError } from './supabase-auth.mjs';
const fail = (code, status = 0) => { throw new SupabaseAuthError(code, status); };
const cancel = body => { try { Promise.resolve(body?.cancel()).catch(() => {}); } catch {} };

/** Password exchange has one total deadline, including the independent user verification. */
export function createSupabaseLogin(config) {
  createSupabaseAuthVerifier(config); // Reuse the strict origin/key/config boundary.
  const { origin, publishableKey, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = config;
  const endpoint = new URL('/auth/v1/token?grant_type=password', origin).href;
  return async function login(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['email', 'password'].includes(k)) || typeof body.email !== 'string' || !body.email.trim() || body.email.length > 320 || typeof body.password !== 'string' || !body.password || body.password.length > 4096) fail('invalid_input');
    const controller = new AbortController();
    let timer;
    const deadline = Date.now() + timeoutMs;
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new SupabaseAuthError('timeout')); }, timeoutMs); });
    const operation = async () => {
      const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'error', signal: controller.signal, headers: { apikey: publishableKey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ email: body.email.trim(), password: body.password }) });
      const invalid = (code, status) => { cancel(response.body); fail(code, status); };
      if (controller.signal.aborted) invalid('timeout');
      if (response.redirected || response.status !== 200) invalid([400, 401, 403].includes(response.status) ? 'invalid_token' : 'upstream_error');
      if (!/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') ?? '')) invalid('invalid_response');
      const length = response.headers.get('content-length');
      if (length !== null && (!/^\d+$/.test(length) || Number(length) > 65536)) invalid('response_too_large');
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
          if (size > 65536) { cancel(reader); fail('response_too_large'); }
          chunks.push(value);
        }
      } finally { controller.signal.removeEventListener('abort', abort); reader.releaseLock(); }
      let data;
      try { data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); } catch { fail('invalid_response'); }
      if (!data || typeof data.access_token !== 'string' || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1) fail('invalid_response');
      const remaining = deadline - Date.now();
      if (remaining < 1) fail('timeout');
      const user = await createSupabaseAuthVerifier({ ...config, timeoutMs: remaining, fetchImpl: (url, init) => fetchImpl(url, { ...init, signal: controller.signal }) }).verify(data.access_token);
      return { accessToken: data.access_token, refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : null, expiresIn: data.expires_in, user: { id: user.id } };
    };
    try { return await Promise.race([operation(), timeout]); }
    catch (error) { if (error instanceof SupabaseAuthError) throw error; fail(controller.signal.aborted ? 'timeout' : 'network_error'); }
    finally { clearTimeout(timer); controller.abort(); }
  };
}

/** Exchange a refresh token for a new access token (same strict origin/key boundary). */
export function createSupabaseRefresh(config) {
  createSupabaseAuthVerifier(config); // Reuse the strict origin/key/config boundary.
  const { origin, publishableKey, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = config;
  const endpoint = new URL('/auth/v1/token?grant_type=refresh_token', origin).href;
  return async function refresh(body) {
    const refreshToken = body?.refreshToken;
    if (typeof refreshToken !== 'string' || !refreshToken || refreshToken.length > 8192) fail('invalid_input');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(endpoint, { method: 'POST', redirect: 'error', signal: controller.signal, headers: { apikey: publishableKey, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify({ refresh_token: refreshToken }) });
      if (response.redirected || response.status !== 200) fail([400, 401, 403].includes(response.status) ? 'invalid_token' : 'upstream_error');
      const data = await response.json().catch(() => null);
      if (!data || typeof data.access_token !== 'string' || !Number.isSafeInteger(data.expires_in) || data.expires_in < 1) fail('invalid_response');
      return { accessToken: data.access_token, refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : refreshToken, expiresIn: data.expires_in };
    } catch (error) {
      if (error instanceof SupabaseAuthError) throw error;
      fail(controller.signal.aborted ? 'timeout' : 'network_error');
    } finally { clearTimeout(timer); }
  };
}
