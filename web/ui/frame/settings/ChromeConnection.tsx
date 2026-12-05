import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Button } from '../../components/Button';
import type { Translate } from '../types';

export type ChromeState = { state: string; reason?: string; enableReason?: string; product?: string; assist?: string; enable?: boolean };
export type ChromeAction = 'chromeConnect' | 'chromeDisconnect' | 'chromeEnable' | 'chromeConsent' | 'chromeRaiseDialog';

const chromeAddress = 'chrome://inspect/#remote-debugging';
// i18n-dynamic: ui:settings.browser.agentBrowser.
const K = 'settings.browser.agentBrowser.';

const chromeTitle = (product?: string) => {
  const parts = /^(\w+)\/(\d+)/.exec(product ?? '');
  return parts ? `${parts[1]} ${parts[2]}` : 'Chrome';
};

/** Chrome の接続・切断（旧「エージェントのブラウザー」の節。接続の状態を見て、つなぐ・切る・許可する） */
export function ChromeConnection({ chrome, waiting, command, t }: {
  chrome: ChromeState;
  waiting: readonly string[];
  command: (action: ChromeAction) => Promise<unknown>;
  t: Translate;
}) {
  const [error, setError] = useState('');
  const [copy, setCopy] = useState<'ready' | 'copied' | 'failed'>('ready');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const { state, reason } = chrome;
  const note = (suffix: string) => <p className="browser-setting-note oa-conn-note">{t(K + suffix)}</p>;
  const action = (suffix: string, name: ChromeAction, style = '') => <Button className={`btn ${style}`} onClick={() => {
    setError('');
    void command(name).catch(err => setError(t(K + 'failed', { error: err.message })));
  }}>{t(K + suffix)}</Button>;
  const giveUp = action('giveUp', 'chromeDisconnect', 'btn-quiet');
  let status: string;
  let actions: ReactNode;
  let details: ReactNode;
  if (state === 'unsupported') {
    status = t(K + (reason === 'platform' ? 'unsupportedOs' : 'unsupportedEnv'));
  } else if (state === 'setup' && chrome.assist === 'enabling') {
    status = t(K + 'enable.working');
    actions = giveUp;
  } else if (state === 'setup') {
    const failed = chrome.assist === 'enable-failed';
    const canEnable = chrome.enable === true && !failed;
    status = t(K + (failed ? 'enable.failed' : reason === 'unreachable' ? 'setup.unreachable' : 'setup.status'));
    const permissionNotes: Record<string, string> = {
      'screen-permission': 'macScreenPermission', 'accessibility-permission': 'macAccessibilityPermission',
      'chrome-data-permission': 'macChromeDataPermission',
    };
    const permission = permissionNotes[chrome.enableReason ?? ''];
    const steps = <><ol className="browser-conn-steps">
      <li><span className="n">1</span><span>{t(K + 'setup.step1')}</span><code>{chromeAddress}</code></li>
      <li><span className="n">2</span><span>{t(K + 'setup.step2')}</span></li>
    </ol>{note('setup.note')}</>;
    details = <>
      {permission && note('enable.' + permission)}
      {canEnable
        ? <>{note('enable.note')}<details className="browser-conn-manual"><summary>{t(K + 'enable.manual')}</summary>{steps}</details></>
        : <>{reason === 'unreachable' && note('setup.unreachableNote')}{steps}</>}
      {copy === 'failed' && note('setup.copyFailed')}
    </>;
    const copyButton = <Button className="btn btn-primary" onClick={async () => {
      clearTimeout(timer.current);
      try {
        await navigator.clipboard.writeText(chromeAddress);
        setCopy('copied');
        timer.current = setTimeout(() => setCopy('ready'), 2000);
      } catch { setCopy('failed'); }
    }}>{t(K + (copy === 'copied' ? 'setup.copied' : 'setup.copy'))}</Button>;
    actions = <>{canEnable ? action('enable.connect', 'chromeEnable', 'btn-primary') : <>
      {chrome.enable && failed && action('denied.retry', 'chromeEnable', 'btn-primary')}{copyButton}
    </>}{giveUp}</>;
  } else if (state === 'consent') {
    status = t(K + 'consent.status');
    actions = <>{action('consent.allow', 'chromeConsent', 'btn-primary')}{giveUp}</>;
  } else if (state === 'permission') {
    const allowing = chrome.assist === 'allowing';
    status = t(K + (allowing ? 'permission.allowing' : 'permission.status'));
    actions = <>{!allowing && action('permission.raise', 'chromeRaiseDialog', 'btn-primary')}{giveUp}</>;
    if (!allowing) details = note('permission.note');
  } else if (state === 'denied') {
    status = t(K + 'denied.status');
    actions = <>{action('denied.retry', 'chromeConnect', 'btn-primary')}{giveUp}</>;
  } else if (state === 'connected') {
    status = t(K + 'connected.status', { browser: chromeTitle(chrome.product) });
    actions = action('connected.disconnect', 'chromeDisconnect');
    details = note('connected.note');
  } else {
    status = t(K + 'off.status');
    actions = action('off.connect', 'chromeConnect', 'btn-primary');
    const reasons: Record<string, string> = { 'chrome-closed': 'chromeClosed', revoked: 'revoked', protocol: 'protocol' };
    const suffix = reasons[reason ?? ''];
    if (suffix) details = note('off.' + suffix);
  }
  const isWaiting = waiting.length > 0 && ['setup', 'consent', 'permission', 'denied'].includes(state);
  return <div className="oa-conn">
    <div className="browser-conn-row">
      <span className="browser-conn-mark" aria-hidden="true"><svg className="i" viewBox="0 0 16 16">
        <circle cx={8} cy={8} r={6.5} /><circle cx={8} cy={8} r={2.6} />
        <path d="M8 5.4h5.9M10.25 9.3l-2.98 5.16M5.75 9.3 2.77 4.14" />
      </svg></span>
      <span className="nm"><strong>{t(K + 'name')}</strong><small>{isWaiting
        ? t(K + 'waiting', { title: waiting.join(' · ') }) : t(K + 'description')}</small></span>
      <span className={state === 'connected' ? 'stt on' : 'stt'} role="status">{status}</span>{actions}
    </div>
    {details}
    {error && <p className="oa-error" role="status">{error}</p>}
  </div>;
}
