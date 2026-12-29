import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { t } from '../../i18n.mjs';
import { ensureLockTips } from '../../lock-tip.mjs';
import { Button } from '../components/Button';
import { Checkbox } from '../components/Checkbox';
import { Radio } from '../components/Input';
import { RunningMark } from '../components/RunningMark';
import './patterns.css';

export type HostPickerItem = {
  cloud?: boolean;
  id: string;
  name: string;
  status: string;
  state?: string;
  /** オフラインや承認待ちなどメインとして選べないとき false。既定は true。 */
  available?: boolean;
  /** 利用権なし・bot の制限など許可されていないとき false。既定は true。 */
  permitted?: boolean;
  /** 使えない理由の吹き出し（.cx-tip。ホバー・焦点・タップで出す）。 */
  tip?: string;
  /** 使えない行の右の欄に置く入口（例: 組織に「つなぐ」）。ある行は「子にも許可」のチェックの代わりにこれを出す。 */
  connect?: { label: string; aria: string };
  /** 組織に追加した PC の持ち主の表示名。 */
  ownerName?: string;
  /** 選んだあとの経過（接続中・許可待ち・失敗の理由）。行の下に折り返して出し、読み上げる。 */
  note?: string;
};

export type HostPickerListProps = {
  /** 選ぶとすぐに会話を作るメニューでは、矢印は移動だけにする。 */
  actionMenu?: boolean;
  hosts: readonly HostPickerItem[];
  mainHostId: string;
  childHostIds: readonly string[];
  onSelectMain?: (hostId: string) => void;
  /** 無ければ「子にも許可」の列を出さない。 */
  onToggleChildHost?: (hostId: string, allowed: boolean) => void;
  /** 行の connect を押した。 */
  onConnect?: (hostId: string) => void;
  /** 会話開始後などでメインを変更できないとき true。 */
  mainFixed?: boolean;
  /** bot スレッドのようにメインが完全固定でラジオを出さないとき true。 */
  mainLocked?: boolean;
  /** 子にも許可のチェックボックスを無効にするとき true。 */
  childDisabled?: boolean;
  /** メイン固定・利用不可などの補足文。 */
  explanation?: string;
  /** 制御モードでの開閉状態。 */
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** 閉じた 1 行サマリーに添える追加の注記（例: 既定値）。 */
  summaryNote?: string;
  className?: string;
};

export function HostIcon({ cloud }: { cloud?: boolean }) {
  if (cloud) return <svg className="i" width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.3">
    <path d="M1.5 2.5h13v4h-13zM1.5 9.5h13v4h-13zM4 4v1m0 6v1" />
  </svg>;
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
    <rect x="1.75" y="2.5" width="12.5" height="8.5" rx="1.2" />
    <path d="M6 14h4M8 11v3" />
  </svg>;
}

function ChevronRightIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 7l5 5-5 5" />
  </svg>;
}

function ChevronLeftIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="m14 6-6 6 6 6" />
  </svg>;
}

