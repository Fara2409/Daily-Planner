-- ============================================
-- Настройки пользователя + утренняя сводка
-- ============================================
create table public.user_settings (
  user_id           uuid primary key default auth.uid() references auth.users (id) on delete cascade,
  tz                text not null default 'Asia/Baku',
  lang              text not null default 'ru' check (lang in ('ru', 'az', 'en')),
  -- утренняя сводка
  digest_enabled    boolean not null default true,
  digest_time       time not null default '09:00',
  last_digest_date  date,               -- за какой день сводка уже отправлена
  -- «утром / днём / вечером» для голосового ввода (понадобится в пункте 6)
  morning_time      time not null default '09:00',
  day_time          time not null default '13:00',
  evening_time      time not null default '19:00',
  updated_at        timestamptz not null default now()
);

alter table public.user_settings enable row level security;

create policy "Свои настройки: чтение" on public.user_settings
  for select to authenticated using ((select auth.uid()) = user_id);
create policy "Свои настройки: создание" on public.user_settings
  for insert to authenticated with check ((select auth.uid()) = user_id);
create policy "Свои настройки: изменение" on public.user_settings
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

grant select, insert, update on public.user_settings to authenticated;
revoke all on public.user_settings from anon;

-- «Забрать» пользователей, которым пора отправить утреннюю сводку (только для сервера).
-- Сводка уходит в окне 3 часа после выбранного времени — если сервер на минуту опоздал,
-- она всё равно придёт, а «вчерашняя» сводка в обед уже не придёт.
create or replace function public.claim_due_digests()
returns table (user_id uuid, tz text, local_date date)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select s.user_id, s.tz, (now() at time zone s.tz)::date as local_date
    from public.user_settings s
    where s.digest_enabled
      and (now() at time zone s.tz)::time - s.digest_time between interval '0' and interval '3 hours'
      and (s.last_digest_date is null or s.last_digest_date < (now() at time zone s.tz)::date)
    limit 1000
    for update skip locked
  )
  update public.user_settings s set last_digest_date = due.local_date
  from due
  where s.user_id = due.user_id
  returning s.user_id, s.tz, due.local_date;
end;
$$;

revoke execute on function public.claim_due_digests() from public, anon, authenticated;
grant execute on function public.claim_due_digests() to service_role;

-- Серверу нужно читать дела, чтобы собрать сводку.
grant select on public.tasks to service_role;
