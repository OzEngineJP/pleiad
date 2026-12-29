import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../../../i18n.mjs';
import { agentName } from '../../../../agent-brands.mjs';
import { brandMark } from '../../../../context-tabs.mjs';
import { ensureLockTips, joinLockReasons, lockAriaLabel, lockReasonText, spokenLockReason } from '../../../../lock-tip.mjs';
import { useSettingScope } from '../../settings-scope';
import type { SettingScope } from '../../../patterns/ScopeHeaderBar';
import { SettingResetButton, type SettingReset } from '../../../patterns/SettingRow';
import { Button } from '../../../components/Button';
import { RunningMark } from '../../../components/RunningMark';
import { SaveResult, useSettingChanges } from '../../../patterns/SettingSave';
import { TriSwitch } from './controls';

/** プラグインの節が使う口。コマンドは今までの人の画面と同じもの（ゲートは変えない） */
export interface PluginsSource {
  requestFor?: (section: string) => PluginsSource['request'];
  request: (command: string, args?: Record<string, unknown>) => Promise<any>;
  subscribe?: (listener: (event: { type?: string; phase?: string; name?: string; message?: string }) => void) => () => void;
  openDelegation?: () => void;
  /** Claude のアカウントの面を、そのアカウント（usageLogin）の行から開く */
  openAccount?: (options: { usageLogin: string }) => void;
  subscribeBrands?: (listener: () => void) => () => void;
}

/** 保存の知らせを出しておく時間 */
const STATUS_MS = 6000;
/** 2 回押しの削除で、もう一度押すまで待つ時間 */
export const CONFIRM_MS = 3000;

/** プラグインの節の範囲（desktopSettings の instructions・skills と同じ並び） */
const PLUGIN_SCOPES: readonly SettingScope[] = ['account', 'host', 'folder'];

/** 帯で選んだ範囲を、書き込み先の層（この PC は place なし・フォルダーは絶対パス）にそろえる */
export function usePluginPlace() {
  const scope = useSettingScope();
  const isFolder = scope?.scope === 'folder';
  const folder = isFolder ? scope?.folder : undefined;
  return {
    /** 帯で選んだ範囲（account / host / folder） */
    scope: scope?.scope ?? 'host',
    /** 選べる範囲（上から）。行の ↺ を「親の値に戻す」か「既定値に戻す」かにする（scopedReset） */
    scopes: scope?.scopes ?? PLUGIN_SCOPES,
    isFolder,
    folder,
    /** フォルダーの範囲なのにフォルダーが 1 つも無い */
    noFolder: isFolder && !folder,
    /** 設定を書く場所。この PC は null */
    place: folder ?? null,
    /** 指示・Skills の表を読む場所。この PC は 'default' */
    docPlace: folder ?? 'default',
    cwd: folder,
  };
}
export type PluginPlace = ReturnType<typeof usePluginPlace>;

/**
 * 読み込み。範囲・設定の変更・ログインの結果で読み直す。古い読み込みの結果は捨てる。
 * 保存した側が呼ぶ reload() は、設定の変更の知らせ（保存が済んだ後に出る）で始まった読み込みが走っていれば、
 * それを待つだけにする（知らせと読み直しが重なっても、一覧の走査は 1 回で済む）。ほかの走っている読み込みは
 * 保存より前に始まったかもしれないので、それが終わった後にもう 1 回だけ読む（待っている呼び出しは全員同じ 1 回を待つ）。
 * 返り値は読めた値（失敗・捨てられたときは null）
 */
