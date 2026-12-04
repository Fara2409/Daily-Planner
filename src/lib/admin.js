// Визиты и админка.
// Визит записывает сервер (log_visit), повтор в течение 30 минут не считается.
// Статистику отдаёт только admin_stats() и только админу — проверка на сервере.
import { supabase } from './supabase.js';

// С какого устройства и как открыто: установленное приложение или вкладка браузера.
export function deviceInfo() {
  const ua = navigator.userAgent || '';
  const isIOS = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  const os = isIOS ? 'ios' : /Android/.test(ua) ? 'android' : 'desktop';
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches || window.navigator.standalone === true;
  return { os, mode: standalone ? 'app' : 'browser' };
}

export async function logVisit(lang) {
  try {
    const { os, mode } = deviceInfo();
    await supabase.rpc('log_visit', { p_os: os, p_mode: mode, p_lang: lang });
  } catch {
    /* статистика не должна мешать работе приложения */
  }
}

export async function isAdmin() {
  try {
    const { data } = await supabase.rpc('is_app_admin');
    return data === true;
  } catch {
    return false;
  }
}

export async function adminStats() {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Baku';
  const { data, error } = await supabase.rpc('admin_stats', { p_tz: tz });
  if (error) throw error;
  return data;
}
