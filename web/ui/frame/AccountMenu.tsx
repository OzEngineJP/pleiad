import { useEffect, useState } from 'react';
import { Button } from '../components/Button';
import { Menu, type MenuItem } from '../components/Menu';
import { PersonFace, setSelfPerson } from '../parts/PersonFace';
import { avatarSrc, useAvatarFlow } from './AvatarFlow';
import { AccountIcon, BellIcon, GearIcon, ImageIcon, LoginIcon, LogoutIcon, OperatorIcon, PlanIcon, SolidRailIcon } from './icons';
import {
  getMobileRemote, hasMobilePlan, MobileAccountDialog, MobileNotifyDialog, MobilePlanDialog, type MobilePlusState, useMobileAvatar,
  useMobileProfile,
} from './MobileMenuDialogs';
import { operatorUrl } from './settings/plus-page';
import { personName } from '../../plus-profile.mjs';
import type { AppRoute, AvatarActions, FrameState, Translate } from './types';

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
  /** プロフィール画像の口（Plus が画像を持つときだけ）。渡らない・Plus の状態に版が無いときは、画像の行も画像も出さない。 */
  avatar?: AvatarActions;
}

/**
 * アイコンの列のいちばん下にある、アカウントの入口。ログインしていれば頭文字の丸、していなければ人のアイコン。
 * 押すとアカウントのメニューが開く。モバイルのアプリの中（plyRemote.shell === 'mobile'）では
 * 端末の殻から渡されたログイン・ログアウト・アカウント・プラン・通知を同じメニューに載せる。
 */
