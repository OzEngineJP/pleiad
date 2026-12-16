import { PLUS_BACKEND_ID } from './agents.mjs';
import { t } from '../i18n.mjs';

// Read before registering backends. Settings and subsequent environment changes
// cannot alter the policy of a running server.
const kind = process.env.PLEIAD_KIND;
if (kind !== undefined && kind !== 'cloud') throw new Error('PLEIAD_KIND must be cloud or unset');

export const managedBackendIds = kind === 'cloud' ? Object.freeze([PLUS_BACKEND_ID]) : null;

export function backendAllowed(id) {
  return (kind === 'cloud') === (id === PLUS_BACKEND_ID);
}

export function assertBackendAllowed(id) {
  if (typeof id === 'string' && id && !backendAllowed(id)) {
    throw Object.assign(new Error(managedBackendIds ? t('agents.managedBackendDenied', { id }) : t('agents.cloudOnly', { id })), { code: 'MANAGED_BACKEND_DENIED' });
  }
}
