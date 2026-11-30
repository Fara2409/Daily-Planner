// Настройки пользователя на сервере (таблица user_settings).
import { supabase } from './supabase.js';

export const DEFAULT_SETTINGS = {
  digestEnabled: true,
  digestTime: '09:00',
  morningTime: '09:00',
  dayTime: '13:00',
  eveningTime: '19:00',
  // уведомления семьи
  familyAdded: true,
  familyDone: true,
  familyAssigned: true,
};

const fromRow = (r) => ({
  digestEnabled: r.digest_enabled,
  digestTime: r.digest_time?.slice(0, 5) ?? DEFAULT_SETTINGS.digestTime,
  morningTime: r.morning_time?.slice(0, 5) ?? DEFAULT_SETTINGS.morningTime,
  dayTime: r.day_time?.slice(0, 5) ?? DEFAULT_SETTINGS.dayTime,
  eveningTime: r.evening_time?.slice(0, 5) ?? DEFAULT_SETTINGS.eveningTime,
  familyAdded: r.notify_family_added ?? true,
  familyDone: r.notify_family_done ?? true,
  familyAssigned: r.notify_family_assigned ?? true,
});

// Загрузить настройки; заодно сохранить часовой пояс и язык этого устройства
// (они нужны серверу, чтобы прислать сводку в 09:00 именно по вашему времени).
export async function loadSettings(userId, lang) {
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const { data, error } = await supabase
    .from('user_settings')
    .upsert({ user_id: userId, tz, lang }, { onConflict: 'user_id' })
    .select()
    .single();
  if (error) throw error;
  return fromRow(data);
}

export async function saveSettings(userId, s) {
  const { error } = await supabase.from('user_settings').upsert(
    {
      user_id: userId,
      digest_enabled: s.digestEnabled,
      digest_time: s.digestTime,
      morning_time: s.morningTime,
      day_time: s.dayTime,
      evening_time: s.eveningTime,
      notify_family_added: s.familyAdded,
      notify_family_done: s.familyDone,
      notify_family_assigned: s.familyAssigned,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'user_id' }
  );
  if (error) throw error;
}
