import { fmt, t } from './i18n.mjs';
import { isOwnPersonal } from './workspace-key.mjs';

// Switching workspace reloads the browser app. Only the owner's personal workspace gets the notice.
let current;
export function setPersonalAccess({ account, tenant }) {
  const access = account.personalAccess;
  current = access && isOwnPersonal(tenant) ? {
    readOnly: access.mode === 'read_only',
    unpaid: access.reason === 'payment_failed',
    date: access.readOnlyUntil ? fmt.dateTime(access.readOnlyUntil, { month: 'long', day: 'numeric' }) : '',
    accountUrl: account.accountUrl,
    download: '/session/tenants/' + encodeURIComponent(tenant.id) + '/workspace.zip',
  } : undefined;
}

export function personalAccess() { return current; }

export function personalNotice() {
  return current?.readOnly ? t('workspacePages.move.readOnlyUntil', { date: current.date }) : '';
}
