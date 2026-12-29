import { useEffect, useRef, useState } from 'react';
import { isLoginUrl } from '../../auth-link-utils.mjs';
import { t } from '../../i18n.mjs';
import { Button } from './Button';

export function AuthLinkContents({ value, className = 'btn', copyLabel, copy, copyOnly = false }: {
  value: string; className?: string; copyLabel?: string; copy?: (value: string) => void;
  /** ログインの画面を開くボタンを別の場所に出しているとき、写すボタンだけを出す */
  copyOnly?: boolean;
}) {
  const link = isLoginUrl(value);
  const [feedback, setFeedback] = useState('');
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  async function copyValue() {
    if (copy) { copy(value); return; }
    let label = t('timeline.code.copyFailed');
    try {
      await navigator.clipboard.writeText(value);
      label = link ? t('settings.agents.linkCopied') : t('settings.agents.commandCopied');
    } catch { /* Show the copy failure on the button. */ }
    setFeedback(label);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setFeedback(''), 1600);
  }
  return <>
    {link ? !copyOnly && <a className={className} href={value} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>
      {t('settings.agents.openLoginPage')}
    </a> : <code>{value}</code>}
    <Button className={className} onClick={event => { event.stopPropagation(); void copyValue(); }}>
      {copyLabel ?? (feedback || (link ? t('settings.agents.copyLink') : t('settings.agents.copyCommand')))}
    </Button>
  </>;
}
