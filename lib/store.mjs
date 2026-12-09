import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export class AppError extends Error { constructor(message, status = 400) { super(message); this.status = status; } }
export const MAX_BATCH = 500;
export function validateEntry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new AppError('条目必须是对象');
  const text = (key, max, required = false) => {
    const v = value[key] ?? '';
    if (typeof v !== 'string' || v.length > max || (required && !v.trim())) throw new AppError(`${key} 格式或长度无效`);
    return v.trim();
  };
  const title = text('title', 300, true), body = text('body', 200000, true);
  const sourceType = value.sourceType ?? 'note';
  if (!['wechat', 'moments', 'note'].includes(sourceType)) throw new AppError('sourceType 无效');
  const sourceUrl = text('sourceUrl', 2048);
  if (sourceUrl) { let url; try { url = new URL(sourceUrl); } catch { throw new AppError('来源 URL 无效'); } if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new AppError('来源 URL 必须是 HTTP(S) 且不含凭据'); }
  const publishedAt = text('publishedAt', 10);
  if (publishedAt && (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) || !Number.isFinite(Date.parse(`${publishedAt}T00:00:00Z`)) || new Date(`${publishedAt}T00:00:00Z`).toISOString().slice(0, 10) !== publishedAt)) throw new AppError('发布日期必须是有效的 YYYY-MM-DD 或空字符串');
  const topics = value.topics ?? [];
  if (!Array.isArray(topics) || topics.length > 30 || topics.some(t => typeof t !== 'string' || !t.trim() || t.length > 60)) throw new AppError('topics 必须是最多30项的非空字符串数组');
  const images = value.images ?? [];
  if (!Array.isArray(images) || images.length > 9 || images.some(i => typeof i !== 'string' || !/^[0-9a-f]{32}$/i.test(i))) throw new AppError('images 必须是最多9项的图片标识数组');
  return { title, body, sourceType, sourceUrl, publishedAt, topics: [...new Set(topics.map(t => t.trim()))], images: [...new Set(images.map(i => i.toLowerCase()))] };
}
export function contentHash(entry) { return createHash('sha256').update(entry.body.normalize('NFC').replace(/\s+/gu, ' ').trim()).digest('hex'); }
// Moments are dated events; identical words on separate days are separate records.
export function duplicateKey(entry) { return entry.sourceType === 'moments' ? JSON.stringify(['moments',entry.publishedAt,contentHash(entry)]) : contentHash(entry); }
// Pure aggregations over a plain entries array, shared by the file-backed store and the Supabase cloud mode.
export function computeTopics(entries) { const counts = new Map(); for (const entry of entries) for (const name of entry.topics) counts.set(name, (counts.get(name) ?? 0) + 1); return [...counts].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)); }
export function computeEvolution(entries) { const yearly = new Map(); for (const entry of entries) { if (!entry.publishedAt) continue; const year = entry.publishedAt.slice(0, 4); for (const name of entry.topics) { if (!yearly.has(name)) yearly.set(name, new Map()); const counts = yearly.get(name); counts.set(year, (counts.get(year) ?? 0) + 1); } } return [...yearly.entries()].map(([name, counts]) => { const years = [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([year, count]) => ({ year, count })); return { name, firstYear: years[0].year, lastYear: years[years.length - 1].year, total: years.reduce((sum, y) => sum + y.count, 0), years }; }).sort((a, b) => b.lastYear.localeCompare(a.lastYear) || b.total - a.total || a.name.localeCompare(b.name)); }
export function computeProfile(entries) { return { kind: 'topic-statistics', disclaimer: '仅根据已归档原文的人工主题标签统计，不是人格结论、心理诊断或 AI 推断；资料覆盖不代表完整人生经历。', entryCount: entries.length, datedEntryCount: entries.filter(e => e.publishedAt).length, evolution: computeEvolution(entries), topics: computeTopics(entries).map(t => ({ ...t, evidence: entries.filter(e => e.topics.includes(t.name)).slice(0,20).map(e => ({ entryId:e.id, title:e.title, publishedAt:e.publishedAt, quote:e.body.slice(0,160) })) })) }; }
export class LibraryStore {
  constructor(file) { this.file = file; this.entries = []; this.queue = Promise.resolve(); }
  async load() { try { const data = JSON.parse(await readFile(this.file, 'utf8')); if (data.version !== 1 || !Array.isArray(data.entries)) throw new Error('不支持的数据格式'); this.entries = data.entries; } catch (e) { if (e.code !== 'ENOENT') throw e; } return this; }
  async transaction(fn) {
    const task = this.queue.then(async () => { const before = structuredClone(this.entries); try { const result = fn(); await mkdir(dirname(this.file), { recursive: true }); const temp = `${this.file}.${randomUUID()}.tmp`; await writeFile(temp, JSON.stringify({ version: 1, entries: this.entries }, null, 2), { mode: 0o600 }); await rename(temp, this.file); return result; } catch (e) { this.entries = before; throw e; } });
    this.queue = task.catch(() => {}); return task;
  }
  duplicate(entry, exceptId) { const key = duplicateKey(entry); return this.entries.find(e => e.id !== exceptId && (duplicateKey(e) === key || (entry.sourceUrl && e.sourceUrl === entry.sourceUrl))); }
  make(entry) { const now = new Date().toISOString(); return { ...entry, id: randomUUID(), hash: contentHash(entry), importedAt: now, updatedAt: now, revisions: [] }; }
  async add(value) { const entry = validateEntry(value); return this.transaction(() => { if (this.duplicate(entry)) throw new AppError('条目已存在', 409); const saved = this.make(entry); this.entries.push(saved); return saved; }); }
  async update(id, value) { const entry = validateEntry(value); return this.transaction(() => { const index = this.entries.findIndex(e => e.id === id); if (index < 0) throw new AppError('条目不存在', 404); if (this.duplicate(entry, id)) throw new AppError('条目已存在', 409); const old = this.entries[index]; const { revisions, ...snapshot } = old; const changed = ['title','body','sourceType','sourceUrl','publishedAt','topics','images'].some(k => JSON.stringify(old[k]) !== JSON.stringify(entry[k])); const saved = { ...old, ...entry, hash: contentHash(entry), updatedAt: new Date().toISOString(), revisions: changed ? [...revisions, snapshot] : revisions }; this.entries[index] = saved; return saved; }); }
  preview(payload) {
    const values = Array.isArray(payload) ? payload : payload?.entries;
    if (!Array.isArray(values) || values.length > MAX_BATCH || !values.length) throw new AppError(`导入需要1至${MAX_BATCH}个条目`);
    const seenHashes = new Set(this.entries.map(duplicateKey)), seenUrls = new Set(this.entries.map(e => e.sourceUrl).filter(Boolean));
    const items = values.map((value, index) => { const entry = validateEntry(value), hash = duplicateKey(entry); const duplicate = seenHashes.has(hash) || (entry.sourceUrl && seenUrls.has(entry.sourceUrl)); seenHashes.add(hash); if (entry.sourceUrl) seenUrls.add(entry.sourceUrl); return { index, status: duplicate ? 'duplicate' : 'new', entry }; });
    return { total: items.length, accepted: items.filter(i => i.status === 'new').length, duplicates: items.filter(i => i.status === 'duplicate').length, items };
  }
  async import(payload) { return this.transaction(() => {
    const preview = this.preview(payload);
    const originals = Array.isArray(payload) ? payload : payload.entries;
    const restore = !Array.isArray(payload) && payload.version === 1;
    const ids = new Set(this.entries.map(e => e.id));
    const entries = preview.items.filter(i => i.status === 'new').map(i => {
      const saved = this.make(i.entry), original = originals[i.index];
      if (restore) {
        if (typeof original.id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(original.id) || ids.has(original.id)) throw new AppError('备份条目 ID 无效或重复');
        const timestamp = value => { if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new AppError('备份时间戳无效'); return new Date(value).toISOString(); };
        saved.id = original.id; saved.importedAt = timestamp(original.importedAt); saved.updatedAt = timestamp(original.updatedAt);
        if (!Array.isArray(original.revisions) || original.revisions.length > 1000) throw new AppError('备份修订记录无效');
        saved.revisions = original.revisions.map(revision => { const fields = validateEntry(revision); return { ...fields, id:saved.id, hash:contentHash(fields), importedAt:timestamp(revision.importedAt), updatedAt:timestamp(revision.updatedAt) }; });
      }
      ids.add(saved.id); return saved;
    });
    this.entries.push(...entries); return { imported: entries.length, duplicates: preview.duplicates, entries };
  }); }
  topics() { return computeTopics(this.entries); }
  evolution() { return computeEvolution(this.entries); }
  profile() { return computeProfile(this.entries); }
  async renameTopic(from, to) {
    from = typeof from === 'string' ? from.trim() : ''; to = typeof to === 'string' ? to.trim() : '';
    if (!from || !to || from.length > 60 || to.length > 60 || from === to) throw new AppError('主题名需为1至60字符且新旧不同');
    return this.transaction(() => {
      let affected = 0;
      for (const entry of this.entries) {
        if (!entry.topics.includes(from)) continue;
        const topics = [...new Set(entry.topics.map(name => name === from ? to : name))];
        const { revisions, ...snapshot } = entry;
        entry.topics = topics; entry.updatedAt = new Date().toISOString(); entry.revisions = [...revisions, snapshot];
        affected++;
      }
      return { from, to, affected };
    });
  }
}
