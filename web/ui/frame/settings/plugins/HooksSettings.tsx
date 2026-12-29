import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
import { scopedReset } from '../../../patterns/SettingRow';
import { useShows } from '../../../patterns/useShows';
// i18n-dynamic: hooks.matrix.runAria
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { freshAgents } from '../../../../context-matrix.mjs';
import { eventLabel, openHookSheet, peekHook } from '../../../../hooks-card.mjs';
import { openPleiadHookSheet, createPleiadHookDetails, reasonText, warnText } from '../../../../hooks-unify-ui.mjs';
import { joinLockReasons } from '../../../../lock-tip.mjs';
import {
  AgentChip, AgentOwn, AgentStrip, ChangedMark, LoadState, NoFolder, WholeSwitch, baseName, inheritedFrom, useBrands, useLoad, usePluginPlace, useStatus,
  type ChipCell, type PluginsSource, type SwitchNext, type SwitchState,
} from './shared';

type HookCell = {
  mode?: string; state?: string; reason?: string; detail?: string; reasons?: { code: string }[]; empty?: boolean;
  needsConfirm?: boolean; stopsDevinImports?: boolean; warnings?: { code: string; params?: Record<string, unknown> }[];
};
type HookRow = {
  key: string; kind?: string; group?: string; name?: string; command?: string; event?: string; matcher?: string | null; agent?: string;
  on?: boolean; rowMixed?: boolean; rowFixed?: boolean; rowChangeableOn?: boolean; rowNextOn?: boolean; rowRestore?: string;
  switchable?: boolean; switchLock?: { reason?: string; detail?: string; agent?: string; reasons?: { code: string }[] };
  switchConfirm?: { warnings?: { code: string; params?: Record<string, unknown> }[] };
  skipHere?: boolean; overridden?: boolean; from?: string | null; cells: Record<string, HookCell>;
  /** エージェント自身の設定にある Hook の行: 出どころの種類・プラグイン名・Skill 名・読み取りの定義の id */
  scope?: string; plugin?: string; skill?: string; scanIds?: string[];
};
type HookGrid = {
  agents: string[]; rows: HookRow[]; labels?: Record<string, string>; revision?: string; adopted?: boolean;
  orphans?: unknown[]; unreadable?: boolean; error?: string;
};
type PleiadHook = { id: string; name: string } & Record<string, unknown>;
type Ask = { key: string; agent: string | null; revert?: boolean };

const samePath = (a?: string | null, b?: string | null) => {
  const norm = (p?: string | null) => String(p ?? '').replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return norm(a) === norm(b);
};

// i18n-dynamic: hooks.matrix.tip.
/** 鍵の文。理由の細目に文があればそれ、渡せない（relay）なら理由つき、どれでもなければ共通の鍵の文に任せる（null） */
function hookTip({ reason, detail, agent, reasons }: { reason?: string; detail?: string; agent?: string; reasons?: { code: string }[] }) {
  const name = agent ? agentName(agent) : '';
  const key = `hooks.matrix.tip.${detail}`;
  if (detail === 'grokOwn' && reason === 'relay') return t('hooks.matrix.tip.grokOwnOther', { agent: name });
  const text = detail ? t(key, { agent: name }) : key;
  if (text !== key) return text;
  if (reason === 'relay') {
    const first = (reasons ?? []).find(r => r?.code === detail) ?? { code: detail ?? 'unsupportedAgent' };
    return t('hooks.matrix.tip.relay', { agent: name, why: reasonText(first) });
  }
  return null;
}

type CellView = { state: 'na' | 'hide' | 'lockon' | 'lockoff' | 'on' | 'off'; cell: (ChipCell & { note?: string }) | null };
/** セルの見え方。押せないエージェントは線、行が入っていなければ押せるセルは隠す */
function cellView(row: HookRow, agent: string): CellView {
  const cell = row.cells?.[agent];
  if (!cell || cell.mode === 'none') return { state: 'na', cell: null };
  if (cell.mode === 'locked') {
    const on = cell.state === 'on';
    if (!on && !row.on) return { state: 'hide', cell: null };
    const tip = hookTip({ reason: cell.reason, detail: cell.detail, agent, reasons: cell.reasons });
    return { state: on ? 'lockon' : 'lockoff', cell: { on, locked: true, reason: cell.reason, mode: 'locked', ...(tip ? { tip } : {}) } };
  }
  if (!row.on) return { state: 'hide', cell: null };
  if (cell.empty) return { state: cell.state === 'on' ? 'on' : 'off', cell: { on: cell.state === 'on', note: t('hooks.matrix.emptyHere') } };
  return { state: cell.state === 'on' ? 'on' : 'off', cell: { on: cell.state === 'on' } };
}

