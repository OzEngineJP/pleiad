import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../../../../i18n.mjs';
import { ensureLockTips, joinLockReasons, lockAriaLabel, spokenLockReason } from '../../../../lock-tip.mjs';
import { useSettingScope } from '../../settings-scope';
import type { SettingScope } from '../../../patterns/ScopeHeaderBar';
import { LockGlyph, usePendingToggle } from '../../../patterns/AgentStrip';
import { SettingResetButton, type SettingReset } from '../../../patterns/SettingRow';
import { RunningMark } from '../../../components/RunningMark';
import { TriSwitch } from './controls';

/** プラグインの節が使う口。コマンドは今までの人の画面と同じもの（ゲートは変えない） */
export interface PluginsSource {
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
  const reload = useCallback(() => request(false), [request]);
  useEffect(() => {
    running.current = null; queued.current = null;
    if (!enabled) { ticket.current += 1; setData(null); setError(null); return undefined; }
    void reload();
    return () => { ticket.current += 1; running.current = null; queued.current = null; };
  }, [enabled, reload, ...deps]);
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

export type SwitchState = 'true' | 'mixed' | 'false';
export type SwitchNext = 'off' | 'restore' | 'on';

/** 行の全体のスイッチ。一部だけオンなら横棒、押しても残る鍵つきのオンがあれば小さな鍵 */
export function WholeSwitch({ state, next, name, fixed, fixedReason, disabledReason, onToggle }: {
  state: SwitchState; next: SwitchNext; name: string; fixed?: boolean; fixedReason?: string | null;
  disabledReason?: string | null; onToggle: () => void | Promise<unknown>;
}) {
  useEffect(() => { if (disabledReason || fixedReason) ensureLockTips(); }, [disabledReason, fixedReason]);
  const { pending, click } = usePendingToggle<SwitchState>(onToggle, next === 'off' ? 'false' : 'true');
  const shown = pending ? pending.value : state;
  const stateText = t(`context.rowSwitch.state.${state}`);
  if (disabledReason) {
    return <TriSwitch state={state} aria-disabled="true"
      data-tip={disabledReason}
      aria-label={lockAriaLabel(t('context.rowSwitch.ariaState', { name, state: stateText }), disabledReason)}>
      {fixed && <LockGlyph />}
    </TriSwitch>;
  }
  return <TriSwitch state={shown} onClick={click} aria-busy={pending ? true : undefined} data-pending={pending ? '' : undefined}
    aria-label={t('context.rowSwitch.aria', { name, state: stateText, next: t(`context.rowSwitch.next.${next}`) })}>
    {pending && <RunningMark />}
    {fixed && !pending && <LockGlyph tip={fixedReason} pass />}
    {fixed && fixedReason && <span hidden>{spokenLockReason(fixedReason)}</span>}
  </TriSwitch>;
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
export { AgentChip, AgentMark, AgentStrip, LockGlyph, usePendingToggle, type ChipCell } from '../../../patterns/AgentStrip';

/** 読み込み中・失敗の表示 */
export function LoadState({ error, loading }: { error: Error | null; loading: boolean }) {
  if (error) return <p className="cx-note" role="alert">{t('context.loadFailed', { error: error.message })}</p>;
  if (loading) return <p className="cx-empty">{t('context.searchingDots')}</p>;
  return null;
}
