export function runtimeOptions(env = process.env) {
  const mode = env.LIBRARY_MODE || 'local';
  if (!['local','supabase'].includes(mode)) throw new Error('LIBRARY_MODE 必须为 local 或 supabase');
  if (mode === 'local') return {};
  if (!env.SUPABASE_URL || !env.SUPABASE_PUBLISHABLE_KEY) throw new Error('Supabase 模式需要 SUPABASE_URL 和 SUPABASE_PUBLISHABLE_KEY');
  return {supabase:{origin:env.SUPABASE_URL,publishableKey:env.SUPABASE_PUBLISHABLE_KEY}};
}
