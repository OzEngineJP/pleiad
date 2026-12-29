import { Children, isValidElement, useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { agentName } from '../../agent-brands.mjs';
import { brandMark } from '../../context-tabs.mjs';
import { t } from '../../i18n.mjs';
import { ensureLockTips, lockAriaLabel, lockReasonText } from '../../lock-tip.mjs';
import { Button } from '../components/Button';
import { RunningMark } from '../components/RunningMark';
import { useSettingChanges } from './SettingSave';

// エージェントをアイコンで選ぶ並び（プラグインの一覧・自動の圧縮・シェルの行）。見た目は web/context.css の .cx-ags / .cx-ag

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

/**
 * 押した直後から保存と読み直しが終わるまでの「待ち」。プラグインの画面のトグル（行のスイッチ・エージェントの
 * アイコン）はすべてここを通る。待っている間は押した側がすぐ切り替わった見た目（optimistic）で回る印を出し、
 * 押せない。onToggle が返す Promise が終われば、本当の値（読み直した結果）に戻る。失敗しても、
 * 値は変わらないので元の位置に戻る（失敗の知らせは呼び出し側の useStatus().run が出す）。
 * onToggle が Promise を返さないときは待ちを出さない。
 * クラウドが止まっている間の変更（saveKey の名前で待つもの）は、画面を離れて戻っても待ちのまま出し、待っている間も押して選び直せる
 * （onToggle に選び直した値を渡す）。保存に失敗していたら、押すと送り直す（理由は行が出す）
 */
export function usePendingToggle<S>(onToggle: ((next?: boolean) => unknown) | undefined, flipped: S, saveKey?: string): { pending: { value: S } | null; click: () => void } {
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
  if (job?.error) return { pending: null, click: job.retry };
  if (job && typeof job.value === 'boolean') {
    const { value } = job;
    return { pending: { value: (typeof flipped === 'string' ? String(value) : value) as S }, click: job.toggle ?? (() => void onToggle?.(!value)) };
  }
  return { pending, click };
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
export function AgentChip({ agent, cell, name, ariaLabelKey = 'context.matrix.agentAria', saveKey, onToggle, mixed }: {
  agent: string; cell: ChipCell | null; name: string; ariaLabelKey?: string;
  /** 停止中のクラウドで保存を待つ変更の名前（SettingRow の saveKey と同じ） */
  saveKey?: string;
  onToggle?: (next?: boolean) => void | Promise<unknown>; mixed?: boolean;
}) {
  const label = agentName(agent);
  useEffect(() => { if (cell?.locked) ensureLockTips(); }, [cell?.locked]);
  const { pending, click } = usePendingToggle<boolean>(onToggle, !cell?.on, saveKey);
  if (!cell) return <span className="cx-ag none" aria-hidden="true" />;
  const base = t(ariaLabelKey, { agent: label, name });
  if (cell.locked) {
    const reason = lockReasonText(label, { reason: cell.reason, mode: cell.mode ?? 'locked', tip: cell.tip });
    return <Button className={`cx-ag be-${agent}`} data-agent={agent} aria-pressed={cell.on} aria-disabled="true"
      data-tip={reason} aria-label={lockAriaLabel(base, reason)}>
      <AgentMark agent={agent} /><LockGlyph />
    </Button>;
  }
  return <Button className={`cx-ag be-${agent}`} data-agent={agent}
    aria-pressed={pending ? pending.value : mixed ? 'mixed' : cell.on}
    aria-busy={pending ? true : undefined} data-pending={pending ? '' : undefined}
    aria-label={base} title={label} onClick={onToggle ? click : undefined}>
    <AgentMark agent={agent} />
    {pending && <RunningMark />}
  </Button>;
}

/**
 * 押せるアイコンが 1 つも無い（空きだけ）ときは empty の印を付ける。読み上げ名は name から作る（文をそのまま出すときは label）。
 * 列が 1 つの表（クラウドのホストの Pleiad Agent だけ）は、狭い画面ではマスを出さない（行のスイッチが同じことをする）。
 * split（マスと行のスイッチが食い違う行）と label（行のスイッチが無い、マスだけの行）は、1 つでも狭い画面に出す
 */
export function AgentStrip({ name = '', label, children, solo, split }: { name?: string; label?: string; children: ReactNode; solo?: boolean; split?: boolean }) {
  const empty = Children.toArray(children).every(child => isValidElement<{ cell?: unknown }>(child) && child.props.cell === null);
  const one = Children.count(children) === 1;
  return <div className={`cx-ags${empty ? ' empty' : ''}${one ? ' one' : ''}${solo || (one && !split && !label) ? ' solo' : ''}`} role="group"
    aria-label={label ?? t('context.matrix.agentsAria', { name })}>{children}</div>;
}
