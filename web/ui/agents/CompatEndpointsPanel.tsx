// 互換の接続先の管理の面（旧 web/compat-endpoints.mjs の面）。状態は web/ui/data/connections/compat-endpoints-store.mjs。
// 一覧（登録した互換の接続先のカード。既定にする・接続を確認・編集・削除）と、追加・編集の 5 段の流れ
//   ① 種類（プリセット）→ ② 接続情報 → ③ 接続を確認 → ④ モデル → ⑤ 保存
// 見出し・説明・［＋ 接続先を追加］は持たない（接続先の一覧の面が持つ）。追加・編集の欄は一覧のカードの中（編集）・末尾の白いカード（追加）に出す。
// 候補つきの入力欄（combo）と「使うキー」の選択（keySelect）は、全画面で共通の DOM の部品を島として載せる（欄ごとに 1 度だけ作る。値は store から読む）。
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ReactNode } from 'react';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Input, Radio } from '../components/Input';
import { ConnCard, ConnConfirm, type ConnAction } from './ConnCard';
import { WarnMark } from '../patterns/WarnMark';
import { t, fmt } from '../../i18n.mjs';
import { createCombo } from '../../combo.mjs';
import { modelCandidates, comboModelOptions, SHOW_LIMIT } from '../../compat-models.mjs';
import { CLAUDE_ROLES, CONTEXT_CANDIDATES, AUTH_LABEL, KIND, KIND_LABEL, kindOf, presetOf, urlCandidates, urlHelp } from '../../compat-presets.mjs';
import { keySelect, checkParts } from '../../api-key-ui.mjs';

// store は createCompatEndpointsStore の戻り値（.mjs。型を持たないので使う口だけ書く）
type Store = {
  state: any; subscribe: (fn: () => void) => () => void; openPage: (page: string) => void;
  setDefault: (id: string) => void; recheck: (e: any) => void; confirm: (id: string) => void; unconfirm: () => void; remove: (e: any) => void;
  startForm: (e?: any, presetId?: string | null) => void; blankForm: (presetId: string) => any;
  candidateKeys: (preset: any) => any[] | null; pickedKey: () => any;
  updateForm: (patch: Record<string, unknown>, invalidate?: boolean) => void; updateRole: (key: string, value: string) => void;
  setKeyMode: (mode: string) => void; chooseKey: (id: string | null) => void;
  check: () => void; save: () => void; backToList: () => void;
  takeEffects: () => { focusFirst: boolean };
};

