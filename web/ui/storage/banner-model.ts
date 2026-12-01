import { formatStorageSize } from './size';

/** `storageUsage`（core/plus/storage.mjs の normalizeStorageUsage）の答え。 */
export interface StorageUsage {
  usedBytes: number;
  limitBytes: number;
  remainingBytes: number;
  filesBytes: number;
  hostsBytes: number | null;
  hostsKnown: boolean;
  warningPercent: 0 | 80 | 95 | 100;
  canAddCapacity: boolean;
}

/**
 * 「容量を追加」のボタンを出すか。購入の入口（請求の子の仕事）がまだ本線に無いので、いまは出さない。
 * 入口が入ったら true にする（出るのは、さらに Plus が canAddCapacity を true で返したときだけ）。
 */
export const SHOW_ADD_CAPACITY = false;

export type BannerLevel = 80 | 95 | 100;

export interface BannerView {
  level: BannerLevel;
  /** 使用率（切り捨て）。80% の文だけが使う。 */
  percent: number;
  used: string;
  limit: string;
  remaining: string;
  /** 100% は閉じられない。 */
  dismissible: boolean;
  addCapacity: boolean;
}

/** 使っている割合（切り捨て）。上限が読めないときは 0。 */
export function usedPercent({ usedBytes, limitBytes }: Pick<StorageUsage, 'usedBytes' | 'limitBytes'>) {
  return limitBytes > 0 ? Math.floor(usedBytes / limitBytes * 100) : 0;
}

/**
 * 今出すバナー。出さないときは undefined。
 * dismissed: この端末でこのワークスペースについて閉じた最後の段（0 なら閉じていない）。段が上がる（80→95→100）まで出し直さない。
 */
export function bannerFor(usage: StorageUsage | undefined, dismissed: number, { showAddCapacity = SHOW_ADD_CAPACITY } = {}): BannerView | undefined {
  if (!usage || usage.warningPercent === 0) return undefined;
  const level = usage.warningPercent;
  if (level !== 100 && dismissed >= level) return undefined;
  return {
    level, percent: usedPercent(usage),
    used: formatStorageSize(usage.usedBytes), limit: formatStorageSize(usage.limitBytes), remaining: formatStorageSize(usage.remainingBytes),
    dismissible: level !== 100,
    addCapacity: showAddCapacity && usage.canAddCapacity,
  };
}

/** 閉じた段の覚え（この端末の localStorage。ワークスペース（tenantId）ごと）。 */
const KEY = 'pleiad.storageBanner.dismissed.';
type Memory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function memory(): Memory | undefined {
  try { return globalThis.localStorage; } catch { return undefined; }
}

export function readDismissed(tenantId: string, store: Memory | undefined = memory()): number {
  if (!tenantId) return 0;
  try {
    const level = Number(store?.getItem(KEY + tenantId));
    return level === 80 || level === 95 ? level : 0;
  } catch { return 0; }
}

/** 閉じた段を覚える。覚えられなくても（入れ物が使えない）画面は閉じる。 */
export function rememberDismissed(tenantId: string, level: BannerLevel, store: Memory | undefined = memory()) {
  if (!tenantId || level === 100) return;
  try { store?.setItem(KEY + tenantId, String(level)); } catch { /* 覚えられなくても閉じる */ }
}

/** 使用量が 80% を下回ったら、閉じた覚えを消す（また 80% に上がったら、最初の段から出す）。 */
export function settleDismissed(tenantId: string, usage: StorageUsage, store: Memory | undefined = memory()) {
  if (!tenantId || usage.warningPercent >= 80) return;
  try { store?.removeItem(KEY + tenantId); } catch { /* 消せなくても、次に 80% を越えるまで出ないだけ */ }
}
