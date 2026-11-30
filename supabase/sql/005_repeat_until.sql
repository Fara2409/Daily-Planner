-- ============================================
-- «Завершить повтор»: последний день, в который повторяющееся дело ещё действует.
-- null — повтор бессрочный.
-- ============================================
alter table public.tasks add column if not exists repeat_until date;

-- Напоминания не отправляются после даты окончания повтора.
create or replace function public.claim_due_reminders()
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
    select t.id, t.remind_at as fired_at
    from public.tasks t
    where t.remind_at <= now()
      and (t.reminded_at is null or t.reminded_at < t.remind_at)
      -- выполненное ежедневное дело больше не напоминает
      and not (t.repeat = 'daily' and cardinality(t.done_dates) > 0)
      -- повтор завершён: после даты окончания не напоминаем
      and not (t.repeat_until is not null and (t.remind_at at time zone t.tz)::date > t.repeat_until)
    order by t.remind_at
    limit 500
    for update skip locked
  ),
  upd as (
    update public.tasks t set
      reminded_at = now(),
      remind_at = case t.repeat
        when 'daily'   then t.remind_at + interval '1 day'
        when 'weekly'  then t.remind_at + interval '7 days'
        when 'monthly' then t.remind_at + interval '1 month'
        when 'yearly'  then t.remind_at + interval '1 year'
        else t.remind_at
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

revoke execute on function public.claim_due_reminders() from public, anon, authenticated;
grant execute on function public.claim_due_reminders() to service_role;
