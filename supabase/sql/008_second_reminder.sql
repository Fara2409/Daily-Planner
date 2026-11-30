-- ============================================
-- Второе напоминание для дела (например: «вечером накануне» + «за час до»).
-- Работает так же, как основное: remind2_at — когда напомнить,
-- reminded2_at — когда уже напомнили. Для повторяющихся дел сдвигается на следующий раз.
-- ============================================
alter table public.tasks add column if not exists remind2_at timestamptz;
alter table public.tasks add column if not exists reminded2_at timestamptz;

create index if not exists tasks_remind2_at_idx on public.tasks (remind2_at) where remind2_at is not null;

create or replace function public.claim_due_reminders2()
returns table (
  task_id    uuid,
  user_id    uuid,
  title      text,
  date       date,
  "time"     time,
  tz         text,
  repeat     text,
  fired_at   timestamptz,
  is_stale   boolean
)
language plpgsql
security definer
set search_path = ''
as $$
begin
  return query
  with due as (
    select t.id, t.remind2_at as fired_at
    from public.tasks t
    where t.remind2_at <= now()
      and (t.reminded2_at is null or t.reminded2_at < t.remind2_at)
      and not (t.repeat = 'daily' and cardinality(t.done_dates) > 0)
      and not (t.repeat_until is not null and (t.remind2_at at time zone t.tz)::date > t.repeat_until)
    order by t.remind2_at
    limit 500
    for update skip locked
  ),
  upd as (
    update public.tasks t set
      reminded2_at = now(),
      remind2_at = case t.repeat
        when 'daily'   then t.remind2_at + interval '1 day'
        when 'weekly'  then t.remind2_at + interval '7 days'
        when 'monthly' then t.remind2_at + interval '1 month'
        when 'yearly'  then t.remind2_at + interval '1 year'
        else t.remind2_at
      end
    from due
    where t.id = due.id
    returning t.id, t.user_id, t.title, t.date, t.time, t.tz, t.repeat
  )
  select upd.id, upd.user_id, upd.title, upd.date, upd.time, upd.tz, upd.repeat,
         due.fired_at, due.fired_at < now() - interval '1 day'
  from upd join due on due.id = upd.id;
end;
$$;

revoke execute on function public.claim_due_reminders2() from public, anon, authenticated;
grant execute on function public.claim_due_reminders2() to service_role;
