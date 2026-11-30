// =====================================================================
// Edge Function «parse-voice»
// Получает аудиозапись фразы → отправляет в Gemini → возвращает дела в JSON.
//
// Работает на серверах Supabase, а не на телефоне. Поэтому ключ Gemini
// хранится здесь (в секретах Supabase) и никогда не попадает в приложение.
//
// Секреты (Edge Functions → Secrets):
//   GEMINI_API_KEY   — ключ Gemini (обязательно)
//   GEMINI_MODEL     — модель или несколько через запятую: первая основная,
//                      остальные запасные (например "gemini-4-hydrogen,gemini-3.5-flash")
//   GEMINI_THINKING  — уровень «размышлений» модели: minimal | low | medium | high
//                      (необязательно, по умолчанию low — быстро и достаточно для нашей задачи)
//   GEMINI_TIMEOUT_MS — сколько ждать ответа одной модели, мс (необязательно, по умолчанию 10000)
//   AI_DAILY_LIMIT   — сколько голосовых запросов в день на человека (необязательно)
// =====================================================================
import { createClient } from 'npm:@supabase/supabase-js@2';

const GEMINI_API_KEY = Deno.env.get('GEMINI_API_KEY') ?? '';
const GEMINI_MODELS = (Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.5-flash-lite,gemini-3.5-flash')
  .split(',')
  .map((m) => m.trim())
  .filter(Boolean);
const THINKING = (Deno.env.get('GEMINI_THINKING') ?? 'low').trim();
const TIMEOUT_MS = Number(Deno.env.get('GEMINI_TIMEOUT_MS') ?? '10000');
const DAILY_LIMIT = Number(Deno.env.get('AI_DAILY_LIMIT') ?? '30');

// С каких сайтов можно вызывать функцию (защита от чужих сайтов).
const ALLOWED_ORIGINS = ['https://fara2409.github.io', 'http://localhost:5173'];

const ALLOWED_AUDIO = ['audio/webm', 'audio/mp4', 'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/aac', 'audio/x-m4a'];
const MAX_AUDIO_BASE64 = 2_000_000; // ≈ 1.5 МБ аудио — это больше минуты речи

const REPEATS = ['none', 'daily', 'weekly', 'monthly', 'yearly'];

function cors(req: Request) {
  const origin = req.headers.get('origin') ?? '';
  return {
    'Access-Control-Allow-Origin': ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
}

function json(req: Request, status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(req), 'Content-Type': 'application/json' },
  });
}

// Инструкция для ИИ. Пишем по-английски — модели так понимают точнее,
// но названия дел ИИ пишет на языке пользователя.
type DayTimes = { morning: string; day: string; evening: string };

