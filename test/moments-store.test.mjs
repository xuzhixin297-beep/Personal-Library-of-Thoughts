import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../lib/store.mjs';
const item = publishedAt => ({title:'重复的日常',body:'今天继续认真生活。',sourceType:'moments',sourceUrl:'',publishedAt,topics:[]});
test('dated moments survive import, reload, editing and backup restore without cross-day collapse', async () => {
 const dir=await mkdtemp(join(tmpdir(),'moments-store-'));
 try {
  const store=await new LibraryStore(join(dir,'library.json')).load();
  const payload=[item('2026-12-01'),item('2026-12-02'),item('2026-12-01')];
  assert.equal(store.preview(payload).accepted,2);
  assert.equal((await store.import(payload)).imported,2);
  const loaded=await new LibraryStore(store.file).load(); assert.equal(loaded.entries.length,2);
  await assert.rejects(loaded.add(item('2026-12-01')),e=>e.status===409);
  await loaded.update(loaded.entries[0].id,{...item('2026-12-01'),title:'修改标题'});
  await assert.rejects(loaded.update(loaded.entries[0].id,item('2026-12-02')),e=>e.status===409);
  const restored=await new LibraryStore(join(dir,'restore.json')).load();
  assert.equal((await restored.import({version:1,entries:loaded.entries})).imported,2);
  assert.deepEqual(restored.entries.map(e=>e.id),loaded.entries.map(e=>e.id));
  const note={...item('2026-12-03'),sourceType:'note'};
  await restored.add(note);
  await assert.rejects(restored.add({...note,publishedAt:'2026-12-04'}),e=>e.status===409);
 } finally {await rm(dir,{recursive:true,force:true});}
});
