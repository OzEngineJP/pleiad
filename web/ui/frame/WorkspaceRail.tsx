import { useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { isComposingKey } from '../../keyboard.mjs';
import { personName } from '../../plus-profile.mjs';
import { onWorkspaceSwitch, workspaceSwitchSnapshot } from '../../workspace-switch-gate.mjs';
import { Button } from '../components/Button';
import { Popover } from '../components/Popover';
import { ConfirmDialog } from '../patterns/ConfirmDialog';
import type { CreateFailure, WorkspaceItem, WorkspaceSwitcher } from '../workspace-pages/workspaces';
import { readableUntil, singlePersonalWorkspace } from '../workspace-pages/workspaces';
import { sectionUrls } from './settings/plus-page';
import type { FrameState, Translate } from './types';
import { isPersonalKind } from '../../workspace-key.mjs';

/** ワークスペースの名前の長さの上限（Plus が受ける上限と同じ） */
const nameLimit = 100;

/** 揃ったときにアイコンから散る粒の並び（角度は web/workspace-switch.css が --i から決める） */
const burst = [0, 1, 2, 3, 4, 5];

/** 答えが無い間だけ、確かめ直す間隔（ミリ秒。最後の値を繰り返す）。答えが来たら止まる */
const retryDelays = [3_000, 10_000, 30_000];

/** Plus が付けた名前（個人のものは「〈表示名〉's workspace」）。名前が空なら、個人のものだけアカウントの名前で埋める */
const nameOf = (item: WorkspaceItem, account: string) => item.name || (isPersonalKind(item.kind) ? account : '');
/** 角丸の四角の頭文字。個人のものはアカウント（personName: 表示名、無ければメールの @ より前）の、ほかはワークスペースの名前の 1 文字目 */
const initialOf = (item: WorkspaceItem, account: string) =>
  (Array.from(((isPersonalKind(item.kind) ? account : '') || nameOf(item, account)).trim())[0] ?? '').toLocaleUpperCase();

/**
 * 左のアイコンの列の、Pleiad のアイコンのすぐ下にあるワークスペースのボタン。押すとワークスペースの一覧と
 * 「＋ ワークスペースを追加」のメニューが横に開く。選ぶと閉じて切り替え、追加は名前だけを聞く確認のダイアログで作る。
 * ホストが一覧を答えない（ログインしていない・ページを置けない画面）間は出さない。
 * notify は画面の下の短い知らせ（切り替えられなかったときに使う）。
 * 支払いが済んでいないので作れなかったときは、ダイアログの実行ボタンが Plus の支払いの画面を開く（plusSections。無ければ既定のリンク）。
 */
export function WorkspaceRail({ switcher, ...props }: RailProps & { switcher?: WorkspaceSwitcher }) {
  return switcher ? <Switcher switcher={switcher} {...props} /> : null;
}

interface RailProps {
  translate: Translate;
  notify?: (text: string) => void;
  plusSections?: FrameState['plusSections'];
  onExternal?: (url: string) => void;
}
/**
 * 作れなかった理由。payment: 支払いが要る（made は、Plus が作ったが支払いまで開かない組織の id）。unavailable: 支払いの画面を開けなかった
 */
type Refusal = { payment: false } | { payment: true; made?: string; unavailable?: boolean };

function Switcher({ switcher, translate: t, notify, plusSections, onExternal }: RailProps & { switcher: WorkspaceSwitcher }) {
  const state = useSyncExternalStore(switcher.subscribe, switcher.getState);
  const [trigger, setTrigger] = useState<HTMLElement | null>(null);
  const [adding, setAdding] = useState<HTMLElement | null>(null);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Refusal | null>(null);
  const checked = useRef<HTMLElement>(null);

  useEffect(() => {
    void switcher.refresh();
    // 開いたままの画面で組織が作られた・入った・外れた、初めに答えられなかった（ログイン前・Plus に届かない）を、窓に戻るたびに映す
    const again = () => { if (document.visibilityState !== 'hidden') void switcher.refresh(); };
    window.addEventListener('focus', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      window.removeEventListener('focus', again);
      document.removeEventListener('visibilitychange', again);
    };
  }, [switcher]);
  // ホストに届かない間（まだ答えがない・Plus に届かない）だけ、回線が戻ったときと間隔を空けながら聞き直す。答えが来たら止まる。
  // リモートでは、つないだ直後の中継がまだ整っていない 1 回目の失敗でボタンが出ないままにならないための再試行（デスクトップと同じ経路）
  const waiting = state.status === 'unavailable' || state.fallback === 'unreachable';
  useEffect(() => {
    if (!waiting) return;
    const online = () => { void switcher.refresh(); };
    window.addEventListener('online', online);
    let attempt = 0;
    let stopped = false;
    let timer: number;
    const next = () => {
      if (stopped) return;
      timer = window.setTimeout(() => { void switcher.refresh().finally(next); }, retryDelays[Math.min(attempt++, retryDelays.length - 1)]);
    };
    next();
    return () => {
      stopped = true;
      window.removeEventListener('online', online);
      window.clearTimeout(timer);
    };
  }, [switcher, waiting]);
  // 選ぶとメニューは閉じるので、切り替えられなかったことは短い知らせで伝える（失敗が変わったときだけ。言葉の関数が変わっても出し直さない）
  useEffect(() => { if (state.failed) notify?.(t('app.frame.switchWorkspaceFailed')); }, [state.failed]);

  // 切り替えの途中は、押した次のコマから行き先の頭文字にして、弧が回る。揃ったら弾んで粒が散り、失敗したら元に戻って小さく揺れる
  const sw = useSyncExternalStore(onWorkspaceSwitch, workspaceSwitchSnapshot);
  const current = state.items.find(item => item.id === state.current);
  if (state.status !== 'ready' || !current || singlePersonalWorkspace(state)) return null;
  const account = personName({ displayName: state.displayName, email: state.email });
  const going = sw.phase === 'asking' || sw.phase === 'loading' ? state.items.find(item => item.id === sw.to) : undefined;
  const mark = going ?? current;
  const shown = nameOf(current, account);
  const close = () => setTrigger(null);
  // 矢印・Home・End で行を順に回る（共通の Menu と同じ）。並びは描いた順
  const rows: (HTMLElement | null)[] = [];
  const slot = (on = false) => {
    const index = rows.push(null) - 1;
    return (node: HTMLElement | null) => { rows[index] = node; if (on) checked.current = node; };
  };

  function keys(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event.nativeEvent) || event.defaultPrevented) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); close(); return; }
    if (!['Home', 'End', 'ArrowDown', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const targets = rows.filter(node => node !== null);
    const at = targets.indexOf(event.target as HTMLElement);
    const last = targets.length - 1;
    const positions: Record<string, number> = { Home: 0, End: last, ArrowDown: at === last ? 0 : at + 1, ArrowUp: at <= 0 ? last : at - 1 };
    targets[positions[event.key]]?.focus();
  }

  async function create() {
    setBusy(true);
    setError(null);
    try {
      await switcher.create(name);
      setAdding(null);
    } catch (failure) {
      const { payment, made } = failure as CreateFailure;
      setError(payment ? { payment, made } : { payment: false });
    } finally {
      setBusy(false);
    }
  }

  /** 作った組織があればその支払いの画面、無ければ個人の支払いの画面（組織を先に払って作る入口がある）を開いて、ダイアログを閉じる */
  async function pay(refusal: Refusal & { payment: true }) {
    setBusy(true);
    try {
      if (plusSections) await plusSections('payment', refusal.made ? 'organization' : 'personal', refusal.made);
      else onExternal?.(sectionUrls.billing);
      setAdding(null);
    } catch {
      setError({ ...refusal, unavailable: true });
    } finally {
      setBusy(false);
    }
  }
  const reason = (refusal: Refusal) => !refusal.payment ? t('app.frame.createWorkspaceFailed')
    : refusal.unavailable ? t('app.frame.plusSettingUnavailable')
      : refusal.made ? t('app.frame.workspaceNeedsPayment', { name: name.trim() }) : t('app.frame.createWorkspaceNeedsPayment');
  const payment = error?.payment ? error : undefined;

  return <>
    <Button className="side-pm workspace-trigger" aria-haspopup="menu" aria-expanded={trigger !== null}
      aria-label={t('app.frame.switchWorkspace', { name: shown })} title={shown} data-switch={sw.phase === 'idle' ? undefined : sw.phase}
      onClick={event => setTrigger(event.currentTarget)}>
      {initialOf(mark, account) || '?'}
      {(sw.phase === 'asking' || sw.phase === 'loading' || sw.phase === 'closing') && <svg className="workspace-ring" viewBox="0 0 48 48" aria-hidden="true">
        <circle cx="24" cy="24" r="21" />
      </svg>}
      {sw.phase === 'closing' && <span className="workspace-burst" aria-hidden="true">
        {burst.map(index => <i key={index} style={{ '--i': index } as CSSProperties} />)}
      </span>}
    </Button>
    {trigger && <Popover role="menu" className="pop menu workspace-menu" label={t('app.frame.workspace')}
      anchor={{ x: 0, y: 0, beside: trigger }} opener={trigger} onClose={close} initialFocus={checked} focusOnOpen onKeyDown={keys}>
      <div className="workspace-options" role="group" aria-label={t('app.frame.workspaceList')}>
        {state.items.map(item => {
          const on = item.id === current.id;
          return <Button key={item.id} role="menuitemradio" aria-checked={on} className={on ? 'li on' : 'li'}
            ref={slot(on)}
            onClick={() => { close(); void switcher.select(item.id); }}>
            <span className="workspace-mark" aria-hidden="true">{initialOf(item, account) || '?'}</span>
            <span className="lbl">{nameOf(item, account)}</span>
            {item.deleteAt && <span className="hint">{isPersonalKind(item.kind) ? readableUntil(item.deleteAt) : t('app.frame.scheduledForDeletion')}</span>}
          </Button>;
        })}
      </div>
      {/* Plus なしの間（サインイン前）は、この PC の個人のワークスペースだけ。作る・選ぶ先が無いので追加の行を出さない */}
      {!state.local && <Button role="menuitem" className="li workspace-add" ref={slot()}
        onClick={() => { const opener = trigger; close(); setName(''); setError(null); setAdding(opener); }}>
        <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10" /></svg>
        <span className="lbl">{t('app.frame.addWorkspace')}</span>
      </Button>}
    </Popover>}
    {/* 支払いが要ると分かったら、実行ボタンが支払いの画面を開く（名前を変えると、作る操作に戻る） */}
    {adding && <ConfirmDialog className="workspace-add-dialog" title={t('app.frame.addWorkspace')}
      input={{ label: t('app.frame.workspaceName'), value: name, maxLength: nameLimit, required: true, autoComplete: 'off',
        onChange: value => { setName(value); setError(null); } }}
      confirmLabel={payment ? t('app.frame.openPayments') : t('app.frame.createWorkspace')} confirmDisabled={busy}
      onConfirm={() => { void (payment ? pay(payment) : create()); }}
      onClose={() => { if (!busy) setAdding(null); }} opener={adding}
      error={error ? reason(error) : undefined} />}
  </>;
}
