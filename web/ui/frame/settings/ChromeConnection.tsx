import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { chevRightIcon } from '../../../icons.mjs';
import { writeClipboard } from '../../../clipboard.mjs';
import { Button } from '../../components/Button';
import { Glyph } from '../../components/Glyph';
import { SettingRow } from '../../patterns/SettingRow';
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

/** 自分で Chrome のリモート デバッグをオンにする手順（アドレスのコピーつき） */
function ManualSteps({ t }: { t: Translate }) {
  const [copy, setCopy] = useState<'ready' | 'copied' | 'failed'>('ready');
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return <>
    <ol className="oa-steps">
      <li><code className="oa-path">{chromeAddress}</code> <Button className="btn" onClick={async () => {
        clearTimeout(timer.current);
        if (await writeClipboard(chromeAddress)) {
          setCopy('copied');
          timer.current = setTimeout(() => setCopy('ready'), 2000);
        } else setCopy('failed');
      }}>{t(K + (copy === 'copied' ? 'setup.copied' : 'setup.copy'))}</Button></li>
      <li>{t(K + 'setup.step2')}</li>
    </ol>
    <p className="oa-lead">{t(K + 'setup.note')}</p>
    {copy === 'failed' && <p className="oa-lead oa-strong" role="status">{t(K + 'setup.copyFailed')}</p>}
  </>;
}

/** Chrome との接続の行（状態と、つなぐ・切る・許可する）。Chrome の準備が要るときは、下に手順を出す */
export function ChromeConnection({ chrome, waiting, command, t }: {
  chrome: ChromeState;
  waiting: readonly string[];
  command: (action: ChromeAction) => Promise<unknown>;
  t: Translate;
}) {
  const [error, setError] = useState('');
  const [manual, setManual] = useState(false);
  const manualId = useId();
  const { state, reason } = chrome;
  const lead = (suffix: string, strong = false) => <p className={strong ? 'oa-lead oa-strong' : 'oa-lead'}>{t(K + suffix)}</p>;
  const action = (suffix: string, name: ChromeAction, style = '') => <Button className={style ? `btn ${style}` : 'btn'} onClick={() => {
    setError('');
    void command(name).catch(err => setError(t(K + 'failed', { error: err.message })));
  }}>{t(K + suffix)}</Button>;
  const giveUp = action('giveUp', 'chromeDisconnect');
  let status: string;
  // 人の手が要る状態と、つながらない理由は強い字にする
  let strong = true;
  let help = t(K + 'help');
  let actions: ReactNode;
  let details: ReactNode;
  if (state === 'unsupported') {
    status = t(K + (reason === 'platform' ? 'unsupportedOs' : 'unsupportedEnv'));
  } else if (state === 'setup' && chrome.assist === 'enabling') {
    status = t(K + 'enable.working');
    strong = false;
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
    details = <>
      {permission && lead('enable.' + permission, true)}
      {canEnable ? <>
        {lead('enable.note')}
        <Button className="oa-toggle" aria-expanded={manual} aria-controls={manual ? manualId : undefined} onClick={() => setManual(!manual)}>
          <Glyph markup={chevRightIcon} /><span>{t(K + 'enable.manual')}</span></Button>
        {manual && <div id={manualId}><ManualSteps t={t} /></div>}
      </> : <>{reason === 'unreachable' && lead('setup.unreachableNote')}<ManualSteps t={t} /></>}
    </>;
    actions = <>{giveUp}{canEnable ? action('enable.connect', 'chromeEnable', 'btn-primary')
      : chrome.enable && failed && action('denied.retry', 'chromeEnable', 'btn-primary')}</>;
  } else if (state === 'consent') {
    status = t(K + 'consent.status');
    actions = <>{giveUp}{action('consent.allow', 'chromeConsent', 'btn-primary')}</>;
  } else if (state === 'permission') {
    const allowing = chrome.assist === 'allowing';
    status = t(K + (allowing ? 'permission.allowing' : 'permission.status'));
    strong = !allowing;
    actions = <>{giveUp}{!allowing && action('permission.raise', 'chromeRaiseDialog', 'btn-primary')}</>;
    if (!allowing) help = t(K + 'permission.note');
  } else if (state === 'denied') {
    status = t(K + 'denied.status');
    actions = <>{giveUp}{action('denied.retry', 'chromeConnect', 'btn-primary')}</>;
  } else if (state === 'connected') {
    status = t(K + 'connected.status', { browser: chromeTitle(chrome.product) });
    strong = false;
    actions = action('connected.disconnect', 'chromeDisconnect', 'btn-quiet');
  } else {
    const reasons: Record<string, string> = { 'chrome-closed': 'chromeClosed', revoked: 'revoked', protocol: 'protocol' };
    const suffix = reasons[reason ?? ''];
    status = t(K + 'off.' + (suffix ?? 'status'));
    strong = Boolean(suffix);
    actions = action('off.connect', 'chromeConnect', 'btn-primary');
  }
  const isWaiting = waiting.length > 0 && ['setup', 'consent', 'permission', 'denied'].includes(state);
  return <>
    <SettingRow item="chromeProfiles" className="oa-conn" wide={state !== 'connected' && state !== 'off'}
      label={t('settings.browser.agentBrowser.connection')} help={help} strong={strong}
      description={<span role="status">{isWaiting && <><span>{t(K + 'waiting', { title: waiting.join(' · ') })}</span> · </>}<span>{status}</span></span>}>
      {actions}
    </SettingRow>
    {details && <div className="oa-sub">{details}</div>}
    {error && <p className="oa-error" role="status">{error}</p>}
  </>;
}
