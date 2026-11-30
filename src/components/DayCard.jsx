// Карточка одного дня: заголовок и список дел.
import { fromISO } from '../lib/dates.js';
import { isDone } from '../lib/recurrence.js';

// Метка общего дела: кружок с буквой исполнителя или 👥, если делают все.
function Who({ task, people, userId, t }) {
  const p = task.assignee && people[task.assignee];
  if (!p) return <span className="who-badge" title={t('everyone')}>👥</span>;
  const label = task.assignee === userId ? t('me') : p.name;
  return (
    <span className="avatar avatar--xs who-badge" style={{ background: p.color }} title={`${t('whoDoes')}: ${label}`}>
      {p.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export default function DayCard({
  iso, tasks, isToday, names, t, onAdd, onEdit, onToggle, label, overdue, people = {}, userId,
}) {
  const date = fromISO(iso);

  return (
    <section className={`day-card${isToday ? ' is-today' : ''}${overdue ? ' is-overdue' : ''}`}>
      <header className="day-card__head">
        <div>
          <span className="day-card__weekday">{label ?? names.weekday(date)}</span>
          <span className="day-card__date">{names.dayMonth(date)}</span>
        </div>
        <button className="icon-btn" onClick={() => onAdd(iso)} aria-label={t('add')}>
          +
        </button>
      </header>

      {tasks.length === 0 ? (
        <p className="day-card__empty">{t('empty')}</p>
      ) : (
        <ul className="task-list">
          {tasks.map((task) => {
            const done = isDone(task, iso);
            return (
              <li key={task.id} className={`task${done ? ' is-done' : ''}${task.familyId ? ' is-shared' : ''}`}>
                <input
                  type="checkbox"
                  checked={done}
                  onChange={() => onToggle(task, iso)}
                  aria-label={task.title}
                />
                <button className="task__body" onClick={() => onEdit(task)}>
                  <span className="task__title">
                    {task.familyId && <Who task={task} people={people} userId={userId} t={t} />}
                    {task.title}
                  </span>
                  <span className="task__meta">
                    {done && task.familyId && task.doneBy && task.doneBy !== userId && people[task.doneBy] && (
                      <span className="task__doneby">✓ {people[task.doneBy].name}</span>
                    )}
                    {task.time && <span>{task.time}</span>}
                    {task.remindAt && <span title={t('remind')}>🔔{task.remind2At ? '×2' : ''}</span>}
                    {task.snoozeAt && new Date(task.snoozeAt) > new Date() && (
                      <span title={t('snoozeTitle')}>
                        💤 {new Date(task.snoozeAt).toTimeString().slice(0, 5)}
                      </span>
                    )}
                    {task.repeat && (
                      <span title={t(task.repeat)}>
                        ↻ {t(task.repeat)}
                        {task.repeatUntil && ` · ${t('untilDate').replace('{date}', names.dayMonth(fromISO(task.repeatUntil)))}`}
                      </span>
                    )}
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
