import { useHostView } from '../frame/SettingsHost';
import { useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { checkParts, keyName, statusParts } from '../../api-key-ui.mjs';
import { t } from '../../i18n.mjs';
import { openExternalLink } from '../../link-open.mjs';
import { plusRowVisible, resetDateText } from '../../plus-key-row.mjs';
import { Button } from '../components/Button';
import { DelayedWait } from '../components/DelayedWait';
import { Input } from '../components/Input';
import { Menu, type MenuItem } from '../components/Menu';
import { SettingRow, type SettingReset } from './SettingRow';
import { useShows } from './useShows';
import { WarnMark } from './WarnMark';
import './patterns.css';

/** 登録済みのキー（apiKeys.list の 1 件） */
export type AiKey = { id: string; label?: string; provider: string; lastCheck?: { ok: boolean; at: string; code?: string } | null };
/** Pleiad Plus の状態（apiKeys.list・delegationRouting の plus。core/server.mjs の plusKeyInfo） */
export type PlusInfo = {
  available?: boolean; state?: string; signedIn?: boolean; status?: string | null; email?: string | null;
  reachable?: boolean; limitReached?: boolean; resetAt?: string | null; profileUrl?: string;
};

export type AiChoiceRowProps = {
  item: string;
  label: string;
  help?: string;
  /** 選んだ AI へ送るもの。「（what）を OpenRouter に送ります」の 1 行をいつも出す */
  what: string;
  /** 送り先の名前。省くと OpenRouter */
  to?: string;
  /** 今の選択。'plus' か、登録済みのキーの id。null は選んでいない（none があれば「使わない」） */
  value: string | null;
  /** 選べる OpenRouter のキー。まだ読めていない間は null（キーは選べない） */
  keys: readonly AiKey[] | null;
  plus?: PlusInfo | null;
  /** apiKeys.list の storage。暗号化できていないとき、登録の欄に注意を出す */
  storage?: { encrypted?: boolean } | null;
  /** 古いキーの移行を保留している間は、キーを選べず登録もできない。inUse は今までのキーで動いているとき */
  deferred?: { inUse?: boolean } | null;
  /** 「使わない」を選べる所だけ渡す。note は使わないときにどうなるか */
  none?: { note: string } | null;
  /** 選んだ Plus が使えない間にどうなるか（理由の後ろに続ける） */
  whenUnusable?: string;
  /** 保存する。終わるまで次の操作を受け付けない */
  onChoose: (value: string | null) => Promise<unknown>;
  /** その場で登録して使う。失敗したら false を返す（登録の欄を開いたままにする） */
  onRegister: (key: string) => Promise<boolean>;
  onLogin: () => void;
  /** 秘密情報と変数のページを開く */
  openKeys: () => void;
  reset?: SettingReset;
  locked?: boolean;
  sub?: boolean;
  /** 選択のボタン（「キーを選ぶ」の案内から焦点を移すときに使う） */
  buttonRef?: Ref<HTMLButtonElement>;
};

/** 選んだ Plus が使えない理由。使えるときは null、まだ分からないときは 'loading' */
function plusProblem(plus: PlusInfo | null | undefined): string | null {
  if (!plus) return null;
  if (plus.state === 'maintenance') return t('settings.plus.maintenance');
  if (!plus.signedIn) return t('settings.plus.signedOut');
  if (plus.status == null) return plus.reachable === false ? t('settings.plus.loadFailed') : 'loading';
  if (plus.status !== 'plus') return t('apiKeys.delegation.plusNotUsing');
  if (plus.limitReached) return t('apiKeys.delegation.plusLimit', { date: resetDateText(plus.resetAt) });
  return null;
}

const plusSelectable = (plus: PlusInfo) => plus.state !== 'maintenance' && plus.signedIn === true && plus.status === 'plus';

/** その場の登録欄。登録先は秘密情報と変数。値は画面の状態に持たず、送ったら欄から消す */
function RegisterForm({ label, storage, openKeys, onSubmit, onCancel }: {
  label: string; storage: AiChoiceRowProps['storage']; openKeys: () => void; onSubmit: (key: string) => void; onCancel: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  useLayoutEffect(() => { input.current?.focus({ preventScroll: true }); }, []);
  return <form className="rt-key-form ai-choice-form" aria-label={label}
    onSubmit={event => {
      event.preventDefault();
      const key = input.current!.value.trim();
      input.current!.value = '';
      if (key) onSubmit(key);
    }}
    onKeyDown={event => { if (event.key === 'Escape') { event.stopPropagation(); onCancel(); } }}>
    <div className="mp-keyrow">
      <Input ref={input} type={shown ? 'text' : 'password'} autoComplete="new-password" spellCheck={false} placeholder="sk-or-…" aria-label={label} />
      <Button className="btn" onClick={() => setShown(value => !value)}>{shown ? t('apiKeys.hide') : t('apiKeys.show')}</Button>
    </div>
    <small className="ak-cost">{t('apiKeys.register.hint')}</small>
    {storage?.encrypted === false && <p className="mp-warn ak-warn"><WarnMark />{t('apiKeys.notEncrypted')}
      <Button className="ak-link" onClick={openKeys}>{t('apiKeys.howToFix')}</Button></p>}
    <div className="mp-card-actions">
      <Button className="btn" onClick={onCancel}>{t('apiKeys.cancel')}</Button>
      <Button type="submit" className="btn btn-primary">{t('apiKeys.register.useNow')}</Button>
    </div>
  </form>;
}

/**
 * 使う AI の行。Pleiad Plus・登録した OpenRouter のキー・（許す所だけ）使わない・キーを登録… を 1 つの選択にまとめ、
 * 名前の下に「何を・どこへ送るか」をいつも出す。選んだものが使えないときは、その理由と直す操作を同じ場所に出す
 */
export function AiChoiceRow({ item, label, help, what, to = 'OpenRouter', value, keys, plus, storage, deferred, none, whenUnusable,
  onChoose, onRegister, onLogin, openKeys, reset, locked, sub, buttonRef }: AiChoiceRowProps) {
  const host = useHostView();
  const shows = useShows();
  const button = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const [registering, setRegistering] = useState(false);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  if (!shows(item)) return null;
  const login = plus && !plus.signedIn && plus.state !== 'maintenance';
  const allowLogin = shows('ai.plusLogin');

  const showPlus = Boolean(plus && plusRowVisible(plus));
  const viaPlus = value === 'plus' && (!plus || showPlus);   // Plus そのものが無い・止めてあるときは、選んでいないのと同じ
  const selected = value && value !== 'plus' ? keys?.find(key => key.id === value) : undefined;
  // 移行の保留中・一覧を読めていない間は、どのキーかは分からないまま使っている
  const unknownKey = !viaPlus && !selected && (Boolean(value) && value !== 'plus' && keys === null || Boolean(deferred?.inUse));
  const problem = viaPlus ? plusProblem(plus) : null;

  async function run(action: () => Promise<unknown>) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { await action(); } finally { running.current = false; setBusy(false); }
  }
  const choose = (next: string | null) => {
    setRegistering(false);
    if (next !== value || (next === null && unknownKey)) void run(() => onChoose(next));
  };
  const closeForm = () => { setRegistering(false); button.current?.focus({ preventScroll: true }); };

  const items: MenuItem[] = [];
  if (showPlus) {
    const reason = plusProblem(plus);
    const selectable = plusSelectable(plus!);
    if (plus!.signedIn || viaPlus || plus!.state === 'maintenance') items.push({
      key: 'plus', label: 'Pleiad Plus', radio: true, checked: viaPlus, disabled: !selectable,
      note: reason === 'loading' ? t('settings.plus.loading') : [selectable ? plus!.email : null, reason].filter(Boolean).join(' · ') || undefined,
      onClick: () => choose('plus'),
    });
    if (login && allowLogin) items.push({ key: 'login', label: t('apiKeys.choice.signIn'), onClick: onLogin });
  }
  if (deferred) items.push({ key: 'deferred', label: 'OpenRouter', radio: true, checked: unknownKey, disabled: true,
    note: deferred.inUse ? t('apiKeys.deferredInUse') : t('apiKeys.deferredShort') });
  else for (const key of keys ?? []) {
    const check = checkParts(key);
    items.push({
      key: key.id, label: keyName(key), radio: true, checked: key.id === selected?.id, icon: check?.failed ? <WarnMark /> : undefined,
      note: `OpenRouter · ${check?.text ?? t('apiKeys.status.registered')}`, onClick: () => choose(key.id),
    });
  }
  if (none && keys) items.push({ key: 'none', label: t('apiKeys.select.none'), radio: true, checked: !viaPlus && !selected && !unknownKey, note: none.note,
    onClick: () => choose(null) });
  if (keys && !deferred) {
    if (items.length) items.push({ sep: true });
    items.push({ key: 'register', label: t('apiKeys.choice.register'), onClick: () => setRegistering(true) });
  }

  const current = viaPlus ? 'Pleiad Plus' : selected ? keyName(selected) : unknownKey ? 'OpenRouter'
    : none && keys ? t('apiKeys.select.none') : t('apiKeys.choice.unset');
  const link = (text: string, onClick: () => void) => <Button className="ak-link" onClick={onClick}>{text}</Button>;
  const manageKeys = link(t('apiKeys.choice.manage'), openKeys);
  const failedCheck = selected ? statusParts(selected) : null;
  let description: ReactNode, strong = false;
  if (viaPlus && problem === 'loading') {
    description = <DelayedWait as="span" label={t('settings.plus.loading')}><span className="rm-skel" /></DelayedWait>;
  } else if (viaPlus && problem) {
    strong = true;
    description = <><span role="alert">{[problem, whenUnusable].filter(Boolean).join(' · ')}</span>
      {plus?.signedIn && plus.profileUrl && <> · {link(t('settings.plus.manage'), () => openExternalLink(plus.profileUrl!))}</>}
      {login && allowLogin && <> · {link(t('settings.plus.signIn'), onLogin)}</>}</>;
  } else if (viaPlus) {
    description = t('apiKeys.choice.sentPlus', { what, to });
  } else if (unknownKey && deferred) {
    description = t('apiKeys.deferredInUse');
  } else if (selected && failedCheck?.failed) {
    strong = true;
    description = <><WarnMark />{failedCheck.text} · {manageKeys}</>;
  } else if (selected || unknownKey) {
    description = <>{t('apiKeys.choice.sent', { what, to })} · {manageKeys}</>;
  } else {
    description = [none && keys ? none.note : null, t('apiKeys.choice.sentAfter', { what, to })].filter(Boolean).join(' · ');
  }

  return <>
    <SettingRow item={item} label={label} help={help} description={description} strong={strong} wide sub={sub} locked={locked} reset={reset}>
      <Button className="ak-selbtn ai-choice-btn" aria-haspopup="menu" aria-expanded={menu !== null} aria-label={`${label}: ${current}`}
        aria-busy={busy || undefined} disabled={!items.some(entry => 'label' in entry && !entry.disabled)}
        ref={node => {
          button.current = node;
          if (typeof buttonRef === 'function') buttonRef(node); else if (buttonRef) buttonRef.current = node;
        }}
        onClick={event => {
          if (running.current) return;
          const box = event.currentTarget.getBoundingClientRect();
          setMenu(open => open ? null : { x: box.right, y: box.bottom + 4 });
        }}>
        <span className="ak-seltxt">{current}</span><span className="ak-chev" aria-hidden="true" />
      </Button>
    </SettingRow>
    {login && !allowLogin && <p className="setting-note">{t('settingsHost.login', { name: host.name })}</p>}
    {registering && keys && !deferred && <RegisterForm label={label} storage={storage} openKeys={openKeys} onCancel={closeForm}
      onSubmit={key => void run(async () => { if (await onRegister(key)) closeForm(); })} />}
    {menu && <Menu label={label} items={items} anchor={{ ...menu, alignRight: true }} opener={button.current} onClose={() => setMenu(null)} />}
  </>;
}