function buildPrompt(now: string, weekday: string, tz: string, existing: string, dt: DayTimes, family: string, me: string) {
  return `You are the scheduling assistant of a reminder app called Daily Planner.
The user speaks Russian, Azerbaijani or English (sometimes mixed).
Current local date and time of the user: ${now} (${weekday}), time zone ${tz}.

IMPORTANT: work ONLY with what is actually said in the audio. Never invent or guess content.
If the audio is silent, too quiet, only noise, or the speech is unclear, return
"understood": false, "intent": "unknown", "transcript": "" and an empty "tasks" list.

The user's existing tasks (id | title | date | time | repeat):
${existing || '(none)'}

The user's family group for shared tasks (id | name):
${family || '(no family group — always use "shared": false and "assigneeId": "")'}
${me ? `The user (the person speaking) is: ${me}` : ''}

First decide the "intent":
- "create"   — the user describes NEW task(s), events or reminders.
- "move"     — the user asks to reschedule / move / postpone an EXISTING task
               ("перенеси стрижку на воскресенье", "taşı", "move the dentist to Friday").
- "complete" — the user says an EXISTING task is done or asks to mark it done
               ("я отменил подписку", "отметь врача", "etdim", "I paid the internet").
- "query"    — the user asks what is planned ("что у меня завтра?", "sabah nə var?", "what's on Friday?").
- "unknown"  — anything else.

For "move" and "complete": put the id of the matching existing task into "targetId"
(match by meaning, names of people, places; the user may use other words or another language).
If no existing task clearly matches, use intent "unknown".
For "move": "newDate" = the new day "YYYY-MM-DD"; "newTime" = new time "HH:MM" or "" to keep the old time.
For "query": "queryDate" = the day the user asks about, "YYYY-MM-DD" (today if not said).

Always return "transcript": exact transcription of what the user said, in the original language.

For "create", fill "tasks" — every task / event / reminder mentioned. For each task:
  - "title": short title in the SAME language the user spoke. Keep names of people and places
    (e.g. "Фархад — стрижка", "Отменить подписку"). Do not put dates or times in the title.
  - "date": the day of the event, "YYYY-MM-DD". Resolve relative words ("завтра", "sabah",
    "next Saturday", "20-го", "в субботу 20-го") against the current date. Always choose the
    nearest FUTURE date. If only a day of month is given and it already passed this month,
    use next month. If no date at all, use today.
  - "time": event time "HH:MM" (24h) or "" if the user did not say a time for the event.
  - "remindAt": when to send the reminder, "YYYY-MM-DDTHH:MM", or "" if the user did not ask
    to be reminded. Part-of-day times chosen by this user: morning = ${dt.morning},
    afternoon/day = ${dt.day}, evening = ${dt.evening}, night = 21:00.
    "Remind me the day before" without time = previous day ${dt.evening}.
    If the user asks to be reminded but gives no time: 1 hour before the event time,
    or ${dt.morning} on the event day if the event has no time.
  - "remind2At": a SECOND reminder, same format, only if the user asks for two reminders
    ("напомни накануне вечером и за час", "remind me the day before and an hour before").
    Put the earlier one in "remindAt" and the later one in "remind2At". Otherwise "".
  - "repeat": one of "none", "daily", "weekly", "monthly", "yearly".
    Use something other than "none" ONLY if the user explicitly says it repeats
    ("каждый месяц", "hər həftə", "every year"...).
  - "notes": useful extra details, or "".
  - "shared": true if the task is for the family / couple — the user says it is common or for us
    ("общее", "для нас", "для семьи", "вместе", "ortaq", "bizim üçün", "ailə üçün", "shared", "for us",
    "for the family"), or asks a family member to do it. Otherwise false. Always false without a family group.
  - "assigneeId": the id of the family member who should do it, if the user names one
    ("напомни Айсель купить хлеб", "пусть Айсель купит хлеб", "Aysel çörək alsın", "ask Aysel to buy bread"
    → Aysel's id; "я куплю хлеб, это общее" → the user's own id). Names may be said in another language
    or as a diminutive. "" if nobody specific (everyone). If a member is named, "shared" must be true.
    The title is the task itself ("Купить хлеб"), not "Напомнить Айсель купить хлеб".
For other intents return an empty "tasks" list.
"understood": false if nothing useful was said, otherwise true.`;
}

const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    transcript: { type: 'STRING' },
    understood: { type: 'BOOLEAN' },
    intent: { type: 'STRING' },
    targetId: { type: 'STRING' },
    newDate: { type: 'STRING' },
    newTime: { type: 'STRING' },
    queryDate: { type: 'STRING' },
    tasks: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          title: { type: 'STRING' },
          date: { type: 'STRING' },
          time: { type: 'STRING' },
          remindAt: { type: 'STRING' },
          remind2At: { type: 'STRING' },
          repeat: { type: 'STRING' },
          notes: { type: 'STRING' },
          shared: { type: 'BOOLEAN' },
          assigneeId: { type: 'STRING' },
        },
        required: ['title', 'date', 'time', 'remindAt', 'repeat', 'notes'],
      },
    },
  },
  required: ['transcript', 'understood', 'intent', 'tasks'],
};

// Проверяем ответ ИИ: доверять ему вслепую нельзя.
const isDate = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s);
const isTime = (s: unknown) => typeof s === 'string' && /^\d{2}:\d{2}$/.test(s);
const isDateTime = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s);

