import { t as translate } from '../../i18n.mjs';

export function t(key: string, options?: Record<string, unknown>): string {
  return String(translate(key, options));
}
