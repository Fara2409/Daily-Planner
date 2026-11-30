// =====================================================================
// Edge Function «send-reminders»
// Запускается планировщиком (Supabase Cron) каждую минуту:
//   1) забирает из базы напоминания, которым пора сработать (обычные и отложенные);
//   2) отправляет push-уведомления на все устройства владельца дела;
//   3) рассылает утреннюю сводку «Сегодня N дел» тем, у кого наступило её время;
//   4) в каждом уведомлении передаёт число для значка на иконке приложения;
//   5) уведомления семьи: «Айсель поручила вам…», «Фархад выполнил…».
//      Напоминание общего дела приходит исполнителю, а если «Все» — всей семье.
//
// Секреты (Edge Functions → Secrets):
//   VAPID_PUBLIC_KEY   — публичный ключ (тот же, что в приложении)
//   VAPID_PRIVATE_KEY  — приватный ключ (только здесь!)
//   VAPID_SUBJECT      — контакт для служб push, например "mailto:you@example.com"
//   CRON_SECRET        — пароль, без которого функцию нельзя запустить
// =====================================================================
import webpush from 'npm:web-push@3.6.7';
import { createClient } from 'npm:@supabase/supabase-js@2';

const VAPID_PUBLIC_KEY = Deno.env.get('VAPID_PUBLIC_KEY') ?? '';
const VAPID_PRIVATE_KEY = Deno.env.get('VAPID_PRIVATE_KEY') ?? '';
const VAPID_SUBJECT = Deno.env.get('VAPID_SUBJECT') ?? '';
const CRON_SECRET = Deno.env.get('CRON_SECRET') ?? '';
const APP_URL = 'https://fara2409.github.io/Daily-Planner/';

// Серверный ключ: обходит RLS, поэтому используется только здесь, на сервере.
function serviceKey() {
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
    const first = Object.values(keys)[0];
    if (typeof first === 'string' && first) return first;
  } catch {
    /* ignore */
  }
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
}

// ---------- Текст уведомления на языке пользователя ----------
const WORDS = {
  ru: { today: 'Сегодня', tomorrow: 'Завтра', reminder: 'Напоминание', snoozed: 'Отложенное напоминание',
        added: 'Новое общее дело', assigned: 'Поручение вам', done: 'Выполнено',
        digest: (n: number) => `☀️ Сегодня ${n} ${n % 10 === 1 && n % 100 !== 11 ? 'дело' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'дела' : 'дел'}` },
  az: { today: 'Bu gün', tomorrow: 'Sabah', reminder: 'Xatırlatma', snoozed: 'Təxirə salınmış xatırlatma',
        added: 'Yeni ortaq iş', assigned: 'Sizə tapşırıq', done: 'Yerinə yetirildi',
        digest: (n: number) => `☀️ Bu gün ${n} iş` },
  en: { today: 'Today', tomorrow: 'Tomorrow', reminder: 'Reminder', snoozed: 'Snoozed reminder',
        added: 'New shared task', assigned: 'Assigned to you', done: 'Done',
        digest: (n: number) => `☀️ ${n} ${n === 1 ? 'task' : 'tasks'} today` },
};
const LOCALES = { ru: 'ru-RU', az: 'az-Latn-AZ', en: 'en-GB' } as const;
const AZ_MONTHS = ['yanvar', 'fevral', 'mart', 'aprel', 'may', 'iyun', 'iyul', 'avqust', 'sentyabr', 'oktyabr', 'noyabr', 'dekabr'];
type Lang = keyof typeof WORDS;

