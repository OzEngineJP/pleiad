// Claude 以外のエージェントの公式アカウントの管理の面（旧 web/agent-accounts.mjs の面）。状態は web/ui/data/connections/agent-accounts-store.mjs。
// 見出し・説明・［＋ 追加］は持たない（接続先の一覧の面が持つ）。onAddEnd: 追加の欄を閉じた（焦点を一覧の［＋ 接続先を追加］へ戻す）
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ComponentPropsWithRef, KeyboardEvent } from 'react';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { ConnCard, ConnConfirm } from './ConnCard';
import { mergeRefs, useShownMotion } from '../components/useShownMotion';
import { t } from '../../i18n.mjs';
import { copyOrNotify } from '../../file-actions.mjs';

type Account = { id: string; name: string; hasCredential?: boolean; label?: string };
type Flow = {
  attempt: { accountId: string; name: string; backend: string; loginId: string };
  phase: 'starting' | 'url' | 'message' | 'command' | 'done' | 'error';
  url: string | null; command: string | null; message: string;
};
// store は createAgentAccountsStore の戻り値（.mjs。型を持たないので使う口だけ書く）
type Store = {
  state: any; subscribe: (fn: () => void) => () => void;
  list: (id: string) => Account[]; isDefault: (backend: string, id: string) => boolean;
  makeDefault: ((backend: string, id: string) => void) | null; labelOf: (id: string) => string;
  startLogin: (a: { id: string; name: string }) => void; edit: (a: Account) => void;
  confirm: (id: string) => void; unconfirm: () => void; remove: (a: Account) => void;
  cancelForm: () => { was: string; adding: boolean }; setFormName: (value: string) => void; submitForm: () => void;
  cancelFlow: (record: Flow) => void; closeFlow: (record: Flow) => void; retryFlow: () => void;
  takeEffects: () => { form: boolean; account: string; flow: boolean; panel: boolean };
};

// 出し入れする欄（section・form）。木に付けたまま、薄れて出入りする（hidden を直に替えない）。Shown は div・span 用なのでここで持つ
function ShownSection({ shown, ref, ...props }: { shown: boolean } & ComponentPropsWithRef<'section'>) {
  const own = useRef<HTMLElement>(null);
  useShownMotion<HTMLElement>(shown, { ref: own });
  const merged = useMemo(() => mergeRefs<HTMLElement>(own, ref as never), [ref]);
  return <section {...props} ref={merged as never} />;
}
function ShownForm({ shown, ...props }: { shown: boolean } & ComponentPropsWithRef<'form'>) {
  const own = useRef<HTMLFormElement>(null);
  useShownMotion<HTMLFormElement>(shown, { ref: own });
  return <form {...props} ref={own} />;
}

const status = (a: Account) => a.hasCredential ? a.label || t('conn.signedIn') : t('conn.signedOut');

