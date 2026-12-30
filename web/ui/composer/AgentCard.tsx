import { flushSync } from 'react-dom';
import { createContext, useCallback, useContext, type ReactNode } from 'react';
import { Switch } from '../components/Switch';
import { Button } from '../components/Button';
import { Input } from '../components/Input';
import { RunningMark } from '../components/RunningMark';
import { t } from '../../i18n.mjs';
import { agentBrand } from '../../../web/agent-brands.mjs';
import { brandLogoUrl, ensureBrandMark } from '../../../web/brand-marks.mjs';
import { resolvedModel, effortStops, modelChipLabel, modelRowIds, holdsDefault, endpointChipLabel, splitModelRows, agentRowUsage } from '../../composer-labels.mjs';
import { compatModelLabel, modelCandidates, searchModels, resolveTyped, moreText, ONE_M_TITLE } from '../../compat-models.mjs';
import { splitChipLabel } from '../../composer-layout.mjs';
import { defaultModeOf } from '../../mode-defaults.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { percentText } from '../../header-usage.mjs';

type Loose = Record<string, any>;
type View = 'top' | 'agent' | 'conn' | 'model' | 'mode';
export type CardState = { target: Loose; on: Loose; hide: (focus?: boolean) => void; view: View; q: string };

const CARET = 'M7 10l5 5 5-5';
const GO = 'M10 7l5 5-5 5';
const BACK = 'M14 7l-5 5 5 5';
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
const SEARCH = ['M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z', 'M20 20l-4.2-4.2'];
const CUBE = ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M4 7.5l8 4.5 8-4.5M12 12v9'];
const GAUGE = ['M4 18a8 8 0 1 1 16 0', 'M12 18l4-5'];
const CHART = 'M5 19V11M12 19V5M19 19v-6';
const PLUG = 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5';
const SHIELD = 'M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z';
const WARN = ['M12 3.5l9.5 16.5h-19z', 'M12 10v4.5M12 17.2v.3'];
const REOPEN = 'M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5';
const SWITCHED = ['M5 8.5h14M15.5 5l3.5 3.5-3.5 3.5', 'M19 15.5H5M8.5 12L5 15.5 8.5 19'];
const MODEL_ICON = ['M8 6h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2z', 'M10 3v3M14 3v3M10 18v3M14 18v3M3 10h3M3 14h3M18 10h3M18 14h3'];
const DEFAULT_TAG = () => t('chat.model.default');
const isDanger = (m: Loose | undefined) => m?.scope === 'full' && m?.autonomy === 'never';

