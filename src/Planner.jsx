// Планировщик: шапка, переключатель Неделя/Месяц, календарь и кнопка «+».
// Дела хранятся на сервере Supabase; на экране мы сразу показываем изменение,
// а сохранение идёт в фоне (если не удалось — показываем ошибку и перезагружаем).
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import DayCard from './components/DayCard.jsx';
import MonthGrid from './components/MonthGrid.jsx';
import TaskForm from './components/TaskForm.jsx';
import LangSwitch from './components/LangSwitch.jsx';
import VoiceButton from './components/VoiceButton.jsx';
import NotificationsCard from './components/NotificationsCard.jsx';
import Agenda from './components/Agenda.jsx';
import DeleteAccount from './components/DeleteAccount.jsx';
import SettingsSheet from './components/SettingsSheet.jsx';
import SearchSheet from './components/SearchSheet.jsx';
import FamilySheet from './components/FamilySheet.jsx';
import JoinFamilySheet from './components/JoinFamilySheet.jsx';
import { loadFamily, getPendingInvite } from './lib/family.js';
import AdminSheet from './components/AdminSheet.jsx';
import { isAdmin, logVisit } from './lib/admin.js';
import { DEFAULT_SETTINGS, loadSettings } from './lib/settings.js';
import { addDays, addMonths, fromISO, todayISO, toISO, weekDays } from './lib/dates.js';
import { occursOn, isDone, nextOccurrence, badgeCount } from './lib/recurrence.js';
import { setBadge } from './lib/badge.js';
import { LOCALES } from './lib/i18n.js';
import { newTask, getSetting, setSetting, loadLocalTasks, clearLocalTasks } from './lib/storage.js';
import { dateNames } from './lib/i18n.js';
import * as api from './lib/api.js';
import { signOut, supabase } from './lib/supabase.js';

// Сортировка: сначала дела со временем (по времени), потом без времени.
const byTime = (a, b) => (a.time || '99').localeCompare(b.time || '99');

