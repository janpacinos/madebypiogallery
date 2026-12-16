create table if not exists public.gallery_records (
  id text primary key,
  created_at timestamptz not null,
  data jsonb not null
);

alter table public.gallery_records enable row level security;
revoke all on table public.gallery_records from anon, authenticated;
grant select, insert, update, delete on table public.gallery_records to service_role;

create or replace function public.save_gallery(
  p_gallery_id text,
  p_created_at timestamptz,
  p_data jsonb
)
returns void
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
begin
  insert into public.gallery_records as existing(id, created_at, data)
  values (p_gallery_id, p_created_at, p_data)
  on conflict (id) do update
  set data = jsonb_set(
    jsonb_set(
      jsonb_set(
        excluded.data,
        '{views}',
        coalesce(existing.data -> 'views', excluded.data -> 'views', '0'::jsonb),
        true
      ),
      '{downloads}',
      coalesce(existing.data -> 'downloads', excluded.data -> 'downloads', '0'::jsonb),
      true
    ),
    '{likes}',
    coalesce(existing.data -> 'likes', excluded.data -> 'likes', '[]'::jsonb),
    true
  );
end;
$$;

create or replace function public.increment_gallery_counter(
  p_gallery_id text,
  p_counter text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  updated_data jsonb;
begin
  if p_counter not in ('views', 'downloads') then
    raise exception 'Unsupported gallery counter';
  end if;

  update public.gallery_records
  set data = jsonb_set(
    data,
    array[p_counter],
    to_jsonb(coalesce((data ->> p_counter)::bigint, 0) + 1),
    true
  )
  where id = p_gallery_id
  returning data into updated_data;

  return updated_data;
end;
$$;

create or replace function public.toggle_gallery_like(
  p_gallery_id text,
  p_photo_id text
)
returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  updated_data jsonb;
  is_liked boolean;
begin
  update public.gallery_records
  set data = jsonb_set(
    data,
    '{likes}',
    case
      when coalesce(data -> 'likes', '[]'::jsonb) @> jsonb_build_array(p_photo_id)
        then coalesce(data -> 'likes', '[]'::jsonb) - p_photo_id
      else coalesce(data -> 'likes', '[]'::jsonb) || jsonb_build_array(p_photo_id)
    end,
    true
  )
  where id = p_gallery_id
  returning data into updated_data;

  if updated_data is null then
    return null;
  end if;

  is_liked := updated_data -> 'likes' @> jsonb_build_array(p_photo_id);
  return jsonb_build_object(
    'gallery', updated_data,
    'liked', is_liked,
    'likes', jsonb_array_length(coalesce(updated_data -> 'likes', '[]'::jsonb))
  );
end;
$$;

revoke all on function public.save_gallery(text, timestamptz, jsonb) from public, anon, authenticated;
revoke all on function public.increment_gallery_counter(text, text) from public, anon, authenticated;
revoke all on function public.toggle_gallery_like(text, text) from public, anon, authenticated;
grant execute on function public.save_gallery(text, timestamptz, jsonb) to service_role;
grant execute on function public.increment_gallery_counter(text, text) to service_role;
grant execute on function public.toggle_gallery_like(text, text) to service_role;

notify pgrst, 'reload schema';
