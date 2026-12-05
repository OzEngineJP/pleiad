import { useRef, useState, type ReactNode } from 'react';
import { t } from '../../../../i18n.mjs';
import { agentName, rememberAgentNames } from '../../../../agent-brands.mjs';
import { freshAgents } from '../../../../context-matrix.mjs';
import { joinLockReasons, lockReasonText } from '../../../../lock-tip.mjs';
import { Button } from '../../../components/Button';
import {
  AgentChip, AgentStrip, ChangedMark, LoadState, NoFolder, WholeSwitch, inheritedFrom, useBrands, useLoad,
  type PluginPlace, type PluginsSource, type SwitchNext, type SwitchState,
} from './shared';

/** 読み込み中の別の走査が終わるのを待つ回数と間隔 */
const BUSY_RETRIES = 15; // wait: 別の走査が終わるまでの再試行の回数
const BUSY_WAIT_MS = 200; // wait: 別の走査が終わるのを待つ 1 回の間隔

type Cell = { on?: boolean; locked?: boolean; native?: boolean; mode?: string; tip?: string; reason?: string };
export type DocRow = {
  key: string; name: string; cells: Record<string, Cell>;
  anyOn?: boolean; rowMixed?: boolean; rowSwitchOn?: boolean; rowNextOn?: boolean; rowChangeableOn?: boolean;
  rowFixed?: boolean; rowLocked?: boolean; rowRestore?: string | null; changedHere?: boolean; from?: string | null;
  scope?: string; origins?: { source?: string; agent?: string }[]; rule?: { spread?: unknown[] };
};
export type DocGrid = { agents: string[]; rows: DocRow[]; labels?: Record<string, string> };
export type DocKind = 'instruction' | 'skill';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function loadGrid(source: PluginsSource, kind: DocKind, place: PluginPlace): Promise<DocGrid> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const grid = await source.request('docMatrix', { kind, ...(place.cwd ? { cwd: place.cwd } : {}), place: place.docPlace });
      rememberAgentNames(grid?.labels);
      return grid;
    } catch (e) {
      if ((e as { code?: string }).code !== 'SCAN_BUSY' || attempt >= BUSY_RETRIES) throw e;
      await sleep(BUSY_WAIT_MS);
    }
  }
}

/** 別のエージェントの設定から、まだ読んでいないエージェントへ広げるとき、行ごとに 1 回だけ確かめる */
function expandFrom(row: DocRow, cell: Cell): string | null {
  if (cell.on || cell.locked || cell.native) return null;
  if (row.scope === 'workspace' || row.key === '__workspace__') return null;
  if (row.rule?.spread?.length) return null;
  const origins = row.origins ?? [];
  if (!origins.length) return null;
  return origins.every(o => o.source === 'common') ? 'common' : (origins[0].agent ?? null);
}

/**
 * 渡している指示・Skills の行。名前ごとのスイッチと、エージェントごとのアイコン。
 * 保存したら読み直す（押した直後の見た目だけを先に変えることはしない）
 */