function Glyph({ paths, className = 'i' }: { paths: string[]; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{paths.map((d, index) => <path key={index} d={d} />)}</svg>;
}

export function BackendMark({ id, label }: { id: string; label: string }) {
  const brand = agentBrand(id);
  const src = brand ? brandLogoUrl(brand.logo) : null;
  if (!brand || !src) return <span className="row-be" title={label} role="img" aria-label={label}>◇</span>;
  return <span className={`row-be row-be-${id}`} title={label}>
    {brand.mark
      ? <svg viewBox="0 0 24 24" role="img" aria-label={label}><use href={`#${ensureBrandMark(brand.logo)}`} /></svg>
      : <img src={src} alt={label} draggable={false} />}
  </span>;
}

function Icon({ children }: { children?: ReactNode }) {
  return <span className="ic">{children}</span>;
}

function EndMark({ kind }: { kind?: 'go' | 'ok' }) {
  return <span className={`end${kind === 'ok' ? ' ok' : ''}`} aria-hidden="true">
    {kind === 'go' && <Glyph paths={[GO]} />}
    {kind === 'ok' && <Glyph paths={[CHECK]} />}
  </span>;
}

function WeekMeta({ usage }: { usage?: Loose | null }) {
  if (!usage) return null;
  const percent = percentText(usage.used);
  return <span className={`meta${usage.high ? ' hot' : ''}`} title={usage.label ? `${usage.label} ${percent}` : undefined}>
    <span className="usage-mini" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, usage.used))}%` }} /></span>
    {usage.label ? <><span className="usage-mini-label">{usage.label}</span>{percent}</> : t('composer.account.week', { percent })}
  </span>;
}

// 面ごとに、段を移るときの焦点の行き先だけを保持する。
const FocusButtons = createContext<Map<string, HTMLButtonElement> | null>(null);

function useButtonRef(key: string) {
  const buttons = useContext(FocusButtons);
  return useCallback((button: HTMLButtonElement | null) => {
    if (button) buttons?.set(key, button);
    else buttons?.delete(key);
  }, [buttons, key]);
}

function NavRow({ k, icon, label, value, note, two, warn, meta, danger, onClick, title }: {
  k: string; icon?: ReactNode; label: string; value: ReactNode; note?: ReactNode; two?: boolean; warn?: boolean; meta?: ReactNode; danger?: boolean;
  onClick?: (() => void) | null; title?: string;
}) {
  const buttonRef = useButtonRef(k);
  const body = <>
    <Icon>{icon}</Icon><span className="lb">{label}</span>
    <span className={`val${two ? ' two' : ''}`}><span className="nm">{value}</span>{note && <span className={`nt${warn ? ' warn' : ''}`}>{note}</span>}</span>
    {meta}<EndMark kind={onClick ? 'go' : undefined} />
  </>;
  if (!onClick) return <div className={`prow${danger ? ' danger' : ''}`} data-key={k} aria-disabled="true" title={title}>{body}</div>;
  return <Button ref={buttonRef} type="button" className={`prow${danger ? ' danger' : ''}`} data-key={k} title={title} onClick={onClick}>{body}</Button>;
}

function OptRow({ k, sel, icon, name, note, two, warn, tag, meta, badge, danger, title, aria, onPick, disabledReason }: {
  k: string; sel?: boolean; icon?: ReactNode; name: ReactNode; note?: ReactNode; two?: boolean; warn?: boolean; tag?: string; meta?: ReactNode;
  badge?: { text: string; title?: string }; danger?: boolean; title?: string; aria?: string; onPick: () => void; disabledReason?: ReactNode | null;
}) {
  const disabled = Boolean(disabledReason);
  return <Button type="button" className={`prow popt${danger ? ' danger' : ''}`} data-key={k} role="option" aria-selected={sel ? 'true' : 'false'}
    title={title} aria-label={aria} disabled={disabled} aria-disabled={disabled ? 'true' : undefined} onClick={disabled ? undefined : onPick}>
    <Icon>{icon}</Icon>
    <span className={`val${two || disabled ? ' two' : ''}`}>
      <span className="nm">{name}</span>
      {badge && <span className="cbadge" title={badge.title}>{badge.text}</span>}
      {note && <span className={`nt${warn ? ' warn' : ''}`}>{note}</span>}
      {disabledReason && <span className="nt">{disabledReason}</span>}
    </span>
    {tag && <span className="tag">{tag}</span>}
    {meta}
    <EndMark kind={sel ? 'ok' : undefined} />
  </Button>;
}

function LinkRow({ k, icon, text, note, onClick }: { k: string; icon?: ReactNode; text: string; note?: string; onClick: () => void }) {
  return <Button type="button" className="prow link" data-key={k} onClick={onClick}>
    <Icon>{icon}</Icon><span className={`val${note ? ' two' : ''}`}><span className="nm">{text}</span>{note && <span className="nt">{note}</span>}</span><EndMark kind="go" />
  </Button>;
}

/** 選んでいるエージェントの CLI が古いときの、モデルの一覧の終わりの行。検索しても残す */
function CliUpdateRow({ state }: { state: CardState }) {
  const d = state.target, notice = d.cliUpdate;
  if (!notice) return null;
  const agent = d.backends?.find((b: Loose) => b.id === d.backend)?.label ?? d.backend;
  return <PList rows={[notice.open
    ? <LinkRow key="cli-update" k="cli-update" icon={<BackendMark id={d.backend} label={agent} />} text={t('composer.model.cliUpdate.title', { agent })}
      note={notice.host ? t('composer.model.cliUpdate.noteOn', { host: notice.host }) : t('composer.model.cliUpdate.note')}
      onClick={() => { state.hide(false); notice.open(); }} />
    : <p key="cli-update" className="pnote">{t('composer.model.cliUpdate.elsewhere', { agent, host: notice.host })}</p>]} />;
}

type AgentOp = { label?: string; className?: string; act?: string; aria?: string; dataKey?: string; run?: () => void };

function UnusableAgentRow({ id, label, view }: { id: string; label: string; view: Loose }) {
  const op = view.op as AgentOp | null | undefined;
  return <div className="prow popt agent-off" role="option" aria-selected="false" aria-disabled="true" data-key={`backend:${id}`}>
    <Icon><BackendMark id={id} label={label} /></Icon>
    <span className="val two">
      <span className="nm">{label}</span>
      {!view.state && view.status && <span className="nt">{view.status}</span>}
      {view.terms && <a className="lnk q" href={view.termsUrl} target="_blank" rel="noreferrer">{t('settings.agents.claudeSdk.terms')}</a>}
    </span>
    {view.state && <span className="meta agent-off-st">
      <span className={`st${view.state.kind ? ` ${view.state.kind}` : ''}`}>
        {view.state.wait && <RunningMark />}
        {view.state.text}
      </span>
    </span>}
    {op && <Button type="button" className={`${op.className ?? 'btn'} agent-off-op`} data-act={op.act} data-key={op.dataKey} aria-label={op.aria}
      onClick={event => { event.stopPropagation(); op.run?.(); }}>
      {op.label}{op.act === 'reopen' && <Glyph paths={[REOPEN]} />}
    </Button>}
  </div>;
}

function PList({ rows, label, className = '' }: { rows: ReactNode[]; label?: string; className?: string }) {
  return <div className={`plist${className ? ` ${className}` : ''}`} role={label ? 'listbox' : undefined} aria-label={label}>{rows}</div>;
}

function connOptions(d: Loose) {
  const ep = d.endpoint, out: Loose[] = [];
  if (d.accounts) {
    for (const a of d.accounts) out.push({ key: `account:${a.value}`, kind: 'account', value: a.value, label: a.label,
      note: [a.hint, a.conn?.text].filter(Boolean).join(' · '), warn: Boolean(a.warn || a.conn?.warn), usage: a.usage, isDefault: a.isDefault, gone: a.gone });
  } else if (ep) {
    const o = ep.options.find((x: Loose) => x.value === '');
    if (o) out.push({ key: 'account:', kind: 'account', value: '', label: o.label, note: o.sub, usage: o.usage, isDefault: o.isDefault });
  }
  for (const o of ep?.options ?? []) {
    if (o.value !== '') out.push({ key: `endpoint:${o.value}`, kind: 'endpoint', value: o.value, label: o.label, note: o.sub, warn: Boolean(o.warn), isDefault: o.isDefault, gone: o.gone, title: o.title });
  }
  return out;
}
const connSelected = (d: Loose) => (d.endpoint?.selected ? `endpoint:${d.endpoint.selected}` : `account:${d.accounts ? d.account ?? '' : ''}`);
const connShown = (d: Loose) => connOptions(d).length > 1 || connSelected(d) !== 'account:';
const autoOn = (d: Loose) => Boolean(d.autoPick?.on ?? d.autoPick === true);

function EffortRow({ d, onPick, render }: { d: Loose; onPick: (v: string) => void; render: () => void }) {
  const { stops, def, current } = effortStops(d.efforts, d.effort);
  if (d.effortsPending) return <NavRow k="nav:effort" icon={<Glyph paths={GAUGE} />} label={t('composer.effort.label')}
    value={<span className="rm-skel" role="status" aria-label={t('composer.effort.loading')} />} onClick={null} />;
  if (!stops.length || d.effortDisabled) {
    const why = d.efforts?.['']?.reason ?? t('composer.effort.none');
    return <NavRow k="nav:effort" icon={<Glyph paths={GAUGE} />} label={t('composer.effort.label')} value={why} onClick={null} />;
  }
  const at = stops.indexOf(current), n = stops.length;
  const commit = (k: number) => {
    if (k < 0 || k >= n) return;
    const next = stops[k] === def ? '' : stops[k];
    if (d.newChat || next !== (d.effort ?? '')) onPick(next);
    render();
  };
  return <div className="prow erow"><Icon><Glyph paths={GAUGE} /></Icon><span className="lb">{t('composer.effort.label')}</span>
    <span className="eslider ebars" role="slider" tabIndex={0} data-key="effort" aria-label={t('composer.effort.label')}
      aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={Math.max(0, at)} aria-valuetext={at < 0 ? DEFAULT_TAG() : stops[at]}
      onKeyDown={e => { const k = e.key === 'ArrowLeft' ? at - 1 : e.key === 'ArrowRight' ? at + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1; if (k >= 0) { e.preventDefault(); commit(k); } }}
      onPointerDown={e => { if (e.button) return; const r = e.currentTarget.getBoundingClientRect(); commit(Math.floor(((e.clientX - r.left) / r.width) * n)); }}>
      {stops.map((s, i) => <i key={String(s)} className={`${i === stops.indexOf(def ?? '') ? 'def ' : ''}${i <= at ? 'on' : ''}`} style={{ '--h': `${Math.round(28 + (72 * i) / Math.max(1, n - 1))}%` } as React.CSSProperties} />)}
    </span><span className="evalue" aria-hidden="true">{at < 0 ? DEFAULT_TAG() : stops[at]}</span><EndMark /></div>;
}

// 1 段目から開ける一覧だけ、設定の更新後も開いたままにする。
function navigation(state: CardState) {
  const d = state.target, automatic = autoOn(d), conn = connShown(d);
  const mode = Boolean(d.hostMode || Object.keys(d.modes ?? {}).length || d.modesPending);
  return { automatic, conn, mode, canOpen: {
    agent: !automatic && Boolean(d.backendSwitchable || d.agentHint),
    conn: conn && !automatic && !d.connLocked,
    model: !automatic,
    mode: mode && !d.modeDisabled && Boolean(state.on.mode),
  } };
}

function TopView({ state, render }: { state: CardState; render: () => void }) {
  const d = state.target, autoValue = t('composer.autoPick.value');
  const startCloud = d.startCloud && <LinkRow key="start-cloud" k="start-cloud" text={t('channels:bot.hosts.start')} onClick={() => {
    state.hide();
    void d.startCloud();
  }} />;
  if (d.cloudStopped) return <>
    <p className="pnote" role="status">{t('composer.model.cloudStopped')}</p>
    {startCloud}
  </>;
  const { automatic, conn, mode, canOpen } = navigation(state);
  const open = (view: Exclude<View, 'top'>) => canOpen[view] ? () => {
    state.view = view;
    state.q = '';
    render();
  } : null;
  const rows: ReactNode[] = state.on.autoPick ? [<div key="auto" className="prow auto-pick" data-key="auto-pick">
    <span className="lb auto-pick-label">{t('composer.autoPick.label')}</span><span className="val" />
    <Switch checked={automatic} aria-label={t('composer.autoPick.label')} onClick={() => state.on.autoPick?.(!automatic)} />
  </div>] : [];
  const labelOf = (id: string) => d.backends?.find((b: Loose) => b.id === id)?.label ?? d.destination?.backendLabel?.(id) ?? id;
  const ep = d.endpoint;
  rows.push(<NavRow key="agent" k="nav:agent" icon={<BackendMark id={d.backend} label={labelOf(d.backend)} />} label={t('composer.agent')} value={automatic ? autoValue : labelOf(d.backend)}
    meta={automatic || conn ? null : <WeekMeta usage={agentRowUsage(d, d.backend)} />}
    onClick={open('agent')} />);
  if (conn) {
    const cur = connOptions(d).find(o => o.key === connSelected(d));
    rows.push(<NavRow key="conn" k="nav:conn" icon={<Glyph paths={[PLUG]} />} label={t('composer.endpoint.title')} value={automatic ? autoValue : cur?.label ?? ''}
      title={automatic ? undefined : cur?.title} note={!automatic && cur?.warn ? cur.note : undefined}
      two={!automatic && Boolean(cur?.warn)} warn={!automatic && Boolean(cur?.warn)}
      meta={!automatic && cur?.kind === 'account' ? <WeekMeta usage={cur.usage} /> : null}
      onClick={open('conn')} />);
  }
  const modelValue = ep?.row ? compatModelLabel(d.model || ep.row.roles?.main || '').text || t('conn.endpointDefault') : d.modelsPending ? <span className="rm-skel" role="status" aria-label={t('composer.model.loading')} /> : resolvedModel(d.models ?? {}, d.model).label;
  rows.push(<NavRow key="model" k="nav:model" icon={<Glyph paths={CUBE} />} label={t('composer.model.title')} value={automatic ? autoValue : modelValue}
    onClick={open('model')} />);
  rows.push(automatic
    ? <NavRow key="effort" k="nav:effort" icon={<Glyph paths={GAUGE} />} label={t('composer.effort.label')} value={autoValue} onClick={null} />
    : <EffortRow key="effort" d={d} onPick={v => state.on.effort?.(v)} render={render} />);
  if (mode) {
    const m = d.hostMode ?? d.modes?.[d.mode], danger = isDanger(m);
    rows.push(<NavRow key="mode" k="nav:mode" icon={<Glyph paths={danger ? WARN : [SHIELD]} />} label={t('chat.composer.mode')} value={d.modesPending ? '…' : m?.label ?? d.mode} danger={danger}
      title={d.modeDisabled ? d.lockedNote : danger ? t('composer.mode.dangerTitle') : undefined} onClick={open('mode')} />);
  }
  if (startCloud) rows.push(startCloud);
  return <PList rows={rows} />;
}

function BackHead({ title, back }: { title: string; back: () => void }) {
  const buttonRef = useButtonRef('back');
  return <Button ref={buttonRef} type="button" className="prow backhead" data-key="back" onClick={back}><Icon><Glyph paths={[BACK]} /></Icon><span className="val">{title}</span><EndMark /></Button>;
}


function SearchRow({ state, render, onCommit }: { state: CardState; render: () => void; onCommit: (typed: string) => void }) {
  return <div className="psearch"><Glyph paths={SEARCH} />
    <Input value={state.q} placeholder={t('composer.model.search')} aria-label={t('composer.model.searchLabel')} data-key="model-q" autoComplete="off" spellCheck={false}
      onInput={event => { state.q = event.currentTarget.value; render(); }}
      onKeyDown={event => { if (!isComposingKey(event) && event.key === 'Enter') { event.preventDefault(); onCommit(event.currentTarget.value.trim()); } }} /></div>;
}

function ModelView({ state, render, back, pick }: { state: CardState; render: () => void; back: () => void; pick: (fn: () => void) => void }) {
  const d = state.target, ep = d.endpoint;
  if (d.modelsPending && !ep?.row) return <div className="view-in"><BackHead title={t('composer.model.title')} back={back} /><div className="cskel" role="status" aria-busy="true" aria-label={t('composer.model.loading')}>{[0, 1, 2].map(i => <span key={i} className="cskel-row" aria-hidden="true" />)}</div></div>;
  const choose = (value: string) => pick(() => { if (d.newChat || value !== (d.model ?? '')) state.on.model?.(value); });
  if (!ep?.row) {
    const models = d.models ?? {}, resolved = resolvedModel(models, d.model), selected = resolved.id, def = models['']?.resolvesTo;
    const ids = modelRowIds(models, d.model), { main, other, quiet } = splitModelRows(models, ids);
    const words = state.q.toLowerCase().split(/\s+/).filter(Boolean);
    const hits = (id: string) => { const m = models[id] ?? {}; const text = `${m.label ?? ''} ${m.note ?? ''} ${id}`.toLowerCase(); return words.every(w => text.includes(w)); };
    const row = (id: string, note: boolean) => {
      const m = models[id] ?? {}, familySel = Boolean(m.family && m.family === (resolved.entry as Loose | null)?.family);
      return <OptRow key={id} k={`model:${id}`} sel={id === selected || familySel} name={m.label ?? id} note={note ? m.note : ''} tag={holdsDefault(models, id) ? DEFAULT_TAG() : ''} title={id}
        onPick={() => choose(!d.newChat && id === def ? '' : id)} />;
    };
    const rows: ReactNode[] = [];
    if (!words.length) rows.push(<OptRow key="def" k="model:" sel={!d.model} name={models['']?.resolvedLabel ?? models['']?.label ?? t('chat.next.useDefault')} note={models['']?.note} tag={DEFAULT_TAG()} onPick={() => choose('')} />);
    rows.push(...main.filter(hits).map(id => row(id, true)));
    const rest = other.filter(hits);
    if (rest.length) rows.push(<div key="other" className="chead inlist">{t('composer.model.other')}</div>, ...rest.map(id => row(id, words.length > 0 || !quiet.has(id))));
    return <div className="view-in"><BackHead title={t('composer.model.title')} back={back} />
      <SearchRow state={state} render={render} onCommit={typed => {
        if (!typed) return;
        const low = typed.toLowerCase(), exact = ids.find(id => id.toLowerCase() === low || String(models[id]?.label ?? '').toLowerCase() === low);
        choose(exact ?? main.find(hits) ?? rest[0] ?? typed);
      }} />
      <PList rows={rows} label={t('composer.model.title')} />
      {!main.filter(hits).length && !rest.length && <p className="pnote">{t('composer.model.notListed')}</p>}
      <CliUpdateRow state={state} /></div>;
  }
  const main = ep.row.roles?.main ?? '', current = d.model || main;
  const candidates = modelCandidates(ep.row.models ?? [], ep.row.modelInfo ?? {}, [main, current]);
  const { shown, more } = searchModels(candidates, state.q.trim().toLowerCase());
  const roleOf = (id: string) => (ep.roleNames ?? []).filter(([key]: [string, string]) => ep.row.roles?.[key] === id && key !== 'main').map(([, name]: [string, string]) => name).join('・');
  const commit = (typed: string) => {
    const id = resolveTyped(candidates, typed);
    if (id) choose(id === main ? '' : id);
  };
  const rows = shown.map((c: Loose) => <OptRow key={c.id} k={`model:${c.id}`} sel={c.id === current} name={c.text} note={c.sub} title={c.id}
    tag={c.id === main ? DEFAULT_TAG() : ''} meta={roleOf(c.id) ? <span className="meta">{roleOf(c.id)}</span> : null}
    badge={c.oneM ? { text: '1M', title: ONE_M_TITLE } : undefined} onPick={() => choose(c.id === main ? '' : c.id)} />);
  return <div className="view-in"><BackHead title={t('composer.model.title')} back={back} />
    <SearchRow state={state} render={render} onCommit={commit} />
    {rows.length ? <PList rows={rows} label={t('composer.model.candidates')} /> : <p className="pnote">{state.q.trim() ? t('composer.model.notListed') : t('composer.model.noList')}</p>}
    {more > 0 && <p className="pnote">{moreText(more)}</p>}</div>;
}

function SubView({ state, render }: { state: CardState; render: () => void }) {
  const d = state.target, back = () => { state.view = 'top'; state.q = ''; render(); };
  const pick = (fn: () => void) => { back(); fn(); };
  if (state.view === 'agent') {
    const usable: ReactNode[] = [];
    const other: ReactNode[] = [];
    for (const b of d.backends ?? []) {
      const v = d.agentView?.(b.id) ?? null;
      if (!v || v.usable) {
        usable.push(<OptRow key={b.id} k={`backend:${b.id}`} sel={b.id === d.backend} icon={<BackendMark id={b.id} label={b.label} />} name={b.label}
          meta={<WeekMeta usage={agentRowUsage(d, b.id)} />} onPick={() => pick(() => { if (d.newChat || b.id !== d.backend) state.on.backend?.(b.id); })} />);
      } else {
        other.push(<UnusableAgentRow key={b.id} id={b.id} label={b.label} view={v} />);
      }
    }
    const hint = d.agentHint;
    if (hint) {
      const op: AgentOp | null = hint.action
        ? { label: hint.action.label, className: 'btn btn-primary', dataKey: 'agent:hint', run: () => { state.hide(false); hint.action.run(); } }
        : null;
      other.push(<UnusableAgentRow key={`hint:${hint.id}`} id={hint.id} label={hint.label} view={{ status: hint.status, op }} />);
    }
    const links: ReactNode[] = [];
    if (d.destination?.openUsage) {
      links.push(<LinkRow key="agent:usage" k="agent:usage" icon={<Glyph paths={[CHART]} />} text={t('composer.usage')}
        onClick={() => { state.hide(false); d.destination.openUsage(); }} />);
    }
    const manage = d.endpoint?.manage ?? d.connManage;
    if (manage) {
      links.push(<LinkRow key="epmanage" k="epmanage" icon={<Glyph paths={[PLUG]} />} text={t('composer.endpoint.manage')}
        onClick={() => { state.hide(false); manage(); }} />);
    }
    return <div className="view-in"><BackHead title={t('composer.agent')} back={back} />
      <PList rows={usable} label={t('composer.agent')} />
      {other.length > 0 && <PList rows={other} label={t('composer.agent')} className="unusable" />}
      {links.length > 0 && <PList rows={links} />}</div>;
  }
  if (state.view === 'conn') {
    const ep = d.endpoint, sel = connSelected(d), opts = connOptions(d);
    const rows = opts.map(o => <OptRow key={o.key} k={o.key} sel={o.key === sel} icon={o.warn ? <Glyph paths={WARN} /> : undefined}
      name={o.label} note={o.note} two={Boolean(o.note)} warn={o.warn} title={o.title}
      tag={o.isDefault ? DEFAULT_TAG() : ''} meta={o.kind === 'account' ? <WeekMeta usage={o.usage} /> : null} onPick={() => pick(() => {
        if (o.key === sel || o.gone) return;
        if (o.kind === 'endpoint') state.on.endpoint?.(o.value); else if (state.on.conn) state.on.conn({ endpoint: '', account: o.value }); else state.on.account?.(o.value);
      })} />);
    const manage = ep?.manage ?? d.connManage;
    return <div className="view-in"><BackHead title={t('composer.endpoint.title')} back={back} />
      <PList rows={rows} label={t('composer.endpoint.title')} />
      {ep?.row && ep.lost && <p className="pnote">{t('composer.endpoint.lost', { items: ep.lost })}</p>}
      {manage && <PList rows={[<LinkRow key="epmanage" k="epmanage" icon={<Glyph paths={[PLUG]} />} text={t('composer.endpoint.manage')}
        onClick={() => { state.hide(false); manage(); }} />]} />}</div>;
  }
  if (state.view === 'model') return <ModelView state={state} render={render} back={back} pick={pick} />;
  if (state.view === 'mode') {
    const def = defaultModeOf(d.modes), rows = (Object.entries(d.modes ?? {}) as [string, Loose][]).map(([id, m]) => <OptRow key={id} k={`mode:${id}`} sel={id === d.mode}
      icon={isDanger(m) ? <Glyph paths={WARN} /> : undefined} name={m.label ?? id} note={m.note} two tag={id === def ? DEFAULT_TAG() : ''}
      onPick={() => pick(() => { if (d.newChat || id !== d.mode) state.on.mode?.(id); })} />);
    return <div className="view-in"><BackHead title={t('chat.composer.mode')} back={back} /><PList rows={rows} label={t('chat.composer.mode')} /></div>;
  }
  return null;
}

export function AgentCardPop({ state, render }: { state: CardState; render: () => void }) {
  return state.view === 'top' ? <TopView state={state} render={render} /> : <SubView state={state} render={render} />;
}

function AgentCardChip({ target: d }: { target: Loose }) {
  // 止まっているクラウド: エージェント・モデルを読めない。読み込み中の印（◇ …）でなく、止まっていることを出す
  if (d.cloudStopped && !d.unknownModel) return <><span className="v split"><span className="mn">{t('composer.model.cloudStoppedChip')}</span></span><Glyph paths={[CARET]} className="i caret" /></>;
  const row = d.endpoint?.row;
  const epModel = row ? compatModelLabel(d.model || row.roles?.main || '') : null;
  const label = modelChipLabel(d.models, d.model, d.efforts, d.effort), { head: modelHead, tail: modelTail } = splitChipLabel(label);
  const account = d.account && d.accounts?.find((a: Loose) => a.value === d.account && !a.gone);
  const connection = row?.name ?? account?.label;
  const epLabel = connection ? endpointChipLabel({ connection, model: epModel?.text ?? modelHead, fullModel: epModel?.id,
    effort: row ? effortStops(d.efforts, d.effort).current : modelTail }) : null;
  // splitChipLabel の tail は「 · 段」と区切りを含み、endpointChipLabel の tail は段だけ。区切りは下で 1 回だけ付ける。
  const head = epLabel ? epLabel.head : modelHead, tail = (epLabel ? epLabel.tail : modelTail).replace(/^\s*·\s*/, '');
  const mode = d.modesPending ? null : d.hostMode ?? d.modes?.[d.mode], danger = isDanger(mode), showMode = mode && (d.showMode || danger || d.mode !== defaultModeOf(d.modes));
  const backendLabel = d.destination?.backendLabel?.(d.backend) ?? d.backend;
  return <>
    {d.destination?.bot ? <span className="av xs" aria-hidden="true">{d.destination.bot.avatar ?? d.destination.bot.name?.slice(0, 1) ?? '◇'}</span>
      : row ? <span className="row-be compat-mark" aria-hidden="true">◇</span> : <BackendMark id={d.backend} label={backendLabel} />}
    <span className="v split"><span className="mn">{autoOn(d) ? t('composer.autoPick.chip') : d.modelsPending && !connection ? '…' : head}</span>{tail && !autoOn(d) && <span className="ef"> · {tail}</span>}</span>
    {epModel?.oneM && <span className="cbadge" title={ONE_M_TITLE}>1M</span>}
    {showMode && <><span className="dotsep" aria-hidden="true">·</span><span className={`mk${danger ? ' danger' : ''}`} aria-hidden="true"><Glyph paths={danger ? WARN : [SHIELD]} /><span className="full">{mode.label ?? d.mode}</span>{mode.short && <span className="short">{mode.short}</span>}</span></>}
    {d.switched?.label && <><span className="dotsep" aria-hidden="true">·</span><span className="mk sw" aria-hidden="true"><Glyph paths={SWITCHED} /><span className="full">{d.switched.label}</span></span></>}
    <Glyph paths={[CARET]} className="i caret" />
  </>;
}

export function mountAgentCard(createRoot: typeof import('react-dom/client').createRoot, chip: HTMLElement, pop: HTMLElement, initial: Loose) {
  const chipRoot = createRoot(chip), popRoot = createRoot(pop);
  const buttons = new Map<string, HTMLButtonElement>();
  const state: CardState = { target: initial.target ?? {}, on: initial.on ?? {}, hide: initial.hide ?? (() => {}), view: 'top', q: '' };
  let renderedView: View = 'top';
  const reset = () => { state.view = 'top'; state.q = ''; };
  const renderPop = () => {
    const forcedTop = state.view !== 'top' && !navigation(state).canOpen[state.view];
    if (forcedTop) reset();
    flushSync(() => popRoot.render(<FocusButtons.Provider value={buttons}>
      <AgentCardPop state={state} render={renderPop} />
    </FocusButtons.Provider>));
    // 自動選択に戻ると一覧ごと焦点が消える。Esc を引き続き面で受け取る。
    if (forcedTop || (renderedView !== state.view && state.view !== 'top')) {
      initial.focusView?.(pop);
      if (!pop.contains(document.activeElement)) buttons.get('back')?.focus();
    }
    renderedView = state.view;
  };
  const renderChip = () => flushSync(() => chipRoot.render(<AgentCardChip target={state.target} />));
  renderChip(); renderPop();
  return {
    paint(target: Loose) { state.target = target; renderChip(); if (!pop.hidden) renderPop(); },
    render: renderPop,
    reset,
    back() {
      if (state.view === 'top') return false;
      const view = state.view;
      reset();
      renderPop();
      buttons.get(`nav:${view}`)?.focus({ preventScroll: true });
      return true;
    },
    dispose() { chipRoot.unmount(); popRoot.unmount(); },
  };
}
