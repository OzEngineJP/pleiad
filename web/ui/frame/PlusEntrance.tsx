import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { createPortal, flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { setShownOnChange } from '../shown-state.mjs';
import type { Translate } from './types';
import './plus-entrance.css';

/** web/plus-entrance.mjs が決める、いま出す画面。契約が必要な画面には plans と logout を渡す。 */
export interface EntranceScreen {
  kind: 'stopped' | 'loading' | 'login' | 'expired' | 'join' | 'inviteOnly' | 'ended' | 'seatLimit' | 'failed' | 'workspaceMissing' | 'mismatch' | 'sso' | 'denied';
  /** 設定のリンクが開けなかったとき、「アプリに戻る」を出す */
  back?: boolean;
  plans?: string;
  logout?: () => Promise<void>;
  login?: () => Promise<void>;
  /** workspaceMissing の「自分のワークスペースを開く」。URL の ?workspace= を外して開き直す */
  open?: () => void;
}

// i18n-dynamic: plusEntrance.
/**
 * Plus のブラウザー版の、ログインの入口の画面（旧画面の「Pleiad」の見出し・メッセージ・ログインのボタン・アプリに戻るリンクと同じ並び）。
 * メッセージは kind が決める。ログインの開始に失敗したら、その場で「ログインを開始できませんでした。」にしてボタンを戻す。
 */
export function PlusEntrance({ screen, translate: t }: { screen: EntranceScreen; translate: Translate }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  useEffect(() => setState('idle'), [screen]);
  const start = async () => {
    setState('busy');
    try {
      await (screen.logout ?? screen.login)?.();
    } catch {
      setState('failed');
    }
  };
  return <section className="plus-entrance-panel" aria-label={t('plusEntrance.label')}>
    <h1>Pleiad</h1>
    <p role="status" aria-label={screen.kind === 'loading' ? t('plusEntrance.loading') : undefined}>{state === 'failed' ? (screen.logout ? t('plusEntrance.logoutFailed') : t('plusEntrance.loginFailed')) : screen.kind === 'loading' ? <span className="rm-skel" aria-hidden="true" /> : t(`plusEntrance.${screen.kind}`)}</p>
    {screen.kind === 'ended' && <p className="plus-entrance-sub">{t('plusEntrance.continue')}</p>}
    {screen.kind === 'workspaceMissing' && <p className="plus-entrance-sub">{t('plusEntrance.workspaceMissingHint')}</p>}
    {screen.plans && <div className="plus-entrance-actions">
      <Button className="btn btn-primary" onClick={() => location.assign(screen.plans!)}>
        {screen.kind === 'ended' ? t('plusEntrance.resume') : t('plusEntrance.subscribe')}
      </Button>
      <Button className="btn btn-quiet" disabled={state === 'busy'} onClick={() => void start()}>{t('plusEntrance.logout')}</Button>
    </div>}
    {screen.kind === 'stopped' && <div className="plus-entrance-actions">
      <Button className="btn btn-primary" onClick={() => window.open(t('rowsPrivacy.url') + '#:~:text=pleiad-info', '_blank', 'noopener')}>{t('dataLocation.action.support')}</Button>
      <Button className="btn" disabled={state === 'busy'} onClick={() => void start()}>{t('plusEntrance.other')}</Button>
    </div>}
    {screen.login && screen.kind !== 'stopped' && <Button className="btn btn-primary" disabled={state === 'busy'} onClick={() => void start()}>
      {t('plusEntrance.loginButton')}
    </Button>}
    {screen.open && <Button className="btn btn-primary" onClick={screen.open}>{t('plusEntrance.openOwn')}</Button>}
    {screen.back && <a href="/">{t('plusEntrance.back')}</a>}
  </section>;
}

function entranceHost() {
  const host = document.createElement('div');
  host.className = 'plus-entrance';
  const body = document.body;
  return { host, body, attach: () => body.appendChild(host) };
}

/** 人の確認中は person-storage が背後を隠す。ログアウトの入口の開閉には触れない。 */
export function createCheckingHost() {
  const { host, attach } = entranceHost();
  host.classList.add('person-loading');
  return attach();
}

/** ブラウザーと保存先の入口だけを表示し、後ろの画面を隠す。 */
function createEntranceLayer() {
  const { host, body, attach } = entranceHost();
  const covered = new Set<HTMLElement>();
  function hideBehind() {
    for (const node of Array.from(body.children)) {
      if (!(node instanceof HTMLElement) || node.inert || node.matches('.plus-entrance,dialog.dl-login')) continue;
      node.inert = true;
      covered.add(node);
    }
  }
  const observer = new MutationObserver(hideBehind);
  function cover(open: boolean) {
    document.documentElement.classList.toggle('plus-entrance-open', open);
    if (open) {
      hideBehind();
      observer.observe(body, { childList: true });
    } else {
      observer.disconnect();
      for (const node of covered) node.inert = false;
      covered.clear();
    }
  }
  function mount(visible: boolean) {
    if (!visible) void setShownOnChange(host, false);
    attach();
    if (visible) cover(true);
    return () => { cover(false); host.remove(); };
  }
  return { host, cover, mount };
}

export function PlusEntranceLayer({ children }: { children: ReactNode }) {
  const [layer] = useState(createEntranceLayer);
  useLayoutEffect(() => layer.mount(true), [layer]);
  return createPortal(children, layer.host);
}

/** ブラウザーの入口。画面を渡すと出し、null を渡すと外す。 */
export function mountPlusEntrance({ translate, createRoot }: {
  translate: Translate; createRoot: (host: HTMLElement) => { render: (node: ReactNode) => void };
}) {
  const { host, cover, mount } = createEntranceLayer();
  mount(false);
  const root = createRoot(host);
  let turn = 0;
  return (screen: EntranceScreen | null) => {
    const mine = ++turn;
    cover(screen !== null);
    if (screen === null) {
      // 後ろの通常の画面は先に見せ、入口は薄くなりながら消える。消えるまで中身は残し、消え終えてから外す
      void setShownOnChange(host, false).then(() => {
        if (mine === turn) flushSync(() => root.render(null));
      });
      return;
    }
    void setShownOnChange(host, true);
    flushSync(() => root.render(<PlusEntrance screen={screen} translate={translate} />));
  };
}
