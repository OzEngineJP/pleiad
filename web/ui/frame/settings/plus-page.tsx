import { remoteBridge } from '../../../shell-bridge.mjs';
import { createContext, useContext, useId, useState, type ReactNode } from 'react';
import { plusSectionVisible } from '../../../frame-settings.mjs';
import { inMobileShell } from '../../../remote-shell.mjs';
import { Button } from '../../components/Button';
import { Dialog, DialogClose } from '../../components/Dialog';
import { PersonFace } from '../../parts/PersonFace';
import { AvatarControls } from '../AvatarFlow';
import { NameControl } from '../NameControl';
import { PlusIcon } from '../icons';
import { personName, validDisplayName } from '../../../plus-profile.mjs';
import { FoldMark, SettingRow } from '../../patterns/SettingRow';
import type { WorkspaceItem } from '../../workspace-pages/workspaces';
import type { AvatarActions, FrameState, OrganizationTab, ProfileActions, Translate } from '../types';
import { isPersonalKind } from '../../../workspace-key.mjs';

/** 運営者の画面（Plus の運営者だけ）。ブラウザー版もデスクトップ版も外のブラウザーで開く。 */
export const operatorUrl = 'https://account.pleiad.dev/admin/tenant-billing';
export const sectionUrls = {
  organization: 'https://app.pleiad.dev/settings/organization',
  billing: 'https://app.pleiad.dev/settings/billing',
  storage: 'https://app.pleiad.dev/settings/storage',
};

/**
 * 設定 › アカウント・ワークスペース（契約が無いときの固定ページ）を組み立てるのに要る、画面枠の外の情報。
 * デスクトップ版とブラウザー版のフォールバックが同じ入口の行を出せるよう、枠が配る。
 */
export interface PlusPageValue {
  plus: FrameState['plus'];
  plusSections?: FrameState['plusSections'];
  workspace?: WorkspaceItem;
  onExternal: (url: string) => void;
  openSettings: (id: string) => void;
}

export const PlusPageContext = createContext<PlusPageValue | undefined>(undefined);

export function ExternalMark() {
  return <svg className="i" viewBox="0 0 16 16" aria-hidden="true"><path d="M7 3.5H4.5c-.6 0-1 .4-1 1v7c0 .6.4 1 1 1h7c.6 0 1-.4 1-1V9M9.5 3h3.5v3.5M13 3 8 8" /></svg>;
}

/** アカウントの行。名前（personName: 表示名、無ければメールの @ より前）を先頭に出し、メールとログイン方法を添える。 */
/** avatar: プロフィール画像の口と今の版・uid（Plus が画像を持つときだけ。無ければ名前の 1 字のまま、操作も出さない） */
export interface PlusAvatar { actions: AvatarActions; uid: string; version: number | null; googlePhoto: boolean }

/** profile: 表示名を変える口（名前を変えられる Plus のデスクトップ版だけ。無ければ「名前を変える」を出さない） */
export function PlusAccountRow({ displayName, email, provider, avatar, profile, t }: {
  displayName?: string; email?: string; provider?: string; avatar?: PlusAvatar; profile?: ProfileActions; t: Translate;
}) {
  const shown = personName({ displayName, email });
  const mail = email?.trim();
  const showEmailBelow = Boolean(mail && mail !== shown);
  const nameControl = profile && <NameControl current={validDisplayName(displayName)} actions={profile} t={t} />;
  return <div className={avatar || profile ? 'rm-row avatar-row' : 'rm-row'} id="plusAccountRow">
    <PersonFace name={shown} className={avatar ? 'rm-av avatar-lg' : 'rm-av'}
      src={avatar && avatar.version !== null ? avatar.actions.url(avatar.uid, avatar.version) : undefined} />
    <span className="rm-rt">
      <span className="rm-nm">{shown}</span>
      {(showEmailBelow || provider === 'google.com' || provider === 'apple.com') && <span className="rm-sub">
        {[showEmailBelow && mail, provider === 'google.com' && t('settings.plus.providerGoogle'),
          provider === 'apple.com' && t('settings.plus.providerApple')].filter(Boolean).join(' · ')}
      </span>}
    </span>
    {avatar
      ? <AvatarControls actions={avatar.actions} hasImage={avatar.version !== null} googlePhoto={avatar.googlePhoto} name={shown} t={t}
        src={avatar.version !== null ? avatar.actions.url(avatar.uid, avatar.version) : undefined} lead={nameControl} />
      : nameControl && <span className="avatar-controls">{nameControl}</span>}
  </div>;
}

/** ほかの画面へ移る行（pressable の SettingRow）の右の印。外へ出る矢印はブラウザー、› は設定の中 */
export function OpenButton({ name, inside = false, ...button }: {
  name: string; inside?: boolean; disabled?: boolean; onClick: () => void; 'data-fk'?: string; 'data-plus-entry'?: string;
}) {
  return <Button className="btn btn-icon" aria-label={name} {...button}>{inside ? <FoldMark /> : <ExternalMark />}</Button>;
}

interface Entry { id: string; label: string; sub?: string; open: () => unknown }