export function useLoad<T>(source: PluginsSource, load: () => Promise<T>, deps: readonly unknown[], enabled = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const ticket = useRef(0);
  const loader = useRef(load);
  loader.current = load;
  const running = useRef<Promise<T | null> | null>(null);
  const runningByEvent = useRef(false);
  const queued = useRef<Promise<T | null> | null>(null);
  const start = useCallback((byEvent: boolean): Promise<T | null> => {
    const mine = ++ticket.current;
    const job: Promise<T | null> = (async () => {
      try {
        const next = await loader.current();
        if (mine !== ticket.current) return null;
        setData(next); setError(null);
        return next;
      } catch (e) {
        if (mine === ticket.current) setError(e as Error);
        return null;
      }
    })();
    running.current = job;
    runningByEvent.current = byEvent;
    void job.finally(() => { if (running.current === job) running.current = null; });
    return job;
  }, []);
  const request = useCallback((byEvent: boolean): Promise<T | null> => {
    const current = running.current;
    if (!current) return start(byEvent);
    if (!byEvent && runningByEvent.current) return current;
    if (!queued.current) {
      const again: Promise<T | null> = current.then(() => {
        if (queued.current !== again) return null;
        queued.current = null;
        return start(false);
      });
      queued.current = again;
    }
    return queued.current;
  }, [start]);
  const { revision } = useSettingChanges();
  const reload = useCallback(() => request(false), [request]);
  useEffect(() => {
    running.current = null; queued.current = null;
    if (!enabled) { ticket.current += 1; setData(null); setError(null); return undefined; }
    void reload();
    return () => { ticket.current += 1; running.current = null; queued.current = null; };
  }, [enabled, reload, revision, ...deps]);
  useEffect(() => source.subscribe?.(event => {
    if (!enabled) return;
    if (event?.type === 'settingsChanged' || event?.type === 'claudeAccountsChanged'
      || (event?.type === 'mcpAuth' && (event.phase === 'done' || event.phase === 'error'))) void request(true);
  }), [source, request, enabled]);
  return { data, error, reload, setData };
}

/** 保存の知らせと失敗の理由（下の固定の位置に出す） */
export function useStatus() {
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const say = useCallback((text: string, failed = false) => {
    clearTimeout(timer.current);
    setMessage({ text, failed });
    if (!failed) timer.current = setTimeout(() => setMessage(null), STATUS_MS);
  }, []);
  const clear = useCallback(() => { clearTimeout(timer.current); setMessage(null); }, []);
  /** 操作を実行し、失敗したら理由を出す。成功したら知らせ（任意）を出す */
  const run = useCallback(async (action: () => Promise<string | void>) => {
    try {
      const text = await action();
      if (typeof text === 'string' && text) say(text); else clear();
      return true;
    } catch (e) {
      if ((e as { settingFailed?: boolean }).settingFailed) return false;
      say(t('context.saveFailed', { error: (e as Error).message }), true);
      return false;
    }
  }, [say, clear]);
  const node = message
    ? <p className={`cx-status${message.failed ? ' bad' : ''}`} role={message.failed ? 'alert' : 'status'}>{message.text}</p>
    : null;
  return { node, say, clear, run };
}

/** ブランドのロゴが後から届いたとき、描き直すための数 */
export function useBrands(source: PluginsSource) {
  const [, bump] = useState(0);
  useEffect(() => source.subscribeBrands?.(() => bump(n => n + 1)), [source]);
}

export function AgentMark({ agent }: { agent: string }) {
  const host = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const mark = brandMark(agent) as Node;
    host.current!.append(mark);
    return () => (mark as ChildNode).remove();
  }, [agent]);
  return <span ref={host} style={{ display: 'contents' }} />;
}

export function LockGlyph({ tip, pass }: { tip?: string | null; pass?: boolean }) {
  return <span className="lk" aria-hidden="true" data-tip={tip ?? undefined} data-tip-pass={pass && tip ? '' : undefined}>
    <svg viewBox="0 0 24 24"><rect x="5.5" y="10.5" width="13" height="9.5" rx="2" /><path d="M8.5 10.5V8a3.5 3.5 0 0 1 7 0v2.5" /></svg>
  </span>;
}

export type SwitchState = 'true' | 'mixed' | 'false';
export type SwitchNext = 'off' | 'restore' | 'on';

