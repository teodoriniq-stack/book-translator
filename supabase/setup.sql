-- Онлайн база за общите речници на поредиците.
-- Пусни го веднъж в Supabase → SQL Editor → New query → Run.
--
-- Достъпът е само през функциите отдолу и изисква "код на библиотеката"
-- (в базата се пази само хеш от него). Таблицата не може да се чете директно.

create table if not exists public.series (
  space      text not null,          -- SHA-256 хеш от кода на библиотеката
  key        text not null,          -- нормализирано име на поредицата
  data       jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (space, key)
);

alter table public.series enable row level security;
revoke all on public.series from anon, authenticated;

create or replace function public.bt_list(p_space text)
returns table (key text, data jsonb, updated_at timestamptz)
language sql security definer set search_path = public as $$
  select s.key, s.data, s.updated_at from public.series s
  where s.space = p_space and length(p_space) = 64;
$$;

create or replace function public.bt_get(p_space text, p_key text)
returns jsonb
language sql security definer set search_path = public as $$
  select s.data from public.series s
  where s.space = p_space and s.key = p_key and length(p_space) = 64;
$$;

create or replace function public.bt_put(p_space text, p_key text, p_data jsonb)
returns void
language plpgsql security definer set search_path = public as $$
begin
  if length(p_space) <> 64 or length(p_key) = 0 or length(p_key) > 300 then
    raise exception 'invalid';
  end if;
  if pg_column_size(p_data) > 2000000 then
    raise exception 'too large';
  end if;
  insert into public.series (space, key, data, updated_at)
  values (p_space, p_key, p_data, now())
  on conflict (space, key) do update set data = excluded.data, updated_at = now();
end;
$$;

create or replace function public.bt_delete(p_space text, p_key text)
returns void
language sql security definer set search_path = public as $$
  delete from public.series where space = p_space and key = p_key;
$$;

revoke all on function public.bt_list(text), public.bt_get(text, text), public.bt_put(text, text, jsonb), public.bt_delete(text, text) from public;
grant execute on function public.bt_list(text), public.bt_get(text, text), public.bt_put(text, text, jsonb), public.bt_delete(text, text) to anon, authenticated;
