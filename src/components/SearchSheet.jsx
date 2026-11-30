// Поиск по делам: по названию и заметкам.
// Ищем прямо на телефоне среди уже загруженных дел — мгновенно, без сервера и без лимитов ИИ.
import { useMemo, useState } from 'react';
import { fromISO } from '../lib/dates.js';
import { isDone, dailyDoneOn, nextOccurrence } from '../lib/recurrence.js';

const MAX_RESULTS = 50;

// Приводим текст к простому виду, чтобы «Фархад» = «фархад», «ё» = «е»,
// а «Fərhad» находился и как «Ferhad» (буквы без точек и хвостиков).
export function normalize(s) {
  return String(s ?? '')
    .toLocaleLowerCase()
    .replace(/ё/g, 'е')
    .replace(/ə/g, 'e')
    .replace(/ı/g, 'i')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

// Какой день показать у найденного дела.
function keyDate(task, today) {
  if (!task.repeat) return task.date;
  if (task.repeat === 'daily') return dailyDoneOn(task) ?? (task.date > today ? task.date : today);
  return nextOccurrence(task, today) ?? task.date;
}

// Выполнено ли дело (для зачёркивания в результатах).
function doneState(task, iso) {
  if (task.repeat === 'daily') return !!dailyDoneOn(task);
  return isDone(task, iso);
}

export function searchTasks(tasks, query, today) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const found = tasks
    .filter((task) => {
      const text = normalize(`${task.title} ${task.notes}`);
      return words.every((w) => text.includes(w)); // все слова запроса должны встретиться
    })
    .map((task) => ({ task, iso: keyDate(task, today) }));
  // Сначала ближайшие (сегодня и дальше), потом прошедшие — от свежих к старым.
  const upcoming = found.filter((x) => x.iso >= today).sort((a, b) => a.iso.localeCompare(b.iso));
  const past = found.filter((x) => x.iso < today).sort((a, b) => b.iso.localeCompare(a.iso));
  return [...upcoming, ...past];
}

export default function SearchSheet({ tasks, today, t, names, onOpen, onClose }) {
  const [query, setQuery] = useState('');
  const results = useMemo(() => searchTasks(tasks, query, today), [tasks, query, today]);
  const thisYear = today.slice(0, 4);

  const dayLabel = (iso) => {
    const d = fromISO(iso);
    const base = `${names.weekday(d)}, ${names.dayMonth(d)}`;
    return iso.slice(0, 4) === thisYear ? base : `${base} ${iso.slice(0, 4)}`;
  };

  return (
    <div className="sheet-backdrop sheet-backdrop--top" onClick={onClose}>
      <div className="sheet sheet--search" onClick={(e) => e.stopPropagation()}>
        <div className="search__bar">
          <input
            type="search"
            autoFocus // для поиска клавиатура нужна сразу
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('searchPlaceholder')}
            aria-label={t('search')}
            enterKeyHint="search"
          />
          <button type="button" className="btn" onClick={onClose}>{t('close')}</button>
        </div>

        {query.trim() && results.length === 0 && <p className="hint">{t('searchEmpty')}</p>}

        <ul className="search__results">
          {results.slice(0, MAX_RESULTS).map(({ task, iso }) => (
            <li key={task.id}>
              <button
                type="button"
                className={`search__item${doneState(task, iso) ? ' is-done' : ''}${iso < today ? ' is-past' : ''}`}
                onClick={() => onOpen(task)}
              >
                <span className="search__title">{task.title}</span>
                <span className="search__meta">
                  <span>{dayLabel(iso)}</span>
                  {task.time && <span>{task.time}</span>}
                  {task.repeat && <span>🔁 {t(task.repeat)}</span>}
                  {task.remindAt && <span>🔔</span>}
                </span>
                {task.notes && <span className="search__notes">{task.notes}</span>}
              </button>
            </li>
          ))}
        </ul>
        {results.length > MAX_RESULTS && (
          <p className="hint">{t('searchMore').replace('{n}', results.length - MAX_RESULTS)}</p>
        )}
      </div>
    </div>
  );
}
