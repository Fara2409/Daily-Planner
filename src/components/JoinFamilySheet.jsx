// Открыли ссылку-приглашение: показываем, кто зовёт и в какую семью, и вступаем.
import { useEffect, useState } from 'react';
import { clearPendingInvite, defaultMyName, inviteInfo, joinFamily } from '../lib/family.js';

export default function JoinFamilySheet({ t, user, token, onJoined, onClose }) {
  const [info, setInfo] = useState(null); // null = загружаем
  const [myName, setMyName] = useState(defaultMyName(user));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    inviteInfo(token)
      .then(setInfo)
      .catch(() => setInfo({ status: 'error' }));
  }, [token]);

  const close = () => {
    clearPendingInvite(); // больше не предлагаем эту ссылку
    onClose();
  };

  const join = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await joinFamily(token, myName.trim());
      clearPendingInvite();
      await onJoined();
    } catch (err) {
      console.error(err);
      setError(t(`fam_${err?.code ?? 'generic'}`));
      setBusy(false);
    }
  };

  const message = {
    member: t('joinMember'),
    other_family: t('joinOtherFamily'),
    full: t('fam_family_full'),
    invalid: t('fam_invalid_invite'),
    error: t('fam_generic'),
  };

  return (
    <div className="sheet-backdrop" onClick={close}>
      <form className="sheet" onClick={(e) => e.stopPropagation()} onSubmit={join}>
        <h2>👥 {t('joinTitle')}</h2>
        {!info && <p className="hint">{t('loading')}</p>}

        {info?.status === 'ok' && (
          <>
            <p className="join__text">
              {(info.inviterName ? t('joinText') : t('joinTextNoName'))
                .replace('{name}', info.inviterName ?? '')
                .replace('{family}', info.familyName)}
            </p>
            <p className="hint">{t('familyIntro')}</p>
            <label>
              {t('myNameInFamily')}
              <input required maxLength={40} value={myName} onChange={(e) => setMyName(e.target.value)} />
            </label>
          </>
        )}
        {info && info.status !== 'ok' && <p className="join__text">{message[info.status] ?? message.error}</p>}
        {error && <p className="form-error">{error}</p>}

        <div className="sheet__actions">
          <span className="spacer" />
          <button type="button" className="btn" onClick={close} disabled={busy}>
            {info?.status === 'ok' ? t('cancel') : t('close')}
          </button>
          {info?.status === 'ok' && (
            <button className="btn btn--primary" disabled={busy || !myName.trim()}>
              {busy ? t('loading') : t('joinBtn')}
            </button>
          )}
        </div>
      </form>
    </div>
  );
}