export function AgentAccountsPanel({ store, agentId, canLogin = true, onAddEnd = () => {} }: { store: Store; agentId: string; canLogin?: boolean; onAddEnd?: () => void }) {
  useSyncExternalStore(store.subscribe, () => store.state.version);
  const state = store.state;
  const open = state.openAgent === agentId && Boolean(agentId);
  const panelRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const keptFlow = useRef<Flow | null>(null);
  if (state.flow && state.flow.attempt.backend === state.backend) keptFlow.current = state.flow;
  // 該当するアカウントのカードの操作の組の最初のボタン（ConnCard の形: カード > .mp-head > 操作の組 > ボタン。data-account を突き合わせ、探索の API は使わない）
  const firstButton = (id: string) => {
    const row = [...(listRef.current?.children ?? [])].find(node => (node as HTMLElement).dataset.account === id);
    return (row?.firstElementChild?.lastElementChild?.firstElementChild as HTMLElement | null | undefined) ?? null;
  };
  // 描いた後にやる焦点・スクロール（store が 1 回だけ渡す）
  useEffect(() => {
    if (!open) return;
    const effects = store.takeEffects();
    if (effects.flow) flowRef.current?.scrollIntoView?.({ block: 'nearest' });
    if (effects.panel) panelRef.current?.scrollIntoView?.({ block: 'nearest' });
    if (effects.form) nameRef.current?.focus();
    if (effects.account) firstButton(effects.account)?.focus();
  });
  if (!open) return null;

  const backend: string = state.backend;
  const accounts = store.list(backend);
  const flow: Flow | null = state.flow && state.flow.attempt.backend === backend ? state.flow : null;
  // 閉じる動きの間は、直前の中身を見せたままにする（空の枠を薄れさせない）
  const shownFlow: Flow | null = flow ?? keptFlow.current;
  const editing = Boolean(state.editingId);
  const cancelForm = () => {
    const { was, adding } = store.cancelForm();
    if (adding) onAddEnd(); else firstButton(was)?.focus();
  };
  const onFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
    event.preventDefault(); event.stopPropagation(); cancelForm();
  };

  function flowBody(flow: Flow) {
    const cancel = <Button type="button" className="btn" onClick={() => store.cancelFlow(flow)}>{t('agentAccounts.cancel')}</Button>;
    switch (flow.phase) {
      case 'starting':
        return <><p>{t('agentAccounts.flow.starting')}</p><div className="mp-actions">{cancel}</div></>;
      case 'url':
        return <>
          <p>{t('agentAccounts.flow.openBrowser')}</p>
          {/^https:\/\//.test(flow.url ?? '') ? <p className="mp-note"><a href={flow.url ?? undefined} target="_blank" rel="noreferrer">{t('agentAccounts.flow.openLink')}</a></p> : null}
          {flow.message ? <p className="mp-note">{flow.message}</p> : null}
          <div className="mp-actions">{cancel}</div>
        </>;
      case 'message':
        // URL もコマンドも無く、メッセージだけ届いた段（ブラウザーが別に開く・agy が自分で開く）。どのエージェントにも効く
        return <><p>{flow.message || t('agentAccounts.flow.openBrowser')}</p><div className="mp-actions">{cancel}</div></>;
      case 'command':
        return <>
          <p>{t('agentAccounts.flow.runCommand')}</p>
          <p className="mp-note"><code>{flow.command ?? ''}</code></p>
          {flow.message ? <p className="mp-note">{flow.message}</p> : null}
          <div className="mp-actions">
            {cancel}
            <Button type="button" className="btn" onClick={() => void copyOrNotify(flow.command)}>{t('agentAccounts.flow.copy')}</Button>
          </div>
        </>;
      case 'done':
        return <p>{t('conn.loggedInNote')}</p>;
      case 'error':
        return <>
          <p className="mp-state">{flow.message || t('agentAccounts.flow.failed')}</p>
          <div className="mp-actions">
            <Button type="button" className="btn" onClick={() => store.retryFlow()}>{t('agentAccounts.flow.retry')}</Button>
          </div>
        </>;
      default:
        return null;
    }
  }

  return <section ref={panelRef} className="mp-panel" id="agentAccountsPanel">
    <div id="aaList" ref={listRef}>
      {accounts.map(a => {
        const def = store.isDefault(backend, a.id), asking = state.confirming === a.id;
        return <ConnCard key={a.id} name={a.name} isDefault={def} status={status(a)} warn={!a.hasCredential}
          data={{ account: a.id }} confirming={asking}
          actions={asking ? [] : [
            canLogin && !a.hasCredential && { label: t('conn.login'), quiet: true, onClick: () => store.startLogin(a) },
            !def && store.makeDefault && { label: t('conn.makeDefault'), onClick: () => store.makeDefault?.(backend, a.id) },
            { label: t('conn.edit'), onClick: () => store.edit(a) },
            { label: t('conn.delete'), onClick: () => store.confirm(a.id) },
          ]}
          extra={asking ? <ConnConfirm name={a.name} onNo={() => store.unconfirm()} onYes={() => store.remove(a)} /> : null} />;
      })}
    </div>
    <ShownSection ref={flowRef} className="mp-card" id="aaFlow" shown={Boolean(flow)} aria-live="polite">
      {shownFlow && (shownFlow.phase === 'done' || shownFlow.phase === 'error') ? <Button className="btn btn-icon dialog-close dialog-close-corner" aria-label={t('dialog.close')} title={t('dialog.closeEsc')} onClick={() => store.closeFlow(shownFlow)}>
        <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 6 12 12M18 6 6 18" /></svg>
      </Button> : null}
      <h3 id="aaFlowTitle">{shownFlow ? t('agentAccounts.flow.title', { name: shownFlow.attempt.name }) : ''}</h3>
      <div id="aaFlowBody">{shownFlow ? flowBody(shownFlow) : null}</div>
    </ShownSection>
    <ShownForm id="aaForm" className="mp-card" shown={Boolean(state.formOpen)} onKeyDown={onFormKeyDown}
      onSubmit={event => { event.preventDefault(); store.submitForm(); }}>
      <h3 id="aaFormTitle">{editing ? t('agentAccounts.form.editTitle', { name: state.editName }) : t('agentAccounts.form.addTitle', { agent: store.labelOf(backend) })}</h3>
      <label className="mp-field">
        <span>{t('agentAccounts.form.name')}</span>
        <Input id="aaName" ref={nameRef} required maxLength={60} placeholder={t('agentAccounts.form.namePlaceholder')} autoComplete="off"
          value={state.formName} onChange={event => store.setFormName(event.target.value)} />
      </label>
      <div className="mp-actions">
        <Button type="button" className="btn" id="aaCancel" onClick={cancelForm}>{t('agentAccounts.cancel')}</Button>
        <Button type="submit" className="btn btn-primary" id="aaSubmit" disabled={state.formBusy}>{editing ? t('agentAccounts.form.save') : t('agentAccounts.form.addAndLogin')}</Button>
      </div>
      <p className="mp-state" id="aaFormState" role="status">{state.formError}</p>
    </ShownForm>
    <p className="mp-state" id="aaState" role="status">{state.message}</p>
  </section>;
}
