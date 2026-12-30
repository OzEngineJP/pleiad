// Claude のアカウントの管理の面（旧 web/claude-accounts.mjs の面）。状態は web/ui/data/connections/claude-accounts-store.mjs。
// 見出し・説明・［＋ 追加］は持たない（接続先の一覧の面が持つ）。カードがその場で開く形:
//   閉じたカード = 名前・状態の一行・直す必要があるときの 1 つのボタン・［編集］［削除］。開いたカード = 名前をその場で書き換える・ログインの行。流れ（コードを貼る等）はその行の下で進む。
// CSS は #claudeAccountsPanel [data-slot] と .mp-fold(.open)・.mp-hfold(.open) が見る（class・data-slot は変えない）。
import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import type { ComponentPropsWithRef, KeyboardEvent } from 'react';
import { Button } from '../components/Button';
import { ShownButton } from '../components/Shown';
import { Input } from '../components/Input';
import { ConnConfirm, DefaultBadge } from './ConnCard';
import { WarnMark } from '../patterns/WarnMark';
import { createSpring } from '../../motion.mjs';
import { t } from '../../i18n.mjs';

type Account = { id: string; name: string; draft?: boolean; usageLogin?: boolean; usageExpired?: boolean };
type Flow = { id: string; kind: string; loginId: string | null; accountId: string | null; name: string; phase: string; url: string | null; message: string };
type Focus = { target: string; id: string; select: boolean };
// store は createClaudeAccountsStore の戻り値（.mjs。型を持たないので使う口だけ書く）
type Store = {
  agent: string; state: any; subscribe: (fn: () => void) => () => void;
  entries: () => Account[]; keyOf: (id: string) => string;
  isDefault: (id: string) => boolean; makeDefault: ((id: string) => void) | null;
  attach: (view: { inCard: (id: string) => boolean; focusLost: (id: string) => boolean; dur: () => number }) => () => void;
  takeEffects: () => { focus: Focus | null; flash: string[]; scroll: boolean };
  setName: (id: string, value: string) => void; clearCodeError: () => void;
  toggle: (id: string) => void; fix: (id: string) => void; nameEnter: (id: string) => void; escape: () => boolean;
  confirm: (id: string) => void; unconfirm: () => void; remove: (id: string) => void; submitCode: (value: string) => void;
  cancelFlow: () => void; retryFlow: () => void;
};

const MAX_NAME = 60;
// パスワード管理の拡張・ブラウザーに保存や補完を促されないための印（コード・表示名の欄）
const NOPM = { autoComplete: 'off', 'data-1p-ignore': true, 'data-lpignore': 'true', 'data-bwignore': true, 'data-form-type': 'other', spellCheck: false } as const;

const msOf = (value: string) => { const v = value.trim(), n = parseFloat(v); return Number.isNaN(n) ? 0 : v.endsWith('ms') ? n : n * 1000; };
const cssToken = (el: Element | null, name: string) => (el ? getComputedStyle(el).getPropertyValue(name).trim() : '');
type HeightSpring = { value: number; target: number; moving: boolean; set: (value: number) => void; to: (value: number, options: { onEnd: () => void }) => void; stop: () => void };
const newHeightSpring = createSpring as unknown as (value: number, options: { onUpdate: (height: number) => void; onFail: () => void }) => HeightSpring;

/**
 * 中身が出入りする枠（data-slot）。高さを前の値から今の値へ動かす（CSS の #claudeAccountsPanel [data-slot] が余白を持つ）。
 * ばねの値は web/motion.mjs がトークンから読む。動きを減らす設定では、その場で切り替わる
 */
function Slot({ name, ref, children, ...rest }: ComponentPropsWithRef<'div'> & { name: string }) {
  const own = useRef<HTMLDivElement | null>(null);
  const before = useRef<number | null>(null);
  const springRef = useRef<HeightSpring | null>(null);
  useEffect(() => () => { springRef.current?.stop(); }, []);
  useLayoutEffect(() => {
    const el = own.current; if (!el) return;
    const style = { height: el.style.height, overflow: el.style.overflow };
    el.style.height = ''; el.style.overflow = '';
    const now = el.offsetHeight;
    el.style.height = style.height; el.style.overflow = style.overflow;
    const current = springRef.current, moving = Boolean(current?.moving);
    const prev = moving ? current!.value : before.current;
    before.current = now;
    if (moving && current!.target === now) return;
    if (prev == null || prev === now) return;
    const spring = current ?? (springRef.current = newHeightSpring(prev, {
      onUpdate: height => { el.style.height = `${Math.max(0, height)}px`; el.style.overflow = 'hidden'; },
      onFail: () => { el.style.height = ''; el.style.overflow = ''; },
    }));
    if (!moving) spring.set(prev);
    spring.to(now, { onEnd: () => { el.style.height = ''; el.style.overflow = ''; } });
  });
  return <div {...rest} ref={node => { own.current = node; if (typeof ref === 'function') ref(node); else if (ref) ref.current = node; }} data-slot={name}>{children}</div>;
}