/**
 * 押した直後から保存と読み直しが終わるまでの「待ち」。プラグインの画面のトグル（行のスイッチ・エージェントの
 * アイコン）はすべてここを通る。待っている間は押した側がすぐ切り替わった見た目（optimistic）で回る印を出し、
 * 押せない。onToggle が返す Promise が終われば、本当の値（読み直した結果）に戻る。失敗しても、
 * 値は変わらないので元の位置に戻る（失敗の知らせは呼び出し側の useStatus().run が出す）。
 * onToggle が Promise を返さないときは待ちを出さない
 */
export function usePendingToggle<S>(onToggle: (() => unknown) | undefined, flipped: S, saveKey?: string) {
  const job = useSettingChanges().jobs.find(item => saveKey && item.row === saveKey);
  const [pending, setPending] = useState<{ value: S } | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const click = useCallback(() => {
    if (busy.current || !onToggle) return;
    const result = onToggle();
    if (!result || typeof (result as Promise<unknown>).then !== 'function') return;
    busy.current = true;
    setPending({ value: flipped });
    const done = () => { busy.current = false; if (alive.current) setPending(null); };
    (result as Promise<unknown>).then(done, done);
  }, [onToggle, flipped]);
  if (job?.error) return { pending: null, click: job.retry, error: job };
  if (job?.toggle) return { pending: { value: (typeof flipped === 'string' ? String(job.value) : job.value) as S }, click: job.toggle };
  return { pending, click };
}

/** 待っている間の、トグルの上の回る印（共通の RunningMark） */
function PendingMark() {
  return <RunningMark />;
}

/** 行の全体のスイッチ。一部だけオンなら横棒、押しても残る鍵つきのオンがあれば小さな鍵 */
export function WholeSwitch({ saveKey, state, next, name, fixed, fixedReason, disabledReason, onToggle }: {
  saveKey?: string; state: SwitchState; next: SwitchNext; name: string; fixed?: boolean; fixedReason?: string | null;
  disabledReason?: string | null; onToggle: () => void | Promise<unknown>;
}) {
  useEffect(() => { if (disabledReason || fixedReason) ensureLockTips(); }, [disabledReason, fixedReason]);
  const { pending, click, error } = usePendingToggle<SwitchState>(onToggle, next === 'off' ? 'false' : 'true', saveKey);
  const shown = pending ? pending.value : state;
  const stateText = t(`context.rowSwitch.state.${state}`);
  if (disabledReason) {
    return <TriSwitch state={state} aria-disabled="true"
      data-tip={disabledReason}
      aria-label={lockAriaLabel(t('context.rowSwitch.ariaState', { name, state: stateText }), disabledReason)}>
      {fixed && <LockGlyph />}
    </TriSwitch>;
  }
  return <><SaveResult job={error} /><TriSwitch state={shown} onClick={click} aria-busy={pending ? true : undefined} data-pending={pending ? '' : undefined}
    aria-label={t('context.rowSwitch.aria', { name, state: stateText, next: t(`context.rowSwitch.next.${next}`) })}>
    {pending && <PendingMark />}
    {fixed && !pending && <LockGlyph tip={fixedReason} pass />}
    {fixed && fixedReason && <span hidden>{spokenLockReason(fixedReason)}</span>}
  </TriSwitch></>;
}

export interface ChipCell {
  /** 押せるか。false なら鍵つき */
  locked?: boolean;
  on: boolean;
  /** 鍵の理由（無ければ reason から選ぶ） */
  tip?: string;
  reason?: string;
  mode?: string;
}

