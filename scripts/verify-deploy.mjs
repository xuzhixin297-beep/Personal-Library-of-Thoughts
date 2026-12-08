// 部署验收：验证已部署的图书馆健康状态。
// 用法: node scripts/verify-deploy.mjs <LIVE_URL> [EMAIL] [PASSWORD]
//   LIVE_URL 含 base path，例: https://personal-library-of-thoughts.onrender.com/library
// 检查项：静态外壳 200；未登录访问 API 应 401；凭据给全时再核对登录与条目数。

const [live] = process.argv.slice(2);
const [email, password] = process.argv.slice(3);

if (!live) {
  console.error('用法: node scripts/verify-deploy.mjs <LIVE_URL> [EMAIL] [PASSWORD]');
  process.exit(2);
}

const base = live.replace(/\/+$/, '');
const origin = new URL(base).origin;

const get = async (path, headers = {}) => {
  const res = await fetch(`${base}${path}`, { headers });
  return { status: res.status, body: await res.text() };
};

const results = [];
const check = (name, verdict, detail) => results.push({ name, verdict, detail });

const shell = await get('/');
check('静态外壳 /', shell.status === 200 ? 'PASS' : 'FAIL', shell.status);

const unauth = await get('/api/entries');
check('未登录 /api/entries 应为 401', unauth.status === 401 ? 'PASS' : 'FAIL', unauth.status);

if (email && password) {
  const loginRes = await fetch(`${base}/api/cloud-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: origin },
    body: JSON.stringify({ email, password }),
  });
  const login = await loginRes.json().catch(() => ({}));
  check('登录', loginRes.status === 200 ? 'PASS' : 'FAIL', loginRes.status);
  if (login.accessToken) {
    const listRes = await get('/api/entries', { Authorization: `Bearer ${login.accessToken}`, Origin: origin });
    let count = '?';
    try { count = JSON.parse(listRes.body).entries?.length ?? '?'; } catch {}
    check('登录后条目数（应为 22）', count === 22 ? 'PASS' : 'FAIL', count);
  }
}

console.log('部署验收结果：');
for (const { name, verdict, detail } of results) console.log(`  ${verdict}  ${name}  (${detail})`);
process.exit(results.some(r => r.verdict === 'FAIL') ? 1 : 0);