/** canLogin: ログインの操作（直すボタン・カードの中のボタン）を出すか。状態の表示は変えない */
export function ClaudeAccountsPanel({ store, canLogin = true }: { store: Store; canLogin?: boolean }) {
  useSyncExternalStore(store.subscribe, () => store.state.version);
  const state = store.state;
  const open = state.openAgent === store.agent;
  const panelRef = useRef<HTMLElement>(null);
  const reg = useRef(new Map<string, HTMLElement>());      // 焦点・強調の行き先（札 → 要素）。描くたびに付け直す
  const lastFix = useRef(new Map<string, { kind: string; label: string }>());   // カードを開くとき、直すボタンが畳み終わるまで文字を残す
  const bind = (key: string) => (node: HTMLElement | null) => { if (node) reg.current.set(key, node); else reg.current.delete(key); };
  const entries = open ? store.entries() : [];
  const flow: Flow | null = state.flow;
  const wantOf = (a: Account) => a.draft ? null : !a.usageLogin ? { kind: 'lg', label: t('conn.login') } : a.usageExpired ? { kind: 'lg', label: t('conn.relogin') } : null;
  const wants = entries.map(a => [a.id, wantOf(a)] as const);

  useEffect(() => store.attach({
    inCard: id => { const card = reg.current.get(`card:${id}`), ae = document.activeElement; return Boolean(card && ae && card.contains(ae)); },
    // 次の段階の入力欄へ焦点を移してよいか: 利用者が別の所へ移していたら奪わない
    focusLost: id => {
      const ae = document.activeElement;
      return ae === null || ae.tagName === 'BODY' || Boolean(reg.current.get(`slot:${id}`)?.contains(ae));
    },
    dur: () => msOf(cssToken(panelRef.current, '--dur')),
  }), [store]);

  const focusTarget = ({ target, id }: Focus): HTMLElement | null => {
    const confirm = reg.current.get(`confirm:${id}`);
    switch (target) {
      case 'confirmNo': return (confirm?.firstElementChild?.lastElementChild?.firstElementChild as HTMLElement | null | undefined) ?? null;
      case 'retry': return reg.current.get('retry') ?? null;
      case 'code': return reg.current.get('code') ?? null;
      default: return reg.current.get(`${target}:${id}`) ?? null;
    }
  };
  // 描いた後にやる強調・焦点・スクロール（store が 1 回だけ渡す）
  useEffect(() => {
    for (const [id, want] of wants) if (want) lastFix.current.set(id, want);
    if (!open) return;
    const effects = store.takeEffects();
    if (effects.scroll) panelRef.current?.scrollIntoView?.({ block: 'nearest' });
    for (const id of effects.flash) {
      const node = reg.current.get(`cred:${id}`);
      if (node) { node.classList.remove('flash'); void node.offsetWidth; node.classList.add('flash'); }
    }
    if (effects.focus) {
      const node = focusTarget(effects.focus);
      if (node) { node.focus({ preventScroll: true }); if (effects.focus.select && node instanceof HTMLInputElement) node.select(); }
    }
  });
  if (!open) return null;

  const names: Record<string, string> = state.names, errors: Record<string, string> = state.errors, fresh: Record<string, boolean> = state.fresh;
  const cancelButton = <Button className="btn" data-flow="cancel" onClick={() => store.cancelFlow()}>{t('accounts.cancel')}</Button>;

  function step(f: Flow) {
    if (f.phase === 'starting') return <div className="mp-stage" data-step="starting"><p>{t('accounts.flow.starting')}</p><div className="mp-actions">{cancelButton}</div></div>;
    if (f.phase === 'error') {
      return <div className="mp-stage" data-step="error">
        <p className="mp-state" role="alert">{f.message || t('accounts.flow.failed')}</p>
        <div className="mp-actions"><span className="mp-duo">
          {cancelButton}
          <Button className="btn btn-primary" data-flow="retry" ref={bind('retry')} onClick={() => store.retryFlow()}>{t('accounts.flow.retry')}</Button>
        </span></div>
      </div>;
    }
    const error: string = state.cerr || (f.phase === 'code' ? f.message : '');
    const verifying = f.phase === 'verifying' || f.phase === 'done';   // 済んだ直後（一覧の取り直しの間）も入力できない姿のまま
    return <form className="mp-stage" data-step="code" data-flowform noValidate
      onSubmit={event => { event.preventDefault(); store.submitCode((reg.current.get('code') as HTMLInputElement | undefined)?.value ?? ''); }}>
      <p>{f.accountId ? t('accounts.flow.step1Usage') : t('accounts.flow.step1New')}</p>
      {/^https:\/\//.test(f.url ?? '') ? <p className="mp-note"><a href={f.url ?? undefined} target="_blank" rel="noreferrer">{t('accounts.flow.openLink')}</a></p> : null}
      <p>{t('accounts.flow.step2')}</p>
      <label className="mp-field">
        <Input data-code="" ref={bind('code')} aria-label={t('accounts.flow.codeLabel')} placeholder={t('accounts.flow.codePlaceholder')} {...NOPM}
          aria-invalid={error ? true : undefined} disabled={verifying || undefined} onChange={() => store.clearCodeError()} />
      </label>
      <Slot name="cerr">{error ? <p className="mp-state" role="alert">{error}</p> : null}</Slot>
      <div className="mp-actions">
        {cancelButton}
        <Button className="btn btn-primary" type="submit" disabled={verifying}><span>{verifying ? t('accounts.flow.verifying') : t('accounts.flow.submit')}</span></Button>
      </div>
    </form>;
  }

  function card(a: Account) {
    const id = a.id, dr = Boolean(a.draft), edit = state.openId === id, e = errors[id];
    const key = store.keyOf(id);
    const hasLogin = !dr && Boolean(a.usageLogin);
    // claude.ai のログインが切れている（更新できなかった印）。直すボタンは「claude.ai にログインし直す」
    const expired = hasLogin && Boolean(a.usageExpired);
    const f = flow?.id === id ? flow : null, confirming = state.confirmId === id;
    // edit = 名前を書き換えている（［完了］を出す）。open = 中身が開いている（書き換え中か、流れが走っている）
    const isOpen = edit || Boolean(f);
    const want = wantOf(a), fix = isOpen || !canLogin ? null : want, shown = canLogin ? fix ?? lastFix.current.get(id) ?? null : null;
    // 開いたカードで一番目立たせる操作は 1 つ
    const main = f ? 'step' : canLogin && (dr || !hasLogin || expired) ? 'lg' : 'done';
    const pri = (k: string) => main === k ? ' btn-primary' : '';
    const toggle = dr ? [t('accounts.cancel'), t('accounts.label.cancelAdd')] : edit ? [t('accounts.done'), t('accounts.label.done', { name: a.name })] : [t('accounts.edit'), t('accounts.label.edit', { name: a.name })];
    const status = expired ? t('accounts.status.expired') : hasLogin ? t('accounts.status.done') : t('accounts.status.none');
    const summary = expired ? t('conn.expired') : hasLogin ? t('conn.signedIn') : t('conn.signedOut');
    const isDef = !dr && store.isDefault(id);
    const label = t('accounts.login');
    const cardClass = `mp-card mp-acct cc${isOpen ? ' is-open' : ''}${edit ? ' is-edit' : ''}${want ? ' has-fix' : ''}`;
    return <div key={key} className={`mp-fold${(dr ? isOpen : true) && state.removing !== id ? ' open' : ''}`}>
      <div className="mp-fold-in">
        <div className={cardClass} data-account={id} ref={bind(`card:${id}`)}>
          <div className="mp-row mp-head">
            <div className="mp-card-info">
              <div className="mp-name">
                <strong aria-hidden={edit ? true : undefined} title={a.name.length > 20 ? a.name : undefined}>{a.name}{isDef ? <DefaultBadge /> : null}</strong>
                <Input className="mp-name-in" data-name={id} ref={bind(`name:${id}`)} value={names[id] ?? a.name} tabIndex={edit ? undefined : -1}
                  aria-label={t('accounts.name.label')} maxLength={MAX_NAME} placeholder={t('accounts.name.placeholder')} {...NOPM}
                  aria-invalid={e ? true : undefined} aria-describedby={e ? `mpe-${key}` : undefined}
                  onChange={event => store.setName(id, event.target.value)}
                  onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
                    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                    event.preventDefault(); store.nameEnter(id);
                  }} />
              </div>
              <Slot name={`err:${key}`}>{e ? <p className="mp-state" id={`mpe-${key}`} role="alert">{e}</p> : null}</Slot>
              <div className={`mp-fold${isOpen || dr ? '' : ' open'}`}><div className="mp-fold-in mp-sum"><small className={want ? 'warn' : undefined}>{want ? <WarnMark /> : null}{summary}</small></div></div>
            </div>
            <div className={`mp-card-actions${confirming ? ' away' : ''}`}>
              <span className={`mp-hfold${fix ? ' open' : ''}`}><span>{shown ? <Button className="btn btn-quiet" data-fix={`${id}:${shown.kind}`} tabIndex={fix ? undefined : -1} onClick={() => store.fix(id)}>{shown.label}</Button> : null}</span></span>
              <span className={`mp-hfold${!dr && !isDef && store.makeDefault && !isOpen ? ' open' : ''}`}><span>{dr || !store.makeDefault ? null : <Button className="btn" data-mkdef={id} tabIndex={!isDef && !isOpen ? undefined : -1} onClick={() => { if (!state.saving) store.makeDefault?.(id); }}>{t('conn.makeDefault')}</Button>}</span></span>
              <ShownButton className={`btn${edit && !dr ? pri('done') : ''}`} data-toggle={id} ref={bind(`toggle:${id}`)} shown={!(dr && f)}
                aria-expanded={isOpen} aria-controls={`mpb-${key}`} aria-label={toggle[1]} onClick={() => store.toggle(id)}><span>{toggle[0]}</span></ShownButton>
              <span className={`mp-hfold${dr ? '' : ' open'}`}><span><Button className="btn" data-del={id} ref={bind(`del:${id}`)}
                aria-label={a.name ? t('accounts.label.delete', { name: a.name }) : t('accounts.label.newAccount')} onClick={() => store.confirm(id)}>{t('accounts.delete')}</Button></span></span>
            </div>
          </div>
          <div className={`mp-fold${isOpen ? ' open' : ''}`} id={`mpb-${key}`}>
            <div className="mp-fold-in mp-wide mp-body" role="group" aria-label={dr ? t('accounts.label.newAccount') : t('accounts.label.settings', { name: a.name })} tabIndex={-1} ref={bind(`body:${id}`)}>
              <div className="mp-cred" role="group" aria-label={label} ref={bind(`cred:${id}`)}>
                <div className="mp-cred-info"><span>{label}</span><small aria-live="polite">{fresh[`${id}:lg`] ? t('accounts.status.loginFresh') : status}</small></div>
                {canLogin && <div className={`mp-fold${f ? '' : ' open'}`}>
                  <div className="mp-fold-in mp-card-actions">
                    <Button className={`btn${pri('lg')}`} data-fix={`${id}:lg`} ref={bind(`fix:${id}`)} onClick={() => store.fix(id)}>{dr ? t('agentAccounts.form.addAndLogin') : hasLogin ? t('conn.relogin') : t('conn.login')}</Button>
                  </div>
                </div>}
                <Slot name={`flow:${key}:lg`} className="mp-flow" tabIndex={-1} ref={bind(`slot:${id}`)}>{f ? step(f) : null}</Slot>
              </div>
            </div>
          </div>
          <Slot name={`confirm:${key}`} ref={bind(`confirm:${id}`)}>{confirming
            ? <ConnConfirm name={a.name} label={t('accounts.label.confirm', { name: a.name })} yesLabel={t('accounts.confirmDeleteButton')} onNo={() => store.unconfirm()} onYes={() => store.remove(id)} />
            : null}</Slot>
        </div>
      </div>
    </div>;
  }

  // 1 回に 1 層: 削除の確認 → カード（名前を戻す）。流れは止めない（［やめる］だけが止める）。設定の画面までは届かせない
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    if (store.escape()) { event.preventDefault(); event.stopPropagation(); }
  };
  return <section ref={panelRef} className="mp-panel" id="claudeAccountsPanel" onKeyDown={onKeyDown}>
    <div className="mp-list">{entries.map(card)}</div>
    <p className="mp-state" role="status">{state.message}</p>
  </section>;
}
