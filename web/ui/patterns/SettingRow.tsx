import { useRef, type MouseEvent, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Switch } from '../components/Switch';
import { HelpTip } from './HelpTip';
import { formatJaSpacing } from './jaSpacing';
import { SaveErrors, SaveResult, useSettingChanges } from './SettingSave';
import { useShows } from './useShows';
import './patterns.css';

export type SettingReset = {
  onReset: () => void;
  /** 上位スコープの名前。省略時は製品の既定値へ戻す文言にする。 */
  targetScope?: string;
  /** 戻り先の値。指定すると「既定値に戻す（値）」のように添える。 */
  targetValue?: string;
  disabled?: boolean;
  /** 独自の読み上げ名・ツールチップを指定するときのみ渡す。 */
  label?: string;
  /** 一覧の行の名前。同じ節に ↺ が並ぶとき、読み上げ名を「（名前）を〜に戻す」にして見分けられるようにする。 */
  name?: string;
};

export type SettingToggle = {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /** スイッチの読み上げ名。省略時は label（文字列のとき）を使う。 */
  name?: string;
};

export type SettingFold = {
  open: boolean;
  onToggle: () => void;
  /** 開くと何が出るかの補足（ツールチップ） */
  title?: string;
};

export type SettingRowProps = {
  /** 設定の画面の行が指す設定のキーか項目の名前（web/setting-shows.mjs）。出ない画面・ホストでは行を描かない */
  item?: string;
  /** 停止中のクラウドで、保存を待つ変更・保存の失敗をこの行に出すための名前（web/ui/data/stopped-settings.mjs の row）。省くと item。
   *  行の中のアイコンが 1 つずつ保存する行は、アイコンの名前を並べる（待ちはアイコンが出すので、行には失敗だけを出す） */
  saveKey?: string | readonly string[];
  label: ReactNode;
  /** 名前の右の「？」に入れる説明（2 文まで）。label が文字列でないときは helpName も渡す */
  help?: string;
  helpName?: string;
  /** 名前の下にいつも出す説明。料金・外へ送るもの・警告・操作できない理由はここに書く */
  description?: ReactNode;
  /** 説明を強い字で出す（失敗・上限・操作できない理由） */
  strong?: boolean;
  icon?: ReactNode;
  status?: ReactNode;
  /** 編集できない範囲で操作を抑える。 */
  locked?: boolean;
  /** 設定の検索の一覧に載せない行（端末・エージェントの名前など、名前がデータで決まる行）。見た目は変わらない */
  unlisted?: boolean;
  /** 狭い画面で、操作（選択・並んだボタン・エージェントのアイコン）を名前の下の段へ広げる */
  wide?: boolean;
  /** 上の行にぶら下がる行（字下げ） */
  sub?: boolean;
  /** この範囲で変えた行だけに渡す。操作の左に ↺ を出す */
  reset?: SettingReset;
  /** 行全体をクリックして切り替えられるスイッチ行として使う（旧 SwitchRow の統合）。 */
  toggle?: SettingToggle;
  /** 行のどこを押しても、右の最初のボタン・スイッチを押したのと同じにする（ほかの画面へ移る行・自分でスイッチを置く行） */
  pressable?: boolean;
  /** 名前の左に › を出し、行の下の段を開閉する。下の段は呼び出し側が行の後に置く */
  fold?: SettingFold;
  className?: string;
  children?: ReactNode;
};

const INTERACTIVE = 'button, a, input, select, textarea, label';

export function formatSettingResetLabel(reset: Pick<SettingReset, 'targetScope' | 'targetValue' | 'label' | 'name'>): string {
  if (reset.label) return reset.label;
  const action = reset.targetScope
    ? formatJaSpacing(reset.targetValue
      ? t('pattern.settingRow.resetToScopeWithValue', { scope: reset.targetScope, value: reset.targetValue })
      : t('pattern.settingRow.resetToScope', { scope: reset.targetScope }))
    : reset.targetValue
      ? t('pattern.settingRow.resetToDefaultWithValue', { value: reset.targetValue })
      : t('pattern.settingRow.resetToDefault');
  return reset.name ? formatJaSpacing(t('pattern.settingRow.resetNamed', { name: reset.name, action })) : action;
}

/** 範囲の並び（上から）で、scope のすぐ上の範囲。一番上なら null。 */
export function parentScopeOf<S extends string>(scope: S, scopes: readonly S[]): S | null {
  const at = scopes.indexOf(scope);
  return at > 0 ? scopes[at - 1] : null;
}

