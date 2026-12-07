# Independent Supabase Auth verifier

`lib/supabase-auth.mjs` is a zero-dependency, opt-in module. It does not change the existing server or authenticate any request until a caller explicitly uses it.

```js
import { createSupabaseAuthVerifier } from './lib/supabase-auth.mjs';

const auth = createSupabaseAuthVerifier({
  origin: 'https://your-project.supabase.co',
  publishableKey: 'sb_publishable_example',
  fetchImpl: fetch, // optional; defaults to global fetch; injectable for tests
  timeoutMs: 10000 // optional; integer 1–10000 ms
});
const { id } = await auth.verify(accessToken);
```

Configure the trusted project origin at application setup; never take it from an incoming token or request. Only HTTPS origins and local HTTP (`localhost`, `127.0.0.1`, `[::1]`) are accepted. Credentials, query, fragment and paths other than `/` are rejected. Every verification sends GET to the fixed `/auth/v1/user` URL with the publishable `apikey`, `Authorization: Bearer <accessToken>` and JSON Accept header. Redirects are disabled and a redirected response is rejected. Injected fetch must implement the Fetch API contract, including redirect handling and AbortSignal support.

Access tokens must be nonempty, three-part base64url JWT-shaped strings, at most 16384 characters, without whitespace or header-control characters. Obvious secret/service-role credentials (including a JWT payload declaring `role: service_role`) are rejected locally. Local payload decoding is **not signature verification or authentication**: any forged user JWT must still be accepted by the trusted upstream Auth endpoint before it can produce an identity. The verifier never trusts locally supplied `sub`, email, metadata, role, or owner claims.

Only a 200 JSON object with a UUID-shaped string `id` succeeds. The output contains exactly `{ id }`, normalized to lowercase; email and private/app/user metadata are never returned. A 64 KiB byte limit applies to both declared Content-Length and actual streamed response bytes. The timeout covers fetch and body consumption together, defaults to 10 seconds, and cannot exceed 10 seconds. Cancellation is attempted on timeout, rejected responses and oversized streams. A timer also bounds injected fetch implementations that fail to settle after abort.

`SupabaseAuthError` exposes only a fixed safe message, `code` and numeric `status` (zero when unavailable). No response body, token, raw network exception or cause is attached:

- `invalid_config`, `invalid_origin`, `invalid_credentials`: setup rejected.
- `invalid_token`: malformed or obviously privileged access token; no request sent.
- `unauthorized`: upstream 401/403; status preserved without its response body.
- `upstream_error`: another non-200 status or a redirected response.
- `network_error`: fetch or body transport failure; raw exception discarded.
- `timeout`, `response_too_large`, `invalid_response`: bounded request or response validation failure.

Successful `verify()` proves only that the configured Supabase Auth endpoint currently recognizes an Auth user. It does **not** prove library ownership or grant entry access. The single-owner migration checks `private.library_owner_allowlist` through `private.is_library_owner()` and requires `owner_id = auth.uid()` in both permissive and restrictive RLS policies. Subsequent database operations must continue using the user's access token and the publishable key so those RLS checks execute. Do not convert the returned ID into a service-role request or treat any Auth user as the library owner.

This module provides no password login, token storage, refresh, session cache, admin access or server integration. Callers remain responsible for obtaining tokens and avoiding token logging. Tests use mocked fetch only: `node --test test/supabase-auth.test.mjs`; run `npm test` for the full project suite.
