import { useRef, type MouseEvent, type ReactNode } from 'react';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Switch } from '../components/Switch';
import { SaveResult, useSettingChanges } from './SettingSave';
import { useShows } from './useShows';
import './patterns.css';

export type SettingSource =
  | { kind: 'default' }
  | { kind: 'inherited'; scopeName: string }
  | { kind: 'local'; scopeName: string };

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

export type SettingRowProps = {
  /** 設定の画面の行が指す設定のキーか項目の名前（web/setting-shows.mjs）。出ない画面・ホストでは行を描かない */
  item?: string;
  saveKey?: string;
  label: ReactNode;
  description?: ReactNode;
  icon?: ReactNode;
  status?: ReactNode;
  source?: SettingSource;
  /** source から自動生成する注記を上書きするときに渡す。 */
  sourceNote?: ReactNode;
  /** 継承による薄字表示。省略時は source が local 以外のときに true。 */
  inherited?: boolean;
  /** 編集できない範囲で操作を抑える。 */
  locked?: boolean;
  reset?: SettingReset;
  /** 行全体をクリックして切り替えられるスイッチ行として使う（旧 SwitchRow の統合）。 */
  toggle?: SettingToggle;
  className?: string;
  children?: ReactNode;
};

const INTERACTIVE = 'button, a, input, select, textarea, label';

// 英字で終わるスコープ名・行の名前（この PC・CLAUDE.md など）の直後に日本語の助詞が続くときだけ空白を入れる。
export function formatJaSpacing(text: string): string {
  return text.replace(/([!-~])(の|から|で|を|に|が)/g, '$1 $2');
}

export function formatSettingSourceNote(source: SettingSource): string {
  switch (source.kind) {
    case 'default':
      return t('pattern.settingRow.default');
    case 'inherited':
      return formatJaSpacing(t('pattern.settingRow.inheritedFrom', { scope: source.scopeName }));
    case 'local':
      return formatJaSpacing(t('pattern.settingRow.setIn', { scope: source.scopeName }));
  }
}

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

export function SettingRow({
  item,
  saveKey = item,
  label,
  description,
  icon,
  status,
  source,
  sourceNote,
  inherited,
  locked = false,
  reset,
  toggle,
  className,
  children,
}: SettingRowProps) {
  const switchRef = useRef<HTMLButtonElement>(null);
  const shows = useShows();
  const job = useSettingChanges().jobs.find(change => saveKey && change.row === saveKey);
  const pending = job && !job.error;
  const checked = typeof job?.value === 'boolean' ? job.value : Boolean(toggle?.checked);
  const isInherited = inherited ?? (source ? source.kind !== 'local' : false);
  const note = sourceNote ?? (source ? formatSettingSourceNote(source) : undefined);
  const switchDisabled = Boolean(toggle?.disabled || locked);

  const rowClasses = [
    'setting-row',
    toggle ? 'setting-row-clickable' : '',
    isInherited ? 'setting-row-inherited' : '',
    locked ? 'setting-row-locked' : '',
    className ?? '',
  ].filter(Boolean).join(' ');

  function handleRowClick(event: MouseEvent<HTMLDivElement>) {
    if (!toggle || !switchRef.current || switchRef.current.disabled) return;
    if (event.target instanceof Element && event.target.closest(INTERACTIVE)) return;
    switchRef.current.click();
  }

  if (item && !shows(item)) return null;

  return <div className={rowClasses} data-inherited={isInherited ? 'true' : undefined} data-locked={locked ? 'true' : undefined}
    onClick={toggle ? handleRowClick : undefined}>
    {icon && <span className="setting-row-icon" aria-hidden="true">{icon}</span>}
    <div className="setting-row-info nf-info">
      <span className="setting-row-label nf-label">{label}</span>
      {note && <span className="setting-row-note">{note}</span>}
      {job?.error && <SaveResult job={job} />}
      {description && <small className="setting-row-desc">{description}</small>}
    </div>
    <div className="setting-row-actions">
      {status}
      {pending && !toggle && <SaveResult job={job} />}
      {toggle ? (
        <Switch ref={switchRef} aria-label={toggle.name ?? (typeof label === 'string' ? label : undefined)}
          checked={checked} disabled={switchDisabled} onClick={() => toggle.onChange(!checked)}
          data-pending={pending || undefined} aria-busy={pending || undefined}>{pending && <SaveResult job={job} />}</Switch>
      ) : children}
      {reset && <SettingResetButton reset={reset} />}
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
