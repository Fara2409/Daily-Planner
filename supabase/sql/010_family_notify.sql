-- ============================================
-- Пункт 9б. Уведомления семьи.
--   • Айсель поручила вам дело        → вам: «🙋 Айсель — Поручение вам: Купить хлеб»
--   • Айсель добавила общее дело       → всем, кроме неё: «👥 Айсель — Новое общее дело: …»
--   • Фархад отметил общее дело        → всем, кроме него: «✅ Фархад — Выполнено: Купить хлеб»
-- Только общие дела и никогда — самому себе.
-- Триггер записывает событие в очередь family_events,
-- функция send-reminders (каждую минуту) отправляет push и отмечает отправленным.
-- ============================================

-- Каждый может выключить отдельные виды уведомлений в ⚙️ Настройках.
alter table public.user_settings add column if not exists notify_family_added    boolean not null default true;
alter table public.user_settings add column if not exists notify_family_done     boolean not null default true;
alter table public.user_settings add column if not exists notify_family_assigned boolean not null default true;

create table if not exists public.family_events (
  id          bigint generated always as identity primary key,
  recipient   uuid not null references auth.users (id) on delete cascade,
  actor       uuid references auth.users (id) on delete set null,
  kind        text not null check (kind in ('added', 'assigned', 'done')),
  task_id     uuid references public.tasks (id) on delete cascade,
  title       text not null,
  created_at  timestamptz not null default now(),
  sent_at     timestamptz
);
create index if not exists family_events_unsent_idx on public.family_events (created_at) where sent_at is null;

-- Очередь служебная: из приложения её не видно (правил доступа нет).
alter table public.family_events enable row level security;
revoke all on public.family_events from anon, authenticated;

-- ---------- Триггер: что произошло с общим делом ----------
create or replace function public.tasks_family_events()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_actor uuid := auth.uid();
  v_new_shared boolean;
begin
  -- Изменения от сервера (сдвиг напоминаний и т.п.) — не действия людей, пропускаем.
  if v_actor is null or new.family_id is null then
    return new;
  end if;

  v_new_shared := tg_op = 'INSERT' or old.family_id is distinct from new.family_id;

  -- Новое общее дело (или личное стало общим)
  if v_new_shared then
    if new.assignee is not null and new.assignee <> v_actor then
      insert into public.family_events (recipient, actor, kind, task_id, title)
        values (new.assignee, v_actor, 'assigned', new.id, new.title);
    else
      insert into public.family_events (recipient, actor, kind, task_id, title)
        select m.user_id, v_actor, 'added', new.id, new.title
        from public.family_members m
        where m.family_id = new.family_id and m.user_id <> v_actor;
    end if;
  -- Дело поручили другому человеку
  elsif new.assignee is distinct from old.assignee and new.assignee is not null and new.assignee <> v_actor then
    insert into public.family_events (recipient, actor, kind, task_id, title)
      values (new.assignee, v_actor, 'assigned', new.id, new.title);
  end if;

  -- Отметили выполненным (стало больше отмеченных дней)
  if tg_op = 'UPDATE'
     and cardinality(new.done_dates) > cardinality(old.done_dates) then
    insert into public.family_events (recipient, actor, kind, task_id, title)
      select m.user_id, v_actor, 'done', new.id, new.title
      from public.family_members m
      where m.family_id = new.family_id and m.user_id <> v_actor
        -- сняли и снова поставили галочку за минуту — второй раз не шлём
        and not exists (
          select 1 from public.family_events e
          where e.task_id = new.id and e.recipient = m.user_id and e.kind = 'done' and e.sent_at is null
        );
  end if;

  return new;
end;
$$;
revoke execute on function public.tasks_family_events() from public, anon, authenticated;

drop trigger if exists tasks_family_events on public.tasks;
create trigger tasks_family_events after insert or update on public.tasks
  for each row execute function public.tasks_family_events();

-- ---------- Забрать события для отправки (только для сервера) ----------
-- Отмечает их отправленными сразу, чтобы каждое ушло ровно один раз.
-- Если человек выключил этот вид уведомлений — событие просто отмечается и не возвращается.
create or replace function public.claim_family_events()
returns table (
  id          bigint,
  recipient   uuid,
  kind        text,
  task_id     uuid,
  title       text,
  actor_name  text,
  task_date   date,
  task_time   time,
  tz          text
)
language plpgsql
security definer
set search_path = ''
as $$
#variable_conflict use_column
begin
  delete from public.family_events where created_at < now() - interval '7 days';

  return query
  with due as (
    select e.id
    from public.family_events e
    where e.sent_at is null
    order by e.created_at
    limit 500
    for update skip locked
  ),
  upd as (
    update public.family_events e set sent_at = now()
    from due where e.id = due.id
    returning e.*
  )
  select upd.id, upd.recipient, upd.kind, upd.task_id, upd.title,
         m.name, t.date, t.time, t.tz
  from upd
  left join public.family_members m on m.user_id = upd.actor
  left join public.tasks t on t.id = upd.task_id
  left join public.user_settings s on s.user_id = upd.recipient
  where upd.created_at > now() - interval '1 day' -- старое (например, сервер не работал) не шлём
    and case upd.kind
          when 'added'    then coalesce(s.notify_family_added, true)
          when 'done'     then coalesce(s.notify_family_done, true)
          when 'assigned' then coalesce(s.notify_family_assigned, true)
        end;
end;
$$;
revoke execute on function public.claim_family_events() from public, anon, authenticated;
grant execute on function public.claim_family_events() to service_role;

-- Серверу нужно знать, кто в семье (кому слать напоминание общего дела).
grant select on public.family_members to service_role;
