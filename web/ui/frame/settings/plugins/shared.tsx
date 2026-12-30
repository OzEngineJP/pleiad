import { useCallback, useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { t } from '../../../../i18n.mjs';
import { ensureLockTips, joinLockReasons, lockAriaLabel, spokenLockReason } from '../../../../lock-tip.mjs';
import { useSettingScope } from '../../settings-scope';
import type { SettingScope } from '../../../patterns/ScopeHeaderBar';
import { LockGlyph, usePendingToggle } from '../../../patterns/AgentStrip';
import { SettingResetButton, type SettingReset } from '../../../patterns/SettingRow';
import { Button } from '../../../components/Button';
import { RunningMark } from '../../../components/RunningMark';
import { SaveErrors, useSettingChanges } from '../../../patterns/SettingSave';
import { TriSwitch } from './controls';
import './plugins.css';

/** プラグインの節が使う口。コマンドは今までの人の画面と同じもの（ゲートは変えない） */
export interface PluginsSource {
  /** タブごとの口。停止中のクラウドの変更の待ちを、タブごとに分けるのに使う */
  requestFor?: (section: string) => PluginsSource['request'];
  request: (command: string, args?: Record<string, unknown>) => Promise<any>;
  subscribe?: (listener: (event: { type?: string; phase?: string; name?: string; message?: string }) => void) => () => void;
  openDelegation?: () => void;
  /** Claude のアカウントの面を、そのアカウント（usageLogin）の行から開く */
  openAccount?: (options: { usageLogin: string }) => void;
  subscribeBrands?: (listener: () => void) => () => void;
}

/** 読み込み中の別の走査が終わるのを待つ回数と間隔 */
const BUSY_RETRIES = 15; // wait: 別の走査が終わるまでの再試行の回数
const BUSY_WAIT_MS = 200; // wait: 別の走査が終わるのを待つ 1 回の間隔

/** フォルダーを走査する読み取り（サーバーは接続ごとに 1 つずつ）。ほかの走査と重なって断られたら、終わるのを待って読み直す */
export async function requestScan(source: PluginsSource, command: string, args: Record<string, unknown>) {
  for (let attempt = 0; ; attempt += 1) {
    try { return await source.request(command, args); } catch (e) {
      if ((e as { code?: string }).code !== 'SCAN_BUSY' || attempt >= BUSY_RETRIES) throw e;
      await new Promise(resolve => setTimeout(resolve, BUSY_WAIT_MS));
    }
  }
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
    hostName: scope?.hostName,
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

export type SwitchState = 'true' | 'mixed' | 'false';
export type SwitchNext = 'off' | 'restore' | 'on';

/** 行の全体のスイッチ。一部だけオンなら横棒、押しても残る鍵つきのオンがあれば小さな鍵 */
export function WholeSwitch({ saveKey, state, next, name, fixed, fixedReason, disabledReason, onToggle }: {
  /** 停止中のクラウドで保存を待つ変更の名前（SettingRow の saveKey と同じ） */
  saveKey?: string; state: SwitchState; next: SwitchNext; name: string; fixed?: boolean; fixedReason?: string | null;
  disabledReason?: string | null; onToggle: () => void | Promise<unknown>;
}) {
  useEffect(() => { if (disabledReason || fixedReason) ensureLockTips(); }, [disabledReason, fixedReason]);
  const { pending, click } = usePendingToggle<SwitchState>(onToggle, next === 'off' ? 'false' : 'true', saveKey);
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

const GLYPH = {
  open: 'M9 5l7 7-7 7',
  up: 'm6 15 6-6 6 6',
  down: 'm6 9 6 6 6-6',
  add: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M18 6L6 18',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  key: 'M14.5 9.5a4.5 4.5 0 1 1-9 0 4.5 4.5 0 0 1 9 0zM13.5 12.5 21 20m-3-3 2-2',
} as const;

/** プラグインと秘密情報の、行と節の線のアイコン */
export function RowGlyph({ name }: { name: keyof typeof GLYPH }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={GLYPH[name]} /></svg>;
}

/**
 * プラグインの一覧の 1 行。名前（押すと中身が開く）と印、名前の下の 1 行、その右に操作・スイッチ・使うエージェントのアイコン（children）。
 * 名前の下の行や空いた所を押しても開く。開く中身が無い行（onToggle なし）は、名前だけを出す
 */
export function PluginRow({ name, open, onToggle, off, icon, marks, sub, strong, saveKey, className, children, ...data }: {
  name: string; open?: boolean; onToggle?: () => void; off?: boolean; icon?: ReactNode;
  /** 名前のすぐ右に置く札・出どころのロゴ・「変更」と ↺ */
  marks?: ReactNode;
  sub?: ReactNode;
  /** 名前の下の 1 行を強い字で出す（ログインが必要など、直すことがあるとき） */
  strong?: boolean;
  /** 停止中のクラウドで保存できなかった変更（行のスイッチとアイコン）を、名前の下に出すための名前 */
  saveKey?: string;
  className?: string;
  children?: ReactNode;
  'data-id'?: string; 'data-key'?: string; 'data-source'?: string; 'data-acct'?: string;
}) {
  const press = onToggle && ((event: MouseEvent) => {
    if (!(event.target instanceof Element && event.target.closest('button, a'))) onToggle();
  });
  return <div {...data} className={['cx-row', onToggle ? 'opens' : '', off ? 'off' : '', className ?? ''].filter(Boolean).join(' ')}>
    <span className="cx-open" onClick={press || undefined}>
      {icon}
      <span className="t">
        <span className="nl">
          {onToggle
            ? <Button className="cx-tog nm" aria-expanded={open} onClick={onToggle}><RowGlyph name="open" /><span>{name}</span></Button>
            : <span className="nm">{name}</span>}
          {marks}
        </span>
        {sub && <span className={strong ? 'p cx-strong' : 'p'}>{sub}</span>}
        <SaveErrors saveKey={saveKey} />
      </span>
    </span>
    {children}
  </div>;
}

/** 開いた欄の右上の × */
export function CloseButton({ onClick }: { onClick: () => void }) {
  return <Button className="tbtn plg-x" aria-label={t('settings.plugins.close')} title={t('settings.plugins.close')} onClick={onClick}><RowGlyph name="close" /></Button>;
}

/** 行の下にその場で出す確認（別のエージェントへ広げるとき・まとめて止まるとき） */
export function AskBox({ label, question, warnings, cancel, confirm, autoFocus, onCancel, onConfirm }: {
  label: string; question: ReactNode; warnings?: ReactNode; cancel?: string; confirm: string; autoFocus?: boolean; onCancel: () => void; onConfirm: () => void;
}) {
  return <div className={warnings ? 'cx-ask has-warns' : 'cx-ask'} role="group" aria-label={label}>
    <span className="q">{question}</span>
    {warnings}
    <Button className="tbtn weak" onClick={onCancel}>{cancel ?? t('mcp.cancel')}</Button>
    <Button className="btn btn-primary" autoFocus={autoFocus} onClick={onConfirm}>{confirm}</Button>
  </div>;
}

/** 一覧の下の「追加」 */
export function AddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <Button className="btn cx-add" onClick={onClick}><RowGlyph name="add" />{label}</Button>;
}

/** 節の中の折りたたみ（行と同じ高さの見出しを押すと、下に字下げで開く） */
export function Fold({ title, className, open, onToggle, children }: {
  title: string; className?: string; open: boolean; onToggle: (open: boolean) => void; children: ReactNode;
}) {
  return <details className={className ? `cx-fold ${className}` : 'cx-fold'} open={open} onToggle={e => onToggle(e.currentTarget.open)}>
    <summary>{title}<RowGlyph name="open" /></summary>
    <div className="cx-block">{children}</div>
  </details>;
}

/**
 * エージェント自身の設定の折りたたみ。各エージェントの設定ファイル・Claude のプラグイン・claude.ai のコネクターにあるもの。
 * ここで変えた入り切りは Pleiad の設定に残るので、変えたものが 1 つでもあれば、初めから開いておく（見えないまま効き続けない）
 */
export function AgentOwn({ note, count, autoOpen, children }: { note: string; count: number; autoOpen: boolean; children: ReactNode }) {
  const [open, setOpen] = useState<boolean | null>(null);
  return <Fold className="cx-agent-own" title={t('settings.plugins.agentOwn.title', { n: count })} open={open ?? autoOpen} onToggle={setOpen}>
    <p className="cx-sub">{note}</p>
    {children}
  </Fold>;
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

/** 受け継ぎ元の名前（戻した後の知らせ） */
export function inheritedFrom(from: string | null | undefined, hostName?: string): string {
  return from ? t('context.scope.fromParent', { name: baseName(from) }) : hostName ? t('settingsHost.fromHost', { name: hostName }) : t('settings.plugins.fromHost');
}

/** 行の下の段に出す受け継ぎ元。親のフォルダーから受け継いだときだけ出す（この PC からの分は、一覧の上の「この PC の設定」の 1 行で分かる） */
export const parentNote = (from: string | null | undefined): string => (from ? inheritedFrom(from) : '');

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