export function AccountMenu({ plus, translate: t, onNavigate, onExternal, accountEntry, operatorEntry, signIn, signOut, avatar }: Props) {
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [sheet, setSheet] = useState<'account' | 'plan' | 'notify' | null>(null);
  const remote = getMobileRemote();
  const hasMobileBridge = Boolean(remote && (remote.account || remote.notify?.update));
  const [mobileState, setMobileState] = useState<MobilePlusState | null>(null);

  useEffect(() => {
    const acct = remote?.account;
    if (!acct) return;
    let alive = true;
    void acct.state().then(s => { if (alive && s) setMobileState(s); }).catch(() => {});
    const off = acct.onState?.(s => { if (alive && s) setMobileState(s); });
    return () => {
      alive = false;
      off?.();
    };
  }, [remote]);

  const effectiveConnected = hasMobileBridge ? mobileState?.login === 'in' : plus.connected;
  const effectiveAvailable = hasMobileBridge
    ? (mobileState ? mobileState.plus !== 'off' : plus.available) || Boolean(remote?.notify?.update)
    : plus.available;
  const effectiveEmail = hasMobileBridge ? (mobileState?.email ?? '') : plus.email;
  const effectiveDisplayName = hasMobileBridge ? (mobileState?.displayName ?? undefined) : plus.displayName;
  const mobileCanSignIn = Boolean(hasMobileBridge && remote?.account && (!mobileState || mobileState.plus !== 'off'));
  const mobileBlocked = mobileState?.plus === 'maintenance' || mobileState?.plus === 'update';

  // 名前を出す所（丸の頭文字・名前・投稿の自分の名前）は personName の決まり: 本人が決めた表示名、無ければ（古い Plus）メールの @ より前。
  // メールそのものは名前にしない（見せるのはメニューの見出しのメールの行だけ）
  const shown = effectiveConnected ? personName({ displayName: effectiveDisplayName, email: effectiveEmail }) : '';
  // スマホのアプリの中は、殻が版を返したとき（画像を持つ Plus を通したホスト）だけ、殻の口で読み書きする
  const mobile = useMobileAvatar(hasMobileBridge ? remote : undefined, mobileState,
    avatarVersion => setMobileState(s => s && { ...s, avatarVersion }));
  // 名前を変える口も同じ（名前を変えられる Plus を通したホストだけ）。変えた後は Plus が返した名前をすぐ出す
  const mobileProfile = useMobileProfile(hasMobileBridge ? remote : undefined, mobileState,
    displayName => setMobileState(s => s && { ...s, displayName: displayName ?? null }));
  // 画像の入口は、Plus が版を返した（画像を持つ）ときだけ
  const imageActions = hasMobileBridge
    ? (effectiveConnected ? mobile.actions : undefined)
    : plus.connected && plus.avatarVersion !== undefined ? avatar : undefined;
  const src = hasMobileBridge ? mobile.src : avatarSrc(plus, imageActions);
  const flow = useAvatarFlow({ actions: imageActions, name: shown, src, t });
  // 投稿の顔と名前（人の顔の部品）が使う「自分」。ここが自分の顔の名前と画像を決めている所なので、ここから載せる
  const selfUid = (hasMobileBridge ? mobileState?.uid : plus.uid) || undefined;
  useEffect(() => {
    setSelfPerson(effectiveConnected ? { uid: selfUid, name: shown || undefined, src, url: imageActions?.url } : {});
  }, [effectiveConnected, selfUid, shown, src, imageActions]);
  // 操作の行にはすべてアイコンを付ける（メールの見出しはメニューの title で、行ではない）。共通の Menu の icon に React の svg を渡す
  const items: MenuItem[] = [];
  const openSettings = { label: t('app.settings'), icon: <GearIcon />, onClick: () => onNavigate({ area: 'settings', path: [accountEntry ?? 'profile'] }) };
  if (hasMobileBridge) {
    if (effectiveConnected && mobileState) {
      if (plus.operator) items.push({ label: t('app.frame.operator'), icon: <OperatorIcon />,
        onClick: () => operatorEntry ? onNavigate({ area: 'settings', path: [operatorEntry] }) : onExternal(operatorUrl) });
      if (hasMobilePlan(mobileState)) {
        items.push({ label: 'Pleiad Plus', icon: <PlanIcon />, onClick: () => setSheet('plan') });
      }
      if (imageActions) items.push({ label: t('app.frame.avatar.change'), icon: <ImageIcon />, onClick: flow.pickFile });
      items.push({ label: t('settings.plus.manage'), icon: <AccountIcon />, onClick: () => setSheet('account') });
      if (remote?.notify?.update) {
        items.push({ label: t('notify.mobile.title'), icon: <BellIcon />, onClick: () => setSheet('notify') });
      }
      items.push(openSettings);
      items.push({ sep: true }, { label: t('settings.plus.signOut'), icon: <LogoutIcon />, onClick: () => { void remote?.account?.logout(); } });
    } else {
      if (mobileCanSignIn) {
        items.push({
          label: t('settings.remote.groups.plusLogin'), icon: <LoginIcon />, disabled: mobileBlocked,
          onClick: () => { void remote?.account?.login(); },
        });
      }
      if (remote?.notify?.update) {
        items.push({ label: t('notify.mobile.title'), icon: <BellIcon />, onClick: () => setSheet('notify') });
      }
      if (items.length > 0) items.push(openSettings);
    }
  } else if (plus.connected) {
    if (plus.operator) items.push({ label: t('app.frame.operator'), icon: <OperatorIcon />,
      onClick: () => operatorEntry ? onNavigate({ area: 'settings', path: [operatorEntry] }) : onExternal(operatorUrl) });
    if (imageActions) items.push({ label: t('app.frame.avatar.change'), icon: <ImageIcon />, onClick: flow.pickFile });
    items.push(openSettings);
    if (signOut) items.push({ sep: true }, { label: t('settings.plus.signOut'), icon: <LogoutIcon />, onClick: signOut });
  } else if (signIn) {
    items.push({ label: t('settings.remote.groups.plusLogin'), icon: <LoginIcon />, onClick: signIn }, openSettings);
  }
  // Plus が使えない・メニューに入れるものが無いときは、入口ごと出さない（脇の下の行を出さなかったときと同じ）
  if (!effectiveAvailable || items.length === 0) return null;
  const name = effectiveConnected ? shown : t('app.frame.account');
  return <>
    <Button className="side-account" id="sideAvatar" aria-haspopup="menu" aria-expanded={trigger !== null}
      aria-label={name} title={name} onClick={event => setTrigger(event.currentTarget)}>
      {effectiveConnected
        ? <PersonFace name={shown} src={src} className="side-av" />
        : <SolidRailIcon name="account" />}
    </Button>
    {flow.element}
    {trigger && <Menu label={t('app.frame.account')} title={!effectiveConnected ? undefined : imageActions
      ? <span className="account-menu-head"><PersonFace name={shown} src={src} className="avatar-lg" />
        <span className="account-menu-who"><span className="account-menu-name">{shown}</span>{effectiveEmail && effectiveEmail !== shown && <span className="account-menu-mail">{effectiveEmail}</span>}</span></span>
      : { text: effectiveEmail, wrap: true }}
      items={items} anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={() => setTrigger(null)} />}
    {sheet === 'account' && remote && mobileState && (
      <MobileAccountDialog state={mobileState} remote={remote} t={t} onOpenPlan={() => setSheet('plan')} onClose={() => setSheet(null)}
        avatar={imageActions ? { actions: imageActions, src } : undefined} profile={effectiveConnected ? mobileProfile : undefined} />
    )}
    {sheet === 'plan' && remote && mobileState && (
      <MobilePlanDialog state={mobileState} remote={remote} t={t} onClose={() => setSheet(null)} />
    )}
    {sheet === 'notify' && remote && (
      <MobileNotifyDialog remote={remote} t={t} onClose={() => setSheet(null)} />
    )}
  </>;
}
