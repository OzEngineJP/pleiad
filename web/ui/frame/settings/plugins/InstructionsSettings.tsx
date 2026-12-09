import { useEffect, useRef, useState } from 'react';
import { t, fmt } from '../../../../i18n.mjs';
import { estimateTokens } from '../../../../token-estimate.mjs';
import { MarkdownContent } from '../../../components/MarkdownContent';
import { Button } from '../../../components/Button';
import { RunningMark } from '../../../components/RunningMark';
import { ConfirmDialog } from '../../../patterns/ConfirmDialog';
import { SettingResetButton, scopedReset } from '../../../patterns/SettingRow';
import { Input, Textarea } from '../../../components/Input';
import { ChoiceButton } from './controls';
import { DocList, docTokenTotal, type DocGrid } from './DocList';
import { PinnedSources } from './PinnedSources';
import {
  AgentChip, AgentStrip, CONFIRM_MS, LoadState, NoFolder, WholeSwitch, useBrands, useLoad, usePluginPlace, useStatus,
  type PluginsSource,
} from './shared';

/** 目安。これを超えたら、毎ターン入るので長いと使用量が増えることを知らせる */
const HEAVY_TOKENS = 4000;
const NAME_SLOT = '\u0001';
const TARGETS = ['all', 'parent', 'child'] as const;
type Target = typeof TARGETS[number];

type Item = {
  id: string; name: string; body: string; target: Target; on: boolean; tag: 'default' | 'linked' | 'custom';
  modified?: boolean; agents: string[];
  // changed: その層で上の値から変えているか（account は既定から、host はアカウントの層から）
  layer?: { account?: boolean; host?: boolean; accountOn?: boolean | null; from?: Record<string, string>; changed?: { account?: boolean; host?: boolean } };
};
type State = { items: Item[]; agents: { id: string; label: string }[]; routing?: boolean; total: number; heading?: string };
type Draft = { id: string | null; name: string; body: string; target: Target; agents: string[] };

