import { t, lang } from './i18n.mjs';

export const billingText = (key, values) => t(`settings.plus.billing.${key}`, values); // i18n-dynamic: settings.plus.billing.
const states = ['none', 'pending', 'active', 'canceling', 'past_due', 'invited'];
const sources = ['web', 'ios', 'android'];
const dateKey = { active: 'renewsAt', canceling: 'endsAt', past_due: 'graceEndsAt' };

function httpsUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch { return null; }
}

function accountUrl(value, account, path) {
  const url = httpsUrl(value);
  return url && url.origin === httpsUrl(account)?.origin && url.pathname === path ? url : null;
}

export function plansLink(s) {
  if (!s.uid || s.account?.status !== 'free' || s.account.billing?.state !== 'none' ||
      s.account.billing.canPurchase?.web !== true) return null;
  const url = accountUrl(s.billingConfig?.web?.plansUrl, s.urls?.account, '/billing/plans');
  if (!url) return null;
  url.searchParams.set('for', s.uid);
  url.searchParams.set('lang', lang === 'ja' ? 'ja' : 'en');
  return url.href;
}

export function managementLink(s, contract) {
  const manage = contract.manage;
  if (contract.source === 'web' && manage?.kind === 'stripe_portal') {
    return accountUrl(s.billingConfig?.web?.manageUrl ?? manage.url, s.urls?.account, '/billing/manage')?.href ?? null;
  }
  const url = httpsUrl(manage?.url);
  if (!url || url.port) return null;
  if (contract.source === 'ios' && manage.kind === 'app_store' &&
      url.hostname === 'apps.apple.com' && url.pathname === '/account/subscriptions') return url.href;
  if (contract.source === 'android' && manage.kind === 'google_play' &&
      url.hostname === 'play.google.com' && url.pathname === '/store/account/subscriptions') return url.href;
  return null;
}

/**
 * @typedef {{ source?: string, state: string, manage?: { kind: string, url?: string },
 *   renewsAt?: string, endsAt?: string, graceEndsAt?: string }} BillingContract
 */
/** @param {(BillingContract & { contracts?: BillingContract[] }) | null | undefined} billing */
export function billingContracts(billing) {
  if (!billing || billing.state === 'invited') return [];
  const contracts = Array.isArray(billing.contracts) && billing.contracts.length ? billing.contracts : [billing];
  return contracts.filter(contract => sources.includes(contract?.source));
}

/** @param {BillingContract} contract */
export function contractRows(contract) {
  /** @type {[string, string][]} */
  const rows = [];
  if (states.includes(contract.state)) rows.push([billingText('state'), billingText(contract.state)]);
  if (sources.includes(contract.source)) rows.push([billingText('source'), billingText(contract.source)]);
  const key = dateKey[contract.state];
  const date = new Date(contract[key] ?? NaN);
  if (key && Number.isFinite(date.getTime())) {
    const time = key === 'graceEndsAt';
    const value = new Intl.DateTimeFormat(lang, {
      timeZone: 'Asia/Tokyo', year: 'numeric', month: 'long', day: 'numeric',
      ...(time ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } : {}),
    }).format(date);
    rows.push([billingText(key), time ? billingText('jst', { date: value }) : value]);
  }
  return rows;
}

export function offerRows(plan) {
  /** @type {[string, string][]} */
  const rows = [];
  const price = plan?.price;
  const number = new Intl.NumberFormat(lang);
  if (price?.currency === 'JPY' && price.interval === 'month' && price.taxIncluded && Number.isFinite(price.amount)) {
    rows.push([billingText('price'), billingText('monthly', { amount: number.format(price.amount) })]);
  }
  for (const key of ['hosts', 'devicesPerHost', 'creditsPerMonth', 'syncBytes']) {
    const value = plan?.limits?.[key];
    if (!Number.isFinite(value)) continue;
    const count = number.format(value);
    const formatted = {
      hosts: () => billingText('hostsValue', { count }),
      devicesPerHost: () => billingText('devicesValue', { count }),
      syncBytes: () => `${number.format(value / 1048576)} MiB`,
    };
    rows.push([billingText(key), formatted[key]?.() ?? count]);
  }
  return rows;
}