/** エージェントごとのアイコン（押すとそのエージェントで使う・使わない）。cell が null なら空き */
export function AgentChip({ saveKey, agent, cell, name, ariaLabelKey = 'context.matrix.agentAria', onToggle, mixed }: {
  saveKey?: string; agent: string; cell: ChipCell | null; name: string; ariaLabelKey?: string; onToggle?: () => void | Promise<unknown>; mixed?: boolean;
}) {
  const label = agentName(agent);
  useEffect(() => { if (cell?.locked) ensureLockTips(); }, [cell?.locked]);
  const { pending, click, error } = usePendingToggle<boolean>(onToggle, !cell?.on, saveKey && saveKey + '/' + agent);
  if (!cell) return <span className="cx-ag none" aria-hidden="true" />;
  const base = t(ariaLabelKey, { agent: label, name });
  if (cell.locked) {
    const reason = lockReasonText(label, { reason: cell.reason, mode: cell.mode ?? 'locked', tip: cell.tip });
    return <Button className={`cx-ag be-${agent}`} data-agent={agent} aria-pressed={cell.on} aria-disabled="true"
      data-tip={reason} aria-label={lockAriaLabel(base, reason)}>
      <AgentMark agent={agent} /><LockGlyph />
    </Button>;
  }
  return <><SaveResult job={error} /><Button className={`cx-ag be-${agent}`} data-agent={agent}
    aria-pressed={pending ? pending.value : mixed ? 'mixed' : cell.on}
    aria-busy={pending ? true : undefined} data-pending={pending ? '' : undefined}
    aria-label={base} title={label} onClick={onToggle ? click : undefined}>
    <AgentMark agent={agent} />
    {pending && <PendingMark />}
  </Button></>;
}

/**
 * 押せるアイコンが 1 つも無い（空きだけ）ときは empty の印を付ける。
 * 列が 1 つの表（クラウドのホストの Pleiad Agent だけ）は 1 列の幅にして、狭い画面ではマスを出さない（行のスイッチが同じことをする）。
 * split はマスと行のスイッチが食い違う行で、狭い画面でもマスを出す
 */
export function AgentStrip({ name, children, solo, split }: { name: string; children: ReactNode; solo?: boolean; split?: boolean }) {
  const empty = Children.toArray(children).every(child => isValidElement<{ cell?: unknown }>(child) && child.props.cell === null);
  const one = Children.count(children) === 1;
  return <div className={`cx-ags${empty ? ' empty' : ''}${one ? ' one' : ''}${solo || (one && !split) ? ' solo' : ''}`} role="group"
    aria-label={t('context.matrix.agentsAria', { name })}>{children}</div>;
}

/**
 * エージェント自身の設定の折りたたみ。各エージェントの設定ファイル・Claude のプラグイン・claude.ai のコネクターにあるもの。
 * ここで変えた入り切りは Pleiad の設定に残るので、変えたものが 1 つでもあれば、初めから開いておく（見えないまま効き続けない）
 */
export function AgentOwn({ note, count, autoOpen, children }: { note: string; count: number; autoOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState<boolean | null>(null);
  return <details className="cx-fold cx-agent-own" open={open ?? autoOpen} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{t('settings.plugins.agentOwn.title', { n: count })}</summary>
    <p className="cx-sub">{note}</p>
    <div className="cx-block">{children}</div>
  </details>;
}

/**
 * 受け継ぎの印と戻す。この範囲で変えた項目に付ける。
 * 戻すは設定の行と同じ ↺（SettingResetButton）。reset は scopedReset で作る（下の範囲は親の値に戻す、一番上だけ既定に戻す）
 */
export function ChangedMark({ reset }: { reset?: SettingReset }) {
  return <>
    <span className="cbadge changed">{t('context.scope.mark.changed')}</span>
    {reset && <SettingResetButton reset={reset} />}
  </>;
}

/** 行の下の段に出す「どこから受け継いだか」 */
export function inheritedFrom(from: string | null | undefined): string {
  return from ? t('context.scope.fromParent', { name: baseName(from) }) : t('settings.plugins.fromHost');
}

export const baseName = (path: string) => path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || path;

/** フォルダーが 1 つも無いとき、読み書きせずに出す案内 */
export function NoFolder() {
  return <p className="cx-empty">{t('settings.plugins.noFolder')}</p>;
}

export { joinLockReasons };

/** 読み込み中・失敗の表示 */
export function LoadState({ error, loading }: { error: Error | null; loading: boolean }) {
  if (error) return <p className="cx-note" role="alert">{t('context.loadFailed', { error: error.message })}</p>;
  if (loading) return <p className="cx-empty">{t('context.searchingDots')}</p>;
  return null;
}
