import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { isComposingKey } from '../../keyboard.mjs';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Input } from '../components/Input';
import { Popover, type OverlayAnchor } from '../components/Popover';
import './patterns.css';

export type NotionFilterOption = {
  value: string;
  label: string;
  /** 件数など、行の右に示す短い注記。 */
  hint?: string;
  title?: string;
  keywords?: readonly string[];
  icon?: ReactNode;
  disabled?: boolean;
};

export type NotionFilterKind = {
  id: string;
  label: string;
  options: readonly NotionFilterOption[];
  /** 複数選べる種類。省略時は 1 つだけ。 */
  multi?: boolean;
  /** 複数選択で先頭に出す全選択の行の文言。省略時は全選択の行を出さない。 */
  selectAllLabel?: string;
  /** 単一選択で先頭に出す「すべて」（条件を外す）の行の文言。省略時はこの行を出さない。 */
  allLabel?: string;
  /** 値の絞り込み欄。auto（既定）は候補が 10 件以上のときだけ出す。 */
  searchable?: 'auto' | 'always' | 'never';
  /** 検索語があるときだけ選べる種類。 */
  requiresQuery?: boolean;
  keywords?: readonly string[];
  icon?: ReactNode;
};

export type NotionFilterCondition = {
  kind: string;
  values: readonly string[];
};

export type NotionFilterProps = {
  kinds: readonly NotionFilterKind[];
  /**
   * 確定した条件。値の無い条件は外へ出さない。
   * kinds に無い種類の条件（一覧が後から届く画面など）は描かず、触らずに onChange の出力へそのまま残す。
   */
  value?: readonly NotionFilterCondition[];
  defaultValue?: readonly NotionFilterCondition[];
  onChange?: (conditions: NotionFilterCondition[]) => void;
  /** requiresQuery の種類を出すか決める、画面側の検索語。 */
  query?: string;
  disabled?: boolean;
  className?: string;
};

type OpenState = {
  view: 'kinds' | 'values';
  kindId?: string;
  anchor: OverlayAnchor;
};

type EditingState = {
  kindId: string;
  values: string[];
  index: number;
};

type OpenerTarget =
  | { type: 'trigger' }
  | { type: 'add' }
  | { type: 'chip'; kindId: string };

function unique(values: readonly string[]) {
  return [...new Set(values.filter(value => value.length > 0))];
}

function normalizeConditions(conditions: readonly NotionFilterCondition[], kinds: readonly NotionFilterKind[]) {
  const byId = new Map(kinds.map(kind => [kind.id, kind]));
  const out: NotionFilterCondition[] = [];
  const seen = new Set<string>();
  for (const condition of conditions) {
    if (seen.has(condition.kind)) continue;
    // kinds に無い種類は描かないが、消さずにそのまま通す（一覧が後から届く画面で条件が落ちないように）。
    const kind = byId.get(condition.kind);
    const values = unique(condition.values).slice(0, kind && !kind.multi ? 1 : undefined);
    if (!values.length) continue;
    seen.add(condition.kind);
    out.push({ kind: condition.kind, values });
  }
  return out;
}

function sameConditions(a: readonly NotionFilterCondition[], b: readonly NotionFilterCondition[]) {
  return a.length === b.length && a.every((condition, index) => condition.kind === b[index]?.kind
    && condition.values.length === b[index].values.length
    && condition.values.every((value, valueIndex) => value === b[index].values[valueIndex]));
}

function matches(text: string, parts: readonly (string | undefined)[]) {
  const needle = text.trim().toLowerCase();
  if (!needle) return true;
  return parts.some(part => part?.toLowerCase().includes(needle));
}

