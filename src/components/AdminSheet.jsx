// Админка (видна только админу): сколько людей заходит, когда и с каких устройств.
import { useCallback, useEffect, useState } from 'react';
import { adminStats } from '../lib/admin.js';

const OS = { ios: '📱 iPhone', android: '🤖 Android', desktop: '💻 Компьютер', other: '❔' };
const MODE = { app: 'приложение', browser: 'браузер' };

const pad = (n) => String(n).padStart(2, '0');
const localISO = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

// «сегодня 12:24», «вчера 09:10», «01.12 18:05», «01.12.2025»
function when(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  const now = new Date();
  const time = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (localISO(d) === localISO(now)) return `сегодня ${time}`;
  if (localISO(d) === localISO(yesterday)) return `вчера ${time}`;
  const date = `${pad(d.getDate())}.${pad(d.getMonth() + 1)}`;
  return d.getFullYear() === now.getFullYear() ? `${date} ${time}` : `${date}.${d.getFullYear()}`;
}

const dayLabel = (iso) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}`;

export default function AdminSheet({ onClose }) {
  const [stats, setStats] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('users');
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setStats(await adminStats());
    } catch (e) {
      console.error(e);
      setError(String(e?.message ?? '').includes('forbidden') ? 'Нет доступа.' : 'Не удалось загрузить. Проверьте интернет.');
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => { refresh(); }, [refresh]);

  const days = stats?.by_day ?? [];
  const max = Math.max(1, ...days.map((d) => d.visits));

  return (
    <div className="admin">
      <header className="admin__top">
        <h2>📊 Статистика</h2>
        <button type="button" className="icon-btn" onClick={refresh} disabled={loading} aria-label="Обновить">🔄</button>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="Закрыть">✕</button>
      </header>

      {error && <p className="form-error">{error}</p>}
      {!stats && !error && <p className="hint">Загружаю…</p>}

      {stats && (
        <>
          <div className="tiles">
            <div className="tile tile--accent">
              <b>{stats.active_today}</b>
              <span>заходили сегодня</span>
              <small>визитов: {stats.visits_today}</small>
            </div>
            <div className="tile">
              <b>{stats.active_7d}</b>
              <span>за 7 дней</span>
              <small>визитов: {stats.visits_7d}</small>
            </div>
            <div className="tile">
              <b>{stats.active_30d}</b>
              <span>за 30 дней</span>
            </div>
            <div className="tile">
              <b>{stats.users_total}</b>
              <span>всего пользователей</span>
              <small>новых за 7 дней: +{stats.users_new_7d}</small>
            </div>
          </div>

          <section className="admin__card">
            <h3>Визиты за 30 дней</h3>
            <div className="bars" role="img" aria-label="Визиты по дням за 30 дней">
              {days.map((d) => (
                <div
                  key={d.day}
                  className={`bars__col${d.day === stats.today ? ' is-today' : ''}`}
                  title={`${dayLabel(d.day)}: визитов ${d.visits}, людей ${d.users}`}
                >
                  {d.visits > 0 && <span className="bars__n">{d.visits}</span>}
                  <span className="bars__bar" style={{ height: `${(d.visits / max) * 100}%` }} />
                </div>
              ))}
            </div>
            {days.length > 0 && (
              <div className="bars__axis">
                <span>{dayLabel(days[0].day)}</span>
                <span>{dayLabel(days[Math.floor(days.length / 2)].day)}</span>
                <span>сегодня</span>
              </div>
            )}
          </section>

          <div className="segmented segmented--full" role="tablist">
            <button type="button" role="tab" aria-selected={tab === 'users'} className={tab === 'users' ? 'is-active' : ''} onClick={() => setTab('users')}>
              Пользователи ({stats.users.length})
            </button>
            <button type="button" role="tab" aria-selected={tab === 'recent'} className={tab === 'recent' ? 'is-active' : ''} onClick={() => setTab('recent')}>
              Последние визиты
            </button>
          </div>

          {tab === 'users' && (
            <ul className="admin__list">
              {stats.users.map((u) => (
                <li key={u.email}>
                  <div className="admin__row">
                    <span className="avatar" style={{ background: u.last_visit ? '#4f7cff' : '#9aa3b2' }}>
                      {(u.name || u.email || '?').slice(0, 1).toUpperCase()}
                    </span>
                    <div className="admin__who">
                      <b>{u.name || u.email}</b>
                      {u.name && <small>{u.email}</small>}
                    </div>
                  </div>
                  <div className="admin__meta">
                    <span>🕒 {u.last_visit ? when(u.last_visit) : 'ещё не заходил(а)'}</span>
                    {u.os && <span>{OS[u.os]} · {MODE[u.mode]}</span>}
                    <span>визитов за 30 дн: {u.visits_30d}</span>
                    <span>дел: {u.tasks}</span>
                    {u.family && <span>👥 {u.family}</span>}
                    <span>
                      рег. {when(u.created_at)} · {u.provider === 'google' ? 'Google' : 'почта'}
                    </span>
                  </div>
                </li>
              ))}
            </ul>
          )}

          {tab === 'recent' && (
            <ul className="admin__list admin__list--compact">
              {stats.recent.length === 0 && <li className="hint">Визитов пока нет.</li>}
              {stats.recent.map((v, i) => (
                <li key={i}>
                  <span className="admin__time">{when(v.at)}</span>
                  <span className="admin__email">{v.email}</span>
                  <span className="admin__dev">{OS[v.os]} · {MODE[v.mode]}</span>
                </li>
              ))}
            </ul>
          )}

          <p className="hint">
            Визит — открытие приложения или возврат после перерыва больше 30 минут. Визиты хранятся 180 дней.
          </p>
        </>
      )}
    </div>
  );
}
