import { text } from '../../pages/bridge.mjs';

const codes = ['not-found', 'session-not-found', 'access-denied', 'protected-data', 'network-path', 'different-host',
  'cwd-unknown', 'not-file', 'invalid-path', 'over-limit', 'unsupported', 'unavailable', 'read-failed'];

export function PageError({ error }: { error: unknown }) {
  const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : 'read-failed';
  // i18n-dynamic: errors.
  return <p className="empty error" role="alert">{text(`errors.${codes.includes(code) ? code : 'read-failed'}`)}</p>;
}
