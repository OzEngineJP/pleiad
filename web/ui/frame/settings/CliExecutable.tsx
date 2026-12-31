import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { copyOrNotify } from '../../../file-actions.mjs';
import { Button } from '../../components/Button';
import { Input } from '../../components/Input';
import type { MenuItem } from '../../components/Menu';
import { RunningMark } from '../../components/RunningMark';
import { SelectMenu } from '../../patterns/SelectMenu';
import { SettingRow } from '../../patterns/SettingRow';
import type { Translate } from '../types';

export type CliExecutable = {
  path: string; pathDisplay?: string; version?: string; prerelease?: boolean; source?: string;
  missing?: boolean; unreadable?: boolean;
};
export type CliSelectionStatus = {
  mode: 'auto' | 'custom' | 'env'; selected: string | null; envCommand: string | null; envName?: string | null;
  missingSelected?: boolean; unreadableSelected?: boolean; newerVersion?: string | null;
  automatic: CliExecutable | null; effective: CliExecutable | null; candidates: CliExecutable[];
  runningExecutable?: CliExecutable | CliExecutable[] | null; executableUpdate?: { available: boolean; unknown?: boolean } | null;
  runningConversations: number; pending: { path: string | null; automatic: boolean } | null;
  switching: boolean; selectable: boolean;
  /** 版の更新。無ければ何も出さない（古くない・環境変数で固定・更新の仕方が分からない） */
  update?: { state: 'ready' | 'running' | 'denied' | 'failed' | 'manual'; command: string | null } | null;
};
export type CliSelectionSource = {
  readonly status: CliSelectionStatus | null; readonly error: string; readonly hostName?: string;
  refresh: () => Promise<unknown>; select: (path: string | null) => Promise<CliSelectionStatus>;
  probe: (path: string) => Promise<CliExecutable & { exists?: boolean }>; switchNow: () => Promise<CliSelectionStatus>;
  update: () => Promise<void>;
};
type Backend = { id: string; label: string; shortLabel?: string | null };
type Tr = (key: string, values?: Record<string, string | number>) => string;

const FLASH_MS = 700; // wait: 版の入れ替わりを色の変化で見せる（CSS の agent-row-flash と同じ長さ）
const COPIED_MS = 2_000; // wait: 「コピーしました」を読める長さ（ほかのコマンドの行と同じ）
const CUSTOM_PROBE_MS = 600; // wait: パスの入力が止まってから確かめる