function LineIcon({ paths, circles }: { paths: readonly string[]; circles?: readonly [number, number, number][] }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    {circles?.map(([cx, cy, r]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={r} />)}
    {paths.map(path => <path key={path} d={path} />)}
  </svg>;
}

const kindIcons: Record<string, ReactNode> = {
  host: <LineIcon paths={['M4 5h16v10H4z', 'M9 19h6', 'M12 15v4']} />,
  agent: <LineIcon paths={['M7 9h10v9H7z', 'M12 9V5', 'M9 13h.01', 'M15 13h.01', 'M9.5 16h5']} />,
  folder: <LineIcon paths={['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z']} />,
  status: <LineIcon paths={[]} circles={[[12, 12, 7.5]]} />,
  period: <LineIcon paths={['M5 6h14v13H5z', 'M5 10h14', 'M9 4v4', 'M15 4v4']} />,
  speaker: <LineIcon paths={['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z', 'M4.5 20a7.5 7.5 0 0 1 15 0']} />,
  include: <LineIcon paths={['M4 7l8-4 8 4-8 4z', 'M4 12l8 4 8-4', 'M4 17l8 4 8-4']} />,
  origin: <LineIcon paths={['M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4', 'M10 8l4 4-4 4', 'M14 12H4']} />,
};

function defaultKindIcon(kind: NotionFilterKind) {
  return kindIcons[kind.id] ?? <LineIcon paths={['M5 6h14', 'M5 12h14', 'M5 18h14']} />;
}

function FunnelIcon() {
  return <LineIcon paths={['M3 5h18l-7 8.5V19l-4 2v-7.5z']} />;
}

function ChevronDownIcon() {
  return <LineIcon paths={['m7 10 5 5 5-5']} />;
}

function PlusIcon() {
  return <LineIcon paths={['M12 5v14', 'M5 12h14']} />;
}

function TrashIcon() {
  return <LineIcon paths={['M5 7h14', 'M10 7V5h4v2', 'M7 7l1 12h8l1-12']} />;
}

/**
 * Notion 型の絞り込み。漏斗または「＋」から種類を選び、値をチップとして残す。
 * チップを押すと同じ値の一覧へ戻り、ごみ箱で条件ごと消す。
 */
export function NotionFilter({
  kinds,
  value,
  defaultValue = [],
  onChange,
  query = '',
  disabled = false,
  className,
}: NotionFilterProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const chipRefs = useRef(new Map<string, HTMLButtonElement>());
  const focusRefs = useRef(new Map<string, HTMLElement>());
  const openerRef = useRef<OpenerTarget>({ type: 'trigger' });
  const [innerValue, setInnerValue] = useState<readonly NotionFilterCondition[]>(defaultValue);
  const [openState, setOpenState] = useState<OpenState | null>(null);
  const [editing, setEditing] = useState<EditingState | null>(null);
  const [search, setSearch] = useState('');
  const lastEmittedKey = useRef<string | null>(null);

  const controlled = value !== undefined;
  const committed = normalizeConditions(controlled ? value : innerValue, kinds);
  const valueKey = controlled ? JSON.stringify(committed) : null;
  const queryVisible = query.trim().length > 0;
  const visibleKinds = kinds.filter(kind => !kind.requiresQuery || queryVisible);
  const visibleKindIds = new Set(visibleKinds.map(kind => kind.id));
  const knownKindIds = new Set(kinds.map(kind => kind.id));
  const shownCount = committed.filter(condition => visibleKindIds.has(condition.kind)).length;

  function commit(nextInput: readonly NotionFilterCondition[]) {
    const next = normalizeConditions(nextInput, kinds);
    if (sameConditions(next, committed)) return;
    if (!controlled) setInnerValue(next);
    lastEmittedKey.current = JSON.stringify(next);
    onChange?.(next);
  }

  // 語が無くなった（語が要る種類が一覧から消えた）条件は外す。kinds に無い種類は対象にしない。
  // 親が値を持ち続けて同じ出力を繰り返し返す作りでも、同じ onChange を毎描画では呼ばない。
  useEffect(() => {
    const next = committed.filter(condition => !knownKindIds.has(condition.kind) || visibleKindIds.has(condition.kind));
    if (next.length === committed.length) return;
    if (controlled && lastEmittedKey.current === JSON.stringify(next)) return;
    commit(next);
  });

  // 制御モードで外側の値が入れ替わったときは、編集中の下書きも開いている面も捨てる。
  // 自分が onChange に出した値がそのまま戻っただけのときは、編集中の見た目を保つ。
  useEffect(() => {
    if (!controlled || valueKey === lastEmittedKey.current) return;
    setOpenState(null);
    setEditing(null);
    setSearch('');
  }, [controlled, valueKey]);

  useEffect(() => {
    if (openState?.view === 'values' && openState.kindId && !visibleKindIds.has(openState.kindId)) closePopover();
  });

  function replaceKindValues(kind: NotionFilterKind, valuesInput: readonly string[]) {
    const values = unique(valuesInput).slice(0, kind.multi ? undefined : 1);
    const index = committed.findIndex(condition => condition.kind === kind.id);
    const without = committed.filter(condition => condition.kind !== kind.id);
    if (!values.length) {
      commit(without);
      return;
    }
    const item = { kind: kind.id, values };
    const next = [...without];
    next.splice(index >= 0 ? Math.min(index, next.length) : next.length, 0, item);
    commit(next);
  }

  function anchorFor(element: HTMLElement, alignRight = false): OverlayAnchor {
    const rect = element.getBoundingClientRect();
    const y = popoverTop(element);
    return alignRight
      ? { x: rect.right, y, alignRight: true }
      : { x: rect.left, y };
  }

  // チップの行を隠さないよう、面は部品全体（漏斗とチップの行）の下に置く。
  function popoverTop(element: HTMLElement) {
    const rootBottom = rootRef.current?.getBoundingClientRect().bottom ?? 0;
    return Math.max(element.getBoundingClientRect().bottom, rootBottom) + 4;
  }

  function rememberOpener(target: OpenerTarget) {
    openerRef.current = target;
  }

  function openKinds(target: OpenerTarget, element: HTMLElement) {
    rememberOpener(target);
    setEditing(null);
    setSearch('');
    setOpenState({ view: 'kinds', anchor: anchorFor(element, target.type === 'trigger') });
  }

  function openValues(kind: NotionFilterKind, element: HTMLElement, target?: OpenerTarget, keepAnchor = false) {
    const index = committed.findIndex(condition => condition.kind === kind.id);
    const values = [...(index >= 0 ? committed[index].values : [])];
    const opener = target ?? (index >= 0 ? { type: 'chip', kindId: kind.id } as const : (shownCount ? { type: 'add' } as const : { type: 'trigger' } as const));
    rememberOpener(opener);
    setEditing({ kindId: kind.id, values, index: index >= 0 ? index : shownCount });
    setSearch('');
    setOpenState(previous => ({
      view: 'values',
      kindId: kind.id,
      anchor: keepAnchor && previous ? previous.anchor : anchorFor(element),
    }));
  }

  function closePopover() {
    setOpenState(null);
    setEditing(null);
    setSearch('');
  }

  function toggleKinds(target: OpenerTarget, element: HTMLElement) {
    if (openState?.view === 'kinds') closePopover();
    else openKinds(target, element);
  }

  function chooseKind(kind: NotionFilterKind, element: HTMLElement) {
    const index = committed.findIndex(condition => condition.kind === kind.id);
    const target: OpenerTarget = index >= 0
      ? { type: 'chip', kindId: kind.id }
      : (shownCount ? { type: 'add' } : { type: 'trigger' });
    openValues(kind, element, target, true);
  }

  function pressChip(kind: NotionFilterKind, element: HTMLButtonElement) {
    if (openState?.view === 'values' && openState.kindId === kind.id) closePopover();
    else openValues(kind, element, { type: 'chip', kindId: kind.id });
  }

  function toggleOption(kind: NotionFilterKind, optionValue: string, checked: boolean) {
    if (!editing || editing.kindId !== kind.id) return;
    const values = checked ? [...editing.values, optionValue] : editing.values.filter(value => value !== optionValue);
    const nextEditing = { ...editing, values: unique(values) };
    setEditing(nextEditing);
    replaceKindValues(kind, nextEditing.values);
  }

  function chooseSingle(kind: NotionFilterKind, values: readonly string[]) {
    replaceKindValues(kind, values);
    rememberOpener(values.length ? { type: 'chip', kindId: kind.id } : (shownCount > 1 ? { type: 'add' } : { type: 'trigger' }));
    closePopover();
  }

  function deleteKind(kind: NotionFilterKind) {
    replaceKindValues(kind, []);
    rememberOpener(shownCount > 1 ? { type: 'add' } : { type: 'trigger' });
    closePopover();
  }

  function selectAll(kind: NotionFilterKind, checked: boolean) {
    if (!editing || editing.kindId !== kind.id) return;
    const values = checked ? kind.options.filter(option => !option.disabled).map(option => option.value) : [];
    setEditing({ ...editing, values });
    replaceKindValues(kind, values);
  }

  function resolveOpener() {
    const target = openerRef.current;
    if (target.type === 'trigger') return triggerRef.current;
    if (target.type === 'add') return addRef.current ?? triggerRef.current;
    return chipRefs.current.get(target.kindId) ?? addRef.current ?? triggerRef.current;
  }

  function registerFocus(key: string) {
    return (element: HTMLElement | null) => {
      if (element) focusRefs.current.set(key, element);
      else focusRefs.current.delete(key);
    };
  }

  useEffect(() => {
    if (!openState) return undefined;
    const pointerDown = (event: PointerEvent) => {
      const path = event.composedPath?.() ?? [];
      const popover = popoverRef.current;
      if ((popover && path.includes(popover)) || (rootRef.current && path.includes(rootRef.current))) return;
      closePopover();
    };
    document.addEventListener('pointerdown', pointerDown);
    return () => document.removeEventListener('pointerdown', pointerDown);
  }, [openState !== null]);

  // 焦点を先頭の行へ置くのは、面が開いたときと一覧（種類・値）が替わったときだけ。
  // 面の位置を直しただけで openState の中身が変わっても、操作中の行から焦点を奪わない。
  useLayoutEffect(() => {
    if (!openState) return;
    const first = navKeys.map(key => focusRefs.current.get(key)).find(element => element && !(element as HTMLButtonElement).disabled);
    first?.focus({ preventScroll: true });
  }, [openState !== null, openState?.view, openState?.kindId]);

  function handlePopoverKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposingKey(event)) return;
    const items = navKeys.map(key => focusRefs.current.get(key)).filter((element): element is HTMLElement => !!element && !(element as HTMLButtonElement).disabled);
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Home' || event.key === 'End') {
      if (!items.length) return;
      event.preventDefault();
      const active = event.target instanceof HTMLElement ? event.target : null;
      const current = active ? items.indexOf(active) : -1;
      let next = 0;
      if (event.key === 'ArrowDown') next = current < 0 ? 0 : (current + 1) % items.length;
      if (event.key === 'ArrowUp') next = current < 0 ? items.length - 1 : (current - 1 + items.length) % items.length;
      if (event.key === 'Home') next = 0;
      if (event.key === 'End') next = items.length - 1;
      items[next].focus({ preventScroll: true });
      return;
    }
    if (event.key === 'Enter') {
      const active = event.target;
      if (active instanceof HTMLInputElement && active.type === 'checkbox') {
        event.preventDefault();
        active.click();
        return;
      }
      if (active instanceof HTMLInputElement && active.hasAttribute('data-filter-search')) {
        // 値の一覧で語が空のときは何もしない。先頭の「すべて選択」「すべて」が、押し間違いのまま実行されないようにする。
        if (openState?.view === 'values' && !search.trim()) return;
        const first = items.find(element => element !== active);
        if (first) {
          event.preventDefault();
          first.click();
        }
      }
    }
  }

  function optionLabel(kind: NotionFilterKind, optionValue: string) {
    return kind.options.find(option => option.value === optionValue)?.label ?? optionValue;
  }

  function conditionText(kind: NotionFilterKind, values: readonly string[]) {
    return values.map(optionValue => optionLabel(kind, optionValue)).join('・');
  }

  const entries = committed.map((condition, index) => {
    const kind = kinds.find(item => item.id === condition.kind);
    const liveValues = editing?.kindId === condition.kind ? editing.values : [...condition.values];
    return kind ? { kind, values: liveValues, index, pending: false } : null;
  }).filter(entry => entry !== null);
  if (editing && !entries.some(entry => entry.kind.id === editing.kindId)) {
    const kind = kinds.find(item => item.id === editing.kindId);
    if (kind && visibleKindIds.has(kind.id)) {
      entries.splice(Math.min(editing.index, entries.length), 0, { kind, values: editing.values, index: editing.index, pending: true });
    }
  }
  const visibleEntries = entries.filter(entry => visibleKindIds.has(entry.kind.id));
  const showAdd = visibleEntries.length > 0;

  // チップの数や文字が変わると行が増減（折り返し）するので、開いたまま面の位置だけを直す。
  const layoutKey = visibleEntries.map(entry => `${entry.kind.id}:${entry.values.join(',')}`).join('|');
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!openState || !root) return;
    const y = root.getBoundingClientRect().bottom + 4;
    if (Math.abs(y - openState.anchor.y) > 0.5) setOpenState(previous => previous && ({ ...previous, anchor: { ...previous.anchor, y } }));
  }, [openState?.view, openState?.kindId, layoutKey]);
  const activeKind = openState?.view === 'values' ? visibleKinds.find(kind => kind.id === openState.kindId) : undefined;
  const activeEditing = activeKind && editing?.kindId === activeKind.id ? editing : null;
  const filteredKinds = visibleKinds.filter(kind => matches(search, [kind.label, kind.id, ...(kind.keywords ?? [])]));
  const showValueSearch = activeKind && (activeKind.searchable === 'always'
    || (activeKind.searchable !== 'never' && activeKind.options.length >= 10));
  const filteredOptions = activeKind ? activeKind.options.filter(option => matches(search, [option.label, option.value, ...(option.keywords ?? [])])) : [];
  const navKeys = openState?.view === 'kinds'
    ? ['search', ...filteredKinds.map(kind => `kind:${kind.id}`)]
    : activeKind
      ? [
          ...(showValueSearch ? ['search'] : []),
          ...(!search.trim() && activeKind.multi && activeKind.selectAllLabel && activeKind.options.some(option => !option.disabled) ? ['select-all'] : []),
          ...(!search.trim() && !activeKind.multi && activeKind.allLabel ? ['all-values'] : []),
          ...filteredOptions.map(option => `option:${option.value}`),
        ]
      : [];
  const selectedValues = new Set(activeEditing?.values ?? []);
  const selectableValues = activeKind?.options.filter(option => !option.disabled).map(option => option.value) ?? [];
  const selectedSelectable = selectableValues.filter(optionValue => selectedValues.has(optionValue));
  const allSelected = selectableValues.length > 0 && selectedSelectable.length === selectableValues.length;
  const someSelected = selectedSelectable.length > 0 && !allSelected;

  function chipContent(kind: NotionFilterKind, values: readonly string[]) {
    const text = conditionText(kind, values);
    return <>
      <span className="notion-filter-chip-icon" aria-hidden="true">{kind.icon ?? defaultKindIcon(kind)}</span>
      <span className="k">{kind.label}</span>
      {text && <span className="v">{text}</span>}
      <span className="notion-filter-chip-chevron" aria-hidden="true"><ChevronDownIcon /></span>
    </>;
  }

  return <div ref={rootRef} className={className ? `notion-filter ${className}` : 'notion-filter'}>
    <Button ref={triggerRef} className="btn btn-icon notion-filter-trigger" aria-label={t('pattern.filter.triggerAria')}
      title={t('pattern.filter.triggerAria')} aria-haspopup="dialog" aria-expanded={openState?.view === 'kinds' && openerRef.current.type === 'trigger'}
      disabled={disabled} onClick={event => toggleKinds({ type: 'trigger' }, event.currentTarget)}>
      <FunnelIcon />
    </Button>
    {showAdd && <div className="notion-filter-chips">
      {visibleEntries.map(entry => {
        const text = conditionText(entry.kind, entry.values);
        const chipTarget = { type: 'chip', kindId: entry.kind.id } as const;
        return <Button key={entry.kind.id}
          ref={element => {
            if (element) chipRefs.current.set(entry.kind.id, element);
            else chipRefs.current.delete(entry.kind.id);
          }}
          className="fchip notion-filter-chip" data-pending={entry.pending || undefined}
          aria-label={text
            ? t('pattern.filter.chipWithValueAria', { kind: entry.kind.label, value: text })
            : t('pattern.filter.chipAria', { kind: entry.kind.label })}
          aria-haspopup="dialog" aria-expanded={openState?.view === 'values' && openState.kindId === entry.kind.id}
          disabled={disabled} onClick={event => pressChip(entry.kind, event.currentTarget)}>
          {chipContent(entry.kind, entry.values)}
        </Button>;
      })}
      <Button ref={addRef} className="notion-filter-add" aria-label={t('pattern.filter.addAria')} title={t('pattern.filter.addAria')}
        aria-haspopup="dialog" aria-expanded={openState?.view === 'kinds' && openerRef.current.type === 'add'}
        disabled={disabled} onClick={event => toggleKinds({ type: 'add' }, event.currentTarget)}>
        <PlusIcon /><span className="notion-filter-add-label">{t('pattern.filter.add')}</span>
      </Button>
    </div>}
    {openState && <Popover ref={popoverRef} role="dialog"
      label={openState.view === 'kinds' ? t('pattern.filter.triggerAria') : activeKind?.label}
      anchor={openState.anchor} opener={resolveOpener} onClose={closePopover} dismissOutside={false} focusOnOpen={false}
      className="pop menu notion-filter-pop" onKeyDown={handlePopoverKeyDown}>
      {openState.view === 'kinds' && <>
        <Input ref={registerFocus('search')} data-filter-search data-filter-focus className="field notion-filter-search" value={search}
          placeholder={t('pattern.filter.search')} aria-label={t('pattern.filter.searchAria')}
          onChange={event => setSearch(event.currentTarget.value)} />
        <div className="pop-body notion-filter-body" role="listbox" aria-label={t('pattern.filter.kindsAria')}>
          {filteredKinds.map(kind => {
            const selected = committed.some(condition => condition.kind === kind.id);
            return <Button key={kind.id} ref={registerFocus(`kind:${kind.id}`)} data-filter-row data-filter-focus
              className="li notion-filter-row notion-filter-kind-row"
              role="option" aria-selected={selected} title={kind.label} onClick={event => chooseKind(kind, event.currentTarget)}>
              <span className="notion-filter-kind-icon" aria-hidden="true">{kind.icon ?? defaultKindIcon(kind)}</span>
              <span className="notion-filter-row-label">{kind.label}</span>
            </Button>;
          })}
        </div>
        {!filteredKinds.length && <div className="notion-filter-empty" role="status">{t('pattern.filter.noMatches')}</div>}
      </>}
      {openState.view === 'values' && activeKind && activeEditing && <>
        <div className="notion-filter-vhead">
          <span className="notion-filter-kind-icon" aria-hidden="true">{activeKind.icon ?? defaultKindIcon(activeKind)}</span>
          <span className="notion-filter-vtitle">{activeKind.label}</span>
          <Button className="btn btn-icon notion-filter-delete" aria-label={t('pattern.filter.deleteAria', { kind: activeKind.label })}
            title={t('pattern.filter.deleteAria', { kind: activeKind.label })} onClick={() => deleteKind(activeKind)}>
            <TrashIcon />
          </Button>
        </div>
        {showValueSearch && <Input ref={registerFocus('search')} data-filter-search data-filter-focus className="field notion-filter-search" value={search}
          placeholder={t('pattern.filter.search')} aria-label={t('pattern.filter.searchValuesAria', { kind: activeKind.label })}
          onChange={event => setSearch(event.currentTarget.value)} />}
        <div className="pop-body notion-filter-body" role={activeKind.multi ? 'group' : 'listbox'}
          aria-label={t('pattern.filter.valuesAria', { kind: activeKind.label })}>
          {!search.trim() && activeKind.multi && activeKind.selectAllLabel && selectableValues.length > 0 &&
            <label data-filter-row className="li notion-filter-row notion-filter-check-row" title={activeKind.selectAllLabel}>
              <Checkbox ref={registerFocus('select-all')} data-filter-focus checked={allSelected} indeterminate={someSelected}
                aria-label={activeKind.selectAllLabel} onChange={event => selectAll(activeKind, event.currentTarget.checked)} />
              <span className="notion-filter-row-label">{activeKind.selectAllLabel}</span>
            </label>}
          {!search.trim() && !activeKind.multi && activeKind.allLabel &&
            <Button ref={registerFocus('all-values')} data-filter-row data-filter-focus className="li notion-filter-row" role="option"
              aria-selected={!activeEditing.values.length} title={activeKind.allLabel}
              onClick={() => chooseSingle(activeKind, [])}>
              <span className="notion-filter-row-label">{activeKind.allLabel}</span>
            </Button>}
          {filteredOptions.map(option => {
            if (activeKind.multi) {
              return <label key={option.value} data-filter-row data-disabled={option.disabled || undefined}
                className="li notion-filter-row notion-filter-check-row" title={option.title ?? option.label}>
                {option.icon && <span className="notion-filter-kind-icon" aria-hidden="true">{option.icon}</span>}
                <Checkbox ref={registerFocus(`option:${option.value}`)} data-filter-focus checked={selectedValues.has(option.value)} disabled={option.disabled}
                  aria-label={option.label} onChange={event => toggleOption(activeKind, option.value, event.currentTarget.checked)} />
                <span className="notion-filter-row-label">{option.label}</span>
                {option.hint && <span className="notion-filter-hint">{option.hint}</span>}
              </label>;
            }
            return <Button key={option.value} ref={registerFocus(`option:${option.value}`)} data-filter-row data-filter-focus data-disabled={option.disabled || undefined}
              className="li notion-filter-row" role="option" aria-selected={selectedValues.has(option.value)}
              disabled={option.disabled} title={option.title ?? option.label}
              onClick={() => chooseSingle(activeKind, [option.value])}>
              {option.icon && <span className="notion-filter-kind-icon" aria-hidden="true">{option.icon}</span>}
              <span className="notion-filter-row-label">{option.label}</span>
              {option.hint && <span className="notion-filter-hint">{option.hint}</span>}
            </Button>;
          })}
        </div>
        {!filteredOptions.length && <div className="notion-filter-empty" role="status">{t('pattern.filter.noMatches')}</div>}
      </>}
    </Popover>}
  </div>;
}
