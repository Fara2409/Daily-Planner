-- ============================================
-- Админка: кто заходит в приложение.
--   app_admins  — кому доступна админка (только вы);
--   app_visits  — визиты: открыли приложение или вернулись после перерыва > 30 минут.
-- Записываем только время и тип устройства. Хранится 180 дней.
-- Читать статистику можно только через admin_stats(), и только админу.
-- ============================================

-- ---------- Кто админ ----------
create table if not exists public.app_admins (
  user_id uuid primary key references auth.users (id) on delete cascade
);
alter table public.app_admins enable row level security; -- правил нет: из приложения не видно
revoke all on public.app_admins from anon, authenticated;

-- Вы — админ (по почте, с которой входите в приложение).
insert into public.app_admins (user_id)
  select id from auth.users where lower(email) = 'farxadeyvazov@gmail.com'
  on conflict do nothing;

create or replace function public.is_app_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (select 1 from public.app_admins where user_id = auth.uid());
$$;
revoke execute on function public.is_app_admin() from public, anon;
grant execute on function public.is_app_admin() to authenticated;

-- ---------- Визиты ----------
create table if not exists public.app_visits (
  id          bigint generated always as identity primary key,
  user_id     uuid not null references auth.users (id) on delete cascade,
  visited_at  timestamptz not null default now(),
  os          text not null default 'other' check (os in ('ios', 'android', 'desktop', 'other')),
  mode        text not null default 'browser' check (mode in ('app', 'browser')),
  lang        text check (lang in ('ru', 'az', 'en'))
);
create index if not exists app_visits_user_idx on public.app_visits (user_id, visited_at desc);
create index if not exists app_visits_time_idx on public.app_visits (visited_at);
alter table public.app_visits enable row level security; -- правил нет: читать можно только через admin_stats()
revoke all on public.app_visits from anon, authenticated;

-- Приложение сообщает «я открылось». Повтор в течение 30 минут — тот же визит.
create or replace function public.log_visit(p_os text, p_mode text, p_lang text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if auth.uid() is null then return; end if;
  if exists (
    select 1 from public.app_visits
    where user_id = auth.uid() and visited_at > now() - interval '30 minutes'
  ) then
    return;
  end if;
  insert into public.app_visits (user_id, os, mode, lang)
    values (
      auth.uid(),
      case when p_os in ('ios', 'android', 'desktop') then p_os else 'other' end,
      case when p_mode = 'app' then 'app' else 'browser' end,
      case when p_lang in ('ru', 'az', 'en') then p_lang end
    );
  -- старые визиты не копим
  delete from public.app_visits where user_id = auth.uid() and visited_at < now() - interval '180 days';
end;
$$;
revoke execute on function public.log_visit(text, text, text) from public, anon;
grant execute on function public.log_visit(text, text, text) to authenticated;

-- ---------- Статистика для админки ----------
-- p_tz — часовой пояс, в котором считать «сегодня» и дни на графике.
create or replace function public.admin_stats(p_tz text default 'Asia/Baku')
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_today date;
  v_result jsonb;
begin
  if not public.is_app_admin() then
    raise exception 'forbidden';
  end if;
  v_today := (now() at time zone p_tz)::date;

  select jsonb_build_object(
    'today', v_today,
    'users_total',  (select count(*) from auth.users),
    'users_new_7d', (select count(*) from auth.users where created_at > now() - interval '7 days'),
    'active_today', (select count(distinct user_id) from public.app_visits
                       where (visited_at at time zone p_tz)::date = v_today),
    'active_7d',    (select count(distinct user_id) from public.app_visits
                       where visited_at > now() - interval '7 days'),
    'active_30d',   (select count(distinct user_id) from public.app_visits
                       where visited_at > now() - interval '30 days'),
    'visits_today', (select count(*) from public.app_visits
                       where (visited_at at time zone p_tz)::date = v_today),
    'visits_7d',    (select count(*) from public.app_visits
                       where visited_at > now() - interval '7 days'),

    -- график за 30 дней: визиты и разные люди по дням
    'by_day', (
      select jsonb_agg(jsonb_build_object('day', d.day::date, 'visits', coalesce(v.visits, 0), 'users', coalesce(v.users, 0))
                       order by d.day)
      from generate_series(v_today - 29, v_today, interval '1 day') as d(day)
      left join (
        select (visited_at at time zone p_tz)::date as day, count(*) as visits, count(distinct user_id) as users
        from public.app_visits
        where visited_at > now() - interval '31 days'
        group by 1
      ) v on v.day = d.day::date
    ),

    -- пользователи: последние заходившие сверху
    'users', (
      select coalesce(jsonb_agg(u order by u.last_visit desc nulls last, u.created_at desc), '[]'::jsonb)
      from (
        select
          au.email,
          coalesce(au.raw_user_meta_data ->> 'full_name', au.raw_user_meta_data ->> 'name') as name,
          au.raw_app_meta_data ->> 'provider' as provider,
          au.created_at,
          au.last_sign_in_at,
          lv.visited_at as last_visit,
          lv.os,
          lv.mode,
          (select count(*) from public.app_visits x
             where x.user_id = au.id and x.visited_at > now() - interval '30 days') as visits_30d,
          (select count(*) from public.tasks t where t.user_id = au.id) as tasks,
          (select f.name from public.family_members m join public.families f on f.id = m.family_id
             where m.user_id = au.id) as family
        from auth.users au
        left join lateral (
          select visited_at, os, mode from public.app_visits x
          where x.user_id = au.id order by visited_at desc limit 1
        ) lv on true
        limit 500
      ) u
    ),

    -- последние 100 визитов
    'recent', (
      select coalesce(jsonb_agg(r order by r.at desc), '[]'::jsonb)
      from (
        select v.visited_at as at, au.email, v.os, v.mode
        from public.app_visits v join auth.users au on au.id = v.user_id
        order by v.visited_at desc
        limit 100
      ) r
    )
  ) into v_result;

  return v_result;
end;
$$;
revoke execute on function public.admin_stats(text) from public, anon;
grant execute on function public.admin_stats(text) to authenticated;
