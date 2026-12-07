import { randomBytes, scryptSync, timingSafeEqual, createHmac } from 'node:crypto';
export function isLoopback(host) { return ['127.0.0.1', '::1', 'localhost'].includes(host); }
export function makeAuth({ password, secret, production = false, now = Date.now }) {
  const salt = randomBytes(16), expected = scryptSync(password, salt, 32), sessions = new Map(), attempts = new Map();
  const cookieName = 'library_session', lifetime = 12 * 60 * 60 * 1000;
  const sign = token => createHmac('sha256', secret).update(token).digest('base64url');
  const cookie = (value, maxAge) => `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${production ? '; Secure' : ''}`;
  const tokenFrom = req => { const raw = (req.headers.cookie ?? '').split(';').map(s => s.trim()).find(s => s.startsWith(`${cookieName}=`))?.slice(cookieName.length+1); if (!raw) return null; const [token, mac] = raw.split('.'); const valid = sign(token || ''); if (!mac || mac.length !== valid.length || !timingSafeEqual(Buffer.from(mac), Buffer.from(valid))) return null; return token; };
  return {
    authenticated(req) { const token = tokenFrom(req), expiry = sessions.get(token); if (!expiry || expiry <= now()) { sessions.delete(token); return false; } return true; },
    login(req, password) {
      const key = req.socket.remoteAddress, time = now();
      for (const [k,v] of attempts) if (time-v.start > 15*60*1000) attempts.delete(k);
      for (const [k,v] of sessions) if (v <= time) sessions.delete(k);
      const attempt = attempts.get(key) ?? { count:0, start:time };
      if (attempt.count >= 10) return { status:429, error:'登录尝试过多，请15分钟后重试' };
      const supplied = typeof password === 'string' && password.length <= 1024 ? password : '';
      if (!timingSafeEqual(scryptSync(supplied, salt, 32), expected)) { attempt.count++; attempts.set(key,attempt); return { status:401, error:'密码错误' }; }
      attempts.delete(key); const old = tokenFrom(req); sessions.delete(old); const token = randomBytes(32).toString('base64url'); sessions.set(token,time+lifetime); return { status:200, cookie:cookie(`${token}.${sign(token)}`,lifetime/1000) };
    },
    logout(req) { sessions.delete(tokenFrom(req)); return cookie('',0); }
  };
}
