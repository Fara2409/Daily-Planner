// Экран «Настройки».
import { useState } from 'react';
import { saveSettings } from '../lib/settings.js';

export default function SettingsSheet({ t, userId, settings, onSaved, onClose, hasFamily }) {
  const [draft, setDraft] = useState(settings);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const set = (field, value) => setDraft({ ...draft, [field]: value });

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await saveSettings(userId, draft);
      onSaved(draft);
    } catch (err) {
      console.error(err);
      setError(t('errorSave'));
      setBusy(false);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>⚙️ {t('settings')}</h2>

        <section className="settings-group">
          <h3>☀️ {t('digestTitle')}</h3>
          <p className="hint">{t('digestHint')}</p>
          <label className="check">
            <input
              type="checkbox"
              checked={draft.digestEnabled}
              onChange={(e) => set('digestEnabled', e.target.checked)}
            />
            {t('digestEnable')}
          </label>
          {draft.digestEnabled && (
            <label>
              {t('digestTime')}
              <input type="time" required value={draft.digestTime} onChange={(e) => set('digestTime', e.target.value)} />
            </label>
          )}
        </section>

        <section className="settings-group">
          <h3>🕘 {t('dayTimesTitle')}</h3>
          <p className="hint">{t('dayTimesHint')}</p>
          <div className="row row--3">
            <label>
              {t('morning')}
              <input type="time" required value={draft.morningTime} onChange={(e) => set('morningTime', e.target.value)} />
            </label>
            <label>
              {t('daytime')}
              <input type="time" required value={draft.dayTime} onChange={(e) => set('dayTime', e.target.value)} />
            </label>
            <label>
              {t('evening')}
              <input type="time" required value={draft.eveningTime} onChange={(e) => set('eveningTime', e.target.value)} />
            </label>
          </div>
        </section>

        {hasFamily && (
          <section className="settings-group">
            <h3>👥 {t('familyNotifyTitle')}</h3>
            <p className="hint">{t('familyNotifyHint')}</p>
            {[
              ['familyAssigned', '🙋', 'familyNotifyAssigned'],
              ['familyAdded', '👥', 'familyNotifyAdded'],
              ['familyDone', '✅', 'familyNotifyDone'],
            ].map(([field, icon, label]) => (
              <label key={field} className="check">
                <input type="checkbox" checked={draft[field]} onChange={(e) => set(field, e.target.checked)} />
                {icon} {t(label)}
              </label>
            ))}
          </section>
        )}

        {error && <p className="form-error">{error}</p>}

        <div className="sheet__actions">
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('cancel')}</button>
          <button className="btn btn--primary" disabled={busy}>{busy ? t('loading') : t('save')}</button>
        </div>
      </form>
    </div>
  );
}
