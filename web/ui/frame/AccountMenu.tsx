import { useState } from 'react';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { GearIcon, LoginIcon, LogoutIcon, OperatorIcon, SolidRailIcon } from './icons';
import { operatorUrl } from './settings/plus-page';
import type { AppRoute, FrameState, Translate } from './types';

interface Props {
  plus: FrameState['plus'];
  translate: Translate;
  onNavigate: (route: AppRoute) => void;
  onExternal: (url: string) => void;
  /** Plus の設定の契約（ブラウザー版）がアカウントの項目を返しているとき、その先頭の ID。あれば「設定」はその項目を開く。 */
  accountEntry?: string;
  /** Plus の設定の契約（ブラウザー版）が運営者の項目を返しているとき、その先頭の ID。あれば運営者の行は外へ出ず、枠の中の設定で開く。 */
  operatorEntry?: string;
  /** ログインはデスクトップ版だけ、ログアウトはデスクトップ版とブラウザー版（Plus が配る画面）に渡る。渡らなければ、その行は出さない。 */
  signIn?: () => void;
  signOut?: () => void;
}

/**
 * アイコンの列のいちばん下にある、アカウントの入口。ログインしていれば頭文字の丸、していなければ人のアイコン。
 * 押すとアカウントのメニュー（メール・運営者の画面・設定・ログアウト、未ログインなら Pleiad Plus にログイン）が開く。
 * 設定の「Pleiad Plus」ページと、この入口のほかに、アカウントの置き場は無い。
 */
export function AccountMenu({ plus, translate: t, onNavigate, onExternal, accountEntry, operatorEntry, signIn, signOut }: Props) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  // 操作の行にはすべてアイコンを付ける（メールの見出しはメニューの title で、行ではない）。共通の Menu の icon に React の svg を渡す
  const items: MenuItem[] = [];
  const openSettings = { label: t('app.settings'), icon: <GearIcon />, onClick: () => onNavigate({ area: 'settings', path: [accountEntry ?? 'plus'] }) };
  if (plus.connected) {
    if (plus.operator) items.push({ label: t('app.frame.operator'), icon: <OperatorIcon />,
      onClick: () => operatorEntry ? onNavigate({ area: 'settings', path: [operatorEntry] }) : onExternal(operatorUrl) });
    items.push(openSettings);
    if (signOut) items.push({ sep: true }, { label: t('settings.plus.signOut'), icon: <LogoutIcon />, onClick: signOut });
  } else if (signIn) {
    items.push({ label: t('settings.remote.groups.plusLogin'), icon: <LoginIcon />, onClick: signIn }, openSettings);
  }
  // Plus が使えない・メニューに入れるものが無いときは、入口ごと出さない（脇の下の行を出さなかったときと同じ）
  if (!plus.available || items.length === 0) return null;
  // 名前を出す所（丸の頭文字と名前）は、本人が決めた表示名があればそれ、無ければ（古い Plus）メール。メールそのものを見せるメニューの見出しは、そのまま
  const shown = plus.connected ? (plus.displayName || plus.email) : '';
  const name = plus.connected ? shown : t('app.frame.account');
  return <>
    <Button className="side-account" id="sideAvatar" aria-haspopup="menu" aria-expanded={trigger !== null}
      aria-label={name} title={name} onClick={event => setTrigger(event.currentTarget)}>
      {plus.connected
        ? <span className="side-av" aria-hidden="true">{Array.from(shown.trim())[0]?.toUpperCase() || '?'}</span>
        : <SolidRailIcon name="account" />}
    </Button>
    {trigger && <Menu label={t('app.frame.account')} title={plus.connected ? { text: plus.email, wrap: true } : undefined}
      items={items} anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={() => setTrigger(null)} />}
  </>;
}
