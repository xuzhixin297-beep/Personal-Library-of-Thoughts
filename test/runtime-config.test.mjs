import test from 'node:test';
import assert from 'node:assert/strict';
import { runtimeOptions } from '../lib/runtime-config.mjs';
import { createApp } from '../server.mjs';
test('runtime defaults local and cloud requires explicit complete configuration', async () => {
 assert.deepEqual(runtimeOptions({}),{});
 assert.deepEqual(runtimeOptions({LIBRARY_MODE:'local',SUPABASE_URL:'unused'}),{});
 assert.throws(()=>runtimeOptions({LIBRARY_MODE:'typo'}),/LIBRARY_MODE/);
 assert.throws(()=>runtimeOptions({LIBRARY_MODE:'supabase'}),/SUPABASE_URL/);
 const options=runtimeOptions({LIBRARY_MODE:'supabase',SUPABASE_URL:'https://example.supabase.co',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test'});
 const app=await createApp(options); assert.equal(app.store,null);
 await assert.rejects(createApp(runtimeOptions({LIBRARY_MODE:'supabase',SUPABASE_URL:'http://remote.example',SUPABASE_PUBLISHABLE_KEY:'sb_publishable_test'})));
});