function sameExePath(a?: string | null, b?: string | null) {
  if (!a || !b) return false;
  const norm = (value: string) => value.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

const shownPath = (exe?: CliExecutable | null) => exe?.pathDisplay || exe?.path || '';

function preTag(version: string | undefined, tr: Tr) {
  const lower = String(version ?? '').toLowerCase();
  return lower.includes('alpha') ? tr('alpha') : lower.includes('beta') ? tr('beta') : tr('pre');
}

/** ［コピー］。押した直後だけ「コピーしました」になる。onCopy を渡すと、写したかどうか（copied）は呼ぶ側が持つ */
export function CopyButton({ text, copied, onCopy, t }: { text: string; copied?: boolean; onCopy?: () => void; t: Translate }) {
  const [own, setOwn] = useState(false);
  useEffect(() => {
    if (!own) return;
    const timer = setTimeout(() => setOwn(false), COPIED_MS);
    return () => clearTimeout(timer);
  }, [own]);
  const copy = onCopy ?? (async () => { if (await copyOrNotify(text)) setOwn(true); });
  return <Button className="btn" data-act="copy" onClick={event => { event.stopPropagation(); copy(); }}>
    {(onCopy ? copied : own) ? t('settings.agents.commandCopied') : t('settings.agents.copyCommand')}
  </Button>;
}

/** 人が打つコマンドと［コピー］ */
export function CommandLine({ command, copied, onCopy, t }: { command: string; copied?: boolean; onCopy?: () => void; t: Translate }) {
  return <div className="agent-command">
    <code>{command}</code>
    <CopyButton text={command} copied={copied} onCopy={onCopy} t={t} />
  </div>;
}

/**
 * エージェントの実行ファイルの状態。行（版・新しい版・更新）と、開いた中の選択の両方が同じ値を見る。
 * 実行ファイルを選べないエージェントでは status が null のまま
 */
export function useCliExecutable(cli: CliSelectionSource | undefined, backend: Backend, toUpdate: boolean, t: Translate) {
  // i18n-dynamic: ui:cliSelection.
  const status = cli?.status ?? null;
  const tr: Tr = (key, values = {}) => t(`cliSelection.${key}`, { agent: backend.shortLabel ?? backend.label, env: status?.envName ?? '', ...values });
  const [flash, setFlash] = useState(false);
  const previous = useRef('');
  useEffect(() => { if (cli && !cli.status) void cli.refresh(); }, [cli]);
  const effectiveKey = status?.effective ? `${status.effective.path}\n${status.effective.version ?? ''}` : '';
  useEffect(() => {
    if (!effectiveKey) return;
    const changed = previous.current && previous.current !== effectiveKey;
    previous.current = effectiveKey;
    if (!changed) return;
    setFlash(true);
    const timer = setTimeout(() => setFlash(false), FLASH_MS);
    return () => clearTimeout(timer);
  }, [effectiveKey]);

  const update = status?.update ?? null;
  const updateFailed = update?.state === 'denied' || update?.state === 'failed';
  const canUpdate = update?.state === 'ready' || updateFailed;
  const updateButton = useRef<HTMLButtonElement>(null);
  const arrived = useRef(false);
  // 状態が後から届いても、［更新］が出たところで 1 回だけ焦点を置く
  useEffect(() => {
    if (!toUpdate || arrived.current || !updateButton.current) return;
    arrived.current = true;
    updateButton.current.focus({ preventScroll: true });
  }, [toUpdate, canUpdate]);

  const effective = status?.effective ?? null;
  const runningExe = Array.isArray(status?.runningExecutable) ? status.runningExecutable[0] ?? null : status?.runningExecutable ?? null;
  const differs = Boolean(runningExe && effective
    && (runningExe.version && effective.version ? runningExe.version !== effective.version : !sameExePath(runningExe.path, effective.path)));
  const shown = runningExe ?? effective;
  return {
    cli, status, tr, flash, update, updateFailed, canUpdate, updateButton, effective,
    updating: update?.state === 'running',
    /** 今動いているもの。無ければ次に使うもの */
    shown,
    /** その版。動いているものの版が分からなくても、次に使うものと同じファイルなら、そちらの版 */
    version: shown?.version || (sameExePath(shown?.path, effective?.path) && effective?.version) || '',
    // 切り替え待ちの間は、待っている知らせが版の違いも伝える
    runningVersion: differs && !status?.pending ? runningExe?.version ?? '' : null,
    newer: status?.newerVersion && effective?.version && status.newerVersion !== effective.version ? status.newerVersion : null,
  };
}
export type CliExecutableState = ReturnType<typeof useCliExecutable>;

/** 切り替え待ちの知らせ（行のすぐ下。閉じたままでも見える）。動いている会話があれば、中断して今すぐ替えられる */
export function CliPending({ exe }: { exe: CliExecutableState }) {
  const { cli, status, tr } = exe;
  const [confirming, setConfirming] = useState(false);
  const pending = status?.pending ?? null;
  useEffect(() => { if (!pending) setConfirming(false); }, [pending]);
  if (!cli || !status || !pending) return null;
  const count = status.runningConversations ?? 0;
  const next = pending.automatic ? status.automatic : status.candidates.find(row => sameExePath(row.path, pending.path)) ?? null;
  return <>
    <div className="agent-note" data-note="pending">
      <div className="agent-note-text">
        <span>{tr('pendingTitle', { version: next?.version || shownPath(next) || pending.path || '' })}</span>
        <small className="agent-strong">{status.switching ? <><RunningMark />{tr('switchingAria')}</>
          : count > 0 ? tr('pendingNote', { count }) : tr('pendingAria')}</small>
      </div>
      {count > 0 && <Button className="btn btn-quiet" data-act="switch-now" disabled={status.switching} onClick={() => setConfirming(true)}>{tr('switchNow')}</Button>}
    </div>
    {confirming && count > 0 && <div className="mp-confirm" role="group" aria-label={tr('switchNow')}
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); setConfirming(false); } }}>
      <p>{tr('confirm', { count })}</p>
      <div className="mp-card-actions">
        <Button className="btn" data-act="cancel-switch" onClick={() => setConfirming(false)}>{tr('cancel')}</Button>
        <Button className="btn btn-primary" data-act="do-switch" onClick={() => { setConfirming(false); void cli.switchNow().catch(() => {}); }}>{tr('confirmGo')}</Button>
      </div>
    </div>}
  </>;
}