export function HostPickerList({
  hosts,
  mainHostId,
  childHostIds,
  onSelectMain,
  onToggleChildHost,
  onConnect,
  actionMenu = false,
  mainFixed = false,
  mainLocked = false,
  childDisabled = false,
  explanation,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  summaryNote,
  className,
}: HostPickerListProps) {
  const baseId = useId();
  const radioName = `${baseId}-main`;
  const noteId = `${baseId}-note`;
  const summaryRef = useRef<HTMLButtonElement>(null);
  const backRef = useRef<HTMLButtonElement>(null);
  const previousOpen = useRef<boolean>(controlledOpen ?? defaultOpen);
  const restoreSummaryFocus = useRef(false);

  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isOpen = controlledOpen ?? uncontrolledOpen;

  function setOpen(next: boolean, restore = false) {
    restoreSummaryFocus.current = !next && restore;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }

  useLayoutEffect(() => {
    const wasOpen = previousOpen.current;
    previousOpen.current = isOpen;
    if (!wasOpen && isOpen) {
      backRef.current?.focus({ preventScroll: true });
    } else if (wasOpen && !isOpen && restoreSummaryFocus.current) {
      restoreSummaryFocus.current = false;
      summaryRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  const tipped = hosts.some(item => item.tip);
  useEffect(() => { if (tipped) ensureLockTips(); }, [tipped]);

  const childSet = new Set(childHostIds);
  const mainHost = hosts.find(item => item.id === mainHostId) ?? hosts[0];
  const mainPermitted = mainHost ? mainHost.permitted !== false : true;
  const additionalCount = hosts.filter(
    item => item.id !== mainHostId && item.permitted !== false && childSet.has(item.id),
  ).length;

  const summaryParts = [
    !mainPermitted ? t('pattern.hostPicker.noAccess') : '',
    additionalCount > 0 ? t('pattern.hostPicker.childCount', { count: additionalCount }) : '',
    summaryNote ?? '',
  ].filter(Boolean);

  const radios = useRef<(HTMLInputElement | null)[]>([]);
  const enabled = () => radios.current.filter((input): input is HTMLInputElement => !!input && !input.disabled);
  useLayoutEffect(() => {
    if (actionMenu && isOpen) enabled()[0]?.focus();
  }, [actionMenu, isOpen]);

  function handlePanelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target = event.target;
    if (actionMenu && target instanceof HTMLInputElement && radios.current.includes(target) && !event.nativeEvent.isComposing) {
      if (event.key === 'Enter') {
        event.preventDefault();
        target.click();
      } else if (event.key.startsWith('Arrow')) {
        event.preventDefault();
        const options = enabled();
        const step = event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : -1;
        options[(options.indexOf(target) + step + options.length) % options.length]?.focus();
      }
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false, true);
    }
  }

  if (!isOpen) {
    return <div className={className ? `host-picker plist ${className}` : 'host-picker plist'}>
      <Button ref={summaryRef} className="prow host-picker-summary" aria-expanded={false}
        onClick={() => setOpen(true)}>
        <span className="ic"><HostIcon /></span>
        <span className="lb">{t('pattern.hostPicker.host')}</span>
        <span className="val">
          <span className="nm">{mainHost?.name ?? ''}</span>
          {summaryParts.length > 0 && <span className="nt">{summaryParts.join(' · ')}</span>}
        </span>
        <span className="end" aria-hidden="true"><ChevronRightIcon /></span>
      </Button>
    </div>;
  }

  return <div className={className ? `host-picker host-picker-panel ${className}` : 'host-picker host-picker-panel'}
    onKeyDown={handlePanelKeyDown}>
    <div className="plist">
      <Button ref={backRef} className="prow backhead host-picker-back"
        aria-label={t('pattern.hostPicker.backToSummaryAria')}
        onClick={() => setOpen(false, true)}>
        <span className="ic" aria-hidden="true"><ChevronLeftIcon /></span>
        <span className="lb">{t('pattern.hostPicker.host')}</span>
        <span className="val" />
        <span className="end" aria-hidden="true" />
      </Button>
    </div>
    <div className="host-picker-scroll">
      <div className="host-picker-grid" role="group" aria-label={t('pattern.hostPicker.groupLabel')}>
        <span className="chead">{t('pattern.hostPicker.mainHeading')}</span>
        <span className="chead host-picker-child-cell">{onToggleChildHost && t('pattern.hostPicker.childHeading')}</span>
        {hosts.map((item, index) => {
          const isMain = item.id === mainHostId;
          const permitted = item.permitted !== false;
          const available = item.available !== false;
          const mainDisabled = Boolean(mainFixed || !permitted || !available);
          const statusId = `${baseId}-status-${item.id}`;
          const describedBy = mainFixed && explanation ? noteId : (!permitted || !available) ? statusId : undefined;

          const caption = <>
            {item.cloud !== undefined && <HostIcon cloud={item.cloud} />}
            <span className="tick" aria-hidden="true">{isMain ? '✓' : ''}</span>
            <span className="cbody">
              <span className="main">{item.name}</span>
              <span className="sub" id={statusId} {...(item.tip ? { 'data-tip': item.tip, tabIndex: 0 } : {})}>
                {item.ownerName
                  ? (!permitted || !available) && item.status ? `${item.ownerName} · ${item.status}` : item.ownerName
                  : item.state === 'connecting' && item.cloud === undefined ? <RunningMark title={item.status} /> : item.status}
              </span>
              {item.note && <span className="sub host-picker-pending" role="status">{item.note}</span>}
            </span>
          </>;

          // 選べない行は、ラジオの input（position: absolute; inset: 0）が行全体を覆うため、ポインターの target は input になる。
          // 行にも data-tip を付けて、行のどこにマウスを乗せても closest('[data-tip]') で吹き出しが出るようにする
          // （副題の data-tip はキーボードで副題にフォーカスしたときのため残す）。
          return <div className="host-picker-row" key={item.id}>
            {mainLocked ? (
              <div className={isMain ? 'copt host-picker-option host-picker-main' : 'copt host-picker-option'} data-locked=""
                {...(item.tip ? { 'data-tip': item.tip } : {})}>
                {caption}
              </div>
            ) : (
              <label className="copt host-picker-option"
                {...(mainDisabled && item.tip ? { 'data-tip': item.tip } : {})}>
                <Radio ref={input => { radios.current[index] = input; }} name={radioName} value={item.id} checked={isMain} disabled={mainDisabled}
                  aria-label={t('pattern.hostPicker.selectMainAria', { name: item.name })}
                  aria-describedby={describedBy}
                  onChange={() => {
                    onSelectMain?.(item.id);
                    if (childSet.has(item.id)) onToggleChildHost?.(item.id, false);
                  }} />
                {caption}
              </label>
            )}
            {isMain ? (
              <span className="host-picker-child-cell" />
            ) : item.connect && onConnect ? (
              <span className="host-picker-child-cell">
                <Button className="btn" aria-label={item.connect.aria} aria-describedby={statusId}
                  onClick={() => onConnect(item.id)}>{item.connect.label}</Button>
              </span>
            ) : !onToggleChildHost ? (
              <span className="host-picker-child-cell" />
            ) : (
              <Checkbox className="host-picker-child-cell"
                checked={permitted && childSet.has(item.id)}
                disabled={!permitted || childDisabled}
                aria-label={permitted
                  ? t('pattern.hostPicker.allowChildAria', { name: item.name })
                  : t('pattern.hostPicker.allowChildDisabledAria', { name: item.name })}
                onChange={event => onToggleChildHost?.(item.id, event.currentTarget.checked)} />
            )}
          </div>;
        })}
      </div>
    </div>
    {explanation && <p className="cnote host-picker-note" id={noteId}>{explanation}</p>}
  </div>;
}
