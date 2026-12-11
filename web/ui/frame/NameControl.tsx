import { useState } from 'react';
import { DISPLAY_NAME_MAX, ProfileError, validDisplayName } from '../../plus-profile.mjs';
import { Button } from '../components/Button';
import { ConfirmDialog } from '../patterns/ConfirmDialog';
import { PenIcon } from './icons';
import type { ProfileActions, Translate } from './types';

/** 失敗の文言（ui.json の app.frame.name.errors.<code>）。知らない種類は failed */
// i18n-dynamic: app.frame.name.errors.
function errorText(error: unknown, t: Translate) {
  const code = error instanceof ProfileError ? error.code : 'failed';
  return t(`app.frame.name.errors.${code}`, { max: DISPLAY_NAME_MAX });
}

/** 名前を変える画面。今の名前を入れて開き、空にして保存すると初期値（Google のアカウント名、無ければメールの @ より前）に戻る。 */
function NameDialog({ current, actions, t, onClose }: { current: string | undefined; actions: ProfileActions; t: Translate; onClose: () => void }) {
  const [value, setValue] = useState(current ?? '');
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  // 41 文字以上は送らない（Plus と同じく、黙って切らずに理由を出す）
  const tooLong = Boolean(value.trim()) && !validDisplayName(value);
  const save = async () => {
    if (saving || tooLong) return;
    setSaving(true);
    setError(undefined);
    try {
      await actions.setName(value);
      onClose();
    } catch (failure) {
      setError(errorText(failure, t));
      setSaving(false);
    }
  };
  return <ConfirmDialog title={t('app.frame.name.title')} message={t('app.frame.name.hint')}
    input={{ label: t('app.frame.name.label'), value, name: 'displayName', autoComplete: 'nickname', disabled: saving,
      onChange: next => { setValue(next); setError(undefined); } }}
    confirmLabel={t('app.frame.name.save')} onConfirm={() => { void save(); }} confirmDisabled={saving || tooLong}
    onClose={saving ? undefined : onClose} closable={!saving}
    error={tooLong ? errorText(new ProfileError('tooLong'), t) : error} />;
}

/**
 * 設定 › Pleiad Plus のアカウントの行（デスクトップ版）と、スマホのアプリのアカウントの画面（Plus を通したホスト）の「名前を変える」。
 * 名前を変えられる Plus（displayNameEditable）のときだけ出す。
 * current は本人が決めた今の名前（無ければ空の欄で開く）。
 */
export function NameControl({ current, actions, t }: { current: string | undefined; actions: ProfileActions; t: Translate }) {
  const [open, setOpen] = useState(false);
  return <>
    <Button className="btn" data-fk="nameChange" onClick={() => setOpen(true)}><PenIcon />{t('app.frame.name.change')}</Button>
    {open && <NameDialog current={current} actions={actions} t={t} onClose={() => setOpen(false)} />}
  </>;
}
