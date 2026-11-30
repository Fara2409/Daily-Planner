// «Семья»: общие дела для пары / семьи.
// Всё важное (вступление, лимит 6 человек, срок ссылки) проверяет сервер — функции в 009_family.sql.
import { supabase } from './supabase.js';

export const FAMILY_MAX = 6;
export const FAMILY_COLORS = ['#4f7cff', '#e5484d', '#30a46c', '#f5a524', '#8e4ec6', '#12a594'];

const PENDING_KEY = 'dp-pending-invite';

// Код приглашения из ссылки (?invite=…) запоминаем сразу при открытии приложения:
// человек может быть ещё не вошёл — после входа (в том числе через Google) мы его не потеряем.
export function capturePendingInvite() {
  const params = new URLSearchParams(window.location.search);
  const token = params.get('invite');
  if (!token) return;
  try {
    localStorage.setItem(PENDING_KEY, token);
  } catch {
    /* ignore */
  }
  params.delete('invite');
  const rest = params.toString();
  window.history.replaceState(null, '', window.location.pathname + (rest ? `?${rest}` : ''));
}

export function getPendingInvite() {
  try {
    return localStorage.getItem(PENDING_KEY);
  } catch {
    return null;
  }
}

export function clearPendingInvite() {
  try {
    localStorage.removeItem(PENDING_KEY);
  } catch {
    /* ignore */
  }
}

// Ошибка от сервера → понятный код для перевода.
function familyError(error) {
  const msg = String(error?.message ?? '');
  for (const code of ['already_in_family', 'family_full', 'invalid_invite', 'no_family']) {
    if (msg.includes(code)) return { code };
  }
  return { code: 'generic' };
}

// Моя семья: { id, name, members: [{ userId, name, color, role }] } или null.
export async function loadFamily(userId) {
  const { data: me, error } = await supabase
    .from('family_members')
    .select('family_id')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  if (!me) return null;
  const [fam, mem] = await Promise.all([
    supabase.from('families').select('id, name').eq('id', me.family_id).single(),
    supabase.from('family_members').select('user_id, name, color, role, joined_at').order('joined_at'),
  ]);
  if (fam.error) throw fam.error;
  if (mem.error) throw mem.error;
  return {
    id: fam.data.id,
    name: fam.data.name,
    members: mem.data.map((m) => ({ userId: m.user_id, name: m.name, color: m.color, role: m.role })),
  };
}

export async function createFamily(familyName, myName) {
  const { error } = await supabase.rpc('create_family', { p_family_name: familyName, p_my_name: myName });
  if (error) throw familyError(error);
}

export async function inviteInfo(token) {
  const { data, error } = await supabase.rpc('family_invite_info', { p_token: token });
  if (error) throw familyError(error);
  const row = data?.[0];
  return row
    ? { familyName: row.family_name, inviterName: row.inviter_name, members: row.members, status: row.status }
    : { status: 'invalid' };
}

export async function joinFamily(token, myName) {
  const { error } = await supabase.rpc('join_family', { p_token: token, p_my_name: myName });
  if (error) throw familyError(error);
}

export async function leaveFamily() {
  const { error } = await supabase.rpc('leave_family');
  if (error) throw familyError(error);
}

export async function updateMe(userId, { name, color }) {
  const { error } = await supabase.from('family_members').update({ name, color }).eq('user_id', userId);
  if (error) throw familyError(error);
}

// Ссылка-приглашение и отправка через меню «Поделиться» телефона (WhatsApp, Telegram…).
// Возвращает 'shared' | 'copied' | 'cancelled'.
export async function shareInvite(familyName, t) {
  const { data: token, error } = await supabase.rpc('create_family_invite');
  if (error) throw familyError(error);
  const url = `${window.location.origin}${window.location.pathname}?invite=${token}`;
  const text = t('inviteText').replace('{family}', familyName);
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Daily Planner', text, url });
      return 'shared';
    } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled';
      /* не получилось — копируем */
    }
  }
  await navigator.clipboard.writeText(`${text} ${url}`);
  return 'copied';
}

// Имя по умолчанию: имя из Google или начало почты.
export function defaultMyName(user) {
  const full = user?.user_metadata?.full_name || user?.user_metadata?.name || '';
  if (full) return full.split(' ')[0].slice(0, 40);
  return String(user?.email ?? '').split('@')[0].slice(0, 40);
}