// Дата 'YYYY-MM-DD' в часовом поясе tz для момента ts
function localISO(ts: Date, tz: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ts);
}
const addDaysISO = (iso: string, n: number) => {
  const d = new Date(iso + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

// Для повторяющегося дела: ближайший день события, начиная с fromISO.
function nextOccurrence(startISO: string, repeat: string | null, fromISO: string) {
  if (!repeat || fromISO <= startISO) return startISO;
  const start = new Date(startISO + 'T12:00:00Z');
  for (let i = 0; i < 400; i++) {
    const iso = addDaysISO(fromISO, i);
    const d = new Date(iso + 'T12:00:00Z');
    if (
      repeat === 'daily' ||
      (repeat === 'weekly' && d.getUTCDay() === start.getUTCDay()) ||
      (repeat === 'monthly' && d.getUTCDate() === start.getUTCDate()) ||
      (repeat === 'yearly' && d.getUTCDate() === start.getUTCDate() && d.getUTCMonth() === start.getUTCMonth())
    ) return iso;
  }
  return startISO;
}

function formatDay(iso: string, lang: Lang, todayISO: string) {
  if (iso === todayISO) return WORDS[lang].today;
  if (iso === addDaysISO(todayISO, 1)) return WORDS[lang].tomorrow;
  const d = new Date(iso + 'T12:00:00Z');
  if (lang === 'az') return `${d.getUTCDate()} ${AZ_MONTHS[d.getUTCMonth()]}`;
  return new Intl.DateTimeFormat(LOCALES[lang], { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(d);
}

type Due = {
  task_id: string; user_id: string; title: string; date: string; time: string | null;
  tz: string; repeat: string | null; fired_at: string; is_stale: boolean;
  snooze?: boolean; // это отложенное напоминание («Отложить»)
};

function buildMessage(task: Due, lang: Lang) {
  const tz = task.tz || 'Asia/Baku';
  const today = localISO(new Date(), tz);
  const firedDay = localISO(new Date(task.fired_at), tz);
  const eventDay = nextOccurrence(task.date, task.repeat, firedDay);
  const when = [formatDay(eventDay, lang, today), task.time ? task.time.slice(0, 5) : ''].filter(Boolean).join(' · ');
  return {
    title: task.title,
    body: `${task.snooze ? '💤' : '🔔'} ${task.snooze ? WORDS[lang].snoozed : WORDS[lang].reminder}: ${when}`,
    tag: `${task.task_id}-${task.fired_at}`, // своё для каждого срабатывания, чтобы телефон каждый раз звонил
    // По нажатию откроется приложение сразу на этом деле (с кнопками «Отложить»).
    url: `${APP_URL}?task=${task.task_id}`,
  };
}


// ---------- Утренняя сводка ----------
// Те же правила показа дел, что и в приложении (src/lib/recurrence.js):
//  • разовое — в свой день;
//  • ежедневное «пока не сделаю» — сегодня, если не выполнено (или выполнено именно сегодня);
//  • неделя/месяц/год — если сегодня ближайший раз по расписанию;
//  • после «Завершить повтор» — не показываем.
type TaskRow = {
  id: string; user_id: string; title: string; date: string; time: string | null;
  repeat: string | null; repeat_until: string | null; done_dates: string[] | null; tz?: string | null;
  family_id?: string | null; assignee?: string | null;
};

function sameRule(start: string, repeat: string, iso: string) {
  const a = new Date(start + 'T12:00:00Z');
  const b = new Date(iso + 'T12:00:00Z');
  if (repeat === 'weekly') return a.getUTCDay() === b.getUTCDay();
  if (repeat === 'monthly') return a.getUTCDate() === b.getUTCDate();
  if (repeat === 'yearly') return a.getUTCDate() === b.getUTCDate() && a.getUTCMonth() === b.getUTCMonth();
  return false;
}

// Нужно ли сделать это дело сегодня (и оно ещё не выполнено)?
function dueToday(t: TaskRow, today: string) {
  const done = t.done_dates ?? [];
  if (!t.repeat) return t.date === today && !done.includes(today);
  if (t.repeat_until && today > t.repeat_until) return false;
  if (t.date > today) return false;
  if (t.repeat === 'daily') return done.length === 0;
  return sameRule(t.date, t.repeat, today) && !done.includes(today);
}

// Число на иконке приложения: невыполненные дела на сегодня + просроченные разовые
// за последние 2 недели. Та же формула, что в приложении (badgeCount в recurrence.js).
function badgeFor(rows: TaskRow[], today: string) {
  const oldest = addDaysISO(today, -14);
  return rows.filter((t) => {
    const done = t.done_dates ?? [];
    if (dueToday(t, today)) return true;
    return !t.repeat && t.date < today && t.date >= oldest && !done.includes(t.date);
  }).length;
}

// ---------- Уведомления семьи ----------
type FamEvent = {
  id: number; recipient: string; kind: 'added' | 'assigned' | 'done'; task_id: string; title: string;
  actor_name: string | null; task_date: string | null; task_time: string | null; tz: string | null;
};
const FAM_ICON = { added: '👥', assigned: '🙋', done: '✅' };

function buildFamilyMessage(ev: FamEvent, lang: Lang) {
  let body = `${WORDS[lang][ev.kind]}: ${ev.title}`;
  if (ev.kind !== 'done' && ev.task_date) {
    const today = localISO(new Date(), ev.tz || 'Asia/Baku');
    body += ` · ${formatDay(ev.task_date, lang, today)}${ev.task_time ? ' ' + ev.task_time.slice(0, 5) : ''}`;
  }
  return {
    title: `${FAM_ICON[ev.kind]} ${ev.actor_name ?? 'Daily Planner'}`,
    body,
    tag: `fam-${ev.id}`,
    url: `${APP_URL}?task=${ev.task_id}`,
  };
}

function buildDigest(list: TaskRow[], lang: Lang) {
  const sorted = [...list].sort((a, b) => (a.time ?? '99').localeCompare(b.time ?? '99'));
  const items = sorted.map((t) => (t.time ? `${t.time.slice(0, 5)} ${t.title}` : t.title));
  let body = items.slice(0, 6).join(' · ');
  if (items.length > 6) body += ` · +${items.length - 6}`;
  return { title: WORDS[lang].digest(list.length), body, tag: 'digest', url: `${APP_URL}?view=list` };
}

Deno.serve(async (req) => {
  // Защита: запускать может только наш планировщик, знающий CRON_SECRET.
  if (!CRON_SECRET || req.headers.get('x-cron-secret') !== CRON_SECRET) {
    return new Response('forbidden', { status: 403 });
  }
  if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !VAPID_SUBJECT) {
    console.error('VAPID secrets are not configured');
    return new Response('not configured', { status: 500 });
  }
  webpush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), { auth: { persistSession: false } });

  // 1) Забираем напоминания, которым пора сработать: основные, вторые и отложенные.
  const [regular, second, snoozed] = await Promise.all([
    db.rpc('claim_due_reminders'),
    db.rpc('claim_due_reminders2'),
    db.rpc('claim_due_snoozes'),
  ]);
  if (regular.error || snoozed.error) {
    console.error('claim', regular.error ?? snoozed.error);
    return new Response('db error', { status: 500 });
  }
  // Второе напоминание: если SQL 008 ещё не выполнен — просто пропускаем.
  if (second.error) console.error('claim2', second.error);
  const tasks = [
    ...(regular.data as Due[]),
    ...((second.data ?? []) as Due[]),
    ...(snoozed.data as Due[]).map((t) => ({ ...t, snooze: true })),
  ].filter((t) => !t.is_stale);

  // Утренние сводки: кому пора.
  const digests = await db.rpc('claim_due_digests');
  if (digests.error) console.error('digests', digests.error);
  const digestUsers = (digests.data ?? []) as { user_id: string; tz: string; local_date: string }[];

  // События семьи («поручили», «добавили», «выполнили»). Если SQL 010 ещё не выполнен — пропускаем.
  const famEv = await db.rpc('claim_family_events');
  if (famEv.error) console.error('family events', famEv.error);
  const familyEvents = (famEv.data ?? []) as FamEvent[];

  if (!tasks.length && !digestUsers.length && !familyEvents.length) return Response.json({ sent: 0 });

  // 2) Кому слать напоминание: личное дело — автору; общее — исполнителю, а если «Все» — всей семье.
  type Share = { id: string; family_id: string | null; assignee: string | null };
  const claimedIds = [...new Set(tasks.map((t) => t.task_id))];
  const shares = (claimedIds.length
    ? (await db.from('tasks').select('id, family_id, assignee').in('id', claimedIds)).data ?? []
    : []) as Share[];
  const shareFamIds = [...new Set(shares.filter((r) => r.family_id).map((r) => r.family_id as string))];
  const shareMembers = (shareFamIds.length
    ? (await db.from('family_members').select('user_id, family_id').in('family_id', shareFamIds)).data ?? []
    : []) as { user_id: string; family_id: string }[];
  const recipientsOf = (t: Due) => {
    const sh = shares.find((r) => r.id === t.task_id);
    if (!sh?.family_id) return [t.user_id];
    if (sh.assignee) return [sh.assignee];
    return shareMembers.filter((m) => m.family_id === sh.family_id).map((m) => m.user_id);
  };
  const reminders = tasks.map((t) => ({ task: t, to: recipientsOf(t) }));

  // Все получатели этого запуска.
  const allIds = [...new Set([
    ...reminders.flatMap((r) => r.to),
    ...digestUsers.map((u) => u.user_id),
    ...familyEvents.map((e) => e.recipient),
  ])];

  // Семьи получателей и их дела (личные + общие) — для сводки и числа на иконке.
  const { data: famRows } = await db.from('family_members').select('user_id, family_id').in('user_id', allIds);
  const famOf: Record<string, string> = {};
  for (const r of (famRows ?? []) as { user_id: string; family_id: string }[]) famOf[r.user_id] = r.family_id;
  const famList = [...new Set(Object.values(famOf))];
  const orFilter = `user_id.in.(${allIds.join(',')})` + (famList.length ? `,family_id.in.(${famList.join(',')})` : '');

  const [rowsRes, subsRes] = await Promise.all([
    db.from('tasks')
      .select('id, user_id, title, date, time, repeat, repeat_until, done_dates, tz, family_id, assignee')
      .or(orFilter),
    db.from('push_subscriptions')
      .select('id, user_id, endpoint, p256dh, auth, lang')
      .in('user_id', allIds),
  ]);
  if (rowsRes.error) console.error('tasks', rowsRes.error);
  if (subsRes.error) {
    console.error('subs', subsRes.error);
    return new Response('db error', { status: 500 });
  }
  const rows = (rowsRes.data ?? []) as TaskRow[];
  const subs = subsRes.data;
  // Дела, которые касаются человека: его личные + общие, порученные ему или «Всем».
  const rowsOf = (userId: string) =>
    rows.filter((r) =>
      r.family_id
        ? r.family_id === famOf[userId] && (!r.assignee || r.assignee === userId)
        : r.user_id === userId
    );

  // «Сегодня» у каждого человека — по его часовому поясу.
  const now = new Date();
  const todayOf: Record<string, string> = {};
  for (const u of digestUsers) todayOf[u.user_id] = u.local_date;
  for (const id of allIds) {
    if (todayOf[id]) continue;
    const tz = rows.find((r) => r.user_id === id && r.tz)?.tz || tasks.find((t) => t.user_id === id)?.tz || 'Asia/Baku';
    todayOf[id] = localISO(now, tz);
  }
  const badge: Record<string, number> = {};
  for (const id of allIds) badge[id] = badgeFor(rowsOf(id), todayOf[id]);

  const digestTasks: Record<string, TaskRow[]> = {};
  for (const u of digestUsers) {
    const list = rowsOf(u.user_id).filter((r) => dueToday(r, u.local_date));
    if (list.length) digestTasks[u.user_id] = list; // нет дел — сводку не шлём
  }

  // 3) Отправляем.
  let sent = 0;
  const dead: string[] = [];
  type Sub = { id: string; user_id: string; endpoint: string; p256dh: string; auth: string; lang: string };
  const send = async (s: Sub, message: (lang: Lang) => Record<string, string | number>) => {
    const lang = (['ru', 'az', 'en'].includes(s.lang) ? s.lang : 'ru') as Lang;
    try {
      await webpush.sendNotification(
        { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
        JSON.stringify({ ...message(lang), badge: badge[s.user_id] ?? 0 }),
        { TTL: 6 * 3600, urgency: 'high' }
      );
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      // 404/410 — устройство отписалось (удалили приложение, запретили уведомления).
      if (code === 404 || code === 410) dead.push(s.id);
      else console.error('push', code, (e as { body?: string }).body ?? String(e));
    }
  };

  const mySubs = (userId: string) => ((subs ?? []) as Sub[]).filter((s) => s.user_id === userId);
  await Promise.all([
    ...reminders.flatMap(({ task, to }) =>
      to.flatMap((userId) => mySubs(userId).map((s) => send(s, (lang) => buildMessage(task, lang))))
    ),
    ...familyEvents.flatMap((ev) => mySubs(ev.recipient).map((s) => send(s, (lang) => buildFamilyMessage(ev, lang)))),
    ...Object.entries(digestTasks).flatMap(([userId, list]) =>
      mySubs(userId).map((s) => send(s, (lang) => buildDigest(list, lang)))
    ),
  ]);

  if (dead.length) await db.from('push_subscriptions').delete().in('id', dead);

  const digestCount = Object.keys(digestTasks).length;
  console.log(`reminders: ${tasks.length}, digests: ${digestCount}, family: ${familyEvents.length}, pushes sent: ${sent}, removed devices: ${dead.length}`);
  return Response.json({ reminders: tasks.length, digests: digestCount, family: familyEvents.length, sent, removed: dead.length });
});
