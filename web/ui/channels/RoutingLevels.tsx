import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, MutableRefObject, PointerEvent, ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { tierText, skipText, unavailableText, usageSummary, splitCandidate, kindText } from '../../delegation-routing-view.mjs';
import { shortTime } from '../../channels/bot-model.mjs';
import { EFFORT_LEVELS, candidateEffort, tierEffort, withEffort } from '../../delegation-effort.mjs';
import { createReorder, moveItem } from '../../reorder.mjs';
import { ROLES_BY_AGENT, KIND, KIND_LABEL } from '../../compat-presets.mjs';
import { diffFromDefaults } from '../../routing-patch.mjs';
import { contextTarget, contextRange, runningNote, withContext } from '../../context-limit.mjs';
import { formatTokens } from '../../controls/tokens.mjs';
import { resolvedModel, effortStops, modelRowIds, holdsDefault, splitModelRows } from '../../composer-labels.mjs';
import { compatModelLabel, modelCandidates, searchModels, resolveTyped, moreText, ONE_M_TITLE } from '../../compat-models.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { percentText } from '../../header-usage.mjs';
import { moreIcon, plusIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph as MarkupGlyph } from '../components/Glyph';
import { Input } from '../components/Input';
import { RangeField } from '../components/RangeField';
import { Popover, type OverlayAnchor } from '../components/Popover';
import { BackendMark } from '../composer/AgentCard';
import { SettingResetButton, type SettingReset } from '../patterns/SettingRow';
import { RoutingCandidateUsageLines, type RoutingUsageLine } from './RoutingCandidateUsage';

type Loose = Record<string, any>;
type MenuItem = { key?: string; label?: string; hint?: string; checked?: boolean; disabled?: boolean; danger?: boolean; keepOpen?: boolean; sep?: boolean; onClick?: () => void; action?: { label: string; sub: () => MenuItem[] } };

export type RoutingLevelsProps = {
  data: Loose;
  save: (patch: Loose) => void;
  showMenu: (x: number, y: number, items: MenuItem[], title: string | null, options?: { opener?: () => HTMLElement | null; onClose?: () => void }) => unknown;
  labelOf: (id: string) => string;
  modelsOf: (backend: string, account?: string, options?: { refresh?: boolean }) => Promise<Loose>;
  modelName: (backend: string, model: string, account?: string) => string | undefined;
  agents?: () => string[];
  /** エージェントの id から、その能力（自動圧縮の線を受け取れるか）を引く */
  agentOf?: (id: string) => Loose | null;
  /** 候補の面を開くたびに、エージェントの一覧を読み直す（失敗・空でも、見たことのあるエージェントは消えない） */
  reloadAgents?: () => Promise<unknown> | unknown;
  openConns?: ((backend: string) => void) | null;
  /** null … 入り直しの入口を出さない（別のホストの並びを見ている時） */
  openAccount?: ((backend: string, account: string) => void) | null;
  /** 見るだけ（bot のページの「メインのホストと同じ」・止まっているホスト）。レベルの切り替えだけができる */
  readOnly?: boolean;
  /** 「候補を追加」のボタン（外の案内から追加の面を開く） */
  addRef?: MutableRefObject<HTMLButtonElement | null>;
  recheckEndpoint?: (id: string) => Promise<Loose>;
  loadEfforts: (args: Loose) => Promise<Loose>;
  announceOrder?: (msg: string) => void;
  refreshUsage?: () => Promise<void>;
  workingDirectory?: () => string;
  allowDefault?: boolean;
  /** 候補ごとの自動圧縮の既定の種類。省略時は allowDefault（bot の候補では既定のモデルを許す）から決める */
  contextKind?: 'bot' | 'delegation';
  minCandidates?: number;
  /** ホストが止まっていて使用量を読みに行かない。まだ読んでいない候補を「読み込み中」にしない */
  asleep?: boolean;
  portalContainer?: HTMLElement | null;
  modelsRevision?: number;
  /** そのレベルの ↺（設定の行と同じ部品）。変えていないレベルは undefined。渡した画面（設定 › 委譲）だけに出る */
  levelReset?: (tier: string) => SettingReset | undefined;
  /** 全部のレベルを 1 列に並べる（設定 › 委譲）。省くと、レベルを 1 つ選んで見る（bot のページ） */
  stacked?: boolean;
};

const LEVELS_MAX = 10;
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const newId = (prefix: string) => `${prefix}_${Math.random().toString(36).slice(2, 8)}`;

const CARET = 'M7 10l5 5 5-5';
const GO = 'M10 7l5 5-5 5';
const BACK = 'M14 7l-5 5 5 5';
const CHECK = 'M5 12.5l4.5 4.5L19 7.5';
const SEARCH = ['M17.5 11a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0z', 'M20 20l-4.2-4.2'];
const CUBE = ['M12 3l8 4.5v9L12 21l-8-4.5v-9z', 'M4 7.5l8 4.5 8-4.5M12 12v9'];
const GAUGE = ['M4 18a8 8 0 1 1 16 0', 'M12 18l4-5'];
const LAYERS = ['M4 8l8-4 8 4-8 4z', 'M4 12l8 4 8-4', 'M4 16l8 4 8-4'];
const PLUG = 'M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0zM12 16v5';
const CLOSE_PATH = 'M6 6l12 12M18 6L6 18';
const CHEV_SMALL = 'M3 4.5l3 3 3-3';
const DEFAULT_TAG = () => t('chat.model.default');

function Glyph({ paths, className = 'i' }: { paths: string[]; className?: string }) {
  return <svg className={className} viewBox="0 0 24 24" aria-hidden="true">{paths.map((d, i) => <path key={i} d={d} />)}</svg>;
}

function SmallChev() {
  return <span className="ef-chev" aria-hidden="true">
    <svg viewBox="0 0 12 12" aria-hidden="true"><path d={CHEV_SMALL} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" /></svg>
  </span>;
}

function GripGlyph() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true">
    {[[5, 3.5], [11, 3.5], [5, 8], [11, 8], [5, 12.5], [11, 12.5]].map(([cx, cy], i) => (
      <circle key={i} cx={cx} cy={cy} r={1.2} fill="currentColor" stroke="none" />
    ))}
  </svg>;
}

function WeekMeta({ usage }: { usage?: { used: number; high?: boolean; label?: string } | null }) {
  if (!usage) return null;
  const percent = percentText(usage.used);
  return <span className={`meta${usage.high ? ' hot' : ''}`} title={usage.label ? `${usage.label} ${percent}` : undefined}>
    <span className="usage-mini" aria-hidden="true"><i style={{ width: `${Math.min(100, Math.max(0, usage.used))}%` }} /></span>
    {usage.label ? <><span className="usage-mini-label">{usage.label}</span>{percent}</> : t('composer.account.week', { percent })}
  </span>;
}

function NavRow({ k, icon, label, value, note, two, warn, meta, onClick }: {
  k: string; icon?: ReactNode; label: string; value: ReactNode; note?: ReactNode; two?: boolean; warn?: boolean; meta?: ReactNode;
  onClick?: (() => void) | null;
}) {
  const body = <>
    <span className="ic">{icon}</span>
    <span className="lb">{label}</span>
    <span className={`val${two ? ' two' : ''}`}><span className="nm">{value}</span>{note && <span className={`nt${warn ? ' warn' : ''}`}>{note}</span>}</span>
    {meta}
    <span className="end" aria-hidden="true">{onClick && <Glyph paths={[GO]} />}</span>
  </>;
  if (!onClick) return <div className="prow" data-key={k} aria-disabled="true">{body}</div>;
  return <Button type="button" className="prow" data-key={k} onClick={onClick}>{body}</Button>;
}

function OptRow({ k, sel, icon, name, note, two, warn, tag, meta, badge, title, onPick, disabledReason }: {
  k: string; sel?: boolean; icon?: ReactNode; name: ReactNode; note?: ReactNode; two?: boolean; warn?: boolean; tag?: string; meta?: ReactNode;
  badge?: { text: string; title?: string }; title?: string; onPick: () => void;
  /** 選べない理由。true は理由の文言なし（読み込み中。行を薄くして選べなくするだけ） */
  disabledReason?: ReactNode | null;
}) {
  const disabled = Boolean(disabledReason);
  const reasonText = disabledReason !== true && disabledReason;
  return <Button type="button" className="prow popt" data-key={k} role="option" aria-selected={sel ? 'true' : 'false'}
    title={title} disabled={disabled} aria-disabled={disabled ? 'true' : undefined} onClick={disabled ? undefined : onPick}>
    <span className="ic">{icon}</span>
    <span className={`val${two || reasonText ? ' two' : ''}`}>
      <span className="nm">{name}</span>
      {badge && <span className="cbadge" title={badge.title}>{badge.text}</span>}
      {note && <span className={`nt${warn ? ' warn' : ''}`}>{note}</span>}
      {reasonText && <span className="nt">{reasonText}</span>}
    </span>
    {tag && <span className="tag">{tag}</span>}
    {meta}
    <span className={`end${sel ? ' ok' : ''}`} aria-hidden="true">{sel && <Glyph paths={[CHECK]} />}</span>
  </Button>;
}

function BackHead({ title, back }: { title: string; back: () => void }) {
  return <Button type="button" className="prow backhead" data-key="back" onClick={back}>
    <span className="ic"><Glyph paths={[BACK]} /></span><span className="val">{title}</span><span className="end" aria-hidden="true" />
  </Button>;
}

