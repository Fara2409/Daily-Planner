// Окно добавления / изменения дела.
// На этапе 3 его будет заполнять ИИ после голосовой фразы, а человек только проверит.
import { useState } from 'react';
import { REPEATS } from '../lib/recurrence.js';
import { DEFAULT_SETTINGS } from '../lib/settings.js';
import { eveningBefore, todayISO, fromISO, pad } from '../lib/dates.js';

// Второе напоминание по умолчанию: за час до времени дела, а если время не указано — утром в день дела.
function defaultSecond(draft, morning) {
  if (!draft.time) return `${draft.date}T${morning}`;
  const d = new Date(`${draft.date}T${draft.time}`);
  d.setHours(d.getHours() - 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// Варианты «Отложить»: через час, вечером (если вечер уже близко — завтра вечером), завтра утром.
// «Утро» и «вечер» — из настроек человека (по умолчанию 09:00 и 19:00).
function snoozeOptions(t, times) {
  const now = new Date();
  const at = (days, hhmm) => {
    const [h, m] = hhmm.split(':').map(Number);
    const d = new Date(now);
    d.setDate(d.getDate() + days);
    d.setHours(h, m, 0, 0);
    return d;
  };
  // до вечера меньше часа (или он уже прошёл) — предлагаем завтрашний вечер
  const lateEvening = at(0, times.eveningTime) - now < 60 * 60 * 1000;
  return [
    { label: `⏰ ${t('snoozeHour')}`, at: new Date(now.getTime() + 60 * 60 * 1000) },
    {
      label: `🌆 ${lateEvening ? t('snoozeTomorrowEvening') : t('snoozeEvening')}`,
      at: at(lateEvening ? 1 : 0, times.eveningTime),
    },
    { label: `☀️ ${t('snoozeTomorrowMorning')}`, at: at(1, times.morningTime) },
  ];
}

export default function TaskForm({
  task, isNew, t, names, onSave, onDelete, onClose, heard, counter, snooze, dayTimes = DEFAULT_SETTINGS,
  family = null, userId,
}) {
  const [draft, setDraft] = useState(task);
  const [error, setError] = useState('');

  const set = (field) => (e) => setDraft({ ...draft, [field]: e.target.value });

  // Общее дело сделать личным может только его автор (так же проверяет и сервер).
  const lockedShared = !isNew && !!task.familyId && !!task.ownerId && task.ownerId !== userId;
  const setShared = (shared) =>
    setDraft({ ...draft, familyId: shared ? family.id : null, assignee: shared ? draft.assignee ?? null : null });

  const toggleReminder = (e) =>
    setDraft({ ...draft, remindAt: e.target.checked ? eveningBefore(draft.date, dayTimes.eveningTime) : '', remind2At: '' });

  const submit = (e) => {
    e.preventDefault();
    if (!draft.title.trim()) return setError(t('titleRequired'));
    onSave({ ...draft, title: draft.title.trim(), notes: draft.notes.trim() });
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>{isNew ? t('newTask') : t('editTask')}{counter && <span className="sheet__counter">{counter}</span>}</h2>
        {snooze && (
          <div className="snooze">
            <span>{t('snoozeTitle')}</span>
            <div className="snooze__buttons">
              {snoozeOptions(t, dayTimes).map((o) => (
                <button
                  key={o.label}
                  type="button"
                  className="btn btn--small"
                  onClick={() => onSave({ ...draft, snoozeAt: o.at.toISOString() })}
                >
                  {o.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {heard && (
          <p className="heard">
            <span>{t('heard')}:</span> «{heard}»
          </p>
        )}

        <label>
          {t('title')}
          <input
            // Клавиатура открывается сама только для нового дела, добавленного вручную.
            // При просмотре дела и после голосового ввода — не мешаем: всё уже заполнено.
            autoFocus={isNew && !heard}
            value={draft.title}
            onChange={(e) => { setError(''); set('title')(e); }}
            placeholder={t('titlePlaceholder')}
          />
        </label>
        {error && <p className="form-error">{error}</p>}

        <div className="row">
          <label>
            {t('date')}
            <input type="date" required value={draft.date} onChange={set('date')} />
          </label>
          <label>
            {t('time')}
            <input type="time" value={draft.time} onChange={set('time')} />
          </label>
        </div>

        <label>
          {t('repeat')}
          <select
            value={draft.repeat ?? ''}
            onChange={(e) => setDraft({ ...draft, repeat: e.target.value || null })}
          >
            <option value="">{t('repeatNone')}</option>
            {REPEATS.map((r) => <option key={r} value={r}>{t(r)}</option>)}
          </select>
        </label>

        {!isNew && task.repeat && (
          <div className="repeat-end">
            {task.repeatUntil ? (
              <>
                <span>{t('repeatEnded').replace('{date}', names.dayMonth(fromISO(task.repeatUntil)))}</span>
                <button type="button" className="link-btn" onClick={() => onSave({ ...draft, repeatUntil: '' })}>
                  {t('resumeRepeat')}
                </button>
              </>
            ) : (
              <button
                type="button"
                className="btn btn--small"
                onClick={() => {
                  if (window.confirm(t('endRepeatConfirm'))) onSave({ ...draft, repeatUntil: todayISO() });
                }}
              >
                ⏹ {t('endRepeat')}
              </button>
            )}
          </div>
        )}

        {family && (
          <div className="share">
            <div className="segmented segmented--full" role="radiogroup">
              <button
                type="button"
                role="radio"
                aria-checked={!draft.familyId}
                className={!draft.familyId ? 'is-active' : ''}
                onClick={() => setShared(false)}
                disabled={lockedShared}
              >
                🔒 {t('personal')}
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={!!draft.familyId}
                className={draft.familyId ? 'is-active' : ''}
                onClick={() => setShared(true)}
              >
                👥 {t('shared')}
              </button>
            </div>
            {lockedShared && <p className="hint">{t('sharedOnlyAuthor')}</p>}

            {draft.familyId && (
              <div className="who">
                <span className="who__label">{t('whoDoes')}</span>
                <div className="chips">
                  <button
                    type="button"
                    className={`chip${!draft.assignee ? ' is-active' : ''}`}
                    onClick={() => setDraft({ ...draft, assignee: null })}
                  >
                    👥 {t('everyone')}
                  </button>
                  {family.members.map((m) => (
                    <button
                      key={m.userId}
                      type="button"
                      className={`chip${draft.assignee === m.userId ? ' is-active' : ''}`}
                      style={{ '--chip': m.color }}
                      onClick={() => setDraft({ ...draft, assignee: m.userId })}
                    >
                      <span className="avatar avatar--xs" style={{ background: m.color }}>
                        {m.name.slice(0, 1).toUpperCase()}
                      </span>
                      {m.userId === userId ? t('me') : m.name}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <label className="check">
          <input type="checkbox" checked={!!draft.remindAt} onChange={toggleReminder} />
          {t('remind')}
        </label>
        {draft.remindAt && (
          <div className="reminders">
            <input type="datetime-local" value={draft.remindAt} onChange={set('remindAt')} />
            {draft.remind2At ? (
              <div className="reminders__second">
                <input
                  type="datetime-local"
                  value={draft.remind2At}
                  onChange={set('remind2At')}
                  aria-label={t('remind2')}
                />
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('remind2Remove')}
                  title={t('remind2Remove')}
                  onClick={() => setDraft({ ...draft, remind2At: '' })}
                >
                  ✕
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="link-btn reminders__add"
                onClick={() => setDraft({ ...draft, remind2At: defaultSecond(draft, dayTimes.morningTime) })}
              >
                + {t('remind2Add')}
              </button>
            )}
          </div>
        )}

        <label>
          {t('notes')}
          <textarea rows={2} value={draft.notes} onChange={set('notes')} />
        </label>

        <div className="sheet__actions">
          {!isNew && (
            <button type="button" className="btn btn--danger" onClick={() => onDelete(draft.id)}>
              {t('delete')}
            </button>
          )}
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>{t('cancel')}</button>
          <button type="submit" className="btn btn--primary">{t('save')}</button>
        </div>
      </form>
    </div>
  );
}