export default function Planner({ user, lang, setLang, t }) {
  const [view, setView] = useState(
    () => new URLSearchParams(window.location.search).get('view') || getSetting('view', 'week')
  );
  const [settings, setSettings] = useState(DEFAULT_SETTINGS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);     // окно поиска
  const [family, setFamily] = useState(null);              // моя семья { id, name, members } или null
  const [familyOpen, setFamilyOpen] = useState(false);     // окно «Семья»
  const [joinToken, setJoinToken] = useState(getPendingInvite); // открыли ссылку-приглашение
  const [admin, setAdmin] = useState(false);               // показывать ли кнопку «Админка»
  const [adminOpen, setAdminOpen] = useState(false);
  const [cursor, setCursor] = useState(() => new Date()); // какую неделю/месяц показываем
  const [selected, setSelected] = useState(todayISO);      // выбранный день в режиме «Месяц»
  const [tasks, setTasks] = useState(null);                // null = ещё загружаем
  const [editing, setEditing] = useState(null);            // { task, isNew } или null
  const [voiceQueue, setVoiceQueue] = useState([]);        // дела, распознанные голосом, ждут проверки
  const [voiceInfo, setVoiceInfo] = useState(null);        // { transcript, total } для подписи в форме
  const [error, setError] = useState(''); // ключ перевода ошибки, например 'errorSave'
  const [deleting, setDeleting] = useState(false);          // открыто окно «Удалить аккаунт»
  const [answer, setAnswer] = useState(null);              // ответ на «что у меня завтра?» { title, lines }
  const [slide, setSlide] = useState('');                  // направление анимации: 'next' | 'prev'
  const touch = useRef(null);                              // где начался свайп
  // Какое дело открыть, когда человек нажал на уведомление (?task=… или сообщение от фонового помощника)
  const [openId, setOpenId] = useState(() => new URLSearchParams(window.location.search).get('task'));

  const names = dateNames(lang);
  const today = todayISO();

  useEffect(() => { setSetting('view', view); }, [view]);
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('view')) {
      window.history.replaceState(null, '', window.location.pathname);
    }
  }, []);

  // --- загрузка дел с сервера ---
  const load = useCallback(async () => {
    setError('');
    try {
      // Дела, созданные на этапе 1 (только на этом телефоне), один раз переносим на сервер.
      const local = loadLocalTasks();
      if (local.length) {
        await api.saveTasks(local);
        clearLocalTasks();
      }
      setTasks(await api.fetchTasks());
    } catch (e) {
      console.error(e);
      setError('errorLoad');
      setTasks((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  // --- семья ---
  const reloadFamily = useCallback(async () => {
    try {
      setFamily(await loadFamily(user.id));
    } catch (e) {
      console.error('family', e);
    }
  }, [user.id]);
  useEffect(() => { reloadFamily(); }, [reloadFamily]);

  // Визит (для статистики) и проверка, админ ли я — проверяет сервер.
  useEffect(() => {
    logVisit(lang);
    isAdmin().then(setAdmin);
  }, [user.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // Участники по id: для кружков «Кто делает» и «✓ Айсель».
  const people = useMemo(
    () => Object.fromEntries((family?.members ?? []).map((m) => [m.userId, m])),
    [family]
  );
  // Вступили / вышли / создали семью — обновляем и семью, и дела.
  const familyChanged = async () => {
    await reloadFamily();
    await load();
  };

  // Мгновенное обновление: кто-то из семьи добавил или отметил дело — сразу подтягиваем изменения.
  // Небольшая пауза, чтобы несколько изменений подряд не вызывали несколько загрузок.
  useEffect(() => {
    let timer = null;
    const channel = supabase
      .channel('tasks-live')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          load();
          reloadFamily(); // в семью мог вступить новый человек — чтобы показать «✓ Айсель»
        }, 400);
      })
      .subscribe();
    return () => {
      clearTimeout(timer);
      supabase.removeChannel(channel);
    };
  }, [load, reloadFamily]);

  // Вернулись в приложение (оно было свёрнуто) — обновляем дела: мог наступить новый день
  // или что-то поменялось на другом устройстве.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      load();
      reloadFamily();
      logVisit(lang); // вернулись в приложение (сервер не посчитает повтор в течение 30 минут)
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [load, reloadFamily, lang]);

  // Число на иконке приложения: сколько дел осталось на сегодня + просроченные.
  useEffect(() => {
    // Общие дела, порученные другому человеку, в моё число не входят.
    if (tasks) setBadge(badgeCount(tasks.filter((x) => !x.assignee || x.assignee === user.id), today));
  }, [tasks, today, user.id]);

  // Настройки с сервера (и сохранить часовой пояс/язык устройства для утренней сводки).
  useEffect(() => {
    loadSettings(user.id, lang).then(setSettings).catch((e) => console.error('settings', e));
  }, [user.id, lang]);

  // Приложение уже было открыто, а человек нажал на уведомление — фоновый помощник сообщает, что открыть.
  useEffect(() => {
    const onMessage = (e) => {
      if (e.data?.type === 'open-task') setOpenId(e.data.id);
      if (e.data?.type === 'open-view') setView(e.data.view);
      if (e.data?.type === 'open-task' || e.data?.type === 'open-view') {
        load(); // заодно обновим дела: пока приложение было свёрнуто, могло что-то измениться
      }
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => navigator.serviceWorker?.removeEventListener('message', onMessage);
  }, [load]);

  // Когда дела загружены — открываем нужное дело с кнопками «Отложить».
  useEffect(() => {
    if (!openId || !tasks) return;
    const task = tasks.find((x) => x.id === openId);
    if (task) setEditing({ task, isNew: false, snooze: true });
    setOpenId(null);
    window.history.replaceState(null, '', window.location.pathname); // убираем ?task=… из адреса
  }, [openId, tasks]);

  // Выполнить сохранение в фоне; при ошибке — сообщить и вернуть данные с сервера.
  const sync = async (request) => {
    try {
      await request;
    } catch (e) {
      console.error(e);
      setError('errorSave');
      load();
    }
  };

  const list = tasks ?? [];
  const tasksOn = (iso) => list.filter((task) => occursOn(task, iso, today)).sort(byTime);

  // --- навигация ---
  const move = (dir) => {
    setSlide(dir > 0 ? 'next' : 'prev');
    setCursor(view === 'week' ? addDays(cursor, 7 * dir) : addMonths(cursor, dir));
  };

  // --- свайп пальцем: влево — вперёд, вправо — назад ---
  const onTouchStart = (e) => {
    const t0 = e.touches[0];
    touch.current = { x: t0.clientX, y: t0.clientY, time: Date.now() };
  };
  const onTouchEnd = (e) => {
    const start = touch.current;
    touch.current = null;
    if (!start || view === 'list' || editing) return;
    const t1 = e.changedTouches[0];
    const dx = t1.clientX - start.x;
    const dy = t1.clientY - start.y;
    // Считаем свайпом только уверенное горизонтальное движение,
    // чтобы обычная прокрутка вверх-вниз не перелистывала неделю.
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && Date.now() - start.time < 800) {
      move(dx < 0 ? 1 : -1);
    }
  };

  const goToday = () => {
    setCursor(new Date());
    setSelected(today);
  };

  const selectDay = (iso) => {
    setSelected(iso);
    const d = fromISO(iso);
    if (d.getMonth() !== cursor.getMonth()) setCursor(d); // нажали на день соседнего месяца
  };

  // --- действия с делами ---
  // Новое дело: если в прошлый раз создавали общее — предлагаем общее снова.
  const openNew = (iso) => {
    const task = { ...newTask(iso), ownerId: user.id };
    if (family && getSetting('lastShared') === '1') task.familyId = family.id;
    setEditing({ task, isNew: true });
  };
  const openEdit = (task) => setEditing({ task, isNew: false });

  const save = (task) => {
    if (editing?.isNew && family) setSetting('lastShared', task.familyId ? '1' : '0');
    setTasks((prev) =>
      prev.some((x) => x.id === task.id) ? prev.map((x) => (x.id === task.id ? task : x)) : [...prev, task]
    );
    closeForm();
    sync(api.saveTask(task));
  };

  const remove = (id) => {
    if (!window.confirm(t('deleteConfirm'))) return;
    setTasks((prev) => prev.filter((x) => x.id !== id));
    setEditing(null);
    sync(api.deleteTask(id));
  };

  const dones = (task) => (task.doneDates ?? []).length;
  const toggleDone = (task, iso) => {
    const doneDates = isDone(task, iso)
      ? task.doneDates.filter((d) => d !== iso)
      : [...(task.doneDates ?? []), iso];
    // Кто отметил — видно всей семье («✓ Айсель»).
    const updated = { ...task, doneDates, doneBy: doneDates.length > dones(task) ? user.id : doneDates.length ? task.doneBy : null };
    setTasks((prev) => prev.map((x) => (x.id === task.id ? updated : x)));
    sync(api.saveTask(updated));
  };

  // --- голосовой ввод ---
  // ИИ вернул список дел → показываем их по одному в форме, человек проверяет и сохраняет.
  const openVoiceTask = (queue, total, transcript) => {
    if (!queue.length) {
      setVoiceInfo(null);
      return setEditing(null);
    }
    const [first, ...rest] = queue;
    setVoiceQueue(rest);
    setVoiceInfo({ transcript, total, n: total - rest.length });
    // «Напомни Айсель купить хлеб» → общее дело, исполнитель Айсель.
    const { shared, assigneeId, ...fields } = first;
    const task = { ...newTask(first.date), ...fields, ownerId: user.id };
    if (family && shared) {
      task.familyId = family.id;
      task.assignee = people[assigneeId] ? assigneeId : null;
    }
    setEditing({ task, isNew: true });
    setView('week');
    setCursor(fromISO(first.date)); // показать неделю этого дела
    setSelected(first.date);
  };

  const onVoiceResult = (res) => {
    if (!res?.understood) return setError('v_not_understood');
    setError('');
    setAnswer(null);
    const target = list.find((x) => x.id === res.targetId);

    switch (res.intent) {
      case 'create':
        return openVoiceTask(res.tasks, res.tasks.length, res.transcript);

      case 'move': {
        // «Перенеси стрижку на воскресенье»: открываем дело с новой датой — человек проверяет и сохраняет.
        if (!target) return setError('v_not_found');
        const shiftDays = Math.round((fromISO(res.newDate) - fromISO(target.date)) / 86400000);
        // напоминания сдвигаем на столько же дней, время напоминаний сохраняем
        const shift = (at) => {
          if (!at) return at;
          const [d, tm] = at.split('T');
          return `${toISO(addDays(fromISO(d), shiftDays))}T${tm}`;
        };
        const moved = {
          ...target,
          date: res.newDate,
          time: res.newTime || target.time,
          remindAt: shift(target.remindAt),
          remind2At: shift(target.remind2At),
        };
        setVoiceInfo({ transcript: res.transcript, total: 1, n: 1 });
        setEditing({ task: moved, isNew: false });
        setView('week');
        setCursor(fromISO(res.newDate));
        return;
      }

      case 'complete': {
        // «Я отменил подписку»: спрашиваем подтверждение и ставим галочку.
        if (!target) return setError('v_not_found');
        const iso = !target.repeat ? target.date
          : target.repeat === 'daily' ? today
          : nextOccurrence(target, today) ?? today;
        if (isDone(target, iso)) return;
        if (window.confirm(t('voiceCompleteConfirm').replace('{title}', target.title))) toggleDone(target, iso);
        return;
      }

      case 'query': {
        // «Что у меня завтра?»: показываем день, список сверху и читаем вслух.
        const iso = res.queryDate;
        const dayTasks = tasksOn(iso).filter((x) => !isDone(x, iso));
        const dayName =
          iso === today ? t('today')
          : iso === toISO(addDays(fromISO(today), 1)) ? t('tomorrow')
          : `${names.weekday(fromISO(iso))}, ${names.dayMonth(fromISO(iso))}`;
        const lines = dayTasks.map((x) => (x.time ? `${x.time} — ${x.title}` : x.title));
        setAnswer({ title: dayName, lines });
        setView('week');
        setCursor(fromISO(iso));
        speak(lines.length ? `${dayName}: ${lines.join('. ')}` : `${dayName}: ${t('empty')}`);
        return;
      }

      case 'not_found':
        return setError('v_not_found');

      default:
        return setError('v_not_understood');
    }
  };

  // Прочитать ответ вслух (встроенный синтезатор речи телефона).
  const speak = (text) => {
    try {
      window.speechSynthesis?.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = LOCALES[lang];
      window.speechSynthesis?.speak(u);
    } catch {
      /* нет синтезатора — просто показываем текст */
    }
  };

  const onVoiceError = (code) => setError(`v_${code}`);

  // После сохранения/закрытия формы — открыть следующее распознанное дело, если есть.
  const closeForm = () => {
    if (voiceQueue.length) openVoiceTask(voiceQueue, voiceInfo.total, voiceInfo.transcript);
    else {
      setEditing(null);
      setVoiceInfo(null);
    }
  };

  const logout = () => {
    if (window.confirm(t('signOutConfirm'))) {
      setBadge(0); // вышли — значок убираем
      signOut();
    }
  };

  // --- заголовок периода ---
  const days = weekDays(cursor);
  const periodTitle =
    view === 'week'
      ? `${names.dayMonthShort(days[0])} – ${names.dayMonthShort(days[6])} ${days[6].getFullYear()}`
      : names.monthYear(cursor);

  const dayProps = { names, t, onAdd: openNew, onEdit: openEdit, onToggle: toggleDone, people, userId: user.id };

  return (
    <div className="app">
      <header className="topbar">
        <h1>Daily Planner</h1>
        <div className="topbar__right">
          <LangSwitch lang={lang} onChange={setLang} />
          <button className="icon-btn" onClick={() => setFamilyOpen(true)} aria-label={t('family')}>👥</button>
          <button className="icon-btn" onClick={() => setSearchOpen(true)} aria-label={t('search')}>🔍</button>
          <button className="icon-btn" onClick={() => setSettingsOpen(true)} aria-label={t('settings')}>⚙️</button>
        </div>
      </header>

      <nav className="toolbar">
        <div className="segmented">
          <button className={view === 'week' ? 'is-active' : ''} onClick={() => setView('week')}>
            {t('week')}
          </button>
          <button className={view === 'month' ? 'is-active' : ''} onClick={() => setView('month')}>
            {t('month')}
          </button>
          <button className={view === 'list' ? 'is-active' : ''} onClick={() => setView('list')}>
            {t('list')}
          </button>
        </div>
        <button className="btn btn--small" onClick={goToday}>{t('today')}</button>
      </nav>

      {view !== 'list' && <div className="period">
        <button className="icon-btn" onClick={() => move(-1)} aria-label={t('prev')}>‹</button>
        <h2>{periodTitle}</h2>
        <button className="icon-btn" onClick={() => move(1)} aria-label={t('next')}>›</button>
      </div>}

      {error && (
        <div className="banner" role="alert">
          <span>{t(error)}</span>
          {error === 'errorLoad' || error === 'errorSave' ? (
            <button className="btn btn--small" onClick={load}>{t('retry')}</button>
          ) : (
            <button className="icon-btn" onClick={() => setError('')} aria-label="OK">×</button>
          )}
        </div>
      )}

      {answer && (
        <div className="answer" role="status">
          <div className="answer__head">
            <strong>🗓 {answer.title}</strong>
            <button className="icon-btn" onClick={() => { setAnswer(null); window.speechSynthesis?.cancel(); }} aria-label="OK">×</button>
          </div>
          {answer.lines.length ? (
            <ul>{answer.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>
          ) : (
            <p>{t('empty')}</p>
          )}
        </div>
      )}

      <NotificationsCard t={t} lang={lang} />

      <main
        key={view === 'list' ? 'list' : `${view}-${toISO(view === 'week' ? days[0] : cursor)}`}
        className={`content${slide ? ` slide-${slide}` : ''}`}
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        onAnimationEnd={() => setSlide('')}
      >
        {tasks === null ? (
          <p className="day-card__empty">{t('loading')}</p>
        ) : view === 'list' ? (
          <Agenda tasks={list} today={today} names={names} t={t} byTime={byTime} dayProps={dayProps} />
        ) : view === 'week' ? (
          days.map((d) => {
            const iso = toISO(d);
            return <DayCard key={iso} iso={iso} tasks={tasksOn(iso)} isToday={iso === today} {...dayProps} />;
          })
        ) : (
          <>
            <MonthGrid
              cursor={cursor}
              selected={selected}
              today={today}
              names={names}
              countOn={(iso) => tasksOn(iso).length}
              onSelect={selectDay}
            />
            <DayCard iso={selected} tasks={tasksOn(selected)} isToday={selected === today} {...dayProps} />
          </>
        )}
      </main>

      <footer className="account">
        <span>{user.email}</span>
        {admin && (
          <button className="link-btn" onClick={() => setAdminOpen(true)}>📊 Админка</button>
        )}
        <button className="link-btn" onClick={logout}>{t('signOut')}</button>
        <button className="link-btn link-btn--danger" onClick={() => setDeleting(true)}>{t('deleteAccount')}</button>
      </footer>

      {deleting && <DeleteAccount t={t} onClose={() => setDeleting(false)} />}

      {settingsOpen && (
        <SettingsSheet
          t={t}
          userId={user.id}
          settings={settings}
          onSaved={(s) => { setSettings(s); setSettingsOpen(false); }}
          hasFamily={!!family}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {adminOpen && <AdminSheet onClose={() => setAdminOpen(false)} />}

      {familyOpen && (
        <FamilySheet
          t={t}
          user={user}
          family={family}
          onChanged={familyChanged}
          onClose={() => setFamilyOpen(false)}
        />
      )}

      {joinToken && (
        <JoinFamilySheet
          t={t}
          user={user}
          token={joinToken}
          onJoined={async () => {
            setJoinToken(null);
            await familyChanged();
            setFamilyOpen(true); // показываем семью, в которую вступили
          }}
          onClose={() => setJoinToken(null)}
        />
      )}

      {/* Поиск остаётся открытым под окном дела: закрыли дело — вернулись к результатам. */}
      {searchOpen && (
        <SearchSheet
          tasks={list}
          today={today}
          t={t}
          names={names}
          onOpen={openEdit}
          onClose={() => setSearchOpen(false)}
        />
      )}

      <div className="actions">
        <VoiceButton t={t} onResult={onVoiceResult} onError={onVoiceError} />
        <button
          className="fab"
          onClick={() => openNew(view === 'month' ? selected : today)}
          aria-label={t('add')}
        >
          +
        </button>
      </div>

      {editing && (
        <TaskForm
          key={editing.task.id}
          task={editing.task}
          isNew={editing.isNew}
          t={t}
          names={names}
          snooze={editing.snooze}
          dayTimes={settings}
          family={family}
          userId={user.id}
          onSave={save}
          onDelete={remove}
          onClose={closeForm}
          heard={voiceInfo?.transcript}
          counter={voiceInfo && voiceInfo.total > 1
            ? t('voiceCount').replace('{n}', voiceInfo.n).replace('{total}', voiceInfo.total)
            : null}
        />
      )}
    </div>
  );
}