const rowName = (row: HookRow) => row.name || row.command || row.event || row.key;
function rowSub(row: HookRow) {
  const bits = [eventLabel(row.event)];
  if (row.matcher !== null && row.matcher !== undefined && row.matcher !== '') bits.push(t('hooks.row.matcher', { matcher: row.matcher }));
  return bits.join(' · ');
}

/** 旧画面の登録の詳細（定義の事実・渡し方・編集・削除）を、そのまま 1 つの場所に置く */
function PleiadHookDetails({ hook, source, run, onChanged }: {
  hook: PleiadHook; source: PluginsSource; run: (action: () => Promise<string | void>) => Promise<boolean>; onChanged: (saved: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // 描き直しのたびに詳細を作り直さないよう、最新の呼び出し先は ref 越しに渡す
  const latest = useRef({ run, onChanged });
  latest.current = { run, onChanged };
  useLayoutEffect(() => {
    const peek = createPleiadHookDetails(hook, {
      request: source.request,
      // 成功したら知らせを残す（何も返さないと run が直前の知らせを消す）
      work: (action: () => Promise<unknown>) => latest.current.run(async () => { await action(); return t('hooks.saved'); }),
      onChanged: async (_view: unknown, saved: boolean) => latest.current.onChanged(saved),
    }) as Node;
    host.current!.append(peek);
    return () => (peek as ChildNode).remove();
  }, [hook, source]);
  return <div ref={host} />;
}

type ScanEntry = Record<string, any> & { id: string; path: string; agent: string };
type ScanFile = { path: string; agent: string; status?: string; partial?: boolean; error?: string; allOff?: boolean; revision?: string };
type HookScan = { entries?: ScanEntry[]; files?: ScanFile[]; order?: string[] } | null;

/** 設定ファイルの場所を短く見せる（ホームは ~） */
const shortPath = (p: string) => String(p ?? '').replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/, '~').replace(/^\/(?:Users|home)\/[^/]+/, '~');

/** エージェントの設定にある Hook の中身（出どころ・定義・編集・削除）。旧画面と同じ部品を 1 つの場所に置く */
function OwnPeek({ entry, onEdit, onDelete, onToggle }: {
  entry: ScanEntry; onEdit: (e: ScanEntry) => void; onDelete: (e: ScanEntry) => void; onToggle: ((e: ScanEntry, enabled: boolean) => void) | null;
}) {
  const host = useRef<HTMLDivElement>(null);
  const latest = useRef({ onEdit, onDelete, onToggle });
  latest.current = { onEdit, onDelete, onToggle };
  useLayoutEffect(() => {
    const peek = (peekHook as unknown as (e: ScanEntry, o: Record<string, unknown>) => Node)(entry, {
      short: shortPath,
      onEdit: (e: ScanEntry) => latest.current.onEdit(e),
      onDelete: (e: ScanEntry) => latest.current.onDelete(e),
      // 有効のスイッチを持つのは、定義ごとの enabled を返す定義だけ（core/hooks-config.mjs。ほかのエージェントの行には無い）
      onToggle: typeof entry.enabled === 'boolean' && !entry.readOnly ? (e: ScanEntry, enabled: boolean) => latest.current.onToggle?.(e, enabled) : null,
    });
    host.current!.append(peek);
    return () => (peek as ChildNode).remove();
  }, [entry]);
  return <div ref={host} />;
}

/** 行の名前（名前つきの定義は名前、ほかはコマンド。hooks-card の rowName と同じ順） */
const ownRowName = (row: HookRow) => row.name || row.command || row.event || row.key;

/** Hooks。Pleiad に登録した Hook と、エージェント自身の設定にある Hook を、エージェントごとに実行するかどうかを決める */
export function HooksSettings({ source }: { source: PluginsSource }) {
  const shows = useShows();
  const place = usePluginPlace();
  const status = useStatus();
  useBrands(source);
  const confirmed = useRef(new Set<string>());
  const [ask, setAsk] = useState<Ask | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const { data, error, reload } = useLoad<{ grid: HookGrid; hookList: { hooks?: PleiadHook[] } | null; scan: HookScan }>(source, async () => {
    const [grid, hookList, scan] = await Promise.all([
      source.request('hooksMatrix', { ...(place.cwd ? { cwd: place.cwd } : {}), trust: false }),
      source.request('plyHooks', {}).catch(() => null),
      // 読むだけ（新しい場所を探さない）。読めなくても登録の Hook は出す
      source.request('scanHooks', { scope: 'user' }).catch(() => null),
    ]);
    rememberAgentNames(grid?.labels);
    return { grid, hookList, scan };
  }, [place.cwd, place.scope], !place.noFolder && place.scope !== 'account');
  if (place.noFolder) return <NoFolder />;
  if (place.scope === 'account') return <p className="cx-empty">{t('settings.plugins.accountUnsupported')}</p>;
  const brokenCode = (error as { code?: string } | null)?.code;
  const repairable = brokenCode === 'UNREADABLE' || brokenCode === 'HOOKS_BROKEN' || data?.grid?.unreadable;
  const repairBox = (message: string) => <p className="cx-note hk-broken" role="alert">
    <span>{message}</span>{' '}
    <Button className="btn" onClick={() => void status.run(async () => {
      const r = await source.request('repairPlyHooks', {});
      await reload();
      const file = r?.agentsBackup ?? r?.backup;
      return file ? t('context.repairedDocAgents', { file }) : t('hooks.matrix.repaired');
    })}>{t('context.repairDocAgents')}</Button>
  </p>;
  if (repairable && !data?.grid?.rows) return <>{repairBox(error?.message ?? '')}{status.node}</>;
  if (!data) return <LoadState error={error} loading />;
  const { grid, hookList, scan } = data;
  if (grid.unreadable) return <>{repairBox(grid.error ?? '')}{status.node}</>;

  const cwdArg = place.cwd ? { cwd: place.cwd } : {};
  const rows = grid.rows.filter(r => r.group === 'ply');
  const ownRows = grid.rows.filter(r => r.group === 'own' || r.group === 'admin');
  const find = (key: string) => grid.rows.find(r => r.key === key);

  const save = (remote: () => Promise<unknown>, fresh = false) => status.run(async () => {
    await remote();
    const before = grid;
    // 読み直しは 1 回だけ。読み直した結果をそのまま比べに使う
    const next = (await reload())?.grid;
    const changed = fresh && Boolean(next) && freshAgents().some((a: string) => before.rows.some(r => {
      const n = next!.rows.find((x: HookRow) => x.key === r.key);
      return n && (r.cells?.[a]?.state === 'on') !== (n.cells?.[a]?.state === 'on');
    }));
    return t(changed ? 'context.savedFresh' : 'context.saved');
  });

  const toggleCell = (row: HookRow, agent: string, now = false) => {
    const cell = row.cells[agent];
    if (!cell || cell.mode !== 'toggle') return;
    const on = cell.state !== 'on';
    const id = `${row.key}:${agent}`;
    if (!now && cell.needsConfirm && (cell.stopsDevinImports || (on && !confirmed.current.has(id)))) { setAsk({ key: row.key, agent }); return; }
    if (now && cell.needsConfirm) confirmed.current.add(id);
    setAsk(null);
    return save(() => source.request('setHookAgent', { key: row.key, agent, on, revision: grid.revision, ...cwdArg }));
  };
  const toggleRow = (row: HookRow, now = false) => {
    if (!now && row.switchConfirm) { setAsk({ key: row.key, agent: null }); return; }
    setAsk(null);
    if (row.skipHere && place.folder) {
      return save(() => source.request('setHookPlace', { place: place.folder, key: row.key, use: true, revision: grid.revision }), true);
    }
    return save(() => source.request('setHookRow', { key: row.key, on: Boolean(row.rowNextOn), revision: grid.revision, ...cwdArg }), true);
  };
  const revert = (row: HookRow, now = false) => {
    if (!place.folder) return;
    if (!now && row.skipHere && row.switchConfirm) { setAsk({ key: row.key, agent: null, revert: true }); return; }
    setAsk(null);
    const from = inheritedFrom(row.from);
    void status.run(async () => {
      await source.request('revertHookRow', { cwd: place.folder, key: row.key, revision: grid.revision });
      await reload();
      return t('context.scope.reverted', { from });
    });
  };
  const lockedReasons = (row: HookRow) => {
    const out: string[] = [];
    for (const a of grid.agents) {
      const v = cellView({ ...row, on: true }, a);
      if (v.state === 'lockon' && v.cell?.tip && !out.includes(v.cell.tip)) out.push(v.cell.tip);
    }
    return joinLockReasons(out);
  };
  const toggleOpen = (key: string) => setOpened(prev => { const next = new Set(prev); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const addHook = () => void openPleiadHookSheet({
    request: source.request,
    onSaved: async () => { status.say(t('hooks.saved')); await reload(); },
  });
  /** エージェントの設定ファイルの Hook を足す・直す・消すシートの口 */
  const sheetCtx = () => ({ request: source.request, scan, short: shortPath, onSaved: async () => { status.say(t('hooks.saved')); await reload(); } });
  const addOwnHook = () => void openHookSheet(sheetCtx(), {});
  /** Antigravity の有効（定義の名前ごと）を元のファイルへ書く */
  const toggleAgy = (e: ScanEntry, enabled: boolean) => {
    const file = scan?.files?.find(f => f.path === e.path);
    return status.run(async () => {
      const r = await source.request('saveHooks', { items: [{ op: 'enable', agent: e.agent, scope: e.scope, base: e.base, file: e.path, revision: file?.revision, loc: { name: e.name }, enabled }] });
      if (!r.results[0].ok) { await reload(); throw new Error(r.results[0].error); }
      await reload();
      return t('hooks.saved');
    });
  };

  const askBox = (row: HookRow, a: Ask) => {
    const cell = a.agent ? row.cells[a.agent] : null;
    const name = rowName(row);
    const stops = !a.agent || cell?.stopsDevinImports === true;
    const warnings = (!a.agent ? row.switchConfirm?.warnings : cell?.warnings) ?? [];
    const to = a.agent ? agentName(a.agent) : '';
    return <div className={`cx-ask${warnings.length ? ' has-warns' : ''}`} role="group"
      aria-label={stops ? t('hooks.matrix.askStopAria', { name }) : t('hooks.matrix.askAria', { name, to })}>
      <span className="q">{stops ? t('hooks.matrix.askStop') : t('hooks.matrix.ask', { from: 'Pleiad', to })}</span>
      {warnings.length > 0 && <ul className="hk-warns">{warnings.map((w, i) => <li key={`${w.code}${i}`}>{warnText(w)}</li>)}</ul>}
      <Button className="tbtn" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={() => setAsk(null)}>×</Button>
      <Button className="btn btn-primary" onClick={() => {
        if (a.revert) revert(row, true);
        else if (!a.agent) toggleRow(row, true);
        else toggleCell(row, a.agent, true);
      }}>{t('hooks.matrix.confirm')}</Button>
    </div>;
  };

  /** 読めなかったファイル・全体の停止。0 件と取り違えないよう一覧の上に出す */
  const fileNotes = () => <>
    {(scan?.files ?? []).filter(f => f.status === 'error' || f.partial).map(f => <p key={`n:${f.path}`} className="cx-note">
      <span className="cx-strong">{t(f.status === 'error' ? 'hooks.file.error' : 'hooks.file.partial', { agent: agentName(f.agent) })}</span>
      {` ${shortPath(f.path)} · ${f.error ?? ''}`}
    </p>)}
    {/* 全部オフの注記の文はファイルの種類ごと（Claude の disableAllHooks と Codex の hooks の止め方）。キーは hooks.file.allOff + エージェント名の頭を大文字にしたもの */}
    {(scan?.files ?? []).filter(f => f.allOff).map(f => <p key={`o:${f.path}`} className="cx-note">
      {t(`hooks.file.allOff${f.agent.charAt(0).toUpperCase()}${f.agent.slice(1)}`, { path: shortPath(f.path) })}
    </p>)}
  </>;

  const renderRow = (row: HookRow, own: boolean) => {
    const name = own ? ownRowName(row) : rowName(row);
    const hook = own ? undefined : hookList?.hooks?.find(h => h.id === row.key);
    const open = opened.has(row.key);
    const state: SwitchState = row.rowMixed ? 'mixed' : row.on ? 'true' : 'false';
    const next: SwitchNext = row.rowChangeableOn ? 'off' : row.rowRestore === 'was' ? 'restore' : 'on';
    const inherited = place.isFolder && !row.overridden && row.from && !samePath(row.from, place.folder);
    const entries = own ? (row.scanIds ?? []).map(id => scan?.entries?.find(e => e.id === id)).filter((e): e is ScanEntry => Boolean(e)) : [];
    const strip = grid.agents.map(a => {
      const v = cellView(row, a);
      if (v.state === 'na' || v.state === 'hide' || !v.cell) return <AgentChip key={a} agent={a} cell={null} name={name} />;
      const locked = v.state === 'lockon' || v.state === 'lockoff';
      return <AgentChip key={a} agent={a} name={name} ariaLabelKey="hooks.matrix.runAria" cell={v.cell}
        saveKey={row.key} onToggle={locked ? undefined : () => toggleCell(row, a)} />;
    });
    return <div key={row.key}>
      <div className={`cx-row ag${row.on ? '' : ' off'}`} data-key={row.key}>
        <span className="cx-open">
          <span className="t">
            <span className="nl">
              <Button className="cx-tog nm mono" aria-expanded={open} onClick={() => toggleOpen(row.key)}>{name}</Button>
              {row.group === 'admin' && <span className="cbadge">{t('hooks.scope.managed')}</span>}
              {own && row.group !== 'admin' && (row.scope === 'plugin' || row.scope === 'skill')
                && <span className="cbadge">{row.scope === 'plugin' && row.plugin ? row.plugin : t(row.scope === 'skill' ? 'hooks.scope.skill' : 'hooks.scope.plugin', { name: row.skill ?? '' })}</span>}
              {place.isFolder && row.overridden && <ChangedMark reset={scopedReset({
                changed: true, scope: place.scope, scopes: place.scopes, name,
                parentName: row.from ? baseName(row.from) : undefined, onReset: () => revert(row),
              })} />}
            </span>
            <span className="p">{[rowSub(row), inherited ? inheritedFrom(row.from) : null].filter(Boolean).join(' · ')}</span>
          </span>
        </span>
        <WholeSwitch state={state} next={next} name={name}
          fixed={Boolean(row.rowFixed) && !row.rowChangeableOn} fixedReason={lockedReasons(row)}
          disabledReason={row.switchable ? null
            : (hookTip(row.switchLock ?? {}) ?? t('context.lockReason.own', { agent: agentName(row.switchLock?.agent ?? row.agent ?? '') }))}
          saveKey={row.key} onToggle={() => toggleRow(row)} />
        <AgentStrip name={name} solo={row.group === 'admin' || Object.values(row.cells).filter(c => c.mode !== 'none').length === 1}>{strip}</AgentStrip>
      </div>
      {ask?.key === row.key && askBox(find(row.key) ?? row, ask)}
      {open && <div className="hk-details">
        {own
          ? <>
            {entries.map(e => <OwnPeek key={e.id} entry={e}
              onEdit={x => void openHookSheet(sheetCtx(), { entry: x })}
              onDelete={x => void openHookSheet(sheetCtx(), { entry: x, remove: true })}
              onToggle={toggleAgy} />)}
            {!entries.length && row.command && <p className="cx-sub hk-cmd">{row.command}</p>}
          </>
          : hook ? <PleiadHookDetails hook={hook} source={source} run={status.run} onChanged={saved => { if (saved) status.say(t('hooks.saved')); void reload(); }} />
            : row.command && <p className="cx-sub hk-cmd">{row.command}</p>}
      </div>}
    </div>;
  };
  const ownChanged = ownRows.some(r => r.overridden || !r.on || r.rowMixed);

  return <div className="cx-block">
    {grid.adopted === false && <p className="cx-note hk-adopt">{t('hooks.matrix.adopted')}</p>}
    {Boolean(grid.orphans?.length) && <p className="cx-note">{t('hooks.matrix.orphans', { n: grid.orphans!.length })}</p>}
    <div className="cx-list" role="group" aria-label={t('hooks.matrix.regAria')}>
      {rows.map(row => renderRow(row, false))}
      {!rows.length && <p className="cx-empty">{t('hooks.matrix.regEmpty')}</p>}
      {!place.isFolder && <Button className="cx-add" onClick={addHook}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('hooks.add')}
      </Button>}
    </div>
    {shows('hooks.agentOwn') && <AgentOwn count={ownRows.length} autoOpen={ownChanged} note={t('settings.plugins.agentOwn.noteHooks')}>
      {fileNotes()}
      <div className="cx-list" role="group" aria-label={t('hooks.matrix.userAria')}>
        {ownRows.map(row => renderRow(row, true))}
        {!ownRows.length && <p className="cx-empty">{t('context.scope.sec.nothing')}</p>}
        {scan && !place.isFolder && <Button className="cx-add" onClick={addOwnHook}>
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('hooks.scope.addUser')}
        </Button>}
      </div>
    </AgentOwn>}
    {status.node}
  </div>;
}
