import { createContext, useContext, useState, type ReactNode } from 'react';
import { plusSectionVisible } from '../../../frame-settings.mjs';
import { Button } from '../../components/Button';
import type { FrameState, Translate } from '../types';

/** 運営者の画面（Plus の運営者だけ）。ブラウザー版もデスクトップ版も外のブラウザーで開く。 */
export const operatorUrl = 'https://account.pleiad.dev/admin/tenant-billing';
export const sectionUrls = {
  organization: 'https://app.pleiad.dev/settings/organization',
  billing: 'https://app.pleiad.dev/settings/billing',
  storage: 'https://app.pleiad.dev/settings/storage',
};

/**
 * 設定 › Pleiad Plus のページを組み立てるのに要る、画面枠の外の情報。
 * ページの本文（デスクトップ版は PlusSettings、ブラウザー版は PlusBrowserPage）が同じ入口の行を出せるよう、枠が配る。
 */
export interface PlusPageValue {
  plus: FrameState['plus'];
  plusSections?: FrameState['plusSections'];
  onExternal: (url: string) => void;
  openSettings: (id: string) => void;
}

export const PlusPageContext = createContext<PlusPageValue | undefined>(undefined);

export function ExternalMark() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5H4.5c-.6 0-1 .4-1 1v7c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V9M9.5 3h3.5v3.5M13 3 8 8" /></svg>;
}

function ChevronMark() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 3.5 4.5 4.5L6 12.5" /></svg>;
}

/** アカウントの行。表示名は今のところ無いので、名前の欄にはメールを出す。 */
export function PlusAccountRow({ email, provider, t }: { email?: string; provider?: string; t: Translate }) {
  return <div className="rm-row" id="plusAccountRow">
    <span className="rm-av">{email?.trim().charAt(0).toUpperCase() || '?'}</span>
    <span className="rm-rt"><span className="rm-nm rm-strong">{email}</span>
      {provider === 'google.com' && <span className="rm-sub">{t('settings.plus.providerGoogle')}</span>}
    </span>
  </div>;
}

interface Entry { id: string; label: string; sub?: string; open: () => unknown }

function EntryRow({ entry, t }: { entry: Entry; t: Translate }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return <>
    <Button className="rm-row" data-plus-entry={entry.id} disabled={pending} onClick={() => {
      setPending(true);
      setFailed(false);
      void (async () => entry.open())().catch(() => setFailed(true)).finally(() => setPending(false));
    }}>
      <span className="rm-rt"><span className="rm-nm rm-strong">{entry.label}</span>
        {entry.sub && <span className="rm-sub">{entry.sub}</span>}
      </span>
      <ExternalMark />
    </Button>
    {failed && <p className="rm-err" role="alert">{t('app.frame.plusSettingUnavailable')}</p>}
  </>;
}

function entries(page: PlusPageValue, t: Translate): Entry[] {
  const { plus, plusSections, onExternal } = page;
  const organization = plus.settings?.organizationName || undefined;
  const rows: Entry[] = [];
  if (plusSectionVisible('billing', plus)) rows.push({
    id: 'billing', label: t('app.frame.consumption'),
    open: plusSections ? () => plusSections('billing', 'personal') : () => onExternal(sectionUrls.billing),
  });
  // 「使用状況と請求」の次、「組織」の前。開く先はワークスペース（tenant）ごとの Plus のストレージの画面
  if (plusSectionVisible('storage', plus)) rows.push({
    id: 'storage', label: t('app.frame.storage'),
    open: plusSections ? () => plusSections('storage', undefined) : () => onExternal(sectionUrls.storage),
  });
  if (plusSectionVisible('organization', plus)) rows.push({
    id: 'organization', label: t('app.frame.organization'), sub: organization,
    open: plusSections ? () => plusSections('organization', 'organization') : () => onExternal(sectionUrls.organization),
  });
  if (plusSections && plusSectionVisible('organization-billing', plus)) rows.push({
    id: 'organization-billing', label: t('settings.plus.organizationBilling'), sub: organization,
    open: () => plusSections('billing', 'organization'),
  });
  if (plusSectionVisible('operator', plus)) rows.push({
    id: 'operator', label: t('app.frame.operator'), open: () => onExternal(operatorUrl),
  });
  return rows;
}

/** ② 使用状況と請求・組織。lead には今の使用状況や請求のボタンなど、その場の状態に依る部品を渡す。 */
export function PlusEntriesSection({ t, lead }: { t: Translate; lead?: ReactNode }) {
  const page = useContext(PlusPageContext);
  const rows = page ? entries(page, t) : [];
  if (!lead && rows.length === 0) return null;
  return <section className="rm-group" id="plusEntries">
    <div className="rm-gh">{t('settings.plus.sectionBilling')}</div>
    {lead}
    {rows.map(entry => <EntryRow key={entry.id} entry={entry} t={t} />)}
  </section>;
}

/** ③ の末尾の行。「リモート」の設定へ移る（デスクトップ版だけ）。 */
export function PlusRemoteLink({ t }: { t: Translate }) {
  const page = useContext(PlusPageContext);
  if (!page) return null;
  return <Button className="rm-row" data-plus-entry="remote" onClick={() => page.openSettings('remote')}>
    <span className="rm-rt"><span className="rm-nm rm-strong">{t('settings.nav.remote')}</span></span>
    <ChevronMark />
  </Button>;
}

/**
 * ブラウザー版（Plus が配る画面）の Pleiad Plus のページ。この PC の接続（中継・同期・リモートの PC）はデスクトップだけのものなので、
 * アカウントと使用状況・請求・組織だけを同じ順で出す。
 */
export function PlusBrowserPage({ t }: { t: Translate }) {
  const page = useContext(PlusPageContext);
  if (!page) return null;
  const { plus } = page;
  return <>
    <section id="plusAccount">
      <div className="rm-gh">{t('settings.plus.account')}</div>
      {plus.connected
        ? <PlusAccountRow email={plus.email} t={t} />
        : <div className="rm-mrow"><span className="rm-lbl rm-plain">{t('settings.plus.signedOut')}</span></div>}
    </section>
    <PlusEntriesSection t={t} />
  </>;
}