// i18n-dynamic: context.ply.target.
// i18n-dynamic: context.ply.targetOpt.
export function InstructionsSettings({ source }: { source: PluginsSource }) {
  const place = usePluginPlace();
  useBrands(source);
  const status = useStatus();
  const { data, error, setData } = useLoad<State | null>(source, () => source.request('plyInstructions', {}), [place.scope], !place.noFolder);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [armed, setArmed] = useState<string | null>(null);
  const [fileRows, setFileRows] = useState(0);
  const [fileTokens, setFileTokens] = useState(0);
  // 層のあいだで移している行（押した所の中で印が回る。移しているあいだは押せない）と、移したあとに入ってくる行
  const [moving, setMoving] = useState<string | null>(null);
  const [arrived, setArrived] = useState<string | null>(null);
  const [leaving, setLeaving] = useState<Item | null>(null);
  // 「この PC だけの指示」の畳みを開いているか。ページを開いているあいだだけ覚える
  const [foldOpen, setFoldOpen] = useState(false);
  const movingRef = useRef(false);
  const armTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (armTimer.current) clearTimeout(armTimer.current); }, []);
  if (place.noFolder) return <NoFolder />;
  const readOnly = place.isFolder;

  const writeScope = place.scope === 'account' ? 'account' : 'host';
  const change = (args: Record<string, unknown>) => status.run(async () => {
    setData(await source.request('setPlyInstructions', { ...args, scope: writeScope }));
    return t('context.saved');
  });
  const toggleOpen = (id: string) => setOpened(prev => {
    const next = new Set(prev);
    if (!next.delete(id)) next.add(id);
    return next;
  });
  const allItems = data?.items ?? [];
  const accountView = place.scope === 'account';
  // アカウントの範囲では、この PC の上書き（from.on が host）を除いたアカウントの層の値を見せる。
  // アカウントの層の値は API の layer.accountOn（アカウントに行が無い・古いサーバーのときは重ねた値）
  const hostOverride = (i: Item) => accountView && Boolean(i.layer?.account) && i.layer?.from?.on === 'host';
  const accountOn = (i: Item) => (accountView && typeof i.layer?.accountOn === 'boolean' ? i.layer.accountOn : i.on);
  const hostOnlyCustom = (i: Item) => accountView && i.tag === 'custom' && !i.layer?.account;
  // アカウントの範囲では、アカウントの層が内容を書き換えた既定の行だけ「編集済み」を出す（戻すのは行の ↺）
  const modifiedHere = (i: Item) => Boolean(i.modified) && (!accountView
    || ['name', 'body', 'target', 'agents'].some(f => i.layer?.from?.[f] === 'account'));
  // アカウントの範囲では、この PC にしか無い指示は畳みの中へ分ける（アカウントの層には無く、ここでは変えられない）
  const hostOnlyItems = allItems.filter(hostOnlyCustom);
  const visibleItems = accountView ? allItems.filter(i => !hostOnlyCustom(i)) : allItems;
  const movable = visibleItems.filter(i => i.tag !== 'linked');
  /** 自分で足した指示を、アカウントの層とこの PC の層のあいだで移す。移しているあいだは同じ操作を受けない */
  const moveLayer = async (item: Item, to: 'account' | 'host') => {
    if (movingRef.current) return false;
    movingRef.current = true;
    setMoving(item.id);
    try {
      const ok = await change({ action: 'move', id: item.id, to, ...(to === 'host' ? { leaveAccount: true } : {}) });
      if (ok) {
        setOpened(prev => { const next = new Set(prev); next.delete(item.id); return next; });
        setArrived(to === 'account' && accountView ? item.id : null);
      }
      return ok;
    } finally {
      movingRef.current = false;
      setMoving(null);
    }
  };
  const move = (id: string, by: number) => {
    const ids = movable.map(i => i.id);
    const from = ids.indexOf(id);
    const to = from + by;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(to, 0, ...ids.splice(from, 1));
    void change({ action: 'order', ids });
  };
  // 行の ↺。その範囲で変えた行だけに出す。この PC はアカウントの層を、アカウントは既定を受け継ぐ（revert）
  const rowReset = (item: Item) => {
    if (readOnly || item.tag === 'linked') return undefined;
    const from = accountView ? t('pattern.settingRow.default') : t('pattern.scope.account');
    return scopedReset({
      changed: Boolean(accountView ? item.layer?.changed?.account : item.layer?.changed?.host),
      scope: place.scope, scopes: place.scopes, name: item.name,
      onReset: () => void status.run(async () => {
        setData(await source.request('setPlyInstructions', { action: 'revert', id: item.id, scope: writeScope }));
        return t('context.scope.reverted', { from });
      }),
    });
  };
  const askDelete = (id: string) => {
    if (armed !== id) {
      setArmed(id);
      if (armTimer.current) clearTimeout(armTimer.current);
      armTimer.current = setTimeout(() => setArmed(current => (current === id ? null : current)), CONFIRM_MS);
      return;
    }
    setArmed(null);
    setOpened(prev => { const next = new Set(prev); next.delete(id); return next; });
    void change({ action: 'delete', id });
  };

  const heading = (name: string) => String(data?.heading ?? NAME_SLOT).replace(NAME_SLOT, name);
  const total = data ? (readOnly ? t('context.matrix.tokensTotal', { n: fmt.number(data.total) }) : t('context.ply.scope', { tokens: fmt.number(data.total) })) : '';

  return <div className="cx-block cx-ply">
    <div className="cx-sec">
      <h5 className="n">{t('context.scope.sec.plyInstruction')}</h5>
      <span className="r">{total || t('context.ply.scopePlain')}</span>
    </div>
    {readOnly && <p className="cx-sub">{t('settings.plugins.pcWide')}</p>}
    {!readOnly && place.scope === 'account' && <p className="cx-sub">{t('settings.plugins.accountReach')}</p>}
    {!data && (error ? <LoadState error={error} loading={false} /> : <p className="cx-empty">{t('context.ply.unavailable')}</p>)}
    {data && <div className={`cx-list${readOnly ? ' ro' : ''}`} role="group" aria-label={t('context.scope.sec.plyInstruction')}>
      {visibleItems.map(item => {
        const linked = item.tag === 'linked';
        const on = accountOn(item);
        const off = !on || (linked && !data.routing);
        const override = hostOverride(item);
        const badge = item.tag === 'default'
          ? (modifiedHere(item) ? t('context.ply.badge.modified') : t('context.ply.badge.default'))
          : linked ? t('context.ply.badge.linked') : '';
        const sub = [t(`context.ply.target.${item.target}`), linked && !data.routing ? t('context.ply.routingOff') : '',
          override ? (item.on ? t('settings.plugins.hostOverrideOn') : t('settings.plugins.hostOverrideOff')) : ''].filter(Boolean).join(' · ');
        const open = opened.has(item.id);
        const index = movable.findIndex(i => i.id === item.id);
        const reset = rowReset(item);
        return <div key={item.id} className={`cx-item${arrived === item.id ? ' sk-arrive' : ''}`}>
          <div className={`cx-row ag${off ? ' off' : ''}`} data-id={item.id}>
            <Button className="cx-open" aria-expanded={open} onClick={() => toggleOpen(item.id)}>
              <span className="t">
                <span className="nm">{item.name}{badge && <span className="cbadge">{badge}</span>}{item.layer?.account && !accountView && <span className="cbadge">{t('pattern.scope.account')}</span>}</span>
                <span className="p">{sub}</span>
              </span>
            </Button>
            {reset && <SettingResetButton reset={reset} />}
            {!readOnly && !linked && <span className="tmove">
              <Button className="tbtn" disabled={index <= 0} aria-label={t('settings.plugins.moveUp', { name: item.name })}
                title={t('settings.plugins.moveUpShort')} onClick={() => move(item.id, -1)}>↑</Button>
              <Button className="tbtn" disabled={index < 0 || index >= movable.length - 1}
                aria-label={t('settings.plugins.moveDown', { name: item.name })} title={t('settings.plugins.moveDownShort')}
                onClick={() => move(item.id, 1)}>↓</Button>
            </span>}
            {linked ? <span className="cx-sw0" aria-hidden="true" /> : <WholeSwitch state={on ? 'true' : 'false'} next={on ? 'off' : 'on'}
              name={item.name} disabledReason={readOnly ? t('settings.plugins.pcWide') : null}
              onToggle={() => change({ action: 'toggle', id: item.id, on: !on })} />}
            <AgentStrip name={item.name}>
              {data.agents.map(a => {
                if (linked) return <AgentChip key={a.id} agent={a.id} name={item.name}
                  cell={{ locked: true, on: Boolean(data.routing), reason: 'linked' }} />;
                if (!on) return <AgentChip key={a.id} agent={a.id} cell={null} name={item.name} />;
                const has = item.agents.includes(a.id);
                if (readOnly) return <AgentChip key={a.id} agent={a.id} name={item.name}
                  cell={{ locked: true, on: has, reason: 'readOnly', tip: t('settings.plugins.pcWide') }} />;
                return <AgentChip key={a.id} agent={a.id} name={item.name} cell={{ on: has }}
                  onToggle={() => change({ action: 'toggleAgent', id: item.id, agent: a.id, on: !has })} />;
              })}
            </AgentStrip>
          </div>
          {open && <div className="cx-peek">
            <MarkdownContent className="body" source={item.body} translate={t} />
            <div className="acts">
              {linked && <Button className="cx-link" onClick={() => source.openDelegation?.()}>{t('context.ply.gotoDelegation')}</Button>}
              {!linked && !readOnly && <>
                <Button className="btn btn-quiet" onClick={() => setDraft({ id: item.id, name: item.name, body: item.body, target: item.target, agents: [...item.agents] })}>{t('context.ply.edit')}</Button>
                {item.tag === 'custom' && !accountView && !item.layer?.account && <Button className="btn" disabled={moving !== null} aria-busy={moving === item.id}
                  aria-label={t('settings.plugins.moveToAccountAria', { name: item.name })} onClick={() => void moveLayer(item, 'account')}>
                  {moving === item.id && <RunningMark />}{t('settings.plugins.moveToAccount')}
                </Button>}
                {item.tag === 'custom' && accountView && item.layer?.account && <Button className="btn" disabled={moving !== null}
                  aria-label={t('settings.plugins.moveToHostAria', { name: item.name })} onClick={() => setLeaving(item)}>{t('secrets.leave.confirm')}</Button>}
                {item.tag === 'custom' && (place.scope === 'account' || !item.layer?.account) && <Button className="btn" onClick={() => askDelete(item.id)}>{armed === item.id ? t('context.ply.deleteConfirm') : t('context.ply.delete')}</Button>}
              </>}
            </div>
          </div>}
          {draft?.id === item.id && <InstructionForm draft={draft} state={data} heading={heading} onChange={setDraft}
            onSave={async value => {
              const ok = await change({ action: 'save', id: item.id, ...value });
              if (ok) { setDraft(null); setOpened(prev => new Set(prev).add(item.id)); }
              return ok;
            }} />}
        </div>;
      })}
      {accountView && hostOnlyItems.length > 0 && <details className="cx-fold cx-host-only" open={foldOpen} onToggle={e => setFoldOpen(e.currentTarget.open)}>
        <summary>{t('settings.plugins.hostOnlyFold', { n: hostOnlyItems.length })}</summary>
        <div className="cx-block">
          {hostOnlyItems.map(item => <div key={item.id} className="cx-item">
            <div className="cx-row" data-id={item.id}>
              <span className="t">
                <span className="nm">{item.name}</span>
                <span className="p">{t(`context.ply.target.${item.target}`)}</span>
              </span>
              <Button className="btn btn-quiet" disabled={moving !== null} aria-busy={moving === item.id}
                aria-label={t('settings.plugins.moveToAccountAria', { name: item.name })} onClick={() => void moveLayer(item, 'account')}>
                {moving === item.id && <RunningMark />}{t('settings.plugins.moveToAccount')}
              </Button>
            </div>
          </div>)}
        </div>
      </details>}
      {!readOnly && !draft?.id && (draft
        ? <InstructionForm draft={draft} state={data} heading={heading} onChange={setDraft}
          onSave={async value => {
            const ok = await change({ action: 'save', ...value });
            if (ok) setDraft(null);
            return ok;
          }} />
        : <Button className="cx-add"
          onClick={() => setDraft({ id: null, name: '', body: '', target: 'all', agents: data.agents.map(a => a.id) })}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('context.ply.add')}
        </Button>)}
    </div>}
    {data && data.total > HEAVY_TOKENS && <p className="cx-sub">{t('context.ply.heavy')}</p>}
    {status.node}
    {leaving && <ConfirmDialog title={t('secrets.leave.title')} confirmLabel={t('secrets.leave.confirm')} danger
      confirmDisabled={moving !== null} message={t('secrets.leave.message', { name: leaving.name })}
      onClose={() => { if (!movingRef.current) setLeaving(null); }}
      onConfirm={() => { const item = leaving; void moveLayer(item, 'host').then(() => setLeaving(null)); }} />}
    {fileRows > 0 && <div className="cx-sec">
      <h5 className="n">{t('settings.plugins.docsTitle')}</h5>
      {fileTokens > 0 && <span className="r">{t('context.matrix.tokensTotal', { n: fmt.number(fileTokens) })}</span>}
    </div>}
    <DocList source={source} kind="instruction" place={place} empty="" run={status.run}
      onGrid={(grid: DocGrid | null) => { setFileRows(grid?.rows.length ?? 0); setFileTokens(docTokenTotal(grid)); }} />
    {!place.isFolder && <PinnedSources source={source} />}
  </div>;
}

