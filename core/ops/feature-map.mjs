import { i18n, agentLocaleOf, FALLBACK } from '../i18n.mjs';

export const operationPrefixes = (catalog) => [...new Set(catalog.map(({ id }) => id.split('.')[0]))];

export function featureMap(catalog, locale) {
  const prefixes = new Set(operationPrefixes(catalog));
  const names = i18n.getResource(agentLocaleOf(locale) ?? FALLBACK, 'agent', 'ops.featureNames');
  return Object.entries(names).filter(([prefix]) => prefixes.has(prefix))
    .map(([prefix, name]) => `${name}=${prefix}`).join(',');
}