function EntryRow({ entry, t }: { entry: Entry; t: Translate }) {
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  return <>
    <SettingRow item="plus.relays" unlisted pressable label={entry.label} description={entry.sub}>
      <OpenButton name={entry.label} data-plus-entry={entry.id} disabled={pending} onClick={() => {
        setPending(true);
        setFailed(false);
        void (async () => entry.open())().catch(() => setFailed(true)).finally(() => setPending(false));
      }} />
    </SettingRow>
    {failed && <p className="setting-error" role="alert">{t('app.frame.plusSettingUnavailable')}</p>}
  </>;
}

/** 運営者の管理への行（アカウントのページ用。運営者でない人には出さない）。 */
export function PlusOperatorRow({ t }: { t: Translate }) {
  const page = useContext(PlusPageContext);
  if (!page || !plusSectionVisible('operator', page.plus)) return null;
  return <section className="rm-group" id="plusOperator">
    <EntryRow entry={{ id: 'operator', label: t('app.frame.operator'), open: () => page.onExternal(operatorUrl) }} t={t} />
  </section>;
}

/** リモートの設定へ移る行（デスクトップ版だけ）。 */
export function PlusRemoteLink({ t }: { t: Translate }) {
  const page = useContext(PlusPageContext);
  if (!page) return null;
  return <SettingRow item="plus.relays" unlisted pressable label={t('settings.nav.remote')}>
    <OpenButton name={t('settings.nav.remote')} inside data-plus-entry="remote" onClick={() => page.openSettings('remote')} />
  </SettingRow>;
}

export type WorkspaceGroupId = 'overview' | 'members' | 'hosts' | 'policy' | 'usage' | 'storage' | 'admin';

/**
 * 開いているワークスペースで出すグループを決める（Plus バンドルの workspaceSections と同じ規則。共有ポリシーだけ違う）。
 * 個人のワークスペースではメンバー・管理を隠す。共有ポリシーも、ここでは Plus の組織の設定へ移る行しか持たず、個人では開けないので隠す。
 * ゲストは基本情報だけ。
 */
export function workspaceGroupsFor(workspace: WorkspaceItem | undefined, plus: FrameState['plus']) {
  const kind: 'personal' | 'organization' = workspace?.kind ?? (plus.settings?.organizationName ? 'organization' : 'personal');
  const role = workspace?.role ?? (isPersonalKind(kind) ? 'owner' : 'admin');
  const personal = isPersonalKind(kind);
  const guest = !personal && role === 'guest';
  const manages = personal || role === 'owner' || role === 'admin';
  const groups: WorkspaceGroupId[] = ['overview'];
  if (!personal && manages) groups.push('members');
  if (!guest) groups.push('hosts');
  if (!personal && manages) groups.push('policy');
  if (manages) groups.push('usage');
  if (!guest && plusSectionVisible('storage', plus)) groups.push('storage');
  if (!personal && manages) groups.push('admin');
  return { kind, personal, guest, manages, groups };
}

/**
 * ワークスペースの設定ページ（契約が無いときの固定ページ。デスクトップ版とブラウザー版のフォールバックで共有）。
 * 個人のワークスペースではメンバー・共有ポリシー・管理を隠し、使用量とストレージをワークスペース側に置く。
 */