/** 開いた中の「実行ファイル」の行。自動・見つけた候補・指定したパスを 1 つの選択にまとめる */
export function CliExecutableRow({ exe, fallbackPath, title, t }: { exe: CliExecutableState; fallbackPath?: string; title?: string; t: Translate }) {
  const { cli, status, tr } = exe;
  const [editing, setEditing] = useState(false);
  const [custom, setCustom] = useState('');
  const [touched, setTouched] = useState(false);
  const [inputProbe, setProbe] = useState<{ state: 'checking' | 'ok' | 'missing' | 'unreadable'; version?: string } | null>(null);
  const seq = useRef(0);
  const button = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => { if (editing) input.current?.focus({ preventScroll: true }); }, [editing]);

  const missing = status?.missingSelected === true;
  const unreadable = !missing && status?.unreadableSelected === true;
  // 選択済みのパスはサーバーの最新の版を使う。入れ替え中に再検査・再選択しない
  const selected = touched && status?.mode === 'custom' && sameExePath(custom.trim(), status.selected);
  const probe: typeof inputProbe = selected
    ? { state: unreadable ? 'unreadable' : 'ok', version: status.effective?.version } : inputProbe;
  useEffect(() => {
    const value = custom.trim();
    const mine = ++seq.current;
    if (selected || !cli || !editing || !touched || !value) { setProbe(null); return; }
    setProbe({ state: 'checking' });
    const timer = setTimeout(() => {
      void cli.probe(value).then(async row => {
        if (seq.current !== mine) return;
        const state = row.exists === false ? 'missing' : row.unreadable ? 'unreadable' : 'ok';
        setProbe({ state, version: row.version });
        // 使えるパス（版が読めなくても、警告つきで使える）なら、そのまま選ぶ。見つからないものは選ばない
        if (state !== 'missing') await cli.select(row.path).catch(() => {});
      }).catch(() => { if (seq.current === mine) setProbe({ state: 'missing' }); });
    }, CUSTOM_PROBE_MS);
    return () => clearTimeout(timer);
  }, [custom, editing, touched, cli, selected]);

  const path = missing ? status?.selected ?? '' : shownPath(exe.shown) || fallbackPath || '';
  const pathNode = path ? <span className="agent-path" title={title ?? (missing ? undefined : exe.effective?.path || path)}>{path}</span> : null;
  const locked = Boolean(status && !status.selectable);
  let description: ReactNode = pathNode;
  if (missing) {
    // 文の中のパスだけ等幅で出す
    const around = (key: string, node: ReactNode) => { const [before, after] = tr(key, { path: '\u0000' }).split('\u0000'); return <>{before}{node}{after}</>; };
    const instead = shownPath(exe.shown);
    description = <>{around('missingPath', pathNode)}{instead && <><br />{around('insteadPath', <span className="agent-path">{instead}</span>)}</>}</>;
  } else if (unreadable) description = <>{pathNode} · {tr('unreadable')}</>;
  else if (locked) description = <>{pathNode}{pathNode && <br />}{tr('envOverride')}</>;

  const listed = status?.selected ? status.candidates.find(row => sameExePath(row.path, status.selected)) : undefined;
  const automatic = status?.automatic?.version ? tr('autoVersion', { version: status.automatic.version }) : tr('auto');
  const current = missing ? tr('reselect') : !status || status.mode === 'auto' ? automatic
    : (listed ?? exe.effective)?.version || tr('customPath');
  const pendingKey = !status?.pending ? null : status.pending.automatic ? 'auto' : status.pending.path;
  const waiting = (key: string | null) => key === null ? pendingKey === 'auto'
    : sameExePath(pendingKey, key) || (pendingKey === 'auto' && sameExePath(key, status?.automatic?.path));
  const close = () => { setEditing(false); setTouched(false); };
  const choose = (next: string | null) => { close(); void cli?.select(next).catch(() => {}); };
  const note = (...parts: (string | false | null | undefined)[]) => parts.filter(Boolean).join(' · ');

  function items(): MenuItem[] {
    if (!cli || !status) return [];
    const unlisted = status.mode === 'custom' && !listed;
    return [
      { key: 'auto', label: automatic, radio: true, checked: status.mode === 'auto', note: note(waiting(null) && tr('pendingBadge'), tr('autoNote'), shownPath(status.automatic)), onClick: () => choose(null) },
      ...status.candidates.map(row => ({
        key: row.path, label: row.version || shownPath(row), radio: true, checked: listed === row,
        // i18n-dynamic: ui:cliSelection.source.
        note: note(waiting(row.path) ? tr('pendingBadge') : sameExePath(row.path, status.effective?.path) && tr('inUse'), row.prerelease && preTag(row.version, tr), row.unreadable && tr('unreadable'),
          tr(`source.${row.source || 'other'}`), shownPath(row)),
        onClick: () => choose(row.path),
      })),
      ...(unlisted && !missing ? [{ key: 'custom', label: current, radio: true, checked: true, note: note(tr('customPath'), status.selected), onClick: close }] : []),
      { sep: true },
      { key: 'edit', label: tr('custom'), onClick: () => { setCustom(unlisted ? status.selected ?? '' : ''); setTouched(false); setEditing(true); } },
    ];
  }

  return <>
    <SettingRow item="agents.executable" unlisted label={t('cliSelection.executable')} description={description} strong={missing || unreadable} wide locked={locked} className="agent-exe">
      {status && !locked && <SelectMenu label={tr('aria')} value={current} items={items} disabled={status.switching} buttonRef={button} />}
    </SettingRow>
    {editing && status && <div className="agent-exe-path">
      <span className="agent-exe-input">
        <Input ref={input} type="text" spellCheck={false} autoComplete="off" aria-label={tr('pathAria')} placeholder={status.automatic?.path}
          value={custom} disabled={locked || status.switching} aria-invalid={probe?.state === 'missing' || undefined}
          onChange={event => { setTouched(true); setCustom(event.target.value); }}
          onKeyDown={event => {
            if (event.key !== 'Escape' || event.nativeEvent.isComposing) return;
            event.preventDefault(); event.stopPropagation(); close(); button.current?.focus({ preventScroll: true });
          }} />
        {probe?.state === 'checking' && <RunningMark title={tr('checkingAria')} />}
      </span>
      {probe && probe.state !== 'checking' && <small role="status" className={probe.state === 'ok' ? undefined : 'agent-strong'}>
        {probe.state === 'ok' ? probe.version : probe.state === 'missing' ? tr('missing') : tr('unreadable')}</small>}
    </div>}
  </>;
}
