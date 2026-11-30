// Повторяющиеся дела.
// task.repeat: null (разовое) | 'daily' | 'weekly' | 'monthly' | 'yearly'.
//
// Ежедневное дело = «напоминать каждый день, пока не сделаю»:
//   • не выполнено — видно на «сегодня» и «завтра» (с даты начала), прошлые дни чистые;
//   • выполнено (отмечено в какой-то день) — видно только в этот день, зачёркнутым,
//     и больше не появляется и не напоминает.
//
// task.repeatUntil ('YYYY-MM-DD' или '') — «Завершить повтор»: последний день, когда дело действует.
//
// Еженедельное / ежемесячное / ежегодное = расписание:
//   • в календаре виден только ближайший раз (сегодня или позже);
//   • прошлые разы видны, только если были отмечены выполненными.

import { addDays, fromISO, toISO } from './dates.js';

export const REPEATS = ['daily', 'weekly', 'monthly', 'yearly'];

export const isDone = (task, iso) => (task.doneDates ?? []).includes(iso);

// Ежедневное дело выполнено? Возвращает день выполнения или null.
export const dailyDoneOn = (task) => {
  const dates = [...(task.doneDates ?? [])].sort();
  return dates.length ? dates[dates.length - 1] : null;
};

// Ежедневное дело не выполнено и уже «переехало» с даты начала.
export const isCarriedOver = (task, today) =>
  task.repeat === 'daily' && !dailyDoneOn(task) && task.date < today &&
  !(task.repeatUntil && task.repeatUntil < today);

// Попадает ли день iso под правило повтора (без учёта «ближайшего раза»).
function matchesRule(task, iso) {
  if (iso < task.date) return false;
  const start = fromISO(task.date);
  const day = fromISO(iso);
  switch (task.repeat) {
    case 'weekly':
      return start.getDay() === day.getDay();
    case 'monthly':
      return start.getDate() === day.getDate();
    case 'yearly':
      return start.getDate() === day.getDate() && start.getMonth() === day.getMonth();
    default:
      return false;
  }
}

// Ближайший раз по расписанию, начиная с from (включительно).
export function nextOccurrence(task, from) {
  let d = fromISO(from > task.date ? from : task.date);
  for (let i = 0; i < 400; i++) {
    const iso = toISO(d);
    if (matchesRule(task, iso)) return iso;
    d = addDays(d, 1);
  }
  return null;
}

// Показывать ли дело в день iso (today — сегодняшняя дата 'YYYY-MM-DD').
export function occursOn(task, iso, today) {
  if (!task.repeat) return task.date === iso;
  if (task.repeatUntil && iso > task.repeatUntil) return isDone(task, iso); // повтор завершён

  if (task.repeat === 'daily') {
    const done = dailyDoneOn(task);
    if (done) return iso === done;
    const anchor = today > task.date ? today : task.date;
    return iso === anchor || iso === toISO(addDays(fromISO(anchor), 1));
  }

  // weekly / monthly / yearly
  if (!matchesRule(task, iso)) return false;
  if (iso < today) return isDone(task, iso);
  return iso === nextOccurrence(task, today);
}

// Число на значке иконки приложения: невыполненные дела на сегодня
// + просроченные разовые за последние 2 недели (как в разделе «Просрочено»).
// Ежедневные «пока не сделаю» уже входят в «сегодня».
export function badgeCount(tasks, today) {
  const oldest = toISO(addDays(fromISO(today), -14));
  return tasks.filter(
    (x) =>
      (occursOn(x, today, today) && !isDone(x, today)) ||
      (!x.repeat && x.date < today && x.date >= oldest && !isDone(x, x.date))
  ).length;
}
