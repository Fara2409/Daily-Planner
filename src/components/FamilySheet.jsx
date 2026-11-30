// Окно «Семья»: создать семью, пригласить близких, участники, выйти.
import { useState } from 'react';
import {
  FAMILY_COLORS, FAMILY_MAX, createFamily, defaultMyName, leaveFamily, shareInvite, updateMe,
} from '../lib/family.js';

export default function FamilySheet({ t, user, family, onChanged, onClose }) {
  const me = family?.members.find((m) => m.userId === user.id);
  const [familyName, setFamilyName] = useState('');
  const [myName, setMyName] = useState(me?.name ?? defaultMyName(user));
  const [myColor, setMyColor] = useState(me?.color ?? FAMILY_COLORS[0]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [info, setInfo] = useState('');

  const run = async (fn) => {
    setBusy(true);
    setError('');
    setInfo('');
    try {
      await fn();
    } catch (e) {
      console.error(e);
      setError(t(`fam_${e?.code ?? 'generic'}`));
    } finally {
      setBusy(false);
    }
  };

  const create = (e) => {
    e.preventDefault();
    run(async () => {
      await createFamily(familyName.trim(), myName.trim());
      await onChanged();
    });
  };

  const invite = () =>
    run(async () => {
      const how = await shareInvite(family.name, t);
      if (how === 'copied') setInfo(t('inviteCopied'));
    });

  const saveMe = () =>
    run(async () => {
      await updateMe(user.id, { name: myName.trim(), color: myColor });
      await onChanged();
      setInfo(t('saved'));
    });

  const leave = () => {
    if (!window.confirm(t('leaveFamilyConfirm'))) return;
    run(async () => {
      await leaveFamily();
      await onChanged();
    });
  };

  // ---------- Семьи ещё нет ----------
  if (!family) {
    return (
      <div className="sheet-backdrop" onClick={onClose}>
        <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={create}>
          <h2>👥 {t('familyIntroTitle')}</h2>
          <p className="hint">{t('familyIntro')}</p>
          <ul className="family-points">
            <li>✅ {t('familyPoint1')}</li>
            <li>🙋 {t('familyPoint2')}</li>
            <li>🔔 {t('familyPoint3')}</li>
          </ul>
          <label>
            {t('familyName')}
            <input
              required
              maxLength={60}
              value={familyName}
              onChange={(e) => setFamilyName(e.target.value)}
              placeholder={t('familyNamePlaceholder')}
            />
          </label>
          <label>
            {t('myNameInFamily')}
            <input required maxLength={40} value={myName} onChange={(e) => setMyName(e.target.value)} />
          </label>
          {error && <p className="form-error">{error}</p>}
          <div className="sheet__actions">
            <span className="spacer" />
            <button type="button" className="btn" onClick={onClose} disabled={busy}>{t('cancel')}</button>
            <button className="btn btn--primary" disabled={busy}>{busy ? t('loading') : t('createFamily')}</button>
          </div>
        </form>
      </div>
    );
  }

  // ---------- Семья есть ----------
  const full = family.members.length >= FAMILY_MAX;
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <h2>👥 {family.name}</h2>

        <section className="settings-group">
          <h3>
            {t('members')} · {t('membersCount').replace('{n}', family.members.length).replace('{max}', FAMILY_MAX)}
          </h3>
          <ul className="members">
            {family.members.map((m) => (
              <li key={m.userId}>
                <span className="avatar" style={{ background: m.color }}>{m.name.slice(0, 1).toUpperCase()}</span>
                <span className="members__name">
                  {m.name}
                  {m.userId === user.id && <em> · {t('you')}</em>}
                  {m.role === 'owner' && <em> · {t('owner')}</em>}
                </span>
              </li>
            ))}
          </ul>
          {!full ? (
            <>
              <button type="button" className="btn btn--primary" onClick={invite} disabled={busy}>
                📨 {t('invite')}
              </button>
              <p className="hint">{t('inviteHint')}</p>
            </>
          ) : (
            <p className="hint">{t('familyFull')}</p>
          )}
        </section>

        <section className="settings-group">
          <h3>{t('aboutMe')}</h3>
          <label>
            {t('myNameInFamily')}
            <input maxLength={40} value={myName} onChange={(e) => setMyName(e.target.value)} />
          </label>
          <div className="colors" role="radiogroup" aria-label={t('myColor')}>
            {FAMILY_COLORS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={c === myColor}
                aria-label={c}
                className={`colors__dot${c === myColor ? ' is-active' : ''}`}
                style={{ background: c }}
                onClick={() => setMyColor(c)}
              />
            ))}
          </div>
          <button
            type="button"
            className="btn btn--small"
            onClick={saveMe}
            disabled={busy || !myName.trim() || (myName.trim() === me?.name && myColor === me?.color)}
          >
            {t('save')}
          </button>
        </section>

        {error && <p className="form-error">{error}</p>}
        {info && <p className="hint hint--ok">{info}</p>}

        <div className="sheet__actions">
          <button type="button" className="link-btn link-btn--danger" onClick={leave} disabled={busy}>
            {t('leaveFamily')}
          </button>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>{t('close')}</button>
        </div>
      </div>
    </div>
  );
}
