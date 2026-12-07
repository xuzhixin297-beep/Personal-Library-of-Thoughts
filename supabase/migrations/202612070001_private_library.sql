-- Private personal library: deploy migration. Run ONCE in the Supabase SQL Editor.
-- Creates the owner allowlist, the is_library_owner() guard, and the four data
-- tables with row-level security. Not idempotent — running twice errors on `create`.
begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
-- A singleton prevents accidental conversion into a multi-owner service.
create table private.library_owner_allowlist (
  singleton boolean primary key default true check (singleton),
  owner_id uuid not null unique references auth.users(id) on delete cascade
);
alter table private.library_owner_allowlist enable row level security;
alter table private.library_owner_allowlist force row level security;
revoke all on private.library_owner_allowlist from public, anon, authenticated;

-- Narrow privileged read: callers can ask only whether their own UID is allowed.
-- No caller-supplied UUID and no write capability. Keep private out of exposed schemas.
create function private.is_library_owner() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (
  select 1 from private.library_owner_allowlist where owner_id = auth.uid()
) $$;
revoke all on function private.is_library_owner() from public, anon;
grant usage on schema private to authenticated;
grant execute on function private.is_library_owner() to authenticated;

create table public.library_entries (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id),
  title text not null check (length(btrim(title)) between 1 and 300),
  body text not null check (length(btrim(body)) between 1 and 200000),
  source_type text not null default 'note' check (source_type in ('note','wechat','moments')),
  source_url text not null default '' check (length(source_url) <= 2048),
  published_at date,
  topics jsonb not null default '[]' check (jsonb_typeof(topics) = 'array' and jsonb_array_length(topics) <= 30),
  content_hash text not null check (content_hash ~ '^[0-9a-f]{64}$'),
  imported_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  revisions jsonb not null default '[]' check (jsonb_typeof(revisions) = 'array' and jsonb_array_length(revisions) <= 1000),
  unique (owner_id, id)
);

-- Evidence metadata only; relative evidence_ref is not a public download URL.
-- A pending observation may have no confirmed entry yet.
create table public.library_capture_evidence (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id),
  entry_id uuid,
  account_id text not null check (length(btrim(account_id)) > 0),
  evidence_ref text not null check (
    length(evidence_ref) > 0 and evidence_ref = btrim(evidence_ref)
    and evidence_ref !~ '[\\[:cntrl:]?#%:]' and evidence_ref !~ '^/'
    and evidence_ref !~ '(^|/)\.{0,2}(/|$)'
  ),
  observation jsonb not null check (jsonb_typeof(observation) = 'object'),
  confirmation jsonb check (jsonb_typeof(confirmation) = 'object'),
  captured_at timestamptz not null default now(),
  foreign key (owner_id, entry_id) references public.library_entries(owner_id, id) on delete restrict
);

create table public.library_analyses (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null default auth.uid() references auth.users(id),
  kind text not null default 'ai-analysis' check (kind = 'ai-analysis'),
  model text not null check (length(btrim(model)) between 1 and 200),
  generated_at timestamptz not null default now(),
  result jsonb not null check (jsonb_typeof(result) = 'object'),
  unique (owner_id, id)
);
-- Authoritative relational provenance for multi-entry analyses. Quotes/result JSON
-- still require lib/analysis.mjs validation at the future API boundary.
create table public.library_analysis_inputs (
  owner_id uuid not null default auth.uid() references auth.users(id),
  analysis_id uuid not null,
  entry_id uuid not null,
  input_hash text not null check (input_hash ~ '^[0-9a-f]{64}$'),
  primary key (owner_id, analysis_id, entry_id),
  foreign key (owner_id, analysis_id) references public.library_analyses(owner_id, id) on delete cascade,
  foreign key (owner_id, entry_id) references public.library_entries(owner_id, id) on delete restrict
);

-- The restrictive policy prevents a later permissive policy from widening access.
-- Both read predicates and write checks require allowlisting AND matching UID.
do $$
declare t text;
begin
  foreach t in array array['library_entries','library_capture_evidence','library_analyses','library_analysis_inputs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('alter table public.%I force row level security', t);
    execute format('revoke all on public.%I from public, anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy owner_access on public.%I for all to authenticated using (private.is_library_owner() and owner_id = (select auth.uid())) with check (private.is_library_owner() and owner_id = (select auth.uid()))', t);
    execute format('create policy owner_boundary on public.%I as restrictive for all to authenticated using (private.is_library_owner() and owner_id = (select auth.uid())) with check (private.is_library_owner() and owner_id = (select auth.uid()))', t);
  end loop;
end $$;
commit;
