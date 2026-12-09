-- Image attachments for entries. Deploy migration — run ONCE after 202612070001_private_library.sql.
-- Adds an images column to library_entries and a private library_images table for
-- the binary (base64) payload, both guarded by the same owner RLS as the entries.
begin;

alter table public.library_entries
  add column if not exists images jsonb not null default '[]'::jsonb
  check (jsonb_typeof(images) = 'array' and jsonb_array_length(images) <= 9);

-- Soft reference: library_entries.images holds 32-hex ids; the payload lives here.
-- Uploads happen before the entry is saved, so there is intentionally no FK to entries.
create table if not exists public.library_images (
  id text primary key check (id ~ '^[0-9a-f]{32}$'),
  owner_id uuid not null default auth.uid() references auth.users(id),
  mime text not null check (mime in ('image/jpeg','image/png','image/webp','image/gif')),
  data text not null check (length(data) between 1 and 3000000),
  size integer not null check (size between 1 and 2097152),
  created_at timestamptz not null default now(),
  unique (owner_id, id)
);

alter table public.library_images enable row level security;
alter table public.library_images force row level security;
revoke all on public.library_images from public, anon, authenticated;
grant select, insert, update, delete on public.library_images to authenticated;
create policy owner_access on public.library_images for all to authenticated
  using (private.is_library_owner() and owner_id = (select auth.uid()))
  with check (private.is_library_owner() and owner_id = (select auth.uid()));
create policy owner_boundary on public.library_images as restrictive for all to authenticated
  using (private.is_library_owner() and owner_id = (select auth.uid()))
  with check (private.is_library_owner() and owner_id = (select auth.uid()));

commit;
