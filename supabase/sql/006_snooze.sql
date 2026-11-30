-- ============================================
-- «Отложить»: разовое дополнительное напоминание по делу.
-- Не сдвигает расписание повторяющегося дела (remind_at не трогаем).
-- ============================================
alter table public.tasks add column if not exists snooze_at timestamptz;

create index if not exists tasks_snooze_at_idx on public.tasks (snooze_at) where snooze_at is not null;

-- «Забрать» отложенные напоминания, время которых наступило (только для сервера).
-- Сразу очищает snooze_at, чтобы отложенное напоминание ушло ровно один раз.
create or replace function public.claim_due_snoozes()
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
    select t.id, t.snooze_at as fired_at
    from public.tasks t
    where t.snooze_at <= now()
    order by t.snooze_at
    limit 500
    for update skip locked
  ),
  upd as (
    update public.tasks t set snooze_at = null
    from due
    where t.id = due.id
    returning t.id, t.user_id, t.title, t.date, t.time, t.tz, t.repeat
  )
  select upd.id, upd.user_id, upd.title, upd.date, upd.time, upd.tz, upd.repeat,
         due.fired_at, due.fired_at < now() - interval '1 day'
  from upd join due on due.id = upd.id;
end;
$$;

revoke execute on function public.claim_due_snoozes() from public, anon, authenticated;
grant execute on function public.claim_due_snoozes() to service_role;
