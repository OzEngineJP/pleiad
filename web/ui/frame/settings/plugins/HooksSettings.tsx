import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { Button } from '../../../components/Button';
// i18n-dynamic: hooks.matrix.runAria
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { freshAgents } from '../../../../context-matrix.mjs';
import { eventLabel } from '../../../../hooks-card.mjs';
import { openPlyHookSheet, plyPeek, reasonText, warnText } from '../../../../hooks-unify-ui.mjs';
import { joinLockReasons } from '../../../../lock-tip.mjs';
import {
  AgentChip, AgentStrip, ChangedMark, LoadState, NoFolder, WholeSwitch, inheritedFrom, useBrands, useLoad, usePluginPlace, useStatus,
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
};
type HookGrid = {
  agents: string[]; rows: HookRow[]; labels?: Record<string, string>; revision?: string; adopted?: boolean;
  orphans?: unknown[]; unreadable?: boolean; error?: string;
};
type PlyHook = { id: string; name: string } & Record<string, unknown>;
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
function PlyPeek({ hook, source, run, onChanged }: {
  hook: PlyHook; source: PluginsSource; run: (action: () => Promise<string | void>) => Promise<boolean>; onChanged: (saved: boolean) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // 描き直しのたびに詳細を作り直さないよう、最新の呼び出し先は ref 越しに渡す
  const latest = useRef({ run, onChanged });
  latest.current = { run, onChanged };
  useLayoutEffect(() => {
    const peek = plyPeek(hook, {
      request: source.request,
      work: (action: () => Promise<unknown>) => latest.current.run(async () => { await action(); }),
      onChanged: async (_view: unknown, saved: boolean) => latest.current.onChanged(saved),
    }) as Node;
    host.current!.append(peek);
    return () => (peek as ChildNode).remove();
  }, [hook, source]);
  return <div ref={host} />;
}

/** Hooks。Pleiad に登録した Hook を、エージェントごとに実行するかどうかを決める */
export function HooksSettings({ source }: { source: PluginsSource }) {
  const place = usePluginPlace();
  const status = useStatus();
  useBrands(source);
  const confirmed = useRef(new Set<string>());
  const [ask, setAsk] = useState<Ask | null>(null);
  const [opened, setOpened] = useState<Set<string>>(new Set());
  const { data, error, reload } = useLoad<{ grid: HookGrid; ply: { hooks?: PlyHook[] } | null }>(source, async () => {
    const [grid, ply] = await Promise.all([
      source.request('hooksMatrix', { ...(place.cwd ? { cwd: place.cwd } : {}), trust: false }),
      source.request('plyHooks', {}).catch(() => null),
    ]);
    rememberAgentNames(grid?.labels);
    return { grid, ply };
  }, [place.cwd], !place.noFolder);
  if (place.noFolder) return <NoFolder />;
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
  const { grid, ply } = data;
  if (grid.unreadable) return <>{repairBox(grid.error ?? '')}{status.node}</>;

  const cwdArg = place.cwd ? { cwd: place.cwd } : {};
  const rows = grid.rows.filter(r => r.group === 'ply');
  const find = (key: string) => grid.rows.find(r => r.key === key);

  const save = (remote: () => Promise<unknown>, fresh = false) => status.run(async () => {
    await remote();
    const before = grid;
    const next = await source.request('hooksMatrix', { ...cwdArg, trust: false });
    await reload();
    const changed = fresh && freshAgents().some((a: string) => before.rows.some(r => {
      const n = next.rows.find((x: HookRow) => x.key === r.key);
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
    void save(() => source.request('setHookAgent', { key: row.key, agent, on, revision: grid.revision, ...cwdArg }));
  };
  const toggleRow = (row: HookRow, now = false) => {
    if (!now && row.switchConfirm) { setAsk({ key: row.key, agent: null }); return; }
    setAsk(null);
    if (row.skipHere && place.folder) {
      void save(() => source.request('setHookPlace', { place: place.folder, key: row.key, use: true, revision: grid.revision }), true);
      return;
    }
    void save(() => source.request('setHookRow', { key: row.key, on: Boolean(row.rowNextOn), revision: grid.revision, ...cwdArg }), true);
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
  const addHook = () => void openPlyHookSheet({
    request: source.request,
    onSaved: async () => { status.say(t('hooks.saved')); await reload(); },
  });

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
      <Button className="btn btn-primary" onClick={() => {
        if (a.revert) revert(row, true);
        else if (!a.agent) toggleRow(row, true);
        else toggleCell(row, a.agent, true);
      }}>{t('hooks.matrix.confirm')}</Button>
      <Button className="btn" onClick={() => setAsk(null)}>{t('context.matrix.cancel')}</Button>
    </div>;
  };

  return <div className="cx-block">
    {grid.adopted === false && <p className="cx-note hk-adopt">{t('hooks.matrix.adopted')}</p>}
    {Boolean(grid.orphans?.length) && <p className="cx-note">{t('hooks.matrix.orphans', { n: grid.orphans!.length })}</p>}
    <div className="cx-list" role="group" aria-label={t('hooks.matrix.regAria')}>
      {rows.map(row => {
        const name = rowName(row);
        const hook = ply?.hooks?.find(h => h.id === row.key);
        const open = opened.has(row.key);
        const state: SwitchState = row.rowMixed ? 'mixed' : row.on ? 'true' : 'false';
        const next: SwitchNext = row.rowChangeableOn ? 'off' : row.rowRestore === 'was' ? 'restore' : 'on';
        const inherited = place.isFolder && !row.overridden && row.from && !samePath(row.from, place.folder);
        const strip = grid.agents.map(a => {
          const v = cellView(row, a);
          if (v.state === 'na' || v.state === 'hide' || !v.cell) return <AgentChip key={a} agent={a} cell={null} name={name} />;
          const locked = v.state === 'lockon' || v.state === 'lockoff';
          return <AgentChip key={a} agent={a} name={name} ariaLabelKey="hooks.matrix.runAria" cell={v.cell}
            onToggle={locked ? undefined : () => toggleCell(row, a)} />;
        });
        return <div key={row.key}>
          <div className={`cx-row ag${row.on ? '' : ' off'}`} data-key={row.key}>
            <span className="cx-open">
              <span className="t">
                <span className="nl">
                  <Button className="cx-tog nm mono" aria-expanded={open} onClick={() => toggleOpen(row.key)}>{name}</Button>
                  {place.isFolder && row.overridden && <ChangedMark name={name} parentName={row.from ? inheritedFrom(row.from) : null}
                    onRevert={() => revert(row)} />}
                </span>
                <span className="p">{[rowSub(row), inherited ? inheritedFrom(row.from) : null].filter(Boolean).join(' · ')}</span>
              </span>
            </span>
            <WholeSwitch state={state} next={next} name={name}
              fixed={Boolean(row.rowFixed) && !row.rowChangeableOn} fixedReason={lockedReasons(row)}
              disabledReason={row.switchable ? null
                : (hookTip(row.switchLock ?? {}) ?? t('context.lockReason.own', { agent: agentName(row.switchLock?.agent ?? row.agent ?? '') }))}
              onToggle={() => toggleRow(row)} />
            <AgentStrip name={name}>{strip}</AgentStrip>
          </div>
          {ask?.key === row.key && askBox(find(row.key) ?? row, ask)}
          {open && <div className="hk-details">
            {hook ? <PlyPeek hook={hook} source={source} run={status.run} onChanged={saved => { if (saved) status.say(t('hooks.saved')); void reload(); }} />
              : row.command && <p className="cx-sub hk-cmd">{row.command}</p>}
          </div>}
        </div>;
      })}
      {!rows.length && <p className="cx-empty">{t('hooks.matrix.regEmpty')}</p>}
      {!place.isFolder && <Button className="cx-add" onClick={addHook}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>{t('hooks.add')}
      </Button>}
    </div>
    {status.node}
  </div>;
}