export function PlusWorkspacePage({ t, usageLead, showRemoteLink = false }: {
  t: Translate; usageLead?: ReactNode; showRemoteLink?: boolean;
}) {
  const page = useContext(PlusPageContext);
  if (!page || !page.plus.connected) return null;
  const { plus, plusSections, workspace, onExternal } = page;
  const [addOpen, setAddOpen] = useState(false);
  const addTitleId = useId();
  const mobilePair = typeof window !== 'undefined' && inMobileShell(remoteBridge(window))
    ? remoteBridge(window)?.openPair : undefined;
  const { personal, manages, groups } = workspaceGroupsFor(workspace, plus);
  const tenantId = workspace?.id;
  const workspaceName = workspace?.name || (personal ? personName({ displayName: plus.displayName, email: plus.email }) : plus.settings?.organizationName) || '';
  const openOrg = (tab?: OrganizationTab) => plusSections
    ? plusSections('organization', 'organization', tenantId, tab)
    : onExternal(sectionUrls.organization);

  const billingEntry: Entry | null = personal
    ? (plusSectionVisible('billing', plus) ? {
      id: 'billing', label: t('app.frame.consumption'),
      open: plusSections ? () => plusSections('billing', 'personal', tenantId) : () => onExternal(sectionUrls.billing),
    } : null)
    : (plusSectionVisible('organization-billing', plus) ? {
      id: 'organization-billing', label: t('settings.plus.organizationBilling'), sub: workspaceName || undefined,
      open: plusSections ? () => plusSections('billing', 'organization', tenantId) : () => onExternal(sectionUrls.organization),
    } : null);
  // 個人のプラン・今月の利用・購入や管理のボタンは、個人のワークスペースのときだけ。組織では組織の入口だけを出す
  const personalUsage = personal ? usageLead : null;

  return <>
    {groups.includes('overview') && <section className="rm-group" id="plusWorkspaceOverview" data-workspace-group="overview">
      <div className="rm-gh">{t('settings.workspace.overview')}</div>
      {workspaceName && <dl className="rm-kv"><dt>{t('settings.workspace.name')}</dt><dd>{workspaceName}</dd></dl>}
      {!personal && manages && plusSectionVisible('organization', plus) && <EntryRow entry={{
        id: 'organization', label: t('app.frame.organization'), sub: workspaceName || undefined, open: () => openOrg(),
      }} t={t} />}
    </section>}
    {groups.includes('members') && <section className="rm-group" id="plusWorkspaceMembers" data-workspace-group="members">
      <div className="rm-gh">{t('settings.workspace.members')}</div>
      <EntryRow entry={{ id: 'members', label: t('settings.workspace.openInPlus'), open: () => openOrg('members') }} t={t} />
    </section>}
    {groups.includes('hosts') && <section className="rm-group" id="plusWorkspaceHosts" data-workspace-group="hosts">
      <div className="rm-gh">{t('settings.workspace.hosts')}</div>
      {personal && <p className="rm-weak">{t('settings.workspace.personalHosts')}</p>}
      {typeof mobilePair === 'function' && (
        <Button className="btn hs-add" data-fk="addHost" onClick={() => setAddOpen(true)}><PlusIcon />{t('settings.workspace.addHost')}</Button>
      )}
      {showRemoteLink && <PlusRemoteLink t={t} />}
      {!personal && manages && plusSectionVisible('organization', plus) && <EntryRow entry={{
        id: 'hosts', label: t('settings.workspace.openInPlus'), open: () => openOrg('hosts'),
      }} t={t} />}
      {addOpen && typeof mobilePair === 'function' && <Dialog className="confirm-dialog" label={t('settings.workspace.addHost')} labelledBy={addTitleId}
        onClose={() => setAddOpen(false)}>
        <header className="hs-dialog-head"><h2 id={addTitleId}>{t('settings.workspace.addHost')}</h2><DialogClose onClose={() => setAddOpen(false)} /></header>
        <div className="hs-dialog-body" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          <SettingRow item="plus.relays" unlisted label={t('settings.remote.groups.plus')} description={t('settings.remote.plusHosts.addHint')} />
          <SettingRow item="plus.relays" unlisted label={t('settings.workspace.addOwnRelay')} description={t('settings.workspace.addOwnRelayHint')}>
            <Button className="btn btn-primary" data-fk="addOwnRelay" onClick={() => { setAddOpen(false); mobilePair(); }}>
              {t('settings.remote.relays.addAction')}
            </Button>
          </SettingRow>
        </div>
      </Dialog>}
    </section>}
    {groups.includes('policy') && <section className="rm-group" id="plusWorkspacePolicy" data-workspace-group="policy">
      <div className="rm-gh">{t('settings.workspace.policy')}</div>
      <EntryRow entry={{ id: 'policy', label: t('settings.workspace.openInPlus'), open: () => openOrg('policy') }} t={t} />
    </section>}
    {groups.includes('usage') && (personalUsage || billingEntry) && <section className="rm-group" id="plusWorkspaceUsage" data-workspace-group="usage">
      <div className="rm-gh">{t('settings.workspace.usage')}</div>
      {personalUsage}
      {billingEntry && <EntryRow entry={billingEntry} t={t} />}
    </section>}
    {groups.includes('storage') && <section className="rm-group" id="plusWorkspaceStorage" data-workspace-group="storage">
      <div className="rm-gh">{t('settings.workspace.storage')}</div>
      <EntryRow entry={{
        id: 'storage', label: t('app.frame.storage'),
        open: plusSections ? () => plusSections('storage', undefined, tenantId) : () => onExternal(sectionUrls.storage),
      }} t={t} />
    </section>}
    {groups.includes('admin') && <section className="rm-group" id="plusWorkspaceAdmin" data-workspace-group="admin">
      <div className="rm-gh">{t('settings.workspace.admin')}</div>
      {/* 監査ログとシングルサインオンがある節。書き出しと削除は先頭の節にあり、上の「組織」の行で開く */}
      <EntryRow entry={{ id: 'admin', label: t('settings.workspace.openInPlus'), open: () => openOrg('policy') }} t={t} />
    </section>}
  </>;
}

/**
 * ブラウザー版（契約が無いとき）のアカウントのページ。アカウント情報だけを出す（使用量・ストレージはワークスペースへ移した）。
 */
export function PlusBrowserPage({ t }: { t: Translate }) {
  const page = useContext(PlusPageContext);
  if (!page) return null;
  const { plus } = page;
  return <>
    <section className="setting-section" id="plusAccount">
      {plus.connected
        ? <PlusAccountRow displayName={plus.displayName} email={plus.email} t={t} />
        : <SettingRow item="plus.relays" label={t('settings.remote.groups.plus')} description={t('settings.plus.signedOut')} />}
    </section>
    <PlusOperatorRow t={t} />
  </>;
}
