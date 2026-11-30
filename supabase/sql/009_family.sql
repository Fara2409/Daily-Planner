-- ============================================
-- Пункт 9а. «Семья»: общие дела для пары / семьи (до 6 человек).
--
-- Как устроено:
--   families         — сама семья (название);
--   family_members   — кто в семье (у каждого человека максимум одна семья);
--   family_invites   — ссылки-приглашения (действуют 7 дней);
--   tasks.family_id  — дело общее (видно всей семье), null — личное;
--   tasks.assignee   — «Кто делает»: конкретный человек или null = «Все»;
--   tasks.done_by    — кто последним отметил дело выполненным.
--
-- Создать семью, пригласить, вступить и выйти можно только через функции ниже:
-- они проверяют все условия (лимит 6 человек, срок ссылки и т.д.).
-- ============================================

-- ---------- Таблицы ----------
create table if not exists public.families (
  id          uuid primary key default gen_random_uuid(),
  name        text not null check (char_length(name) between 1 and 60),
  created_by  uuid references auth.users (id) on delete set null,
  created_at  timestamptz not null default now()
);

create table if not exists public.family_members (
  user_id    uuid primary key references auth.users (id) on delete cascade, -- один человек — одна семья
  family_id  uuid not null references public.families (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 40),     -- как вас видят в семье
  color      text not null default '#4f7cff' check (color ~ '^#[0-9a-fA-F]{6}$'),
  role       text not null default 'member' check (role in ('owner', 'member')),
  joined_at  timestamptz not null default now()
);
create index if not exists family_members_family_idx on public.family_members (family_id);

create table if not exists public.family_invites (
  token       text primary key,
  family_id   uuid not null references public.families (id) on delete cascade,
  created_by  uuid references auth.users (id) on delete set null,
  expires_at  timestamptz not null
);

alter table public.tasks add column if not exists family_id uuid references public.families (id) on delete set null;
alter table public.tasks add column if not exists assignee  uuid references auth.users (id) on delete set null;
alter table public.tasks add column if not exists done_by   uuid references auth.users (id) on delete set null;
create index if not exists tasks_family_idx on public.tasks (family_id) where family_id is not null;

-- ---------- В какой я семье ----------
-- security definer: читает family_members в обход правил доступа,
-- иначе правила этой таблицы ссылались бы сами на себя.
create or replace function public.my_family_id()
returns uuid
language sql
stable
security definer
set search_path = ''
as $$
  select family_id from public.family_members where user_id = auth.uid();
$$;
revoke execute on function public.my_family_id() from public, anon;
grant execute on function public.my_family_id() to authenticated, service_role;

-- ---------- Правила доступа ----------
alter table public.families       enable row level security;
alter table public.family_members enable row level security;
alter table public.family_invites enable row level security; -- правил нет = напрямую никто не читает

drop policy if exists "Своя семья: чтение" on public.families;
create policy "Своя семья: чтение" on public.families
  for select to authenticated using (id = (select public.my_family_id()));
drop policy if exists "Своя семья: название" on public.families;
create policy "Своя семья: название" on public.families
  for update to authenticated
  using (id = (select public.my_family_id()))
  with check (id = (select public.my_family_id()));

drop policy if exists "Семья: кто в ней" on public.family_members;
create policy "Семья: кто в ней" on public.family_members
  for select to authenticated using (family_id = (select public.my_family_id()));
drop policy if exists "Семья: своё имя и цвет" on public.family_members;
create policy "Семья: своё имя и цвет" on public.family_members
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

grant select on public.families, public.family_members to authenticated;
grant update (name) on public.families to authenticated;
grant update (name, color) on public.family_members to authenticated; -- роль и семью менять нельзя
revoke all on public.families, public.family_members, public.family_invites from anon;
grant select on public.families, public.family_members to service_role;

-- Дела: свои + общие дела своей семьи.
drop policy if exists "Свои дела: чтение"   on public.tasks;
drop policy if exists "Свои дела: создание" on public.tasks;
drop policy if exists "Свои дела: изменение" on public.tasks;
drop policy if exists "Свои дела: удаление" on public.tasks;
drop policy if exists "Дела: чтение"   on public.tasks;
drop policy if exists "Дела: создание" on public.tasks;
drop policy if exists "Дела: изменение" on public.tasks;
drop policy if exists "Дела: удаление" on public.tasks;

create policy "Дела: чтение" on public.tasks
  for select to authenticated
  using (user_id = (select auth.uid()) or family_id = (select public.my_family_id()));

-- Создавать можно только от своего имени и только в своей семье.
create policy "Дела: создание" on public.tasks
  for insert to authenticated
  with check (
    user_id = (select auth.uid())
    and (family_id is null or family_id = (select public.my_family_id()))
  );

-- Менять: свои дела и общие дела семьи.
-- Сделать общее дело личным может только его автор.
create policy "Дела: изменение" on public.tasks
  for update to authenticated
  using (user_id = (select auth.uid()) or family_id = (select public.my_family_id()))
  with check (
    (family_id is null and user_id = (select auth.uid()))
    or family_id = (select public.my_family_id())
  );

create policy "Дела: удаление" on public.tasks
  for delete to authenticated
  using (user_id = (select auth.uid()) or family_id = (select public.my_family_id()));

-- «Кто делает» — только участник той же семьи; у личного дела исполнителя нет.
create or replace function public.tasks_check_assignee()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.family_id is null then
    new.assignee := null;
  elsif new.assignee is not null and not exists (
    select 1 from public.family_members m where m.user_id = new.assignee and m.family_id = new.family_id
  ) then
    new.assignee := null;
  end if;
  return new;