export function DocList({ source, kind, place, empty, run, onGrid, children }: {
  source: PluginsSource; kind: DocKind; place: PluginPlace; empty: string;
  run: (action: () => Promise<string | void>) => Promise<boolean>;
  onGrid?: (grid: DocGrid | null) => void;
  /** 一覧の末尾に置く追加の入口 */
  children?: ReactNode;
}) {
  useBrands(source);
  const { data, error, reload } = useLoad<DocGrid>(source, async () => {
    const grid = await loadGrid(source, kind, place);
    onGrid?.(grid);
    return grid;
  }, [kind, place.docPlace], !place.noFolder);
  const confirmed = useRef(new Set<string>());
  const [ask, setAsk] = useState<{ key: string; agent: string; from: string } | null>(null);
  if (place.noFolder) return <NoFolder />;
  if (!data) return <LoadState error={error} loading />;
  const args = (row: DocRow) => ({ kind, key: row.key, place: place.docPlace, ...(place.cwd ? { cwd: place.cwd } : {}) });
  const apply = (command: string, extra: Record<string, unknown>, before: DocGrid, row: DocRow) => run(async () => {
    await source.request(command, extra);
    const after = await loadGrid(source, kind, place);
    onGrid?.(after);
    await reload();
    const prev = before.rows.find(r => r.key === row.key);
    const fresh = freshAgents().some((a: string) => {
      const next = after.rows.find(r => r.key === row.key);
      return Boolean(prev?.cells?.[a]?.on) !== Boolean(next?.cells?.[a]?.on);
    });
    return t(fresh ? 'context.savedFresh' : 'context.saved');
  });
  const toggleCell = (row: DocRow, agent: string, now = false) => {
    const cell = row.cells[agent];
    if (!cell || cell.locked) return;
    const from = expandFrom(row, cell);
    const id = `${kind}:${row.key}`;
    if (!now && from && !confirmed.current.has(id)) { setAsk({ key: row.key, agent, from }); return; }
    if (now) confirmed.current.add(id);
    setAsk(null);
    void apply('setDocAgent', { ...args(row), agent, on: !cell.on }, data, row);
  };
  const toggleRow = (row: DocRow) => {
    if (row.rowLocked) return;
    setAsk(null);
    void apply('setDocRow', { kind, key: row.key, on: Boolean(row.rowNextOn), place: place.docPlace, ...(place.cwd ? { cwd: place.cwd } : {}) }, data, row);
  };
  const revert = (row: DocRow) => {
    if (!place.folder) return;
    const from = inheritedFrom(row.from);
    void run(async () => {
      await source.request('revertDocRows', { kind, keys: [row.key], place: place.folder });
      await reload();
      return t('context.scope.reverted', { from });
    });
  };
  return <div className="cx-list" role="group" aria-label={t(kind === 'skill' ? 'settings.nav.skills' : 'settings.nav.instructions')}>
    {data.rows.map(row => {
      const on = Boolean(row.anyOn);
      const state: SwitchState = row.rowMixed ? 'mixed' : row.rowSwitchOn ? 'true' : 'false';
      const next: SwitchNext = row.rowChangeableOn ? 'off' : row.rowRestore === 'was' ? 'restore' : 'on';
      const lockedReasons = data.agents
        .filter(a => row.cells[a]?.locked && row.cells[a]?.on)
        .map(a => lockReasonText(agentName(a), row.cells[a]));
      const asking = ask?.key === row.key ? ask : null;
      return <div key={row.key}>
        <div className={`cx-row ag${on ? '' : ' off'}`} data-key={row.key}>
          <span className="cx-open">
            <span className="t">
              <span className="nl">
                <span className="nm">{row.name}</span>
                {place.isFolder && row.changedHere && <ChangedMark name={row.name} parentName={row.from ? inheritedFrom(row.from) : null}
                  onRevert={() => revert(row)} />}
              </span>
              {place.isFolder && !row.changedHere && <span className="p">{inheritedFrom(row.from)}</span>}
            </span>
          </span>
          <WholeSwitch state={state} next={next} name={row.name} fixed={Boolean(row.rowFixed) && !row.rowChangeableOn}
            fixedReason={joinLockReasons(lockedReasons)}
            disabledReason={row.rowLocked ? (joinLockReasons(lockedReasons) ?? t('context.lockReason.own', { agent: '' })) : null}
            onToggle={() => toggleRow(row)} />
          <AgentStrip name={row.name}>
            {data.agents.map(a => {
              const cell = row.cells[a];
              if (!cell) return <AgentChip key={a} agent={a} cell={null} name={row.name} />;
              if (cell.locked) return <AgentChip key={a} agent={a} name={row.name}
                cell={{ locked: true, on: Boolean(cell.on), tip: cell.tip, reason: cell.reason, mode: cell.mode }} />;
              if (!on && !cell.on) return <AgentChip key={a} agent={a} cell={null} name={row.name} />;
              return <AgentChip key={a} agent={a} name={row.name} cell={{ on: Boolean(cell.on) }} onToggle={() => toggleCell(row, a)} />;
            })}
          </AgentStrip>
        </div>
        {asking && <div className="cx-ask" role="group"
          aria-label={t('context.matrix.askAria', { name: row.name, to: agentName(asking.agent) })}>
          <span className="q">{t('context.matrix.ask', {
            from: asking.from === 'common' ? t('context.matrix.originCommon') : agentName(asking.from),
            name: row.name, to: agentName(asking.agent),
          })}</span>
          <Button className="btn btn-primary" onClick={() => toggleCell(row, asking.agent, true)}>{t('context.matrix.confirm')}</Button>
          <Button className="btn" onClick={() => setAsk(null)}>{t('context.matrix.cancel')}</Button>
        </div>}
      </div>;
    })}
    {!data.rows.length && empty && <p className="cx-empty">{empty}</p>}
    {children}
  </div>;
}