function InstructionForm({ draft, state, heading, onChange, onSave }: {
  draft: Draft; state: State; heading: (name: string) => string;
  onChange: (next: Draft | null) => void; onSave: (value: Omit<Draft, 'id'>) => Promise<boolean>;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const name = draft.name.trim();
  const body = draft.body.trim();
  const patch = (next: Partial<Draft>) => onChange({ ...draft, ...next });
  const toggleAgent = (id: string) => patch({
    agents: draft.agents.includes(id) ? (draft.agents.length > 1 ? draft.agents.filter(a => a !== id) : draft.agents) : [...draft.agents, id],
  });
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name) { setError(t('context.ply.sheet.nameRequired')); return; }
    if (!body) { setError(t('context.ply.sheet.bodyRequired')); return; }
    setError(''); setBusy(true);
    try { await onSave({ name, body, target: draft.target, agents: draft.agents }); } finally { setBusy(false); }
  };
  const titleId = `plyForm-${draft.id ?? 'new'}`;
  return <form className="cx-card ply-form" aria-labelledby={titleId} onSubmit={submit}>
    <div className="cx-khead">
      <h5 id={titleId}>{draft.id ? t('context.ply.sheet.editTitle') : t('context.ply.sheet.addTitle')}</h5>
      <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => onChange(null)}>×</Button>
    </div>
    <label className="mcp-field">{t('context.ply.sheet.name')}
      <Input value={draft.name} autoComplete="off" placeholder={t('context.ply.sheet.namePlaceholder')} onChange={e => patch({ name: e.target.value })} />
    </label>
    <label className="mcp-field">{t('context.ply.sheet.body')}
      <Textarea rows={7} spellCheck={false} value={draft.body} onChange={e => patch({ body: e.target.value })} />
      <span className="cnt">{t('context.ply.sheet.tokens', { tokens: fmt.number(estimateTokens(`${heading(name)}\n${body}`)) })}</span>
    </label>
    <div className="mcp-field">
      <span id={`${titleId}-target`}>{t('context.ply.sheet.target')}</span>
      <div className="cx-chips" role="group" aria-labelledby={`${titleId}-target`}>
        {TARGETS.map(id => <ChoiceButton key={id} className="cx-chip" checked={draft.target === id}
          onClick={() => patch({ target: id })}>{t(`context.ply.targetOpt.${id}`)}</ChoiceButton>)}
      </div>
    </div>
    <div className="mcp-field">
      <span id={`${titleId}-agents`}>{t('context.ply.sheet.agents')}</span>
      <div className="cx-chips" role="group" aria-labelledby={`${titleId}-agents`}>
        {state.agents.map(a => <Button key={a.id} type="button" className="cx-chip" aria-pressed={draft.agents.includes(a.id)}
          onClick={() => toggleAgent(a.id)}>{a.label}</Button>)}
      </div>
    </div>
    {error && <p className="mcp-error" role="alert">{error}</p>}
    <div className="mcp-acts"><Button type="submit" className="btn btn-primary" disabled={busy}>{t('context.ply.sheet.save')}</Button></div>
  </form>;
}