// 月/日 時:分（ja は「9/23 14:05」）
const when = (iso: string) => fmt.dateTime(iso, { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const hostOf = (url: string) => { try { return new URL(url).host; } catch { return url ?? ''; } };

/** DOM の部品を 1 つ載せる枠（display:contents なので枠は箱にならない。欄の入れ替えは key で。作った部品は外すとき取り除く） */
function DomIsland({ make, as = 'div' }: { make: () => HTMLElement; as?: 'div' | 'span' }) {
  const host = useRef<HTMLElement | null>(null);
  const build = useRef(make);
  useEffect(() => {
    const node = build.current();
    host.current?.append(node);
    return () => { node.remove(); };
  }, []);
  const props = { ref: (node: HTMLElement | null) => { host.current = node; }, style: { display: 'contents' } };
  return as === 'span' ? <span {...props} /> : <div {...props} />;
}

const Field = ({ label, children, help = null }: { label: string; children: ReactNode; help?: ReactNode }) =>
  <label className="mp-field"><span>{label}</span>{children}{help}</label>;

/** 秘密を入れる場所で共通の 1 行（旧 api-key-ui.mjs の notEncryptedNote） */
function NotEncrypted({ storage, openPage }: { storage: any; openPage: (page: string) => void }) {
  if (!storage || storage.encrypted !== false) return null;
  return <p className="mp-warn ak-warn"><WarnMark />{t('apiKeys.notEncrypted')}<Button className="ak-link" onClick={() => openPage('secrets')}>{t('apiKeys.howToFix')}</Button></p>;
}

export function CompatEndpointsPanel({ store }: { store: Store }) {
  useSyncExternalStore(store.subscribe, () => store.state.version);
  const state = store.state;
  const open = Boolean(state.openAgent);
  const form = open && state.view === 'form' ? state.form : null;
  const sectionRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const selectButton = useRef<HTMLButtonElement | null>(null);
  const radioRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const ownKeyRef = useRef<HTMLInputElement | null>(null);
  // 選び方を変えた直後に、押した部品へ焦点を戻す印（rad:registered / rad:own / sel:ep / epin。部品が作り直されて外れるので）
  const focusAfter = useRef<string | null>(null);
  // URL の欄に打っている途中の字（確定前でも、間違いの一文は打った字で出す）
  const [typedUrl, setTypedUrl] = useState<{ uid: number; text: string } | null>(null);
  const formUid: number = form?.uid ?? 0;

  useEffect(() => { if (formUid) sectionRef.current?.scrollIntoView?.({ block: 'nearest' }); }, [formUid]);
  useEffect(() => {
    if (state.focusFirst && nameRef.current) { store.takeEffects(); nameRef.current.focus(); }
    const mark = focusAfter.current;
    if (!mark) return;
    focusAfter.current = null;
    const target = mark === 'sel:ep' ? selectButton.current : mark === 'epin' ? ownKeyRef.current : radioRefs.current[mark.slice(4)];
    target?.focus({ preventScroll: true });
  });
  if (!open) return null;

  const agent: string = state.agent;
  const claude = KIND[agent] === 'anthropic-messages';
  const keyData = state.keyData;

  // 状態の 1 行の文字（種類 · ホスト · 確認の結果）。失敗は注意の印で強める
  function checkText(e: any) {
    if (state.checking === e.id) return { text: t('compat.checking'), warn: false };
    const c = e.lastCheck;
    if (!c) return { text: t('compat.check.never'), warn: false };
    if (c.ok) return { text: t('compat.check.ok', { when: when(c.at) }), warn: false };
    return { text: t('compat.check.failed', { error: c.error, when: when(c.at) }), warn: true };
  }

  // ---------------------------------------------------------------- 追加・編集
  const commitFocus = () => (document.activeElement as HTMLElement | null)?.blur?.();
  const comboNode = (opts: Record<string, unknown>, spell = false) => {
    const c = (createCombo as (o: Record<string, unknown>) => { root: HTMLElement })(opts);
    if (!spell) (c.root.firstElementChild as HTMLInputElement).spellcheck = false;
    return c;
  };
  // 候補は取れた一覧（数百件でもよい）。割り当て済みで一覧に無い ID も後ろに足し、表示名で出す。描くのは先頭の SHOW_LIMIT 件
  const modelCombo = (slot: string, value: string, onCommit: (v: string) => void, label: string, placeholder = t('compat.form.modelId')) =>
    <DomIsland key={`m:${form.uid}:${form.checked}:${slot}`} make={() => comboNode({
      ariaLabel: label, placeholder, cls: 'mono', value, limit: SHOW_LIMIT, emptyText: t('compat.form.modelNotListed'), onCommit,
      options: () => { const f = store.state.form; return f ? comboModelOptions(modelCandidates([...f.models, ...Object.values<string>(f.roles).filter(Boolean)], f.modelInfo)) : []; },
    }).root} />;
  const contextCombo = (placeholder: string) =>
    <DomIsland key={`ctx:${form.uid}`} make={() => comboNode({
      ariaLabel: t('compat.form.context'), placeholder, cls: 'mono', value: form.context, onCommit: (v: string) => store.updateForm({ context: v }),
      options: () => CONTEXT_CANDIDATES.map(([value, hint]: string[]) => ({ value, hint })),
    }, true).root} />;

  function keyField(P: any, editing: boolean) {
    const list = store.candidateKeys(P);
    if (list) return registeredKeyField(list);
    const home = keyData && keyData.migration?.state !== 'deferred' && !P.nokey
      ? <small>{form.preset === 'openrouter' ? t('apiKeys.endpoint.registersOpenrouter') : t('apiKeys.endpoint.registersNamed')}</small>
      : P.nokey ? null : <small>{t('compat.form.keyStored')}</small>;
    return <Field label={t('compat.form.apiKey')} help={<>{home}{keyData ? <NotEncrypted storage={keyData.storage} openPage={store.openPage} /> : null}</>}>
      <div className="mp-keyrow">
        <Input type={form.show ? 'text' : 'password'} value={form.key} autoComplete="new-password" spellCheck={false} data-field="key"
          placeholder={editing && form.hasKey ? t('compat.form.keyKeep') : P.nokey ? t('compat.auth.none') : t('compat.form.apiKey')}
          onChange={event => store.updateForm({ key: event.target.value }, true)} />
        <Button className="btn" onClick={() => store.updateForm({ show: !form.show })}>{form.show ? t('compat.form.hide') : t('compat.form.show')}</Button>
      </div>
    </Field>;
  }
  /** 登録済みのキーを選ぶ／別のキーを入れる（ラジオ）。登録済みがあれば既定で選ばれ、貼り直しは要らない */
  function registeredKeyField(list: any[]) {
    const picked = store.pickedKey();
    const own = form.keyMode === 'own';
    const radio = (mode: string, label: ReactNode, extra: ReactNode = null) => <div className="ak-radio">
      <Radio name="epkey" id={`epkey-${mode}`} checked={form.keyMode === mode} data-fk={`rad:${mode}`} ref={node => { radioRefs.current[mode] = node; }}
        onChange={() => { focusAfter.current = `rad:${mode}`; store.setKeyMode(mode); }} />
      <span className="t"><label htmlFor={`epkey-${mode}`}>{label}</label>{extra}</span>
    </div>;
    const uses: number = picked?.uses.length ?? 0;
    const one = list.length === 1;
    const registeredLabel = <b>{one ? t('apiKeys.endpoint.registeredOne', { name: picked?.label ?? '' }) : t('apiKeys.endpoint.registered')}</b>;
    const check = picked ? checkParts(picked) : null;
    const extra = <>
      {one ? null : <>{' '}<DomIsland as="span" key={`sel:${form.uid}:${state.keyRev}:${picked?.id ?? ''}:${list.map(k => k.id).join(',')}`} make={() => {
        const select = keySelect({ keys: list, current: picked?.id ?? null, label: t('apiKeys.endpoint.selectLabel'), focusKey: 'sel:ep', align: 'left',
          choose: (id: string | null) => { focusAfter.current = 'sel:ep'; store.chooseKey(id); } });
        selectButton.current = select.button;
        return select.element;
      }} /></>}
      {picked ? <small>{/* 「登録済みのキー」と言った後ろなので、確認の結果（確かめていれば）・使っている数・管理へのリンクだけ続ける */}
        {check ? <>{check.failed ? <span className="mp-warn"><WarnMark />{check.text}</span> : check.text}{' · '}</> : null}
        {`${uses ? t('apiKeys.endpoint.usedBy', { count: uses }) : t('apiKeys.endpoint.unused')} · `}
        <Button className="ak-link" onClick={() => store.openPage('secrets')}>{t('apiKeys.manage')}</Button>
      </small> : null}
    </>;
    return <fieldset className="mp-field ak-pick">
      <legend>{t('compat.form.apiKey')}</legend>
      {radio('registered', registeredLabel, extra)}
      {radio('own', t('apiKeys.endpoint.own'))}
      {own ? <>
        <div className="mp-keyrow">
          <Input type={form.show ? 'text' : 'password'} value={form.key} autoComplete="new-password" spellCheck={false} aria-label={t('apiKeys.endpoint.ownAria')}
            data-field="key" data-fk="epin" ref={node => { ownKeyRef.current = node; }}
            onChange={event => store.updateForm({ key: event.target.value }, true)} />
          <Button className="btn" onClick={() => { focusAfter.current = 'epin'; store.updateForm({ show: !form.show }); }}>{form.show ? t('compat.form.hide') : t('compat.form.show')}</Button>
        </div>
        <small className="ak-cap">{t('apiKeys.endpoint.ownCaption')}</small>
        <NotEncrypted storage={keyData?.storage} openPage={store.openPage} />
      </> : null}
    </fieldset>;
  }

  function formBody() {
    const P = presetOf(agent, form.preset);
    const editing = Boolean(form.id);
    const steps = [t('compat.step.kind'), t('compat.step.connection'), t('compat.step.check'), t('compat.step.model'), t('compat.step.save')];
    // 追加は一覧の末尾の白いカード（段の並び「✓ 種類 · 接続情報 · …」から。種類は一覧の「接続先の種類」で選んだもの）。
    // 編集はそのカードの中で開く（段の並びは出さない）。見出しと［閉じる］は持たない（［やめる］が閉じる）
    const cur = form.phase === 'ok' ? 4 : form.phase === 'checking' || form.phase === 'fail' ? 3 : 2;
    const stepsRow = editing ? null : <div className="mp-steps">{steps.map((label, i) =>
      <span key={i} className={i + 1 < cur ? 'done' : i + 1 === cur ? 'cur' : ''}>{(i + 1 < cur ? '✓ ' : `${i + 1}. `) + (i ? label : `${label}（${P.name}）`)}</span>)}</div>;
    // ② 接続情報。URL の一文は間違い（/v1 の付けすぎ・<リソース名> の置き忘れ）のときだけ出す
    const typed = typedUrl && typedUrl.uid === form.uid ? typedUrl.text : form.baseUrl;
    const urlField = <Field label="URL" help={<small className="mp-warn">{urlHelp(agent, typed, form.preset)}</small>}>
      <DomIsland key={`url:${form.uid}`} make={() => {
        const c = comboNode({
          ariaLabel: 'URL', placeholder: claude ? t('compat.form.urlPlaceholder') : 'https://example.com/v1', cls: 'mono', value: form.baseUrl,
          options: () => urlCandidates(store.state.agent, store.state.form?.preset),
          onCommit: (v: string) => { if (store.state.form && store.state.form.baseUrl !== v) { setTypedUrl(null); store.updateForm({ baseUrl: v }, true); } },
        });
        c.root.firstElementChild?.addEventListener('input', event => setTypedUrl({ uid: form.uid, text: (event.target as HTMLInputElement).value }));
        return c.root;
      }} />
    </Field>;
    const grid = <div className="mp-grid">
      <Field label={t('compat.form.name')}>
        <Input ref={nameRef} value={form.name} placeholder={t('compat.form.namePlaceholder')} maxLength={60} autoComplete="off"
          onChange={event => store.updateForm({ name: event.target.value })} />
      </Field>
      {urlField}
    </div>;
    // 認証の送り方は既定（プリセットの値。Claude のカスタムは自動）のまま使うことが多いので、畳んでおく
    const authDefault = store.blankForm(form.preset).authMode;
    const advanced = <details open={form.authMode !== authDefault}>
      <summary>{t('compat.form.advanced')}</summary>
      <div className="mp-field">
        <span>{t('compat.form.auth')}</span>
        <div className="seg mp-seg" role="group" aria-label={t('compat.form.auth')}>
          {(kindOf(agent, form.preset) === 'anthropic-messages' ? ['auto', 'bearer', 'x-api-key'] : ['bearer', 'api-key']).map(v =>
            <Button key={v} className={v === form.authMode ? 'on' : ''} aria-pressed={v === form.authMode}
              onClick={() => { if (form.authMode !== v) store.updateForm({ authMode: v }, true); }}>{(AUTH_LABEL as Record<string, string>)[v]}</Button>)}
        </div>
      </div>
    </details>;
    // ③ 確認（段の見出しは置かない。上の段の並びが今どこかを示す）
    const result = form.result;
    const n: number = result?.models?.length ?? 0;
    // ④ モデル（確認が通ったあと。編集では保存済みの割り当てを最初から見せる）
    let models: ReactNode = null;
    if (!editing && form.phase === 'fail' && result?.code === 'models') {
      const label = claude ? CLAUDE_ROLES[0].label : t('compat.form.defaultModel');
      models = <div className="mp-grid"><Field label={label}>
        {modelCombo('main', form.roles.main ?? '', v => store.updateRole('main', v), label)}
      </Field></div>;
    } else if (form.phase === 'ok' || editing) {
      if (claude) {
        models = <>
          <div className="mp-grid">{CLAUDE_ROLES.map((r: { key: string; label: string }) =>
            <Field key={r.key} label={r.label}>{modelCombo(r.key, form.roles[r.key] ?? '', v => store.updateRole(r.key, v), r.label)}</Field>)}</div>
          <details open={Boolean(form.context || form.sendThinking !== Boolean(P.thinking))}>
            <summary>{t('compat.form.advanced')}</summary>
            <Field label={t('compat.form.contextTokens')}>{contextCombo(t('compat.form.contextEmptyClaude'))}</Field>
            <label className="mp-check">
              <Checkbox checked={form.sendThinking} onChange={event => store.updateForm({ sendThinking: event.target.checked })} />
              <span>{t('compat.form.sendThinking')}</span>
            </label>
            <small className="mp-note">{t('compat.form.sendThinkingNote')}</small>
          </details>
        </>;
      } else {
        const azure = form.preset === 'azure';
        models = <div className="mp-grid">
          <Field label={azure ? t('compat.form.defaultModelAzure') : t('compat.form.defaultModel')}>
            {modelCombo('main', form.roles.main ?? '', v => store.updateRole('main', v), t('compat.form.defaultModel'), azure ? t('compat.form.deployment') : t('compat.form.modelId'))}
          </Field>
          <Field label={t('compat.form.contextTokens')}>{contextCombo(t('compat.form.contextEmptyCodex'))}</Field>
        </div>;
      }
    }
    const run = (action: () => void) => () => { commitFocus(); action(); };   // フォーカス中の combo の値を確定させてから読む（blur で確定する）
    return <>
      {stepsRow}
      {grid}
      {keyField(P, editing)}
      {advanced}
      {form.stale && form.phase === 'edit' ? <p className="mp-note mp-warn">{t('compat.form.stale')}</p> : null}
      {form.phase === 'checking' ? <div className="mp-result">{t('compat.checking')}</div> : null}
      {result ? <div className="mp-result" role="status">
        <strong className={result.ok ? undefined : 'mp-warn'}>{result.ok ? (n ? t('compat.form.connectedModels', { count: n }) : t('compat.form.connected')) : `✕ ${result.error}`}</strong>
        {(result.lines ?? []).map((l: string, i: number) => <span key={i} className="mp-ln">{l}</span>)}
      </div> : null}
      {models}
      <p className="mp-state mp-warn" role="alert">{form.error}</p>
      <div className="mp-actions">
        {/* 確認は本物の生成を 1 回送る。料金のことはここに 1 回だけ */}
        {form.phase !== 'ok' ? <small>{t('compat.form.checkCost')}</small> : null}
        <Button className="btn" onClick={() => store.backToList()}>{t('compat.action.cancel')}</Button>
        {form.phase === 'ok' ? <>
          <Button className="btn" onClick={run(store.check)}>{t('compat.form.checkAgain')}</Button>
          <Button className="btn btn-primary" onClick={run(store.save)}>{t('compat.step.save')}</Button>
        </> : <Button className="btn btn-primary" disabled={form.phase === 'checking'} onClick={run(store.check)}>
          {form.phase === 'checking' ? t('compat.checking') : t('compat.step.check')}
        </Button>}
      </div>
    </>;
  }

  // ---------------------------------------------------------------- 一覧（互換のカードだけ。公式・見出し・［＋ 追加］は接続先の一覧の面が持つ）
  // 1 行 = 名前（既定の札）・「種類 · ホスト · 確認」（失敗は理由が先）|［接続を確認］（確かめていない・失敗のときだけ）［既定にする］［編集］［削除］
  const shown = (state.endpoints as any[]).filter(x => x.agent === agent);
  const cards = shown.map(e => {
    const asking = state.confirming === e.id, c = checkText(e);
    const unchecked = !e.lastCheck || !e.lastCheck.ok || state.checking === e.id;
    const mine = Boolean(form?.id && form.id === e.id);
    const actions: ConnAction[] = asking || mine ? [] : [
      unchecked && { label: state.checking === e.id ? t('compat.checking') : t('conn.check'), quiet: true, onClick: () => store.recheck(e), disabled: state.checking === e.id },
      !e.isDefault && { label: t('conn.makeDefault'), onClick: () => store.setDefault(e.id) },
      { label: t('conn.edit'), onClick: () => store.startForm(e) },
      { label: t('conn.delete'), onClick: () => store.confirm(e.id) },
    ];
    const where = `${(KIND_LABEL as Record<string, string>)[e.kind ?? (KIND as Record<string, string>)[agent]] ?? ''} · ${hostOf(e.baseUrl)}`;
    return <ConnCard key={e.id} name={e.name} isDefault={e.isDefault} warn={c.warn} data={{ endpoint: e.id }} confirming={asking}
      className={mine ? 'is-open' : ''}
      status={c.warn ? c.text : where} detail={c.warn ? where : c.text}
      actions={actions}
      extra={mine ? formBody() : asking ? <ConnConfirm name={e.name} withKey={e.hasKey && !e.keyRef} onNo={() => store.unconfirm()} onYes={() => store.remove(e)} /> : null} />;
  });
  // 編集するカードが一覧に無いとき（取り直しで消えた）も、追加と同じ末尾の白いカードに出す
  const stage = form && !(form.id && shown.some(e => e.id === form.id)) ?<div key="stage" className="mp-card mp-acct cc is-open conn-stage">{formBody()}</div> : null;
  return <section ref={sectionRef} className="mp-panel" id="compatEndpointsPanel">
    {cards}
    {stage}
    <p className="mp-state" role="status">{state.message}</p>
  </section>;
}