function cleanTask(t: Record<string, unknown>, today: string, members: Set<string>) {
  // Исполнитель — только из своей семьи; назвали исполнителя — дело общее.
  const assigneeId = members.has(String(t.assigneeId)) ? String(t.assigneeId) : '';
  const shared = members.size > 0 && (t.shared === true || !!assigneeId);
  return {
    title: String(t.title ?? '').trim().slice(0, 500),
    date: isDate(t.date) ? t.date : today,
    time: isTime(t.time) ? t.time : '',
    remindAt: isDateTime(t.remindAt) ? t.remindAt : '',
    remind2At: isDateTime(t.remindAt) && isDateTime(t.remind2At) ? t.remind2At : '',
    repeat: REPEATS.includes(String(t.repeat)) && t.repeat !== 'none' ? t.repeat : null,
    notes: String(t.notes ?? '').trim().slice(0, 2000),
    shared,
    assigneeId: shared ? assigneeId : '',
  };
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors(req) });
  if (req.method !== 'POST') return json(req, 405, { error: 'method_not_allowed' });

  if (!GEMINI_API_KEY) return json(req, 500, { error: 'not_configured' });

  // 1) Кто звонит? Проверяем вход пользователя.
  const authHeader = req.headers.get('Authorization') ?? '';
  const apiKey =
    req.headers.get('apikey') ?? Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY') ?? '';
  const supabase = createClient(Deno.env.get('SUPABASE_URL')!, apiKey, {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false },
  });
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) return json(req, 401, { error: 'unauthorized' });

  // 2) Проверяем, что прислали.
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json(req, 400, { error: 'bad_request' });
  }
  const audio = String(body.audio ?? '');
  const mimeType = String(body.mimeType ?? '').split(';')[0];
  const now = isDateTime(body.now) ? String(body.now) : '';
  const weekday = String(body.weekday ?? '').slice(0, 20);
  const tz = String(body.tz ?? 'Asia/Baku').slice(0, 60);

  if (!audio || !now || !ALLOWED_AUDIO.includes(mimeType)) return json(req, 400, { error: 'bad_request' });
  if (audio.length > MAX_AUDIO_BASE64) return json(req, 413, { error: 'too_long' });

  // 3) Лимит запросов в день.
  const { data: count, error: limitError } = await supabase.rpc('ai_usage_increment');
  if (limitError) {
    console.error('limit', limitError);
    return json(req, 500, { error: 'server_error' });
  }
  if (count > DAILY_LIMIT) return json(req, 429, { error: 'daily_limit', limit: DAILY_LIMIT });

  // Краткий список дел пользователя — чтобы ИИ понял, о каком деле речь
  // в командах «перенеси…», «я сделал…». Только название, дата и время, без заметок.
  const fromDate = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const { data: myTasks } = await supabase
    .from('tasks')
    .select('id, title, date, time, repeat')
    .or(`date.gte.${fromDate},repeat.not.is.null`)
    .order('date')
    .limit(150);
  const known = new Set((myTasks ?? []).map((t) => t.id));
  // Какие часы человек считает «утром / днём / вечером» (Настройки → Время суток).
  const { data: st } = await supabase
    .from('user_settings')
    .select('morning_time, day_time, evening_time')
    .maybeSingle();
  const hhmm = (v: unknown, def: string) => (typeof v === 'string' && /^\d{2}:\d{2}/.test(v) ? v.slice(0, 5) : def);
  const dayTimes: DayTimes = {
    morning: hhmm(st?.morning_time, '09:00'),
    day: hhmm(st?.day_time, '13:00'),
    evening: hhmm(st?.evening_time, '19:00'),
  };

  // Участники семьи — чтобы понимать «напомни Айсель купить хлеб». Только имена.
  // (Правила доступа отдают только свою семью; нет семьи — пустой список.)
  const { data: fam } = await supabase.from('family_members').select('user_id, name').order('joined_at');
  const members = new Set<string>((fam ?? []).map((m) => String(m.user_id)));
  const familyList = (fam ?? []).map((m) => `${m.user_id} | ${String(m.name).slice(0, 40)}`).join('\n');
  const meInFamily = (fam ?? []).find((m) => m.user_id === userData.user.id);
  const me = meInFamily ? `${meInFamily.user_id} | ${meInFamily.name}` : '';

  const existing = (myTasks ?? [])
    .map((t) => `${t.id} | ${String(t.title).slice(0, 80)} | ${t.date} | ${t.time ? String(t.time).slice(0, 5) : ''} | ${t.repeat ?? ''}`)
    .join('\n');

  // 4) Отправляем аудио в Gemini.
  //    Если модель перегружена (503) или упёрлась в лимит (429) — ждём и пробуем ещё раз,
  //    а потом переходим на запасную модель.
  const makeBody = (withThinking: boolean) =>
    JSON.stringify({
      contents: [
        {
          role: 'user',
          parts: [
            { inline_data: { mime_type: mimeType, data: audio } },
            { text: buildPrompt(now, weekday, tz, existing, dayTimes, familyList, me) },
          ],
        },
      ],
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: RESPONSE_SCHEMA,
        // Меньше «размышлений» = быстрее ответ. Для разбора короткой фразы глубокое мышление не нужно.
        ...(withThinking && THINKING ? { thinkingConfig: { thinkingLevel: THINKING } } : {}),
      },
    });

  const RETRYABLE = [429, 500, 503, 504];
  let geminiRes: Response | null = null;
  let lastStatus = 0;
  const started = Date.now();

  outer: for (const model of GEMINI_MODELS) {
    let withThinking = true;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const t0 = Date.now();
      let res: Response;
      try {
        // Не ждём бесконечно: если модель «зависла» в очереди — прерываем и пробуем дальше.
        res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': GEMINI_API_KEY },
            body: makeBody(withThinking),
            signal: AbortSignal.timeout(TIMEOUT_MS),
          }
        );
      } catch (e) {
        lastStatus = 504;
        console.error('gemini', model, `attempt ${attempt}`, `timeout/network after ${Date.now() - t0} ms`, String(e));
        continue; // сразу следующая попытка, без паузы
      }
      if (res.ok) {
        geminiRes = res;
        console.log(
          'gemini ok', model, `attempt ${attempt}`, `thinking=${withThinking ? THINKING : 'off'}`,
          mimeType, `audio ~${Math.round((audio.length * 3) / 4 / 1024)} KB`,
          `${Date.now() - t0} ms (total ${Date.now() - started} ms)`
        );
        break outer;
      }
      lastStatus = res.status;
      const errText = await res.text();
      console.error('gemini', model, `attempt ${attempt}`, res.status, `${Date.now() - t0} ms`, errText);

      // Модель не знает параметр thinkingLevel — сразу повторяем без него.
      if (res.status === 400 && withThinking && /thinking/i.test(errText)) {
        withThinking = false;
        continue;
      }
      if (!RETRYABLE.includes(res.status)) break; // ошибка не временная — сразу к следующей модели
      if (attempt === 1) await new Promise((r) => setTimeout(r, 1000));
    }
  }

  if (!geminiRes) {
    return json(req, 502, { error: RETRYABLE.includes(lastStatus) ? 'ai_busy' : 'ai_error' });
  }

  // 5) Разбираем и проверяем ответ.
  try {
    const result = await geminiRes.json();
    const text = result?.candidates?.[0]?.content?.parts?.map((p: { text?: string }) => p.text ?? '').join('') ?? '';
    const parsed = JSON.parse(text);
    const today = now.slice(0, 10);
    const tasks = Array.isArray(parsed.tasks)
      ? parsed.tasks.slice(0, 10).map((t: Record<string, unknown>) => cleanTask(t, today, members)).filter((t) => t.title)
      : [];
    const INTENTS = ['create', 'move', 'complete', 'query'];
    let intent = INTENTS.includes(parsed.intent) ? parsed.intent : 'unknown';
    // Дело для «перенеси» / «сделал» должно быть из списка пользователя — проверяем.
    const targetId = known.has(parsed.targetId) ? parsed.targetId : '';
    if ((intent === 'move' || intent === 'complete') && !targetId) intent = 'not_found';
    if (intent === 'move' && !isDate(parsed.newDate)) intent = 'not_found';
    if (intent === 'create' && !tasks.length) intent = 'unknown';
    return json(req, 200, {
      transcript: String(parsed.transcript ?? '').slice(0, 2000),
      understood: parsed.understood !== false && intent !== 'unknown',
      intent,
      targetId,
      newDate: isDate(parsed.newDate) ? parsed.newDate : '',
      newTime: isTime(parsed.newTime) ? parsed.newTime : '',
      queryDate: isDate(parsed.queryDate) ? parsed.queryDate : now.slice(0, 10),
      tasks,
    });
  } catch (e) {
    console.error('parse', e);
    return json(req, 502, { error: 'ai_error' });
  }
});