function LevelEffortSelect({ lv, name, list, data, saveEfforts, portalContainer, readOnly, stacked }: {
  lv: string; name: string; list: string[]; data: Loose; saveEfforts: (efforts: Loose) => void; portalContainer?: HTMLElement | null; readOnly: boolean;
  /** レベルの見出しの右（全部のレベルを並べる形）。名前つきの「推論の深さ: 値」で出す */
  stacked: boolean;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [anchor, setAnchor] = useState<OverlayAnchor>({ x: 0, y: 0, alignRight: true });
  const { value, changed } = tierEffort({ settings: data.settings, defaults: data.defaults, tier: lv });
  const shown = value === '' ? t('routing.effort.conversation') : value;
  const conversationOf = (backend: string) => data.conversationEfforts?.[backend] ?? '';
  const nows = [...new Set(list.map(c => conversationOf(splitCandidate(c).backend) || t('routing.effort.unset')))];
  const recommended = data.defaults.efforts?.[lv]?.['*'] ?? '';

  const rows: ({ kind: 'opt'; label: string; hint: string; on: boolean; value: string } | { kind: 'sep' } | { kind: 'foot'; text: string })[] = [
    { kind: 'opt', label: t('routing.effort.followConversation'), hint: nows.length === 1 ? t('routing.effort.now', { value: nows[0] }) : t('routing.effort.perAgent'), on: value === '', value: '' },
    { kind: 'sep' },
    ...EFFORT_LEVELS.map(level => ({ kind: 'opt' as const, label: level, hint: level === recommended ? t('routing.effort.recommended') : '', on: value === level, value: level })),
    { kind: 'foot', text: t('routing.effort.fitNote') },
  ];

  function toggle() {
    if (open) { setOpen(false); return; }
    const rect = buttonRef.current?.getBoundingClientRect();
    setAnchor({ x: rect ? rect.right : 0, y: rect ? rect.bottom + 4 : 0, alignRight: true });
    setOpen(true);
  }

  function pick(next: string) {
    setOpen(false);
    buttonRef.current?.focus({ preventScroll: true });
    saveEfforts(withEffort(data.settings.efforts, lv, '*', next));
  }

  const depth = t('routing.effort.depthValue', { value: shown });
  const head = stacked ? t('routing.effort.depthHead', { tier: name }) : t('routing.effort.tierHead', { tier: name });
  return <span className="ef-wrap">
    <Button ref={buttonRef} type="button" className={stacked ? 'ak-selbtn rt-depth' : changed ? 'ef-btn changed' : 'ef-btn'}
      data-focus-key={`${lv}|*`} aria-haspopup="listbox" aria-expanded={open} aria-disabled={readOnly || undefined}
      aria-label={stacked ? [name, depth].join(t('routing.line.join')) : t('routing.effort.tierLabel', { tier: name, value: shown })} onClick={readOnly ? undefined : toggle}>
      {stacked ? <span className="ak-seltxt">{depth}</span> : <>
        <span>{t('routing.effort.tierDefault')}</span>
        <span className="ef-v">{shown}</span>
      </>}
      {stacked ? <span className="ak-chev" aria-hidden="true" /> : <SmallChev />}
    </Button>
    {open && !readOnly && <Popover className="pop ef-pop" role="listbox" label={head}
      anchor={anchor} opener={() => buttonRef.current} container={portalContainer} onClose={() => setOpen(false)}>
      <div className="ef-head">{head}</div>
      {rows.map((row, idx) => {
        if (row.kind === 'sep') return <div className="sep" key={`sep-${idx}`} />;
        if (row.kind === 'foot') return <p className="ef-foot" key={`foot-${idx}`}>{row.text}</p>;
        return <Button key={row.label} type="button" className="li" role="option" aria-selected={row.on ? 'true' : 'false'}
          onClick={() => pick(row.value)}>
          <span className="tick" aria-hidden="true">{row.on ? '✓' : ''}</span>
          <span className="lbl">{row.label}</span>
          {row.hint && <span className="hint">{row.hint}</span>}
        </Button>;
      })}
    </Popover>}
  </span>;
}

/** 候補の面を開き直しても残すもの。見たことのあるエージェントと、読めたモデルの一覧（読み直しの失敗で消さない） */
type PickerStore = { backends: Set<string>; catalog: Map<string, Loose> };

type PickerProps = {
  tier: string;
  tierName: string;
  candidate: string | null;
  position: number;
  opener: HTMLButtonElement;
  data: Loose;
  labelOf: (id: string) => string;
  modelsOf: (backend: string, account?: string, options?: { refresh?: boolean }) => Promise<Loose>;
  modelName: (backend: string, model: string, account?: string) => string | undefined;
  agents: () => string[];
  agentOf: (id: string) => Loose | null;
  reloadAgents: () => Promise<unknown> | unknown;
  store: PickerStore;
  openConns?: ((backend: string) => void) | null;
  loadEfforts: (args: Loose) => Promise<Loose>;
  workingDirectory: () => string;
  allowDefault: boolean;
  contextKind: 'bot' | 'delegation';
  portalContainer?: HTMLElement | null;
  saveCandidate: (tier: string, before: string | null, id: string, effort: string | undefined, adding: boolean, position: number, context?: number) => void;
  selectEffort: (tier: string, candidate: string, value: string | undefined) => void;
  selectContext: (tier: string, candidate: string, value: number | null) => void;
  onCandidateChanged: (nextId: string) => void;
  onClose: (focus?: boolean) => void;
};

type PickerView = 'top' | 'agent' | 'conn' | 'model';

function CandidatePickerPopover({
  tier, candidate: initialCandidate, position, opener, data, labelOf, modelsOf, modelName, agents, agentOf, reloadAgents, store, openConns,
  loadEfforts, workingDirectory, allowDefault, contextKind, portalContainer, saveCandidate, selectEffort, selectContext, onCandidateChanged, onClose,
}: PickerProps) {
  const adding = initialCandidate === null;
  const [currentCandidate, setCurrentCandidate] = useState<string>(initialCandidate ?? '');
  const [view, setView] = useState<PickerView>('top');
  const [q, setQ] = useState('');
  const [draft, setDraft] = useState('');
  const [draftEffort, setDraftEffort] = useState<string | undefined>(undefined);
  const [draftContext, setDraftContext] = useState<number | undefined>(undefined);
  const contextNote = useRef<{ key: string; text: string; at: number } | null>(null);
  const [catalog, setCatalog] = useState<Map<string, Loose>>(() => new Map(store.catalog));
  const [catalogFailed, setCatalogFailed] = useState<Set<string>>(() => new Set());
  const [effortPending, setEffortPending] = useState(false);
  const [effortFailed, setEffortFailed] = useState(false);
  const [effortOptions, setEffortOptions] = useState<Loose | null | undefined>(undefined);
  const [resolvedCapability, setResolvedCapability] = useState<{ id: string; value: { levels: string[]; fixed: string | null } } | null>(null);
  const requestRef = useRef(0);
  const mountedRef = useRef(true);
  const catalogRef = useRef(catalog);
  catalogRef.current = catalog;
  const dataRef = useRef(data);
  dataRef.current = data;
  const currentRef = useRef(currentCandidate);
  currentRef.current = currentCandidate;
  const draftEffortRef = useRef(draftEffort);
  draftEffortRef.current = draftEffort;

  const bounds = opener.getBoundingClientRect();
  const anchor: OverlayAnchor = { x: bounds.left, y: bounds.bottom + 4 };

  const list = () => (dataRef.current.settings.tiers[tier] ?? []) as string[];
  const accountsOf = (backend: string) => dataRef.current.accounts?.[backend] ?? null;
  const endpointsOf = (backend: string) => (dataRef.current.endpoints?.[backend] ?? []) as Loose[];
  const candidateOf = (backend: string, model: string, account?: string) => `${backend}${account ? `@${account}` : ''}:${model}`;
  const endpointCandidate = (backend: string, model: string, endpoint: string) => `${backend}@${endpoint}:${model}`;
  const scopedOf = ({ backend, account }: { backend: string; account?: string | null }) => Boolean(accountsOf(backend)) || account != null;
  const keyOf = (backend: string, account: string) => JSON.stringify([backend, account]);
  // 選べるエージェント。今の一覧に無くても、これまでに見たもの・保存した候補にあるものは消さない（選べない理由を添えて残す）
  const backendIds = () => {
    for (const id of agents()) store.backends.add(id);
    return [...new Set([...store.backends, ...(dataRef.current.candidates ?? []).map((c: Loose) => c.backend)].filter(Boolean))] as string[];
  };
  const accountRows = (backend: string) => (accountsOf(backend) ?? [{ account: '' }]) as Loose[];
  /** そのエージェント・アカウントのモデルの一覧を、もう読めているか（読めていれば読み直しの間も出し続ける） */
  const catalogKnown = (backend: string, account: string) => catalogRef.current.has(keyOf(backend, account));
  /** 見えているエージェント・アカウントの組すべてで、モデルの一覧をもう読めているか */
  const allKnown = () => backendIds().every(b => accountRows(b).every(a => catalogKnown(b, a.account)));
  // 一覧がまだ無いとき（初めて開く）だけ操作を止めて骨組みを出す。2 回目からは前の一覧のまま操作でき、読み直しは裏で進める
  const [loading, setLoading] = useState(() => !allKnown());
  const modelsFor = (backend: string, account: string, cat = catalogRef.current) => (cat.get(keyOf(backend, account)) ?? {}) as Loose;
  const modelIds = (models: Loose) => Object.keys(models).filter(id => id || allowDefault);
  const duplicate = (id: string) => id !== (adding ? null : currentRef.current) && list().includes(id);
  const duplicateText = () => t('routing.settings.candidateDuplicate');
  const endpointProblem = (e: Loose | null | undefined) => !e ? t('routing.unavailable.no_endpoint') : e.state && e.state !== 'ready' ? t(`routing.unavailable.${e.state}`) : null;
  const accountText = (backend: string, account?: string | null) => {
    const row = accountsOf(backend)?.find((a: Loose) => a.account === (account ?? ''));
    if (!account) return row?.sameAs ? t('routing.settings.accountLoginSame', { name: row.sameAs }) : t('routing.settings.accountLogin');
    return row?.name ?? account;
  };
  const endpointModels = (row: Loose | undefined) => [...new Set([row?.roles?.main, ...(row?.models ?? [])].filter(Boolean))];
  const endpointFirst = (backend: string, endpoint: string) => endpointModels(endpointsOf(backend).find(e => e.id === endpoint))
    .map(m => endpointCandidate(backend, m, endpoint)).find(id => !duplicate(id)) ?? null;
  const officialFirst = (backend: string, account: string, cat = catalogRef.current) => {
    const models = modelsFor(backend, account, cat);
    return [...new Set([models['']?.resolvesTo, ...modelIds(models)].filter(Boolean))]
      .map(m => candidateOf(backend, m, account)).find(id => !duplicate(id)) ?? null;
  };
  const alternatives = (backend: string, cat = catalogRef.current) => accountRows(backend).flatMap(({ account }) => {
    const models = modelsFor(backend, account, cat);
    const preferred = models['']?.resolvesTo;
    const ids = [preferred, ...Object.keys(models)].filter(Boolean);
    if (allowDefault && ids.length) ids.unshift('');
    return [...new Set(ids)].map(model => candidateOf(backend, model, account));
  }).filter(id => !duplicate(id));

  const capabilityOf = useCallback((id: string, cat = catalogRef.current, resolved = resolvedCapability) => {
    const { backend, account, model, endpoint } = splitCandidate(id);
    if (endpoint) return resolved?.id === id ? resolved.value : undefined;
    const models = modelsFor(backend, account ?? '', cat);
    const entry = models[model];
    if (!entry) return undefined;
    const named = entry.family ? entry : models[entry.resolvesTo]?.family ? models[entry.resolvesTo] : null;
    if (named) return { levels: [] as string[], fixed: (named.level ?? null) as string | null };
    if (!Array.isArray(entry.efforts)) return undefined;
    return { levels: entry.efforts as string[], fixed: null as string | null };
  }, [resolvedCapability]);

  const change = useCallback(async (id: string, catOverride?: Map<string, Loose>, loadingDone = false) => {
    if (!id) return;
    const { backend, account, model, endpoint } = splitCandidate(id);
    if ((!loadingDone && loading) || (!model && !allowDefault) || duplicate(id)) return;
    const serial = ++requestRef.current;
    const selecting = adding || id !== currentRef.current;
    const cat = catOverride ?? catalogRef.current;
    const known = capabilityOf(id, cat);
    // 保存済みの候補を開き直したとき、一覧に段があれば再取得中もスライダーを残す。
    setEffortPending(selecting || !known?.levels.length);
    setEffortFailed(false);
    setEffortOptions(undefined);
    const fixed = known?.fixed ?? null;
    const options = fixed ? null
      : await loadEfforts(endpoint ? { backend, model, endpoint, cwd: workingDirectory() || undefined }
        : { backend, model, account: account ?? '', cwd: workingDirectory() || undefined }).catch(() => null);
    if (serial !== requestRef.current || duplicate(id)) return;
    setEffortPending(false);
    setEffortFailed(options === null && !fixed);
    setEffortOptions(options);
    const capability = known ?? { levels: Object.keys(options ?? {}).filter(Boolean), fixed };
    const previous = adding ? draftEffortRef.current : dataRef.current.settings.efforts?.[tier]?.[currentRef.current];
    const keep = capability.levels.length && (previous === '' || capability.levels.includes(previous)) ? previous : undefined;
    setResolvedCapability({ id, value: capability });
    if (adding) {
      setDraft(id);
      setDraftEffort(keep);
    } else if (selecting) {
      const before = currentRef.current;
      setCurrentCandidate(id);
      currentRef.current = id;
      onCandidateChanged(id);
      saveCandidate(tier, before, id, keep, false, position);
    }
  }, [adding, allowDefault, capabilityOf, loadEfforts, loading, onCandidateChanged, position, saveCandidate, tier, workingDirectory]);

  useEffect(() => {
    mountedRef.current = true;
    const serial = ++requestRef.current;
    backendIds();
    setLoading(!allKnown());
    if (adding) {
      const firstBackend = backendIds()[0];
      setDraft(firstBackend ? candidateOf(firstBackend, '', '') : '');
      setDraftEffort(undefined);
      setDraftContext(undefined);
    }
    const nextFailed = new Set<string>();
    void (async () => {
      // 開くたびにエージェントの一覧も読み直す。失敗・空でも、見たことのあるエージェントは消えない（store.backends）
      await Promise.resolve().then(reloadAgents).catch(() => null);
      if (serial !== requestRef.current) return;
      if (!allKnown()) setLoading(true);
      await Promise.all(backendIds().flatMap(backend => accountRows(backend).map(async ({ account }) => {
        const models = await modelsOf(backend, account, { refresh: true }).catch(() => null);
        // 読み直しに失敗した（null）ときは、取れていた一覧を残す。空の一覧も失敗と同じに扱う（再接続で query cache だけ消えたときに、一時的な空で前の一覧を消さない）
        const key = keyOf(backend, account);
        if (models == null || (!Object.keys(models).length && store.catalog.has(key))) { nextFailed.add(key); return; }
        store.catalog.set(key, models);
      })));
      if (!mountedRef.current) return;
      const nextCat = new Map(store.catalog);
      catalogRef.current = nextCat;
      setCatalog(nextCat);
      setCatalogFailed(nextFailed);
      if (serial !== requestRef.current) return;
      setLoading(false);
      if (adding) {
        const first = backendIds().flatMap(b => alternatives(b, nextCat))[0];
        if (first) { void change(first, nextCat, true); return; }
      } else if (currentRef.current) {
        void change(currentRef.current, nextCat, true);
      }
    })();
    return () => { mountedRef.current = false; requestRef.current++; };
  }, []);

  const id = adding ? draft : currentCandidate;
  const { backend, account: rawAccount, model, endpoint = null } = splitCandidate(id || '');
  const account = rawAccount ?? '';
  const models = modelsFor(backend, account);
  /** このエージェント・アカウントのモデルの一覧がまだ無い間だけ、モデル・強さの欄を骨組みにする */
  const catalogPending = loading && !catalogKnown(backend, account);
  const currentModels: Loose = Object.fromEntries(Object.entries(models).map(([modelId, entry]) => [
    modelId, entry?.family && entry.level
      ? { ...entry, label: [entry.label ?? modelId, entry.level].join(t('routing.line.join')) } : entry,
  ]));
  for (const saved of [...list(), id].filter(Boolean).map(splitCandidate)) {
    if (saved.backend === backend && !saved.endpoint && (saved.account ?? '') === account && saved.model && !Object.hasOwn(currentModels, saved.model)) {
      currentModels[saved.model] = { label: modelName(backend, saved.model, account) || saved.model };
    }
  }
  const conversationOf = (b: string) => data.conversationEfforts?.[b] ?? '';
  const defaultEffort = (b: string, a: string, m: string) => modelsFor(b, a)[m]?.defaultEffort;
  const conversation = (b: string, a: string, m: string) => conversationOf(b) || defaultEffort(b, a, m) || '';
  const effortSettings = adding ? { efforts: withEffort(data.settings.efforts, tier, id, draftEffort) } : data.settings;
  const catalogCap = capabilityOf(id);
  const capability = catalogCap ?? (effortPending ? undefined : resolvedCapability?.id === id ? resolvedCapability.value : undefined);
  const effort: Loose = candidateEffort({ settings: effortSettings, tier, candidate: id, capability, conversation: conversation(backend, account, model) });
  const adjustable = effort.kind === 'level';
  const catalogError = catalogFailed.has(keyOf(backend, account));
  const shownEfforts: Loose = effortPending || capability?.fixed ? {}
    : capability?.levels?.length
      ? Object.fromEntries([['', { resolvesTo: effort.tierDefault === '' ? effort.conversationValue : effort.tierValue }], ...capability.levels.map(v => [v, {}])])
      : effortOptions ?? {};
  const finalEfforts = (effortFailed || catalogError) && !catalogCap ? { '': { reason: t('composer.effort.failed') } } : shownEfforts;
  const effortDisabled = !catalogCap && !effortOptions && !effortPending;

  const usage = (b: string, a: string | undefined, m: string) => {
    const states = (data.candidates ?? []).filter((c: Loose) => c.backend === b && !c.endpoint && (a === undefined || (c.account ?? '') === a));
    const st = states.find((c: Loose) => c.model === m) ?? states[0];
    const week = st?.windows?.find((w: Loose) => w.minutes === 7 * 24 * 60);
    return Number.isFinite(week?.usedPercent) ? { used: week.usedPercent, high: week.usedPercent >= data.settings.avoidPercent } : null;
  };

  const present = new Set(agents());
  const blocked = (kind: 'agent' | 'endpoint' | 'account' | 'model', value: string): string | true | null => {
    // 読み込み中は待ちの文言を出さず、行を薄くして選べなくするだけ（骨組みがモデルの欄に出る）
    if (loading) return true;
    if (kind === 'agent') {
      // 一覧に今は無いが、前に見た・保存してある候補のエージェント: 消さずに、選べない行として残す
      if (present.size && !present.has(value)) return t('routing.unavailable.not_installed');
      if (alternatives(value).length) return null;
      return accountRows(value).some(a => Object.keys(modelsFor(value, a.account)).some(Boolean))
        ? duplicateText() : t('routing.settings.noModels');
    }
    if (kind === 'endpoint') {
      const row = endpointsOf(backend).find(e => e.id === value);
      return endpointProblem(row) ?? (endpointFirst(backend, value) ? null : endpointModels(row).length ? duplicateText() : t('routing.settings.noModels'));
    }
    if (kind === 'account' && endpoint) {
      if (!modelIds(modelsFor(backend, value)).length) return t('routing.settings.noModels');
      return officialFirst(backend, value) ? null : duplicateText();
    }
    const next = kind === 'model'
      ? (endpoint ? endpointCandidate(backend, value, endpoint) : candidateOf(backend, value, account))
      : candidateOf(backend, model, value);
    return duplicate(next) ? duplicateText() : null;
  };

  const epRows = endpointsOf(backend);
  const epRow = endpoint ? epRows.find(e => e.id === endpoint) ?? null : null;
  const where = (e: Loose) => `${(KIND_LABEL as Loose)[e.kind ?? (KIND as Loose)[e.agent ?? backend]] ?? ''} · ${String(e.baseUrl ?? '').replace(/^https?:\/\//, '')}`;
  const epOptions: Loose[] = epRows.length || endpoint ? [
    { value: '', label: accountText(backend, ''), usage: usage(backend, '', model) },
    ...epRows.map(e => ({
      value: e.id, label: e.name, title: `${e.name}（${e.baseUrl ?? ''}）`, warn: Boolean(endpointProblem(e)),
      sub: e.id === endpoint && endpointProblem(e) ? [endpointProblem(e), where(e)].join(t('routing.line.join')) : where(e),
    })),
    ...(endpoint && !epRow ? [{ value: endpoint, label: t('chat.endpoint.deleted'), sub: t('chat.account.chooseAgain'), gone: true }] : []),
  ] : [];
  const accountOpts: Loose[] | null = scopedOf({ backend, account: rawAccount }) ? [...new Set([...accountRows(backend).map(a => a.account), account])].filter(value => {
    const available = modelsFor(backend, value);
    return endpoint || value === account || duplicate(candidateOf(backend, model, value))
      || !modelIds(available).length || Object.hasOwn(available, model)
      || !accountRows(backend).some(a => Object.hasOwn(modelsFor(backend, a.account), model));
  }).map(value => {
    const ready = accountRows(backend).find(a => a.account === value)?.ready;
    return {
      value, label: accountText(backend, value), usage: usage(backend, value, model),
      conn: ready === false || ready === undefined ? { text: t('routing.unavailable.no_token'), warn: true } : null,
    };
  }) : null;

  const connItems: Loose[] = [];
  if (accountOpts) {
    for (const a of accountOpts) connItems.push({
      key: `account:${a.value}`, kind: 'account', value: a.value, label: a.label,
      note: a.conn?.text ?? '', warn: Boolean(a.conn?.warn), usage: a.usage,
    });
  } else if (epOptions.length) {
    const o = epOptions.find(x => x.value === '');
    if (o) connItems.push({ key: 'account:', kind: 'account', value: '', label: o.label, note: o.sub, usage: o.usage });
  }
  for (const o of epOptions) {
    if (o.value !== '') connItems.push({ key: `endpoint:${o.value}`, kind: 'endpoint', value: o.value, label: o.label, note: o.sub, warn: Boolean(o.warn), title: o.title });
  }
  const connSelKey = endpoint ? `endpoint:${endpoint}` : `account:${accountOpts ? account : ''}`;
  const showConn = connItems.length > 1 || connSelKey !== 'account:';

  function pickEffort(v: string | undefined) {
    if (adding) setDraftEffort(v);
    else if (data.settings.efforts?.[tier]?.[currentCandidate] !== v) selectEffort(tier, currentCandidate, v);
  }

  function officialAccount(a: string) {
    if (endpoint) { const next = officialFirst(backend, a); if (next) void change(next); return; }
    if (!model && adding && !loading) { setDraft(candidateOf(backend, '', a)); }
    else void change(candidateOf(backend, model, a));
  }

  const { stops, def, current: stopCurrent } = effortStops(finalEfforts, effort.value ?? '');
  const effortAt = stops.indexOf(stopCurrent);

  /** 候補ごとの自動圧縮の線。bot の既定は 500k、委譲は「自動」（選んだ候補だけが入る） */
  const savedContext = (data.settings.contexts?.[tier]?.[id] ?? null) as number | null;
  const agent = agentOf(backend);
  const context: Loose = contextTarget({ kind: contextKind, key: `${contextKind}:${tier}:${adding ? 'new' : id}`,
    agent: agent ? { ...agent, label: labelOf(backend) } : null, models: currentModels, model,
    known: epRow?.options?.contextTokens ?? null, value: adding ? draftContext ?? null : savedContext, loading: catalogPending });

  function pickContext(v: number | null) {
    if (adding) setDraftContext(v ?? undefined);
    else if (savedContext !== (v ?? null)) selectContext(tier, currentCandidate, v);
  }

  /** コンテキスト（自動圧縮の線）の行。範囲の欄は RangeField。線を受け取れないエージェントは選べない行、一覧を待つ間は骨組み */
  function renderContextRow() {
    const lb = t('composer.context.label');
    if (context.managed != null || context.loading) {
      const why = context.managed != null ? t('composer.context.managed', { agent: context.managed }) : lb;
      return <div className="prow erow rrow" data-key="nav:context" aria-disabled="true">
        <span className="ic"><Glyph paths={LAYERS} /></span>
        <span className="lb">{lb}</span>
        {context.managed == null
          ? <span className="evalue none rm-skel" role="status" aria-label={why} />
          : <span className="evalue none" title={why}>{why}</span>}
        <span className="end" aria-hidden="true" />
      </div>;
    }
    const delegation = context.kind === 'delegation';
    const { min, max, ticks } = contextRange(context);
    const note = contextNote.current;
    const mine = note != null && note.key === context.key && Date.now() - note.at < 6000;
    return <div className="prow erow rrow">
      <span className="ic"><Glyph paths={LAYERS} /></span>
      <span className="lb">{lb}</span>
      <RangeField key={context.key} label={lb} numLabel={t('composer.context.numLabel')} dataKey="context"
        min={min} max={max} ticks={ticks} value={context.value} defaultValue={context.defaultValue}
        emptyText={delegation ? t('composer.context.auto') : t('composer.context.unknownDefault')}
        emptyHint={delegation ? t('composer.context.auto') : t('composer.context.unknownDefault')}
        startValue={delegation ? 170_000 : undefined}
        defaultMark={t('composer.context.defMark')}
        message={(mine && note ? note.text : '') || runningNote(context, formatTokens)}
        messages={{ invalid: b => t('composer.context.range', b), clamped: b => t('composer.context.clamped', b) }}
        onCommit={(v, info) => { contextNote.current = info?.note ? { key: context.key, text: info.note, at: Date.now() } : null; pickContext(v); }} />
      <span className="end" aria-hidden="true" />
    </div>;
  }

  function renderEffortRow() {
    if (!stops.length || effortDisabled) {
      // 待ちの一言は画面に出さず、場所取りの骨組みにする（一言は読み上げの名前にだけ残す）
      if (effortPending || (catalogPending && !catalogCap)) {
        return <div className="prow erow" data-key="nav:effort" aria-disabled="true">
          <span className="ic"><Glyph paths={GAUGE} /></span>
          <span className="lb">{t('composer.effort.label')}</span>
          <span className="evalue none rm-skel" role="status" aria-label={t('composer.effort.loading')} />
          <span className="end" aria-hidden="true" />
        </div>;
      }
      const why = finalEfforts?.['']?.reason ?? t('composer.effort.none');
      return <NavRow k="nav:effort" icon={<Glyph paths={GAUGE} />} label={t('composer.effort.label')} value={why} onClick={null} />;
    }
    const n = stops.length;
    const commitStop = (k: number) => {
      if (k < 0 || k >= n) return;
      const v = stops[k];
      const next = v === def ? undefined : v;
      pickEffort(next);
    };
    return <div className="prow erow">
      <span className="ic"><Glyph paths={GAUGE} /></span>
      <span className="lb">{t('composer.effort.label')}</span>
      <span className="eslider ebars" role="slider" tabIndex={0} data-key="effort" aria-label={t('routing.effort.candidateSlider')}
        aria-valuemin={0} aria-valuemax={n - 1} aria-valuenow={Math.max(0, effortAt)} aria-valuetext={effortAt < 0 ? DEFAULT_TAG() : stops[effortAt]}
        onKeyDown={e => {
          const k = e.key === 'ArrowLeft' ? effortAt - 1 : e.key === 'ArrowRight' ? effortAt + 1 : e.key === 'Home' ? 0 : e.key === 'End' ? n - 1 : -1;
          if (k >= 0) { e.preventDefault(); commitStop(k); }
        }}
        onPointerDown={e => {
          if (e.button) return;
          const r = e.currentTarget.getBoundingClientRect();
          commitStop(Math.floor(((e.clientX - r.left) / r.width) * n));
        }}>
        {stops.map((s: string, idx: number) => (
          <i key={s} className={`${idx === stops.indexOf(def ?? '') ? 'def ' : ''}${idx <= effortAt ? 'on' : ''}`}
            style={{ '--h': `${Math.round(28 + (72 * idx) / Math.max(1, n - 1))}%` } as React.CSSProperties} />
        ))}
      </span>
      <span className="evalue" aria-hidden="true">{effortAt < 0 ? DEFAULT_TAG() : stops[effortAt]}</span>
      <span className="end" aria-hidden="true" />
    </div>;
  }

  function renderModelView() {
    if (catalogPending && !epRow) {
      return <div className="view-in">
        <BackHead title={t('composer.model.title')} back={() => { setView('top'); setQ(''); }} />
        <div className="cskel" role="status" aria-busy="true" aria-label={t('composer.model.loading')}>
          {[0, 1, 2].map(i => <span key={i} className="cskel-row" aria-hidden="true" />)}
        </div>
      </div>;
    }
    const chooseModel = (m: string) => {
      setView('top'); setQ('');
      const next = endpoint ? endpointCandidate(backend, m || epRow?.roles?.main || model, endpoint) : candidateOf(backend, m, account);
      void change(next);
    };
    if (!epRow) {
      const resolved = resolvedModel(currentModels, model);
      const selected = resolved.id;
      const defModel = currentModels['']?.resolvesTo;
      const ids = modelRowIds(currentModels, model);
      const { main, other, quiet } = splitModelRows(currentModels, ids);
      const words = q.toLowerCase().split(/\s+/).filter(Boolean);
      const hits = (mid: string) => { const m = currentModels[mid] ?? {}; return words.every(w => `${m.label ?? ''} ${m.note ?? ''} ${mid}`.toLowerCase().includes(w)); };
      const row = (mid: string, note: boolean) => {
        const m = currentModels[mid] ?? {};
        const familySel = Boolean(m.family && m.family === (resolved.entry as Loose | null)?.family);
        return <OptRow key={mid} k={`model:${mid}`} sel={mid === selected || familySel} name={m.label ?? mid} note={note ? m.note : ''}
          tag={holdsDefault(currentModels, mid) ? DEFAULT_TAG() : ''} title={mid}
          disabledReason={blocked('model', mid)} onPick={() => chooseModel(mid)} />;
      };
      const rows: ReactNode[] = [];
      if (allowDefault && !words.length) {
        rows.push(<OptRow key="def" k="model:" sel={!model} name={currentModels['']?.resolvedLabel ?? currentModels['']?.label ?? t('chat.next.useDefault')}
          note={currentModels['']?.note} tag={DEFAULT_TAG()} disabledReason={blocked('model', '')} onPick={() => chooseModel('')} />);
      }
      rows.push(...main.filter(hits).map(mid => row(mid, true)));
      const rest = other.filter(hits);
      if (rest.length) rows.push(<div key="other" className="chead inlist">{t('composer.model.other')}</div>, ...rest.map(mid => row(mid, words.length > 0 || !quiet.has(mid))));
      return <div className="view-in">
        <BackHead title={t('composer.model.title')} back={() => { setView('top'); setQ(''); }} />
        <div className="psearch"><Glyph paths={SEARCH} />
          <Input value={q} placeholder={t('composer.model.search')} aria-label={t('composer.model.searchLabel')} data-key="model-q"
            autoComplete="off" spellCheck={false} onChange={e => setQ(e.currentTarget.value)}
            onKeyDown={e => {
              if (!isComposingKey(e.nativeEvent) && e.key === 'Enter') {
                e.preventDefault();
                const typed = e.currentTarget.value.trim();
                if (!typed) return;
                const low = typed.toLowerCase();
                const exact = ids.find(mid => mid.toLowerCase() === low || String(currentModels[mid]?.label ?? '').toLowerCase() === low);
                chooseModel(exact ?? main.find(hits) ?? rest[0] ?? (typed === defModel ? '' : typed));
              }
            }} />
        </div>
        <div className="plist" role="listbox" aria-label={t('composer.model.title')}>{rows}</div>
        {!rows.length && <p className="pnote">{t('composer.model.notListed')}</p>}
      </div>;
    }
    const mainId = epRow.roles?.main ?? '';
    const currentId = model || mainId;
    const roleNames = ((ROLES_BY_AGENT as Loose)[backend] ?? []).map((r: Loose) => [r.key, r.short] as [string, string]);
    const cands = modelCandidates(epRow.models ?? [], epRow.modelInfo ?? {}, [mainId, currentId]);
    const { shown, more } = searchModels(cands, q.trim().toLowerCase());
    const roleOf = (mid: string) => roleNames.filter(([k]: [string, string]) => epRow.roles?.[k] === mid && k !== 'main').map(([, s]: [string, string]) => s).join('・');
    return <div className="view-in">
      <BackHead title={t('composer.model.title')} back={() => { setView('top'); setQ(''); }} />
      <div className="psearch"><Glyph paths={SEARCH} />
        <Input value={q} placeholder={t('composer.model.search')} aria-label={t('composer.model.searchLabel')} data-key="model-q"
          autoComplete="off" spellCheck={false} onChange={e => setQ(e.currentTarget.value)}
          onKeyDown={e => {
            if (!isComposingKey(e.nativeEvent) && e.key === 'Enter') {
              e.preventDefault();
              const resolvedId = resolveTyped(cands, e.currentTarget.value.trim());
              if (resolvedId) chooseModel(resolvedId);
            }
          }} />
      </div>
      {shown.length > 0 ? <div className="plist" role="listbox" aria-label={t('composer.model.candidates')}>
        {shown.map((c: Loose) => <OptRow key={c.id} k={`model:${c.id}`} sel={c.id === currentId} name={c.text} note={c.sub} title={c.id}
          tag={c.id === mainId ? DEFAULT_TAG() : ''} meta={roleOf(c.id) ? <span className="meta">{roleOf(c.id)}</span> : null}
          badge={c.oneM ? { text: '1M', title: ONE_M_TITLE } : undefined}
          disabledReason={blocked('model', c.id)} onPick={() => chooseModel(c.id)} />)}
      </div> : <p className="pnote">{q.trim() ? t('composer.model.notListed') : t('composer.model.noList')}</p>}
      {more > 0 && <p className="pnote">{moreText(more)}</p>}
    </div>;
  }

  const modelValue = epRow
    ? compatModelLabel(model || epRow.roles?.main || '').text || t('conn.endpointDefault')
    : catalogPending ? <span className="rm-skel" role="status" aria-label={t('composer.model.loading')} />
      : model ? (modelName(backend, model, account) || currentModels[model]?.label || model)
        : t('chat.next.useDefault');
  const curConn = connItems.find(o => o.key === connSelKey);
  const confirmDisabled = loading || !backend || (!model && !allowDefault) || duplicate(id);

  return <Popover className="pop cpop rt-picker" role="dialog"
    label={opener.getAttribute('aria-label') ?? t('routing.settings.addCandidate')}
    anchor={anchor} opener={opener} container={portalContainer}
    onClose={() => onClose(true)}>
    {view === 'top' && <>
      <div className="plist">
        <NavRow k="nav:agent" icon={<BackendMark id={backend} label={labelOf(backend)} />} label={t('composer.agent')} value={labelOf(backend)}
          onClick={() => setView('agent')} />
        {showConn && <NavRow k="nav:conn" icon={<Glyph paths={[PLUG]} />} label={t('composer.endpoint.title')} value={curConn?.label ?? ''}
          onClick={() => setView('conn')} />}
        <NavRow k="nav:model" icon={<Glyph paths={CUBE} />} label={t('composer.model.title')} value={modelValue}
          onClick={() => { setView('model'); setQ(''); }} />
        {renderEffortRow()}
        {renderContextRow()}
      </div>
      {(adjustable || (contextKind === 'delegation' && !context.managed && !context.loading)) && <div className="plist">
        {adjustable && <OptRow k="effort:conversation" sel={effort.own === ''} name={t('routing.effort.followConversation')}
          onPick={() => pickEffort('')} />}
        {/* 委譲の候補: コンテキストは自動で決める（選んでいないときに ✓。効かせ方はエフォートの「会話の既定に従う」と同じ） */}
        {contextKind === 'delegation' && !context.managed && !context.loading && <OptRow k="context:auto" sel={context.value == null}
          name={t('composer.context.autoRow')} onPick={() => pickContext(null)} />}
      </div>}
      {adding && <Button type="button" className="prow rt-picker-confirm" data-key="confirm"
        disabled={confirmDisabled} aria-disabled={confirmDisabled ? 'true' : undefined}
        onClick={() => {
          onClose(false);
          saveCandidate(tier, null, id, draftEffort, true, position, draftContext);
        }}>
        {t('routing.settings.candidateConfirm')}
      </Button>}
    </>}
    {view === 'agent' && <div className="view-in">
      <BackHead title={t('composer.agent')} back={() => setView('top')} />
      <div className="plist" role="listbox" aria-label={t('composer.agent')}>
        {backendIds().map(b => <OptRow key={b} k={`backend:${b}`} sel={b === backend}
          icon={<BackendMark id={b} label={labelOf(b)} />} name={labelOf(b)}
          meta={!accountsOf(b) ? <WeekMeta usage={usage(b, undefined, model)} /> : null}
          disabledReason={blocked('agent', b)}
          onPick={() => { setView('top'); const next = alternatives(b)[0]; if (next) void change(next); }} />)}
      </div>
    </div>}
    {view === 'conn' && <div className="view-in">
      <BackHead title={t('composer.endpoint.title')} back={() => setView('top')} />
      <div className="plist" role="listbox" aria-label={t('composer.endpoint.title')}>
        {connItems.map(o => <OptRow key={o.key} k={o.key} sel={o.key === connSelKey} name={o.label} note={o.note} two={Boolean(o.note)} warn={o.warn}
          title={o.title} meta={o.kind === 'account' ? <WeekMeta usage={o.usage} /> : null}
          disabledReason={blocked(o.kind === 'endpoint' ? 'endpoint' : 'account', o.value)}
          onPick={() => {
            setView('top');
            if (o.kind === 'endpoint') { const next = endpointFirst(backend, o.value); if (next) void change(next); }
            else officialAccount(o.value);
          }} />)}
        {openConns && <Button type="button" className="prow link" data-key="manage:conn" onClick={() => { onClose(false); openConns(backend); }}>
          <span className="ic" /><span className="val"><span className="nm">{t('composer.endpoint.manage')}</span></span>
          <span className="end" aria-hidden="true"><Glyph paths={[GO]} /></span>
        </Button>}
      </div>
    </div>}
    {view === 'model' && renderModelView()}
  </Popover>;
}

export function RoutingLevels({
  data, save, showMenu, labelOf, modelsOf, modelName,
  agents = () => [], agentOf = () => null, reloadAgents = async () => {}, openConns = null, openAccount = () => {}, recheckEndpoint: checkEndpoint,
  loadEfforts, announceOrder = () => {}, refreshUsage = async () => {}, workingDirectory = () => '',
  allowDefault = false, contextKind = allowDefault ? 'bot' : 'delegation', minCandidates = 0, asleep = false, portalContainer, levelReset, readOnly = false, addRef, stacked = false,
}: RoutingLevelsProps) {
  const levels = (data?.settings?.levels ?? []) as { id: string; name?: string }[];
  const kinds = (data?.settings?.kinds ?? []) as { id: string; name?: string }[];
  const [selectedLevel, setSelectedLevel] = useState<string | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [deletingLevel, setDeletingLevel] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [rechecking, setRechecking] = useState('');
  const [levelMenuOpen, setLevelMenuOpen] = useState(false);
  const [levelMore, setLevelMore] = useState<string | null>(null);
  const [openPicker, setOpenPicker] = useState<{ tier: string; candidate: string | null; position: number; opener: HTMLButtonElement } | null>(null);
  const [pendingFocus, setPendingFocus] = useState('');
  const focusRefs = useRef(new Map<string, HTMLElement | null>());
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameDoneRef = useRef(false);
  // 候補の面を開き直しても残す（見たことのあるエージェント・読めたモデルの一覧）
  const pickerStore = useRef<PickerStore>({ backends: new Set(), catalog: new Map() });

  const registerFocus = (key: string) => (node: HTMLElement | null) => {
    if (node) focusRefs.current.set(key, node);
    else focusRefs.current.delete(key);
  };

  const lv = useMemo(() => {
    if (selectedLevel && levels.some(l => l.id === selectedLevel)) return selectedLevel;
    return levels[0]?.id ?? null;
  }, [levels, selectedLevel]);

  // 開いたままのメニュー（上へ・下へ）を続けて押しても、いつも今の並びから動かす
  const liveLevels = useRef(levels);
  liveLevels.current = levels;
  /** レベルの操作の後に焦点を戻す所。並べる形はそのレベルの「⋯」、1 つ選ぶ形はレベルの選択 */
  const levelFocus = (id: string) => stacked ? `more|${id}` : 'lvsel';

  const levelAt = (id: string) => levels.findIndex(l => l.id === id);
  const levelName = (id: string) => {
    const i = levelAt(id);
    return i < 0 ? tierText(id) : levels[i].name || t('routing.settings.levelName', { n: i + 1 });
  };
  const kindName = (id: string) => kinds.find(k => k.id === id)?.name || kindText(id);
  const stateOf = (candidate: string) => (data.candidates ?? []).find((c: Loose) => c.candidate === candidate) ?? null;
  const accountsOf = (backend: string) => data.accounts?.[backend] ?? null;
  const endpointInfo = (id: string) => (Object.values(data.endpoints ?? {}).flat() as Loose[]).find(e => e.id === id) ?? null;
  const scopedOf = ({ backend, account }: { backend: string; account?: string | null }) => Boolean(accountsOf(backend)) || account != null;
  const accountText = (backend: string, account?: string | null) => {
    const row = accountsOf(backend)?.find((a: Loose) => a.account === (account ?? ''));
    if (!account) return row?.sameAs ? t('routing.settings.accountLoginSame', { name: row.sameAs }) : t('routing.settings.accountLogin');
    return row?.name ?? account;
  };
  const endpointLabelOf = (candidate: string) => {
    const { endpoint } = splitCandidate(candidate);
    return endpointInfo(endpoint ?? '')?.name ?? stateOf(candidate)?.endpointLabel ?? t('chat.endpoint.deleted');
  };
  const candidateName = (candidate: string) => {
    const parsed = splitCandidate(candidate);
    if (parsed.endpoint) return [parsed.model || t('chat.next.useDefault'), endpointLabelOf(candidate)].join(t('routing.line.join'));
    const model = parsed.model ? (modelName(parsed.backend, parsed.model, parsed.account ?? '') || parsed.model) : t('chat.next.useDefault');
    return scopedOf(parsed) ? [model, accountText(parsed.backend, parsed.account)].join(t('routing.line.join')) : model;
  };
  /** 並べる形の札に出すモデルの名前と、その右の行の先頭に出す置き場所（登録したアカウント・接続先か、CLI のログイン） */
  const modelText = (candidate: string) => {
    const { backend, model, account, endpoint } = splitCandidate(candidate);
    return model ? (endpoint ? model : modelName(backend, model, account ?? '') || model) : t('chat.next.useDefault');
  };
  const placeText = (candidate: string) => {
    const parsed = splitCandidate(candidate);
    return parsed.endpoint ? endpointLabelOf(candidate) : accountText(parsed.backend, parsed.account);
  };
  /** 使えない理由。並べる形は行の印が「使えない」を示すので、中身だけを出す */
  const blockedText = (st: Loose) => (stacked && st.reason === 'unavailable' && unavailableText(st.detail)) || skipText(st.reason, st.detail);
  const conversationOf = (backend: string) => data.conversationEfforts?.[backend] ?? '';

  useEffect(() => {
    if (!pendingFocus) return;
    const target = focusRefs.current.get(pendingFocus);
    if (target) {
      target.focus({ preventScroll: true });
      setPendingFocus('');
    }
  }, [pendingFocus, data, renaming, deletingLevel, lv]);

  useEffect(() => {
    if (renaming) {
      renameDoneRef.current = false;
      queueMicrotask(() => { renameInputRef.current?.focus({ preventScroll: true }); renameInputRef.current?.select(); });
    }
  }, [renaming]);

  const saveNested = (key: string, value: Loose) => save({ [key]: diffFromDefaults(value, data.defaults[key]) });
  const saveEfforts = (efforts: Loose) => saveNested('efforts', efforts);
  const contextsPatch = (contexts: Loose) => diffFromDefaults(contexts, data.defaults.contexts ?? {});
  const saveLevels = (list: { id: string; name?: string }[], extra: Loose = {}) =>
    save({ levels: diffFromDefaults(list, data.defaults.levels), ...extra });

  function changeOrder(tier: string, candidate: string, to: number) {
    const current = (data.settings.tiers[tier] ?? []) as string[];
    const next = moveItem(current, candidate, to);
    if (!next) return;
    setPendingFocus(`order|${tier}|${candidate}`);
    saveNested('tiers', { ...data.settings.tiers, [tier]: next });
    announceOrder(t('common.reorder.moved', { name: candidateName(candidate), position: to + 1 }));
  }

  async function recheck(id: string, name: string) {
    if (rechecking || !checkEndpoint) return;
    setRechecking(id);
    try {
      const r = await checkEndpoint(id);
      announceOrder(r?.ok ? t('compat.list.recheckOk', { name }) : t('compat.list.recheckFailed', { name, error: r?.error ?? '' }));
    } catch (e: any) { announceOrder(e?.message ?? String(e)); }
    setRechecking('');
    await refreshUsage();
  }

  /** 使用量・インストール・アカウントをまだ読んでいない間（起動の直後。サーバーの usageRead が false）。候補は「使えない」のではなく「未確認」 */
  const unread = data?.usageRead === false && data?.settings?.enabled !== false;

  function candidateUsageLines(candidate: string): { st: Loose | null; lines: RoutingUsageLine[] } {
    // まだ読んでいない間は、使えない・アカウントなしなどの判定を出さず、骨組みの 1 行だけ（読めたら描き直す）
    const st = stateOf(candidate);
    if (unread && !(st?.reason === 'unavailable' && st.detail === 'host_policy')) return { st: null, lines: asleep ? stacked ? [{ text: placeText(candidate) }] : []
      : [{ pending: true, text: t('routing.settings.loading'), ...(stacked ? { lead: placeText(candidate) } : {}) }] };
    const parsed = splitCandidate(candidate);
    const join = t('routing.line.join');
    if (parsed.endpoint) {
      const sub = [stacked ? placeText(candidate) : labelOf(parsed.backend), st && !st.usable ? blockedText(st) : t('routing.settings.endpointNoUsage')];
      const epId = st?.detail === 'check_failed' ? parsed.endpoint : '';
      const epName = endpointInfo(epId)?.name ?? epId;
      return {
        st,
        lines: [{
          text: sub.join(join),
          off: Boolean(st && !st.usable),
          ...(epId ? {
            check: {
              label: t('routing.settings.recheck'),
              checking: rechecking === epId,
              run: () => { void recheck(epId, epName); },
              accessibleName: t('routing.settings.recheckLabel', { name: epName }),
            },
          } : {}),
        }],
      };
    }
    const scoped = scopedOf(parsed);
    const sub = stacked ? [placeText(candidate)] : scoped ? [] : [labelOf(parsed.backend)];
    if (st?.usable) {
      if (st.deferred) sub.push(t('routing.settings.lowHeadroom', { reason: skipText(st.reason) }));
      const u = usageSummary(st); if (u) sub.push(u);
    // 上限で止まっているなら、理由の代わりにいつ解けるかを出す（使用量の札と同じ「… まで上限」）
    } else if (st) sub.push(st.until ? t('usage.header.limitUntil', { time: shortTime(Date.parse(st.until)) }) : blockedText(st));
    if (st?.modelNotListed && !stacked) sub.push(skipText('model_unknown'));
    if (!sub.length) return { st, lines: [] };
    // ログインし直す所: 登録したアカウントはその行、CLI のログインはそのエージェントの接続先（bot のページは登録したアカウントだけ）
    const relogin = st?.detail !== 'no_token' ? null
      : scoped && parsed.account ? openAccount && (() => openAccount(parsed.backend, parsed.account ?? ''))
        : stacked && openConns ? () => openConns(parsed.backend) : null;
    return {
      st,
      lines: [{
        text: (st?.modelNotListed && !stacked ? '⚠ ' : '') + sub.join(join),
        strong: Boolean(st?.modelNotListed) && !stacked,
        ...(st?.modelNotListed && stacked ? { warn: t('routing.settings.modelNotListed') } : {}),
        off: Boolean(st && !st.usable),
        ...(relogin ? {
          login: {
            label: t('routing.settings.relogin'),
            run: relogin,
            accessibleName: t('routing.settings.reloginLabel', { account: parsed.account ? accountText(parsed.backend, parsed.account) : labelOf(parsed.backend) }),
          },
        } : {}),
      }],
    };
  }

  function moveLevel(targetLv: string, d: number) {
    const current = liveLevels.current;
    const i = current.findIndex(l => l.id === targetLv), j = i + d;
    if (i < 0 || j < 0 || j >= current.length) return;
    const next = [...current];
    const [x] = next.splice(i, 1); next.splice(j, 0, x);
    announceOrder(t('routing.settings.levelMoved', { name: levelName(targetLv), position: j + 1 }));
    saveLevels(next);
  }

  function addLevel() {
    let n = levels.length + 1;
    while (levels.some(l => l.name === t('routing.settings.levelName', { n }))) n++;
    const nextLv = { id: newId('l'), name: t('routing.settings.levelName', { n }) };
    const last = levels.at(-1);
    const tiers = { ...data.settings.tiers, [nextLv.id]: [] };
    const efforts = { ...data.settings.efforts, [nextLv.id]: { '*': data.settings.efforts?.[last?.id ?? '']?.['*'] ?? '' } };
    setSelectedLevel(nextLv.id);
    setRenameDraft(nextLv.name);
    setRenaming(nextLv.id);
    setDeletingLevel(null);
    saveLevels([...levels, nextLv], {
      tiers: diffFromDefaults(tiers, data.defaults.tiers),
      efforts: diffFromDefaults(efforts, data.defaults.efforts),
    });
    announceOrder(t('routing.settings.levelAdded', { name: nextLv.name }));
  }

  function deleteLevel(targetLv: string, to: string | null) {
    const name = levelName(targetLv);
    const next = levels.filter(l => l.id !== targetLv);
    const tiers = { ...data.settings.tiers }; delete tiers[targetLv];
    const efforts = { ...data.settings.efforts }; delete efforts[targetLv];
    const table = Object.fromEntries(Object.entries(data.settings.table ?? {}).map(([k, row]) => [k, (row as string[]).map(x => x === targetLv ? to : x)]));
    setSelectedLevel(to ?? next[0]?.id ?? null);
    setDeletingLevel(null);
    setDeleteTarget(null);
    if (stacked && next.length) setPendingFocus(levelFocus(next[Math.min(levelAt(targetLv), next.length - 1)].id));
    saveLevels(next, {
      tiers: diffFromDefaults(tiers, data.defaults.tiers),
      efforts: diffFromDefaults(efforts, data.defaults.efforts),
      ...(data.settings.table ? { table: diffFromDefaults(table, data.defaults.table) } : {}),
    });
    announceOrder(t('routing.settings.levelDeleted', { name }));
  }

  function levelActions(targetLv: string): MenuItem[] {
    const i = levelAt(targetLv), n = levels.length;
    const remainingCount = Object.entries(data.settings.tiers)
      .filter(([id]) => id !== targetLv).flatMap(([, list]) => list as string[]).length;
    return [
      { label: t('routing.settings.levelRename'), onClick: () => { setSelectedLevel(targetLv); setRenameDraft(levels[i]?.name ?? levelName(targetLv)); setRenaming(targetLv); setDeletingLevel(null); } },
      { label: t('routing.settings.levelUp'), disabled: i <= 0, keepOpen: true, onClick: () => moveLevel(targetLv, -1) },
      { label: t('routing.settings.levelDown'), disabled: i >= n - 1, keepOpen: true, onClick: () => moveLevel(targetLv, 1) },
      { sep: true },
      {
        label: t('routing.settings.levelDelete'), danger: true,
        disabled: !targetLv || n < 2 || remainingCount < minCandidates,
        onClick: () => {
          setSelectedLevel(targetLv);
          setDeletingLevel(targetLv);
          setRenaming(null);
          setDeleteTarget((levels[i + 1] ?? levels[i - 1])?.id ?? null);
          setPendingFocus('del-cancel');
        },
      },
    ];
  }

  function openLevelSelect(event: MouseEvent<HTMLButtonElement>) {
    const anchor = event.currentTarget;
    anchor.focus({ preventScroll: true });
    const r = anchor.getBoundingClientRect();
    setLevelMenuOpen(true);
    showMenu(r.left, r.bottom + 4, [
      ...levels.map(l => ({
        key: l.id, label: levelName(l.id), checked: l.id === lv,
        onClick: () => { setSelectedLevel(l.id); setDeletingLevel(null); setPendingFocus('lvsel'); },
        ...(readOnly ? {} : { action: { label: t('routing.settings.levelActions', { name: levelName(l.id) }), sub: () => levelActions(l.id) } }),
      })),
      ...(readOnly ? [] : [{ sep: true }, { label: t('routing.settings.levelAdd'), disabled: levels.length >= LEVELS_MAX, onClick: addLevel }]),
    ], null, {
      opener: () => focusRefs.current.get('lvsel') ?? null,
      onClose: () => setLevelMenuOpen(false),
    });
  }

  /** レベルの操作のメニュー（並べる形の「⋯」）。中身は 1 つ選ぶ形のレベルの行の「⋮」と同じ */
  function openLevelMore(targetLv: string, event: MouseEvent<HTMLButtonElement>) {
    const anchor = event.currentTarget;
    anchor.focus({ preventScroll: true });
    const r = anchor.getBoundingClientRect();
    setLevelMore(targetLv);
    showMenu(r.left, r.bottom + 4, levelActions(targetLv), levelName(targetLv), {
      opener: () => focusRefs.current.get(levelFocus(targetLv)) ?? null,
      onClose: () => setLevelMore(null),
    });
  }

  const commitRename = (keep: boolean) => {
    if (renameDoneRef.current || !renaming) return;
    renameDoneRef.current = true;
    const i = levelAt(renaming);
    const trimmed = renameDraft.trim();
    setRenaming(null);
    if (keep && trimmed && trimmed !== levels[i]?.name) {
      saveLevels(levels.map(l => l.id === renaming ? { ...l, name: trimmed } : l));
    }
    setPendingFocus(levelFocus(renaming));
  };

  const saveCandidate = useCallback((tier: string, before: string | null, id: string, effort: string | undefined, adding: boolean, position: number, context?: number) => {
    const list = (data.settings.tiers[tier] ?? []) as string[];
    const duplicate = id !== before && list.includes(id);
    if (!id || duplicate || (!adding && !list.includes(before ?? ''))) return;
    const initial = data.placeholder;
    const total = (Object.values(data.settings.tiers).flat() as string[]).length;
    const placeholder = adding && initial && same(list, [initial]) && total === 1 ? initial : null;
    const replaced = placeholder ?? before;
    const next = placeholder ? [id] : adding ? [...list, id] : list.map(c => c === before ? id : c);
    let efforts = data.settings.efforts;
    if (replaced && replaced !== id) efforts = withEffort(efforts, tier, replaced, undefined);
    efforts = withEffort(efforts, tier, id, effort);
    // 線はモデルを替えても付いていく（選んだ長さを、替えた先で実行時にモデルの長さへ丸める）
    const beforeContexts: Loose = data.settings.contexts ?? {};
    const carried = adding ? context : beforeContexts[tier]?.[before ?? ''];
    let contexts = beforeContexts;
    if (replaced && replaced !== id) contexts = withContext(contexts, tier, replaced, null);
    contexts = withContext(contexts, tier, id, carried);
    save({
      tiers: diffFromDefaults({ ...data.settings.tiers, [tier]: next }, data.defaults.tiers),
      efforts: diffFromDefaults(efforts, data.defaults.efforts),
      ...(same(contexts, beforeContexts) ? {} : { contexts: contextsPatch(contexts) }),
    });
    if (adding) {
      setPendingFocus(`picker|${tier}|${next.length - 1}`);
      announceOrder(placeholder
        ? t('routing.settings.candidateChanged', { tier: levelName(tier), position: 1, candidate: candidateName(id) })
        : t('routing.settings.candidateAdded', { tier: levelName(tier), candidate: candidateName(id) }));
    } else if (before !== id) {
      announceOrder(t('routing.settings.candidateChanged', { tier: levelName(tier), position: position + 1, candidate: candidateName(id) }));
    }
  }, [announceOrder, data, save]);

  const selectCandidateEffort = useCallback((tier: string, candidate: string, value: string | undefined) => {
    saveEfforts(withEffort(data.settings.efforts, tier, candidate, value));
  }, [data, save]);

  const selectCandidateContext = useCallback((tier: string, candidate: string, value: number | null) => {
    save({ contexts: contextsPatch(withContext(data.settings.contexts ?? {}, tier, candidate, value)) });
  }, [data, save]);

  const listOf = (tier: string) => (data.settings.tiers[tier] ?? []) as string[];
  const totalCandidates = (Object.values(data.settings.tiers ?? {}).flat() as string[]).length;

  function handleGripKeyDown(tier: string, candidate: string, index: number, e: KeyboardEvent<HTMLButtonElement>) {
    if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return;
    const list = listOf(tier);
    const target = e.key === 'ArrowUp' ? index - 1
      : e.key === 'ArrowDown' ? index + 1
        : e.key === 'Home' ? 0
          : e.key === 'End' ? list.length - 1 : -1;
    if (target < 0 || target >= list.length || target === index) return;
    e.preventDefault();
    changeOrder(tier, candidate, target);
  }

  function handleGripClick(tier: string, candidate: string, index: number, name: string, e: MouseEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    const last = listOf(tier).length - 1;
    showMenu(r.left, r.bottom + 4, [
      { label: t('common.reorder.first'), disabled: index <= 0, onClick: () => changeOrder(tier, candidate, 0) },
      { label: t('common.reorder.up'), disabled: index <= 0, onClick: () => changeOrder(tier, candidate, index - 1) },
      { label: t('common.reorder.down'), disabled: index >= last, onClick: () => changeOrder(tier, candidate, index + 1) },
      { label: t('common.reorder.last'), disabled: index >= last, onClick: () => changeOrder(tier, candidate, last) },
    ], name, { opener: () => focusRefs.current.get(`order|${tier}|${candidate}`) ?? null });
  }

  // ポインタードラッグによる並べ替え。main の設定 › 委譲（web/routing-levels.mjs）と同じ共通の部品（web/reorder.mjs）で、
  // 浮いた行と空きを見せ、離したときに 1 回だけ保存する。部品は最初の描画で作るので、設定・保存は毎回の描画で ref に入れ直して最新を読む。
  const orderLive = useRef({ data, changeOrder, showMenu, announceOrder, setPendingFocus });
  orderLive.current = { data, changeOrder, showMenu, announceOrder, setPendingFocus };
  const tierRoot = useRef<HTMLDivElement>(null);
  const ordering = useRef<ReturnType<typeof createReorder> | null>(null);
  useEffect(() => {
    if (!tierRoot.current) return undefined;
    const order = createReorder({
      root: tierRoot.current, rowSelector: '.rt-cand-row', idOf: (row: HTMLElement) => row.dataset.candidate,
      current: (tier: string) => orderLive.current.data?.settings?.tiers?.[tier] ?? [],
      move: (tier: string, candidate: string, to: number) => orderLive.current.changeOrder(tier, candidate, to),
      showMenu: (...args: unknown[]) => (orderLive.current.showMenu as (...a: unknown[]) => void)(...args),
      announce: (message: string) => orderLive.current.announceOrder?.(message),
      settled: (focus: string) => { if (focus) orderLive.current.setPendingFocus(focus); },
    });
    ordering.current = order;
    return () => { order.cancel(); ordering.current = null; };
  }, []);
  function handleGripPointerDown(tier: string, candidate: string, name: string, e: PointerEvent<HTMLButtonElement>) {
    ordering.current?.begin(e.currentTarget, tier, candidate, name, e.nativeEvent);
  }

  const usersOfDeleting = deletingLevel ? kinds.filter(k => (data.settings.table?.[k.id] ?? []).includes(deletingLevel)) : [];
  const resolvedDeleteTo = deletingLevel
    ? (deleteTarget && deleteTarget !== deletingLevel && levelAt(deleteTarget) >= 0 ? deleteTarget : (levels.find(l => l.id !== deletingLevel)?.id ?? null))
    : null;

  const renameField = <Input ref={renameInputRef} type="text" className="rt-lv-in" data-fk="lvin"
    aria-label={t('routing.settings.levelRenameAria')} value={renameDraft}
    onChange={e => setRenameDraft(e.currentTarget.value)}
    onBlur={() => commitRename(true)}
    onKeyDown={e => {
      if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); commitRename(e.key === 'Enter'); }
    }} />;

  function renderDelete(tier: string) {
    if (readOnly || deletingLevel !== tier) return null;
    const names = usersOfDeleting.map(k => kindName(k.id)).join(t('routing.settings.nameJoin'));
    const moves = usersOfDeleting.length > 0 && resolvedDeleteTo;
    const target = moves && <Button ref={registerFocus('delto')} type="button" className={stacked ? 'ak-selbtn' : 'ef-btn'} data-fk="delto" aria-haspopup="menu"
      aria-label={t('routing.settings.levelDelToAria', { name: levelName(resolvedDeleteTo) })}
      onClick={e => {
        const r = e.currentTarget.getBoundingClientRect();
        showMenu(r.left, r.bottom + 4, levels.filter(l => l.id !== tier).map(l => ({
          label: l.name || t('routing.settings.levelName', { n: levelAt(l.id) + 1 }),
          hint: String(levelAt(l.id) + 1),
          checked: l.id === resolvedDeleteTo,
          onClick: () => { setDeleteTarget(l.id); setPendingFocus('delto'); },
        })), t('routing.settings.levelDelToTitle'));
      }}>
      <span className="ef-v">{levelName(resolvedDeleteTo)}</span>
      {stacked ? <span className="ak-chev" aria-hidden="true" /> : <SmallChev />}
    </Button>;
    return <div className={stacked ? 'rt-ask' : 'mp-confirm'} role="group" aria-label={t('routing.settings.levelDeleteAria')}>
      {stacked ? <>
        <p className="q">{moves ? t('routing.settings.levelDelMove', { name: levelName(tier), names }) : t('routing.settings.levelDelConfirm', { name: levelName(tier) })}</p>
        {target}
      </> : <>
        <p className="q">{t('routing.settings.levelDelConfirm', { name: levelName(tier) })}</p>
        {moves && <span className="to">{t('routing.settings.levelDelTo', { names })}{target}</span>}
      </>}
      <span className="acts">
        <Button ref={registerFocus('del-cancel')} type="button" className="btn" onClick={() => { setDeletingLevel(null); setPendingFocus(levelFocus(tier)); }}>
          {t('routing.settings.delCancel')}
        </Button>
        <Button type="button" className="btn danger" onClick={() => deleteLevel(tier, resolvedDeleteTo)}>
          {t('routing.settings.delYes')}
        </Button>
      </span>
    </div>;
  }

  function renderCandidate(tier: string, list: string[], candidate: string, j: number) {
    const { st, lines } = candidateUsageLines(candidate);
    const name = candidateName(candidate);
    const { backend, endpoint } = splitCandidate(candidate);
    const effortVal = candidateEffort({
      settings: data.settings, tier, candidate, capability: st?.effort, conversation: conversationOf(backend),
    }).value ?? '';
    const chipLabel = t('routing.settings.candidateChange', {
      tier: levelName(tier), position: j + 1,
      candidate: [labelOf(backend), name, effortVal].filter(Boolean).join(t('routing.line.join')),
    });
    const isOpen = openPicker?.tier === tier && openPicker.candidate === candidate;
    const removeLabel = t('routing.settings.candidateRemove', { name });
    const gripButton = <Button ref={registerFocus(`order|${tier}|${candidate}`)} type="button" className="btn btn-icon rt-grip"
      data-fk={`order|${tier}|${candidate}`} disabled={readOnly || list.length < 2}
      aria-haspopup="menu" aria-label={t('common.reorder.label', { name })} aria-description={t('common.reorder.help')}
      onKeyDown={e => handleGripKeyDown(tier, candidate, j, e)}
      onPointerDown={e => handleGripPointerDown(tier, candidate, name, e)}
      onClick={e => handleGripClick(tier, candidate, j, name, e)}>
      <GripGlyph />
    </Button>;
    const chip = <Button ref={registerFocus(`picker|${tier}|${j}`)} type="button" className={stacked ? 'rt-picker-chip rt-pill' : 'chip model rt-picker-chip'}
      data-fk={`picker|${tier}|${j}`} title={chipLabel} aria-label={chipLabel}
      aria-haspopup="dialog" aria-expanded={isOpen} aria-disabled={readOnly || undefined}
      onClick={e => {
        if (readOnly) return;
        if (isOpen) { setOpenPicker(null); return; }
        setOpenPicker({ tier, candidate, position: j, opener: e.currentTarget });
      }}>
      {endpoint && !stacked ? <span className="row-be compat-mark" aria-hidden="true">◇</span>
        : <BackendMark id={backend} label={labelOf(backend)} />}
      <span className="v split">
        <span className="mn">{stacked ? modelText(candidate) : name}</span>
        {effortVal && <span className="ef"> · {effortVal}</span>}
      </span>
      <Glyph paths={[CARET]} className="i caret" />
    </Button>;
    const usage = <div className="rt-cand-usage">
      <RoutingCandidateUsageLines lines={lines} separator={t('routing.line.join')} />
    </div>;
    const remove = <Button type="button" className="btn btn-icon rt-move" title={removeLabel} aria-label={removeLabel}
      disabled={readOnly || totalCandidates <= minCandidates}
      onClick={() => saveNested('tiers', { ...data.settings.tiers, [tier]: list.filter(c => c !== candidate) })}>
      <Glyph paths={[CLOSE_PATH]} />
    </Button>;
    return <li key={candidate} className={`rt-cand-row${stacked ? ' rt-flat' : ''}${st && !st.usable ? ' off' : ''}`} data-candidate={candidate}>
      {gripButton}
      {stacked ? <>{chip}{usage}{remove}</> : <>
        <div className="rt-cand-info">
          <div className="rt-cand-name">
            <span className="rt-n">{j + 1}.</span>
            {chip}
          </div>
          {usage}
        </div>
        <div className="rt-cand-actions">{remove}</div>
      </>}
    </li>;
  }

  /** 1 レベルの中身（削除の確認・候補・候補を追加）。見出しは形ごとに違う */
  function renderTierBody(tier: string | null) {
    const list = tier ? listOf(tier) : [];
    const adding = openPicker?.tier === tier && openPicker?.candidate === null;
    return <>
      {tier && renderDelete(tier)}
      {!list.length ? <p className="mp-note">{t('routing.settings.empty')}</p> : (
        <ol className="rt-cand-list" aria-label={tier ? t('routing.settings.levelCandidates', { name: levelName(tier) }) : undefined}>
          {list.map((candidate, j) => renderCandidate(tier!, list, candidate, j))}
        </ol>
      )}
      {tier && !readOnly && <Button ref={node => { registerFocus(`add|${tier}`)(node); if (addRef) addRef.current = node; }} type="button" className="btn rt-add" data-fk={`add|${tier}`}
        aria-haspopup="dialog" aria-expanded={adding}
        aria-label={stacked ? t('routing.settings.addCandidateTo', { name: levelName(tier) }) : undefined}
        onClick={e => {
          if (adding) { setOpenPicker(null); return; }
          setOpenPicker({ tier, candidate: null, position: list.length, opener: e.currentTarget });
        }}>
        {stacked ? <><MarkupGlyph markup={plusIcon} />{t('routing.settings.candidateConfirm')}</> : t('routing.settings.addCandidate')}
      </Button>}
    </>;
  }

  function renderStackedHead(tier: string) {
    const reset = levelReset?.(tier);
    if (renaming === tier && !readOnly) return <div className="rt-tier-head">{renameField}</div>;
    return <div className="rt-tier-head">
      <h4 className="rt-tier-name">{levelName(tier)}</h4>
      <span className="rt-tier-tools">
        {reset && <SettingResetButton reset={reset} />}
        <LevelEffortSelect lv={tier} name={levelName(tier)} list={listOf(tier)} data={data} saveEfforts={saveEfforts} portalContainer={portalContainer} readOnly={readOnly} stacked />
        {!readOnly && <Button ref={registerFocus(levelFocus(tier))} type="button" className="btn btn-icon rt-more" data-fk={levelFocus(tier)}
          aria-haspopup="menu" aria-expanded={levelMore === tier} aria-label={t('routing.settings.levelActions', { name: levelName(tier) })}
          title={t('routing.settings.levelActions', { name: levelName(tier) })} onClick={e => openLevelMore(tier, e)}>
          <MarkupGlyph markup={moreIcon} />
        </Button>}
      </span>
    </div>;
  }

  const tierReset = lv && !stacked ? levelReset?.(lv) : undefined;
  return <div ref={tierRoot} className={stacked ? 'rt-stack' : readOnly ? 'rt-tier read' : 'rt-tier'} data-tier={stacked ? undefined : lv ?? undefined}>
    {stacked ? <>
      {levels.map(level => <section key={level.id} className="rt-tier" data-tier={level.id} aria-label={levelName(level.id)}>
        {renderStackedHead(level.id)}
        {renderTierBody(level.id)}
      </section>)}
      {!readOnly && <div className="rt-tier"><Button type="button" className="btn btn-quiet rt-add-level" disabled={levels.length >= LEVELS_MAX} onClick={addLevel}>
        <MarkupGlyph markup={plusIcon} />{t('routing.settings.addLevel')}
      </Button></div>}
    </> : <>
      <div className="rt-tier-head">
        {renaming && lv && !readOnly ? renameField : lv ? <>
          <Button ref={registerFocus('lvsel')} type="button" className="ef-btn" data-fk="lvsel" data-focus-key="lvsel" data-lv-sel="1"
            aria-haspopup="menu" aria-expanded={levelMenuOpen} aria-label={t('routing.settings.levelSelect', { name: levelName(lv) })}
            onClick={openLevelSelect}>
            <span className="ef-v">{levelName(lv)}</span>
            <SmallChev />
          </Button>
          <LevelEffortSelect lv={lv} name={levelName(lv)} list={listOf(lv)} data={data} saveEfforts={saveEfforts} portalContainer={portalContainer} readOnly={readOnly} stacked={false} />
          {tierReset && <SettingResetButton reset={tierReset} />}
        </> : <span className="rt-tier-name">{t('routing.settings.levelEmpty')}</span>}
      </div>
      {renderTierBody(lv)}
    </>}

    {openPicker && !readOnly && <CandidatePickerPopover
      key={`${openPicker.tier}|${openPicker.candidate ?? 'add'}`}
      tier={openPicker.tier}
      tierName={levelName(openPicker.tier)}
      candidate={openPicker.candidate}
      position={openPicker.position}
      opener={openPicker.opener}
      data={data}
      labelOf={labelOf}
      modelsOf={modelsOf}
      modelName={modelName}
      agents={agents}
      agentOf={agentOf}
      reloadAgents={reloadAgents}
      store={pickerStore.current}
      openConns={openConns}
      loadEfforts={loadEfforts}
      workingDirectory={workingDirectory}
      allowDefault={allowDefault}
      contextKind={contextKind}
      portalContainer={portalContainer}
      saveCandidate={saveCandidate}
      selectEffort={selectCandidateEffort}
      selectContext={selectCandidateContext}
      onCandidateChanged={nextId => setOpenPicker(prev => prev ? { ...prev, candidate: nextId } : null)}
      onClose={() => setOpenPicker(null)} />}
  </div>;
}
