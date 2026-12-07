// One-time deploy helper: push the local archive (data/library.json) into the live cloud.
// Run AFTER Render is deployed and the Supabase owner is allowlisted.
//
//   node scripts/migrate-to-cloud.mjs <LIVE_URL> <EMAIL> <PASSWORD>
//
// LIVE_URL includes the base path, e.g. https://your-app.onrender.com/library
// EMAIL/PASSWORD are the Supabase Auth owner credentials created in step 2 of the deploy.
import { readFile } from 'node:fs/promises';

const [, , liveUrl, email, password] = process.argv;
if (!liveUrl || !email || !password) {
  console.error('用法: node scripts/migrate-to-cloud.mjs <LIVE_URL> <EMAIL> <PASSWORD>');
  process.exit(2);
}
const base = liveUrl.replace(/\/+$/, '');
const origin = new URL(base).origin;
const api = async (path, { method = 'GET', token, body } = {}) => {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Origin: origin, ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => null);
  return { status: res.status, data };
};

const local = JSON.parse(await readFile('data/library.json', 'utf8'));
if (local.version !== 1 || !Array.isArray(local.entries)) {
  console.error('本地数据格式不支持（期望 {version:1, entries:[…]}）');
  process.exit(1);
}
console.log(`本地条目 ${local.entries.length} 篇`);

const login = await api('cloud-login', { method: 'POST', body: { email, password } });
if (login.status !== 200) { console.error('登录失败', login.status, login.data); process.exit(1); }
const token = login.data.accessToken;
console.log('登录成功');

const imported = await api('import', { method: 'POST', token, body: { version: 1, entries: local.entries } });
console.log('导入结果', imported.status, JSON.stringify(imported.data));
if (imported.status !== 200 || imported.data?.imported !== local.entries.length) process.exit(1);
