-- Password-free guest view of ONE entry via an unguessable share token.
-- Run this once in the Supabase SQL Editor after 202612090001_images.sql.
--
-- Design: the library itself stays owner-only. A share token is a random 32-hex
-- value attached to a single entry. Two SECURITY DEFINER functions (callable by
-- anon) return ONLY the row matching that token, so the public API surface
-- cannot enumerate anything.

alter table public.library_entries add column if not exists share_token text;
create unique index if not exists library_entries_share_token_uidx
  on public.library_entries (share_token) where share_token is not null;

create or replace function public.shared_entry(p_token text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'entry', jsonb_build_object(
      'id', e.id,
      'title', e.title,
      'body', e.body,
      'topics', e.topics,
      'publishedAt', e.published_at,
      'sourceType', e.source_type,
      'sourceUrl', e.source_url,
      'images', e.images
    ),
    'perArticle', (
      select pa
      from public.library_analyses a
      cross join lateral jsonb_array_elements(coalesce(a.result->'perArticle', '[]'::jsonb)) pa
      where a.owner_id = e.owner_id and pa->>'entryId' = e.id::text
      order by a.generated_at desc
      limit 1
    )
  )
  from public.library_entries e
  where e.share_token = p_token and e.share_token is not null
  limit 1;
$$;

create or replace function public.shared_image(p_token text, p_image_id text)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object('mime', i.mime, 'data', i.data)
  from public.library_entries e
  join public.library_images i on i.id = p_image_id and i.owner_id = e.owner_id
  where e.share_token = p_token and e.share_token is not null
  limit 1;
$$;

grant execute on function public.shared_entry(text) to anon, authenticated;
grant execute on function public.shared_image(text, text) to anon, authenticated;
