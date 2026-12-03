import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { authFailureMessage } from '../../auth-expired.mjs';
import { t } from './history-text';
import { Button } from '../components/Button';
import { RunMark } from './HistoryCard';

export function AuthFailure(props: Parameters<typeof AuthFailureContents>[0]) {
  return <div className="m sys turn-failed auth-fail"><AuthFailureContents {...props} /></div>;
}

type AuthHeadingProps = { auth: Parameters<typeof authFailureMessage>[0]; agent?: string; accountName?: string };

function AuthFailureHeading({ auth, agent, accountName }: AuthHeadingProps) {
  return <div><b>{t('timeline.result.failed')}</b>{' ' + authFailureMessage(auth, { agent, accountName })}</div>;
}

export function AuthResentContents(props: AuthHeadingProps) {
  return <><AuthFailureHeading {...props} /><div className="acts" role="status">{t('chat.authExpired.resent')}</div></>;
}

export function AuthFailureContents({ auth, agent = '', accountName = '', remote, phase, url, error,
  cancelPending, resendPending, copyLabel, focusAction, login, cancel, resend, reissue, copy }: {
  auth: Parameters<typeof authFailureMessage>[0]; agent?: string; accountName?: string; remote?: boolean;
  phase: 'expired' | 'waiting' | 'resending' | 'resent' | 'manual';
  url?: string; error?: string; cancelPending?: boolean; resendPending?: boolean; copyLabel?: string;
  focusAction?: 'login' | 'cancel';
  login: () => void; cancel: () => void; resend: () => void; reissue: () => void; copy?: (value: string) => void;
}) {
  const run = (fn: () => void) => (event: MouseEvent) => { event.stopPropagation(); fn(); };
  const reissueAccount = auth?.mode === 'account';
  const reissueToken = auth?.mode === 'token';
  const link = url && /^https?:\/\//i.test(url);
  const failed = error && <span className="auth-fail-note">{error}</span>;
  const loginButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [copied, setCopied] = useState('');
  useEffect(() => () => clearTimeout(copyTimer.current), []);
  async function copyUrl(value: string) {
    if (copy) { copy(value); return; }
    let label = t('timeline.code.copyFailed');
    try {
      await navigator.clipboard.writeText(value);
      label = t(link ? 'settings.agents.linkCopied' : 'settings.agents.commandCopied');
    } catch { /* Report failure in the button label. */ }
    setCopied(label);
    clearTimeout(copyTimer.current);
    copyTimer.current = setTimeout(() => setCopied(''), 1600);
  }
  useEffect(() => {
    if (focusAction) (focusAction === 'login' ? loginButton : cancelButton).current?.focus();
  }, [focusAction, phase]);
  return <>
    <AuthFailureHeading auth={auth} agent={agent} accountName={accountName} />
    <div className={phase === 'expired' ? 'acts' : 'acts fade'} role="status">
      {reissueAccount || reissueToken
        ? <Button className="btn btn-primary" onClick={run(reissue)}>{reissueAccount ? t('chat.authExpired.openAccounts') : t('chat.authExpired.signInAgain')}</Button>
        : phase === 'expired' && (remote ? <span className="auth-fail-note">{t('remote.loginOnHost')}</span> : <>
          <Button ref={loginButton} className="btn btn-primary" onClick={run(login)}>{t('chat.authExpired.signInAgain')}</Button>{failed}
        </>)}
      {!reissueAccount && !reissueToken && phase === 'waiting' && <>
        <span className="wait"><RunMark /><span>{t('chat.authExpired.waiting')}</span></span>
        {url && <>
          {link ? <a className="btn lnk" href={url} target="_blank" rel="noreferrer" onClick={event => event.stopPropagation()}>{t('settings.agents.openLoginPage')}</a>
            : <code>{url}</code>}
          <Button className="btn lnk" onClick={run(() => void copyUrl(url))}>{copyLabel ?? (copied || t(link ? 'settings.agents.copyLink' : 'settings.agents.copyCommand'))}</Button>
        </>}
        <Button ref={cancelButton} className="btn" aria-label={t('settings.agents.cancelLoginLabel', { agent })} disabled={cancelPending} onClick={run(cancel)}>
          {t('chat.authExpired.cancel')}
        </Button>
      </>}
      {!reissueAccount && !reissueToken && (phase === 'resending' || phase === 'manual') && <span>{t('chat.authExpired.signedIn')}</span>}
      {!reissueAccount && !reissueToken && phase === 'resent' && <span>{t('chat.authExpired.resent')}</span>}
      {!reissueAccount && !reissueToken && phase === 'manual' && <>
        <Button className="btn btn-primary" disabled={resendPending} onClick={run(resend)}>{t('chat.authExpired.sendAgain')}</Button>{failed}
      </>}
    </div>
  </>;
}
