import { useState } from 'react';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { SolidRailIcon } from './icons';
import { operatorUrl } from './settings/plus-page';
import type { AppRoute, FrameState, Translate } from './types';

interface Props {
  plus: FrameState['plus'];
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
  onExternal: (url: string) => void;
  /** デスクトップ版だけ渡る。ブラウザー版（Plus が配る画面）には、ここからのログイン・ログアウトは無い。 */
  signIn?: () => void;
  signOut?: () => void;
}

/**
 * アイコンの列のいちばん下にある、アカウントの入口。ログインしていれば頭文字の丸、していなければ人のアイコン。
 * 押すとアカウントのメニュー（メール・運営者の画面・設定・ログアウト、未ログインなら Pleiad Plus にログイン）が開く。
 * 設定の「Pleiad Plus」ページと、この入口のほかに、アカウントの置き場は無い。
 */
export function AccountMenu({ plus, translate: t, onNavigate, onExternal, signIn, signOut }: Props) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  // 行は文字だけにそろえる（アイコンを付けた行と付けない行が混ざると、文字の頭がずれる）
  const items: MenuItem[] = [];
  const openSettings = { label: t('app.settings'), onClick: () => onNavigate({ area: 'settings', path: ['plus'] }) };
  if (plus.connected) {
    if (plus.operator) items.push({ label: t('app.frame.operator'), onClick: () => onExternal(operatorUrl) });
    items.push(openSettings);
    if (signOut) items.push({ sep: true }, { label: t('settings.plus.signOut'), onClick: signOut });
  } else if (signIn) {
    items.push({ label: t('settings.remote.groups.plusLogin'), onClick: signIn }, openSettings);
  }
  // Plus が使えない・メニューに入れるものが無いときは、入口ごと出さない（脇の下の行を出さなかったときと同じ）
  if (!plus.available || items.length === 0) return null;
  const name = plus.connected ? plus.email : t('app.frame.account');
  return <>
    <Button className="side-account" id="sideAvatar" aria-haspopup="menu" aria-expanded={trigger !== null}
      aria-label={name} title={name} onClick={event => setTrigger(event.currentTarget)}>
      {plus.connected
        ? <span className="side-av" aria-hidden="true">{plus.email.trim().charAt(0).toUpperCase() || '?'}</span>
        : <SolidRailIcon name="account" />}
    </Button>
    {trigger && <Menu label={t('app.frame.account')} title={plus.connected ? { text: plus.email, wrap: true } : undefined}
      items={items} anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={() => setTrigger(null)} />}
  </>;
}