/**
 * 範囲のある設定の ↺ を、どの画面でも同じ決まりで作る（委譲・プラグイン）。
 *   - その範囲で変えていない（changed が false）なら出さない
 *   - 上に親の範囲があれば「（親）の値に戻す」= その範囲の上書きを消して親を受け継ぐ。onReset はそう作る
 *   - 一番上の範囲だけ「既定値に戻す」
 * parentName は親の範囲の表示名を画面が持っているときに渡す（省くと pattern.scope の名前）。
 */
export function scopedReset<S extends string>({ changed, scope, scopes, onReset, parentName, targetValue, disabled, name }: {
  changed: boolean; scope: S; scopes: readonly S[]; onReset: () => void;
  parentName?: string; targetValue?: string; disabled?: boolean; name?: string;
}): SettingReset | undefined {
  if (!changed) return undefined;
  const parent = parentScopeOf(scope, scopes);
  return {
    onReset,
    // i18n-dynamic: pattern.scope.
    ...(parent ? { targetScope: parentName ?? t(`pattern.scope.${parent}`) } : {}),
    ...(targetValue ? { targetValue } : {}),
    ...(disabled ? { disabled } : {}),
    ...(name ? { name } : {}),
  };
}

function ResetIcon() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M4 12a8 8 0 1 0 2.4-5.7" />
    <path d="M4 4v4.5h4.5" />
  </svg>;
}

/** 開閉の ›。開いた時の向きは aria-expanded を見て CSS が変える（.setting-row-fold） */
export function FoldMark() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>;
}

export function SettingRow({
  item,
  saveKey = item,
  label,
  help,
  helpName,
  description,
  strong = false,
  icon,
  status,
  locked = false,
  wide = false,
  sub = false,
  reset,
  toggle,
  pressable = false,
  fold,
  className,
  children,
}: SettingRowProps) {
  const switchRef = useRef<HTMLButtonElement>(null);
  const actionsRef = useRef<HTMLDivElement>(null);
  const shows = useShows();
  const text = typeof label === 'string' ? label : undefined;
  const job = useSettingChanges().jobs.find(change => saveKey && !change.separate && change.row === saveKey);
  const pending = job && !job.error;
  const checked = typeof job?.value === 'boolean' ? job.value : Boolean(toggle?.checked);
  const switchDisabled = Boolean(toggle?.disabled || locked);
  const clickable = Boolean(toggle || pressable || fold);

  const rowClasses = [
    'setting-row',
    clickable ? 'setting-row-clickable' : '',
    wide ? 'setting-row-wide' : '',
    sub ? 'setting-row-sub' : '',
    locked ? 'setting-row-locked' : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  function handleRowClick(event: MouseEvent<HTMLDivElement>) {
    if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
    if (fold) return fold.onToggle();
    const control = toggle ? switchRef.current : actionsRef.current?.firstElementChild;
    if (control instanceof HTMLButtonElement && !control.disabled) control.click();
  }

  if (item && !shows(item)) return null;

  const name = <span className="setting-row-label nf-label">{label}</span>;
  return <div className={rowClasses} data-setting-label={text} data-locked={locked ? 'true' : undefined}
    onClick={clickable ? handleRowClick : undefined}>
    {icon && <span className="setting-row-icon" aria-hidden="true">{icon}</span>}
    <div className="setting-row-info nf-info">
      <div className="setting-row-name">
        {fold ? <Button className="setting-row-fold" aria-expanded={fold.open} title={fold.title} onClick={fold.onToggle}>
          <FoldMark />{name}
        </Button> : name}
        {help && <HelpTip name={text ?? helpName ?? ''} text={help} />}
      </div>
      <SaveErrors saveKey={saveKey} />
      {description && <small className={strong ? 'setting-row-desc setting-row-strong' : 'setting-row-desc'}>{description}</small>}
    </div>
    <div ref={actionsRef} className="setting-row-actions">
      {reset && <SettingResetButton reset={reset} />}
      {status}
      {pending && !toggle && <SaveResult job={job} />}
      {toggle ? (
        <Switch ref={switchRef} aria-label={toggle.name ?? text}
          checked={checked} disabled={switchDisabled} onClick={() => toggle.onChange(!checked)}
          data-pending={pending || undefined} aria-busy={pending || undefined}>{pending && <SaveResult job={job} />}</Switch>
      ) : children}
    </div>
  </div>;
}

/** 行の ↺。行の外（委譲のレベルの見出しなど）でも、行と同じ見た目・読み上げ・押し方で使う。 */
export function SettingResetButton({ reset }: { reset: SettingReset }) {
  const label = formatSettingResetLabel(reset);
  return <Button className="btn btn-icon setting-row-reset" aria-label={label} title={label}
    disabled={reset.disabled} onClick={event => { event.stopPropagation(); reset.onReset(); }}>
    <ResetIcon />
  </Button>;
}
