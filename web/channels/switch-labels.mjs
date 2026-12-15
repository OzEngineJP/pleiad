/** 同じモデル内の切り替えだけ、通知の本文と画面でアカウント名を添える。 */
export function onlyAccountChanged(from, to) {
  return from.backend === to.backend && (from.model || '') === (to.model || '')
    && (from.account || '') !== (to.account || '');
}
