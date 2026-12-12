import { personalAccess } from '../../plus-personal-access.mjs';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Controls';
import type { WorkspaceClient } from '../workspace-pages/workspace-client';
import { bannerFor } from './banner-model';
import { useStorageUsage } from './usage-store';
import './storage-banner.css';

/** 16×16 の線のアイコン（モックと同じ形）。意味は文が持つので、読み上げからは外す */
const icons = {
  info: <><circle cx="8" cy="8" r="5.5" /><path d="M8 7.5V11M8 5.2v.01" /></>,
  warn: <path d="M8 2.8 13.8 13H2.2zM8 6.8v2.8M8 11.3v.01" />,
  close: <path d="m4.5 4.5 7 7M11.5 4.5l-7 7" />,
};
function StorageIcon({ name }: { name: keyof typeof icons }) {
  return <svg className="sb-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false">{icons[name]}</svg>;
}

export function PersonalBanner() {
  const access = personalAccess();
  if (!access) return null;
  const { unpaid, readOnly, accountUrl, date, download } = access;
  const message = !readOnly ? t('plusEntrance.paymentWarning')
    : unpaid ? t('plusEntrance.unpaid', { date }) : t('plusEntrance.grace', { date });
  return <div className="sb-wrap">
    <div className="sb-banner" role="status" data-hot={unpaid || undefined}>
      <StorageIcon name={unpaid ? 'warn' : 'info'} />
      <span className="sb-text">{message}</span>
      <Button type="button" className="sb-btn" data-primary
        onClick={() => location.assign(new URL(unpaid ? '/billing/manage' : '/billing/plans', accountUrl).href)}>
        {unpaid ? t('plusEntrance.updatePayment') : t('plusEntrance.resume')}
      </Button>
      {readOnly && <Button type="button" className="sb-btn" onClick={() => location.assign(download)}>{t('plusEntrance.export')}</Button>}
    </div>
  </div>;
}

export interface StorageBannerProps {
  client?: WorkspaceClient;
  /** false の間は読まず、出さない（ログインしていない画面など） */
  enabled?: boolean;
  /** 「ストレージを管理」: Plus のストレージの画面を、このワークスペース（tenantId）で開く */
  openStorage: (tenantId: string) => void;
}

/**
 * ページ・チャットの上の、保存容量の帯。使用量が 80 / 95 / 100% を越えたときだけ出る。
 * 80・95% は × で閉じられ（段が上がるまで出し直さない）、100% は閉じられない。使用量が読めなければ何も出さない。
 */
export function StorageBanner({ client, enabled = true, openStorage }: StorageBannerProps) {
  const { usage, tenantId, dismissed, store } = useStorageUsage(client, enabled);
  const view = enabled ? bannerFor(usage, dismissed) : undefined;
  if (!view) return null;
  const hot = view.level >= 95;
  const text = view.level === 100 ? t('storage.banner.full')
    : view.level === 95 ? t('storage.banner.almostFull', { remaining: view.remaining })
      : t('storage.banner.percent', { percent: view.percent, limit: view.limit, used: view.used });
  return <div className="sb-wrap">
    <div className="sb-banner" role="status" data-level={view.level} data-hot={hot || undefined}>
      <StorageIcon name={hot ? 'warn' : 'info'} />
      <span className="sb-text">{text}</span>
      <Button type="button" className="sb-btn" data-primary={view.level === 100 || undefined}
        onClick={() => openStorage(tenantId)}>{t('storage.banner.manage')}</Button>
      {view.addCapacity && <Button type="button" className="sb-btn" onClick={() => openStorage(tenantId)}>{t('storage.banner.addCapacity')}</Button>}
      {view.dismissible && <Button type="button" className="sb-close" aria-label={t('storage.banner.dismiss')} title={t('storage.banner.dismiss')}
        onClick={() => store?.dismiss(view.level)}><StorageIcon name="close" /></Button>}
    </div>
  </div>;
}

/**
 * 添付が、保存容量がいっぱいで断られたときの行（その添付の場所に出す）。
 * 名前の下に理由、右に「ストレージを管理」。
 */
export function StorageFullAttachment({ name, openStorage }: { name: string; openStorage: () => void }) {
  return <div className="sb-att" role="alert" data-error="">
    <StorageIcon name="warn" />
    <span className="sb-text"><b>{name}</b>{t('storage.attachFailed.full')}</span>
    <Button type="button" className="sb-btn" onClick={openStorage}>{t('storage.attachFailed.manage')}</Button>
  </div>;
}
