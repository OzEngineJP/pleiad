import { t } from '../../i18n.mjs';

/** 「この PC」の範囲の名前の差し替え。ほかのホスト（同じ PC の WSL）の設定を開いている間は、そのホストの名前（web/ui/entry.tsx の setSettingsHost） */
let hostLabel = '';

export function setScopeHostLabel(label: string) { hostLabel = label; }
/** 差し替えた「この PC」の名前（無ければ空） */
export function scopeHostLabel() { return hostLabel; }

/** 設定の範囲（層）の名前。帯・出どころの注記・戻す先で同じ名前を使う */
export function scopeLabel(layer: string, workspaceName?: string): string {
  if (layer === 'host' && hostLabel) return hostLabel;
  if (layer === 'workspace') return workspaceName || t('pattern.scope.workspace');
  // i18n-dynamic: pattern.scope.
  return t(`pattern.scope.${layer}`);
}
