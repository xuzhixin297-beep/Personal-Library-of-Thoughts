import http from 'node:http';
import { readFile, writeFile, mkdir, rename } from 'node:fs/promises';
import { analyzeEntries, computeAllDimensions } from './lib/analysis.mjs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomBytes } from 'node:crypto';
import { AppError, LibraryStore, computeProfile, computeTopics } from './lib/store.mjs';
import { isLoopback, makeAuth } from './lib/auth.mjs';
import { createSupabaseAuthVerifier, SupabaseAuthError } from './lib/supabase-auth.mjs';
import { createSupabaseClient, SupabaseAdapterError } from './lib/supabase-client.mjs';
import { runtimeOptions } from './lib/runtime-config.mjs';
import { createSupabaseLogin, createSupabaseRefresh } from './lib/supabase-login.mjs';
import { fetchArticle } from './lib/fetch-article.mjs';
const root = dirname(fileURLToPath(import.meta.url));
const STATIC_FILES = new Map([['/','index.html'], ['/index.html','index.html'], ['/app.js','app.js'], ['/style.css','style.css'], ['/favicon.svg','favicon.svg'], ['/share.js','share.js']]);
const MIME = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml' };
const IMAGE_MIMES = new Set(['image/jpeg','image/png','image/webp','image/gif']);
const IMAGE_ID_RE = /^[0-9a-f]{32}$/i;
function parseImageUpload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new AppError('需要图片上传数据');
  if (typeof body.mime !== 'string' || !IMAGE_MIMES.has(body.mime)) throw new AppError('图片类型不支持（仅 jpeg/png/webp/gif）',415);
  if (typeof body.data !== 'string' || body.data.length > 3*1024*1024 || !/^[0-9A-Za-z+/]+={0,2}$/.test(body.data)) throw new AppError('图片数据无效',400);
  let buffer; try { buffer = Buffer.from(body.data,'base64'); } catch { throw new AppError('图片数据无效'); }
  if (buffer.length < 1 || buffer.length > 2*1024*1024) throw new AppError('图片超过 2MB 上限',413);
  return { mime: body.mime, buffer };
}
export async function createApp(options = {}) {
  const host = options.host ?? process.env.HOST ?? '127.0.0.1';
  const password = options.password ?? process.env.OWNER_PASSWORD;
  const secret = options.secret ?? process.env.SESSION_SECRET;
  const supabase = options.supabase === undefined ? null : createSupabaseAuthVerifier(options.supabase);
  // Snapshot the explicit configuration; requests never switch persistence sources.
  const supabaseConfig = supabase ? { ...options.supabase } : null;
  const cloudLogin = supabase ? createSupabaseLogin(supabaseConfig) : null;
  const cloudRefresh = supabase ? createSupabaseRefresh(supabaseConfig) : null;
  // Guest share reads use the publishable key as anon, never the owner's token.
  const shareClient = supabase ? createSupabaseClient({ origin:supabaseConfig.origin, publishableKey:supabaseConfig.publishableKey, accessToken:supabaseConfig.publishableKey, fetch:supabaseConfig.fetchImpl ?? globalThis.fetch, ...(supabaseConfig.timeoutMs === undefined ? {} : { timeoutMs:supabaseConfig.timeoutMs }) }) : null;
  const cloudAttempts = new Map();
  function checkOrigin(req) {
    let origin; try { origin = new URL(req.headers.origin).origin; } catch { throw new AppError('写请求需要同源 Origin',403); }
    const expected = options.origin ?? process.env.APP_ORIGIN ?? `${production ? 'https' : 'http'}://${req.headers.host}`;
    if (origin !== expected) throw new AppError('不允许跨源写入',403);
  }
  if (!supabase && !isLoopback(host) && (!password || !secret)) throw new Error('非 loopback 绑定必须配置 OWNER_PASSWORD 和 SESSION_SECRET');
  const actualPassword = supabase ? null : password || randomBytes(24).toString('base64url');
  if (!supabase && !password) (options.log ?? console.log)(`本次启动的图书馆密码：${actualPassword}`);
  const production = options.production ?? process.env.NODE_ENV === 'production';
  const basePath = (options.basePath ?? process.env.BASE_PATH ?? '/library').replace(/\/$/,'');
  if (basePath && !/^\/[a-zA-Z0-9_/-]+$/.test(basePath)) throw new Error('BASE_PATH 无效');
  const store = supabase ? null : await new LibraryStore(options.dataFile ?? process.env.DATA_FILE ?? resolve(root,'data/library.json')).load();
  const uploadDir = store ? resolve(dirname(store.file), 'uploads') : null;
  const analysisFile = store ? resolve(dirname(store.file), 'analysis.json') : null;
  let analysis = null, analyzing = false;
  if (analysisFile) {
    try { analysis = JSON.parse(await readFile(analysisFile, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  // Share tokens: token -> entryId. Cloud mode uses the share_token column + RPC;
  // local mode persists to shares.json next to the data file.
  const sharesFile = store ? resolve(dirname(store.file), 'shares.json') : null;
  const shares = new Map();
  if (sharesFile) {
    try { const raw = JSON.parse(await readFile(sharesFile, 'utf8')); if (raw && typeof raw === 'object') for (const [token, entryId] of Object.entries(raw)) if (typeof token === 'string' && typeof entryId === 'string') shares.set(token, entryId); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  async function persistShares() {
    if (!sharesFile) return;
    await mkdir(dirname(sharesFile), { recursive: true });
    const temp = `${sharesFile}.tmp`;
    await writeFile(temp, JSON.stringify(Object.fromEntries(shares), null, 2), { mode: 0o600 });
    await rename(temp, sharesFile);
  }
  function shareTokenFor(entryId) { for (const [token, id] of shares) if (id === entryId) return token; return null; }
  function sharedEntryPayload(entry) {
    const pa = analysis?.perArticle?.find(x => x.entryId === entry.id) || null;
    return { entry: { id: entry.id, title: entry.title, body: entry.body, topics: entry.topics, publishedAt: entry.publishedAt, sourceType: entry.sourceType, sourceUrl: entry.sourceUrl, images: entry.images || [] }, perArticle: pa };
  }
  const analysisConfig = options.analysisConfig ?? { endpoint:process.env.AI_ENDPOINT, apiKey:process.env.AI_API_KEY, model:process.env.AI_MODEL, timeoutMs:90000 };
  const analysisEnabled = Boolean(analysisConfig.endpoint && analysisConfig.apiKey && analysisConfig.model);
  const analysisState = () => ({ enabled:analysisEnabled, model:analysisEnabled ? analysisConfig.model : null, analyzing, analysis, stale:Boolean(analysis && Object.entries(analysis.inputHashes).some(([id,hash]) => store.entries.find(e => e.id === id)?.hash !== hash)) });
  const mergeKeyed = (prevList, nextList, key) => {
    const map = new Map();
    for (const item of [...(Array.isArray(prevList) ? prevList : []), ...(Array.isArray(nextList) ? nextList : [])]) {
      if (!item || typeof item[key] !== 'string' || !item[key]) continue;
      const k = item[key];
      const existing = map.get(k);
      if (!existing) { map.set(k, { ...item, evidence: [...(Array.isArray(item.evidence) ? item.evidence : [])] }); continue; }
      const seen = new Set((existing.evidence ?? []).map(ev => JSON.stringify([ev?.entryId, ev?.quote])));
      for (const ev of item.evidence ?? []) {
        const id = JSON.stringify([ev?.entryId, ev?.quote]);
        if (!seen.has(id)) { existing.evidence.push(ev); seen.add(id); }
      }
    }
    return [...map.values()];
  };
  const mergeEvolutions = (prevList, nextList) => {
    const map = new Map();
    for (const evo of [...(Array.isArray(prevList) ? prevList : []), ...(Array.isArray(nextList) ? nextList : [])]) {
      if (!evo || typeof evo.name !== 'string' || !evo.name) continue;
      if (!map.has(evo.name)) map.set(evo.name, { name: evo.name, stages: [] });
      const stages = map.get(evo.name).stages;
      const seen = new Set(stages.map(s => s?.entryId));
      for (const st of evo.stages ?? []) {
        if (!st || typeof st.entryId !== 'string' || seen.has(st.entryId)) continue;
        stages.push(st); seen.add(st.entryId);
      }
    }
    return [...map.values()].map(evo => ({ ...evo, stages: evo.stages.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '')) }));
  };
  async function incrementalAnalysis(all, prev, entryIds, fresh = false) {
    const prevHashes = prev?.inputHashes && typeof prev.inputHashes === 'object' ? prev.inputHashes : {};
    const needsFullText = all.filter(entry => prevHashes[entry.id] === undefined || prevHashes[entry.id] !== entry.hash);
    const explicit = (entryIds ?? []).map(id => all.find(entry => entry.id === id));
    if (explicit.some(entry => !entry)) throw new AppError('所选原文不存在');
    const fullText = [...new Map([...needsFullText, ...explicit].map(entry => [entry.id, entry])).values()];
    if (!fullText.length) throw new AppError('没有新文章需要分析；如需全量重算，请勾选需要重新阅读的原文');
    if (fullText.length > 100) throw new AppError('本次需全文阅读的原文超过100篇，请分批');
    const index = all.map(entry => ({ id: entry.id, title: entry.title, publishedAt: entry.publishedAt ?? '', sourceType: entry.sourceType ?? 'note' }));
    const result = await analyzeEntries(structuredClone(fullText), analysisConfig, { history: fresh ? null : prev, index });
    const merged = new Map();
    for (const art of [...(Array.isArray(prev?.perArticle) ? prev.perArticle : []), ...(Array.isArray(result.perArticle) ? result.perArticle : [])]) {
      if (art && typeof art.entryId === 'string') merged.set(art.entryId, art);
    }
    result.perArticle = [...merged.values()].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? ''));
    Object.assign(result, computeAllDimensions(result.perArticle));
    if (fresh && prev) {
      for (const key of ['summary','topics','profile','changes','blindSpots','relations','system','evolutions']) result[key] = prev[key];
    } else {
      result.topics = mergeKeyed(prev?.topics, result.topics, 'name');
      result.profile = mergeKeyed(prev?.profile, result.profile, 'claim');
      result.changes = mergeKeyed(prev?.changes, result.changes, 'claim');
      result.blindSpots = mergeKeyed(prev?.blindSpots, result.blindSpots, 'claim');
      result.relations = mergeKeyed(prev?.relations, result.relations, 'claim');
      result.system = mergeKeyed(prev?.system, result.system, 'claim');
      result.evolutions = mergeEvolutions(prev?.evolutions, result.evolutions);
    }
    result.inputHashes = { ...prevHashes, ...result.inputHashes };
    return result;
  }
  const auth = supabase ? null : makeAuth({ password:actualPassword, secret:secret || randomBytes(32).toString('hex'), production });
  const send = (res, status, data, headers = {}) => { res.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', ...headers }); res.end(JSON.stringify(data)); };
  async function json(req) {
    if (!(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) throw new AppError('需要 application/json',415);
    const chunks = []; let size = 0;
    await new Promise((resolve, reject) => {
      req.on('data', chunk => { size += chunk.length; if (size <= 5*1024*1024) chunks.push(chunk); });
      req.on('end', resolve); req.on('error', reject);
    });
    if (size > 5*1024*1024) throw new AppError('JSON 请求超过5MB上限',413);
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new AppError('JSON 格式无效'); }
  }
  const server = http.createServer(async (req,res) => {
    res.setHeader('Cache-Control','no-store'); res.setHeader('X-Content-Type-Options','nosniff'); res.setHeader('Referrer-Policy','no-referrer'); res.setHeader('X-Frame-Options','DENY'); res.setHeader('X-Robots-Tag','noindex, nofollow');
    res.setHeader('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      const url = new URL(req.url,'http://localhost'); let path = url.pathname;
      if (basePath && (path === basePath || path.startsWith(`${basePath}/`))) path = path.slice(basePath.length) || '/';
      if (path === '/api' || path.startsWith('/api/')) {
        if (supabase) {
          if (path === '/api/cloud-login' && req.method === 'POST') {
            checkOrigin(req);
            const now = Date.now();
            for (const [key, attempt] of cloudAttempts) if (attempt.until <= now) cloudAttempts.delete(key);
            const address = req.socket.remoteAddress;
            const attempt = cloudAttempts.get(address) ?? { count:0, until:now + 15*60*1000 };
            cloudAttempts.set(address, attempt);
            if (attempt.count >= 10) return send(res,429,{ error:'登录未完成，请稍后重试' });
            attempt.count++;
            try { return send(res,200,await cloudLogin(await json(req))); }
            catch (error) {
              const status = error instanceof SupabaseAuthError ? error.code === 'timeout' ? 504 : ['invalid_token','unauthorized'].includes(error.code) ? 401 : error.code === 'invalid_input' ? 400 : 502 : error instanceof AppError ? error.status : 502;
              return send(res,status,{ error:'登录未完成，请检查凭据或稍后重试' });
            }
          }
          if (path === '/api/cloud-refresh' && req.method === 'POST') {
            checkOrigin(req);
            try { return send(res,200,await cloudRefresh(await json(req))); }
            catch (error) {
              const status = error instanceof SupabaseAuthError ? error.code === 'timeout' ? 504 : ['invalid_token','unauthorized'].includes(error.code) ? 401 : error.code === 'invalid_input' ? 400 : 502 : 502;
              return send(res,status,{ error:'会话刷新失败，请重新登录' });
            }
          }
          const shareRead = /^\/api\/share\/([0-9a-f]{32})$/i.exec(path);
          if (shareRead && req.method === 'GET') {
            const payload = await shareClient.getSharedEntry(shareRead[1]);
            if (!payload) throw new AppError('分享不存在或已失效',404);
            return send(res,200,payload);
          }
          const shareImage = /^\/api\/share\/([0-9a-f]{32})\/image\/([0-9a-f]{32})$/i.exec(path);
          if (shareImage && req.method === 'GET') {
            const image = await shareClient.getSharedImage(shareImage[1], shareImage[2]);
            if (!image) throw new AppError('图片不存在或未分享',404);
            res.writeHead(200,{ 'Content-Type':image.mime, 'Cache-Control':'private, max-age=3600' });
            return res.end(Buffer.from(image.data,'base64'));
          }
          const session = path === '/api/session' && req.method === 'GET';
          const authorization = req.headers.authorization;
          if (!authorization && session) return send(res,200,{ authenticated:false, mode:'supabase' });
          const match = typeof authorization === 'string' && /^Bearer ([^\s]+)$/i.exec(authorization);
          if (!match) throw new AppError('需要有效 Bearer token',401);
          const token = match[1];
          await supabase.verify(token);
          if (session) return send(res,200,{ authenticated:true, mode:'supabase' });
          const client = createSupabaseClient({ origin:supabaseConfig.origin, publishableKey:supabaseConfig.publishableKey, accessToken:token, fetch:supabaseConfig.fetchImpl ?? globalThis.fetch, ...(supabaseConfig.timeoutMs === undefined ? {} : { timeoutMs:supabaseConfig.timeoutMs }) });
          if (path === '/api/shares' && req.method === 'POST') {
            checkOrigin(req);
            const body = await json(req);
            const entryId = typeof body?.entryId === 'string' ? body.entryId : '';
            const shareToken = randomBytes(16).toString('hex');
            await client.createShare(entryId, shareToken);
            return send(res,200,{ token:shareToken, path:`${basePath}/s/${shareToken}` });
          }
          if (path === '/api/images' && req.method === 'POST') {
            checkOrigin(req);
            const body = await json(req);
            const { mime, buffer } = parseImageUpload(body);
            const id = randomBytes(16).toString('hex');
            await client.uploadImage({ id, mime, data: buffer.toString('base64') });
            return send(res,201,{ id, mime, size: buffer.length });
          }
          if (/^\/api\/images\/[^/]+$/.test(path) && req.method === 'GET') {
            const image = await client.getImage(path.split('/').pop());
            if (!image) throw new AppError('图片不存在或不可见',404);
            res.writeHead(200,{ 'Content-Type':image.mime, 'Cache-Control':'private, max-age=3600' });
            return res.end(Buffer.from(image.data,'base64'));
          }
          if (path === '/api/fetch-url' && req.method === 'POST') {
            checkOrigin(req);
            const body = await json(req);
            if (typeof body?.url !== 'string' || !body.url.trim()) throw new AppError('需要提供原文链接');
            return send(res,200,await fetchArticle(body.url.trim()));
          }
          if (path === '/api/entries' && req.method === 'GET') {
            const limit = url.searchParams.has('limit') ? Number(url.searchParams.get('limit')) : undefined;
            const cursor = url.searchParams.has('cursor') ? url.searchParams.get('cursor') : undefined;
            return send(res,200,await client.listEntries({ limit, cursor }));
          }
          if (/^\/api\/entries\/[^/]+$/.test(path) && req.method === 'GET') {
            const entry = await client.getEntry(path.split('/').pop());
            if (!entry) throw new AppError('原文不存在或不可见',404);
            return send(res,200,{ entry });
          }
          if (path === '/api/entries' && req.method === 'POST') {
            let origin; try { origin = new URL(req.headers.origin).origin; } catch { throw new AppError('写请求需要同源 Origin',403); }
            const expected = options.origin ?? process.env.APP_ORIGIN ?? `${production ? 'https' : 'http'}://${req.headers.host}`;
            if (origin !== expected) throw new AppError('不允许跨源写入',403);
            return send(res,201,{ entry:await client.createEntry(await json(req)) });
          }
          if (/^\/api\/entries\/[^/]+$/.test(path) && req.method === 'PUT') {
            checkOrigin(req);
            return send(res,200,{ entry:await client.updateEntry(path.split('/').pop(),await json(req)) });
          }
          if (path === '/api/import/preview' && req.method === 'POST') { checkOrigin(req); return send(res,200,await client.previewImport(await json(req))); }
          if (path === '/api/import' && req.method === 'POST') { checkOrigin(req); return send(res,200,await client.importEntries(await json(req))); }
          if (path === '/api/export' && req.method === 'GET') return send(res,200,{ version:1, exportedAt:new Date().toISOString(), entries:await client.listAllEntries() },{ 'Content-Disposition':'attachment; filename="library-export.json"' });
          if (path === '/api/topics' && req.method === 'GET') return send(res,200,{ topics:computeTopics(await client.listAllEntries()) });
          if (path === '/api/topics/rename' && req.method === 'POST') {
            checkOrigin(req);
            const body = await json(req);
            const from = typeof body?.from === 'string' ? body.from.trim() : '';
            const to = typeof body?.to === 'string' ? body.to.trim() : '';
            if (!from || !to || from.length > 60 || to.length > 60 || from === to) throw new AppError('主题名需为1至60字符且新旧不同');
            let affected = 0;
            for (const entry of await client.listAllEntries()) {
              if (!entry.topics.includes(from)) continue;
              const topics = [...new Set(entry.topics.map(name => name === from ? to : name))];
              await client.updateEntry(entry.id,{ title:entry.title, body:entry.body, sourceType:entry.sourceType, sourceUrl:entry.sourceUrl, publishedAt:entry.publishedAt, topics });
              affected++;
            }
            return send(res,200,{ from, to, affected });
          }
          if (path === '/api/profile' && req.method === 'GET') return send(res,200,computeProfile(await client.listAllEntries()));
          if (path === '/api/analysis' && req.method === 'GET') {
            const entries = await client.listAllEntries();
            const analysis = await client.getAnalysis();
            return send(res,200,{ enabled:analysisEnabled, model:analysisEnabled ? analysisConfig.model : null, analyzing, analysis, stale:Boolean(analysis && Object.entries(analysis.inputHashes).some(([id,hash]) => entries.find(e => e.id === id)?.hash !== hash)) });
          }
          if (path === '/api/analysis' && req.method === 'POST') {
            if (!analysisEnabled) throw new AppError('尚未配置 AI 服务，原文不会发送至外部',503);
            if (analyzing) throw new AppError('分析正在进行，请稍后查看',409);
            const body = await json(req);
            if (body?.consent !== true) throw new AppError('需要明确同意将原文发送至已配置的 AI 服务');
            const all = await client.listAllEntries();
            const prev = await client.getAnalysis();
            analyzing = true;
            try {
              const result = await incrementalAnalysis(all, prev, Array.isArray(body?.entryIds) ? body.entryIds : [], body?.fresh === true);
              await client.saveAnalysis(result);
              return send(res,200,{ enabled:true, model:analysisConfig.model, analyzing:false, analysis:result, stale:false });
            } finally { analyzing = false; }
          }
          throw new AppError('Supabase 模式暂不支持此 API',501);
        }
        if (!['GET','POST','PUT'].includes(req.method)) throw new AppError('不支持的方法',405);
        if (path.startsWith('/api/share/') && req.method === 'GET') {
          const m = /^\/api\/share\/([0-9a-f]{32})(?:\/image\/([0-9a-f]{32}))?$/i.exec(path);
          if (!m) throw new AppError('分享不存在或已失效',404);
          const [, shareToken, imageId] = m;
          const entryId = shares.get(shareToken.toLowerCase());
          const entry = entryId ? store.entries.find(item => item.id === entryId) : null;
          if (!entry) throw new AppError('分享不存在或已失效',404);
          if (imageId) {
            if (!(entry.images || []).includes(imageId)) throw new AppError('图片不存在或未分享',404);
            const file = resolve(uploadDir, imageId);
            let buffer, meta;
            try { buffer = await readFile(file); meta = JSON.parse(await readFile(`${file}.meta.json`,'utf8')); } catch (error) { if (error.code === 'ENOENT') throw new AppError('图片不存在或未分享',404); throw error; }
            res.writeHead(200,{ 'Content-Type':meta.mime, 'Cache-Control':'private, max-age=3600' });
            return res.end(buffer);
          }
          return send(res,200,sharedEntryPayload(entry));
        }
        if (!['/api/session','/api/login'].includes(path) && !auth.authenticated(req)) throw new AppError('请先登录',401);
        if (req.method !== 'GET') {
          let origin; try { origin = new URL(req.headers.origin).origin; } catch { throw new AppError('写请求需要同源 Origin',403); }
          const expected = options.origin ?? process.env.APP_ORIGIN ?? `${production ? 'https' : 'http'}://${req.headers.host}`;
          if (origin !== expected) throw new AppError('不允许跨源写入',403);
        }
        if (path === '/api/shares' && req.method === 'POST') {
          const body = await json(req);
          const entry = store.entries.find(item => item.id === body?.entryId);
          if (!entry) throw new AppError('原文不存在',404);
          let shareToken = shareTokenFor(entry.id);
          if (!shareToken) { shareToken = randomBytes(16).toString('hex'); shares.set(shareToken, entry.id); await persistShares(); }
          return send(res,200,{ token:shareToken, path:`${basePath}/s/${shareToken}` });
        }
        if (path === '/api/images' && req.method === 'POST') {
          const body = await json(req);
          const { mime, buffer } = parseImageUpload(body);
          const id = randomBytes(16).toString('hex');
          await mkdir(uploadDir,{recursive:true});
          await writeFile(resolve(uploadDir,id),buffer,{mode:0o600});
          await writeFile(resolve(uploadDir,`${id}.meta.json`),JSON.stringify({mime}),{mode:0o600});
          return send(res,201,{ id, mime, size: buffer.length });
        }
        if (/^\/api\/images\/[^/]+$/.test(path) && req.method === 'GET') {
          const id = path.split('/').pop();
          if (!IMAGE_ID_RE.test(id)) throw new AppError('图片不存在',404);
          const file = resolve(uploadDir,id);
          let buffer, meta;
          try { buffer = await readFile(file); meta = JSON.parse(await readFile(`${file}.meta.json`,'utf8')); } catch (error) { if (error.code === 'ENOENT') throw new AppError('图片不存在',404); throw error; }
          res.writeHead(200,{ 'Content-Type':meta.mime, 'Cache-Control':'private, max-age=3600' });
          return res.end(buffer);
        }
        if (path === '/api/fetch-url' && req.method === 'POST') {
          const body = await json(req);
          if (typeof body?.url !== 'string' || !body.url.trim()) throw new AppError('需要提供原文链接');
          return send(res,200,await fetchArticle(body.url.trim()));
        }
        if (path === '/api/session' && req.method === 'GET') return send(res,200,{ authenticated:auth.authenticated(req) });
        if (path === '/api/login' && req.method === 'POST') { const body = await json(req); const result = auth.login(req,body?.password); return send(res,result.status,result.error ? { error:result.error } : { authenticated:true },result.cookie ? { 'Set-Cookie':result.cookie } : {}); }
        if (path === '/api/logout' && req.method === 'POST') return send(res,200,{ authenticated:false },{ 'Set-Cookie':auth.logout(req) });
        if (path === '/api/entries' && req.method === 'GET') return send(res,200,{ entries:store.entries });
        if (path === '/api/entries' && req.method === 'POST') return send(res,201,{ entry:await store.add(await json(req)) });
        if (/^\/api\/entries\/[^/]+$/.test(path) && req.method === 'PUT') return send(res,200,{ entry:await store.update(decodeURIComponent(path.split('/').pop()),await json(req)) });
        if (path === '/api/import/preview' && req.method === 'POST') return send(res,200,store.preview(await json(req)));
        if (path === '/api/import' && req.method === 'POST') return send(res,200,await store.import(await json(req)));
        if (path === '/api/export' && req.method === 'GET') return send(res,200,{ version:1, exportedAt:new Date().toISOString(), entries:store.entries },{ 'Content-Disposition':'attachment; filename="library-export.json"' });
        if (path === '/api/topics' && req.method === 'GET') return send(res,200,{ topics:store.topics() });
        if (path === '/api/topics/rename' && req.method === 'POST') { const body = await json(req); return send(res,200,await store.renameTopic(body?.from, body?.to)); }
        if (path === '/api/profile' && req.method === 'GET') return send(res,200,store.profile());
        if (path === '/api/analysis' && req.method === 'GET') return send(res,200,analysisState());
        if (path === '/api/analysis' && req.method === 'POST') {
          if (!analysisEnabled) throw new AppError('尚未配置 AI 服务，原文不会发送至外部',503);
          if (analyzing) throw new AppError('分析正在进行，请稍后查看',409);
          const body = await json(req);
          if (body?.consent !== true) throw new AppError('需要明确同意将原文发送至已配置的 AI 服务');
          analyzing = true;
          try {
            const result = await incrementalAnalysis(store.entries, analysis, Array.isArray(body?.entryIds) ? body.entryIds : [], body?.fresh === true);
            await mkdir(dirname(analysisFile),{recursive:true});
            const temp = `${analysisFile}.tmp`; await writeFile(temp,JSON.stringify(result,null,2),{mode:0o600}); await rename(temp,analysisFile);
            analysis = result; analyzing = false; return send(res,200,analysisState());
          } finally { analyzing = false; }
        }
        throw new AppError('API 不存在',404);
      }
      if (/^\/s\/[0-9a-f]{32}$/i.test(path) && ['GET','HEAD'].includes(req.method)) {
        let content;
        try { content = await readFile(resolve(root,'public','share.html'),'utf8'); } catch (e) { if (e.code === 'ENOENT') throw new AppError('文件不存在',404); throw e; }
        content = content.replaceAll('__BASE__', basePath || '');
        res.writeHead(200,{ 'Content-Type':'text/html; charset=utf-8' });
        return res.end(req.method === 'HEAD' ? undefined : content);
      }
      if (!['GET','HEAD'].includes(req.method) || !STATIC_FILES.has(path)) throw new AppError('文件不存在',404);
      if (basePath && url.pathname === basePath) { res.writeHead(308,{ Location:`${basePath}/` }); return res.end(); }
      const name = STATIC_FILES.get(path); let content;
      try { content = await readFile(resolve(root,'public',name)); } catch (e) { if (e.code === 'ENOENT') throw new AppError('文件不存在',404); throw e; }
      const extension = name.slice(name.lastIndexOf('.')); res.writeHead(200,{ 'Content-Type':MIME[extension] }); res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (res.headersSent) return res.end();
      if (error instanceof SupabaseAuthError || error instanceof SupabaseAdapterError) {
        const invalid = ['invalid_input','invalid_id','invalid_pagination'].includes(error.code);
        const status = error.code === 'timeout' ? 504 : error.code === 'invalid_token' ? 401 : error.code === 'not_found' ? 404 : error.code === 'conflict' || error.code === 'revisions_limit' ? 409 : [401,403].includes(error.status) ? error.status : invalid ? 400 : 502;
        const message = { 400:'请求参数无效', 401:'Bearer token 无效或已过期', 403:'请求被远端权限策略拒绝', 404:'原文不存在或不可见', 409:'原文已被修改，请刷新后重试', 502:'Supabase 服务响应异常', 504:'Supabase 服务请求超时' }[status];
        return send(res,status,{ error:message });
      }
      send(res,error instanceof AppError ? error.status : 500,{ error:error instanceof AppError ? error.message : '服务内部错误' });
    }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return { server, store, host, basePath };
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const app = await createApp(runtimeOptions()); const port = Number(process.env.PORT || 3000);
  app.server.listen(port,app.host,() => console.log(`图书馆已启动：http://${app.host}:${port}${app.basePath}/`));
}
