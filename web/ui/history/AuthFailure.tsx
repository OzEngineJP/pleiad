import { useEffect, useRef, type MouseEvent } from 'react';
import { authFailureMessage } from '../../auth-expired.mjs';
import { t } from './history-text';
import { Button } from '../components/Button';
import { AuthLinkContents } from '../components/AuthLinkContents';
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

export function AuthFailureContents({ auth, agent = '', accountName = '', remote, elsewhere, phase, url, error,
  cancelPending, resendPending, copyLabel, focusAction, login, cancel, resend, reissue, copy }: {
  auth: Parameters<typeof authFailureMessage>[0]; agent?: string; accountName?: string; remote?: boolean; elsewhere?: boolean;
  phase: 'expired' | 'waiting' | 'resending' | 'resent' | 'manual';
  url?: string; error?: string; cancelPending?: boolean; resendPending?: boolean; copyLabel?: string;
  focusAction?: 'login' | 'cancel';
  login: () => void; cancel: () => void; resend: () => void; reissue: () => void; copy?: (value: string) => void;
}) {
  const run = (fn: () => void) => (event: MouseEvent) => { event.stopPropagation(); fn(); };
  const reissueAccount = auth?.mode === 'account';
  const reissueToken = auth?.mode === 'token' || auth?.mode === 'connectorsLogin';
  const failed = error && <span className="auth-fail-note">{error}</span>;
  const loginButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (focusAction) (focusAction === 'login' ? loginButton : cancelButton).current?.focus();
  }, [focusAction, phase]);
  return <>
    <AuthFailureHeading auth={auth} agent={agent} accountName={accountName} />
    <div className={phase === 'expired' ? 'acts' : 'acts fade'} role="status">
      {elsewhere
        ? <span className="auth-fail-note">{t('remote.loginOnHost')}</span>
        : reissueAccount || reissueToken
        ? <Button className="btn btn-primary" onClick={run(reissue)}>{reissueAccount ? t('chat.authExpired.openAccounts') : t('chat.authExpired.signInAgain')}</Button>
        : phase === 'expired' && (remote ? <span className="auth-fail-note">{t('remote.loginOnHost')}</span> : <>
          <Button ref={loginButton} className="btn btn-primary" onClick={run(login)}>{t('chat.authExpired.signInAgain')}</Button>{failed}
        </>)}
      {!reissueAccount && !reissueToken && phase === 'waiting' && <>
        <span className="wait"><RunMark /><span>{t('chat.authExpired.waiting')}</span></span>
        {url && <AuthLinkContents key={url} value={url} className="btn lnk" copyLabel={copyLabel} copy={copy} />}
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