end;
$$;
drop trigger if exists tasks_check_assignee on public.tasks;
create trigger tasks_check_assignee before insert or update of family_id, assignee on public.tasks
  for each row execute function public.tasks_check_assignee();

-- ---------- Функции ----------
-- Цвета участников по порядку вступления.
create or replace function public.family_free_color(p_family uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(
    (select c from unnest(array['#4f7cff', '#e5484d', '#30a46c', '#f5a524', '#8e4ec6', '#12a594']) with ordinality as p(c, n)
     where c not in (select color from public.family_members where family_id = p_family)
     order by n limit 1),
    '#4f7cff');
$$;
revoke execute on function public.family_free_color(uuid) from public, anon, authenticated;

-- Создать семью (я становлюсь её владельцем).
create or replace function public.create_family(p_family_name text, p_my_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family uuid;
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  if exists (select 1 from public.family_members where user_id = auth.uid()) then
    raise exception 'already_in_family';
  end if;
  insert into public.families (name, created_by)
    values (left(btrim(p_family_name), 60), auth.uid())
    returning id into v_family;
  insert into public.family_members (user_id, family_id, name, color, role)
    values (auth.uid(), v_family, left(btrim(p_my_name), 40), '#4f7cff', 'owner');
  return v_family;
end;
$$;

-- Ссылка-приглашение: возвращает код (действует 7 дней). Пока старая ссылка жива — отдаём её же.
create or replace function public.create_family_invite()
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family uuid := public.my_family_id();
  v_token  text;
begin
  if v_family is null then raise exception 'no_family'; end if;
  delete from public.family_invites where expires_at < now();
  select token into v_token from public.family_invites
    where family_id = v_family and expires_at > now() + interval '1 day'
    order by expires_at desc limit 1;
  if v_token is null then
    -- 2 случайных UUID = 244 случайных бита: подобрать невозможно
    v_token := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
    insert into public.family_invites (token, family_id, created_by, expires_at)
      values (v_token, v_family, auth.uid(), now() + interval '7 days');
  end if;
  return v_token;
end;
$$;

-- Что за приглашение (показываем перед вступлением: «Фархад приглашает в семью „Эйвазовы“»).
create or replace function public.family_invite_info(p_token text)
returns table (family_name text, inviter_name text, members int, status text)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_inv public.family_invites;
  v_mine uuid := public.my_family_id();
begin
  select * into v_inv from public.family_invites where token = p_token;
  if v_inv.token is null or v_inv.expires_at < now() then
    return query select null::text, null::text, 0, 'invalid'::text;
    return;
  end if;
  return query
    select f.name,
           (select m.name from public.family_members m where m.user_id = v_inv.created_by),
           (select count(*)::int from public.family_members m where m.family_id = f.id),
           case
             when v_mine = f.id then 'member'
             when v_mine is not null then 'other_family'
             when (select count(*) from public.family_members m where m.family_id = f.id) >= 6 then 'full'
             else 'ok'
           end
    from public.families f where f.id = v_inv.family_id;
end;
$$;

-- Вступить в семью по ссылке.
create or replace function public.join_family(p_token text, p_my_name text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_inv public.family_invites;
  v_mine uuid := public.my_family_id();
begin
  if auth.uid() is null then raise exception 'unauthorized'; end if;
  select * into v_inv from public.family_invites where token = p_token for share;
  if v_inv.token is null or v_inv.expires_at < now() then raise exception 'invalid_invite'; end if;
  if v_mine = v_inv.family_id then return v_mine; end if;
  if v_mine is not null then raise exception 'already_in_family'; end if;
  -- блокируем семью, чтобы двое одновременно не превысили лимит
  perform 1 from public.families where id = v_inv.family_id for update;
  if (select count(*) from public.family_members where family_id = v_inv.family_id) >= 6 then
    raise exception 'family_full';
  end if;
  insert into public.family_members (user_id, family_id, name, color, role)
    values (auth.uid(), v_inv.family_id, left(btrim(p_my_name), 40),
            public.family_free_color(v_inv.family_id), 'member');
  return v_inv.family_id;
end;
$$;

-- Выйти из семьи. Общие дела остаются семье (их «автором» становится другой участник).
-- Если я был последним — семья удаляется, а общие дела становятся моими личными.
create or replace function public.leave_family()
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_family uuid := public.my_family_id();
  v_next   uuid;
begin
  if v_family is null then return; end if;
  select user_id into v_next from public.family_members
    where family_id = v_family and user_id <> auth.uid()
    order by joined_at limit 1;

  update public.tasks set assignee = null where family_id = v_family and assignee = auth.uid();
  delete from public.family_members where user_id = auth.uid();

  if v_next is null then
    delete from public.families where id = v_family; -- дела: family_id станет null, они остаются моими
  else
    update public.tasks set user_id = v_next where family_id = v_family and user_id = auth.uid();
    update public.family_members set role = 'owner'
      where user_id = v_next and not exists (
        select 1 from public.family_members where family_id = v_family and role = 'owner');
  end if;
end;
$$;

revoke execute on function public.create_family(text, text), public.create_family_invite(),
  public.family_invite_info(text), public.join_family(text, text), public.leave_family()
  from public, anon;
grant execute on function public.create_family(text, text), public.create_family_invite(),
  public.family_invite_info(text), public.join_family(text, text), public.leave_family()
  to authenticated;

-- ---------- Мгновенное обновление ----------
-- Партнёр отметил дело — у вас оно зачёркивается сразу, без перезагрузки (Supabase Realtime).
do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'tasks'
  ) then
    alter publication supabase_realtime add table public.tasks;
  end if;
end;
$$;
