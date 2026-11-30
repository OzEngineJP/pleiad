import { el } from './dom.mjs';
import { t } from './i18n.mjs';
import { button } from './remote-parts.mjs';
import { syncCodeText, pcPlatform } from './plus-sync.mjs';

/** 同期の承認は、どの画面にいても表示する。 */
export function mountPlusApproval(source) {
  /** 窓（初めて要るときに作る）・出している申し込み（hostId:code）・次に窓に出す一言 */
  let approvalDialog = null, approving = '', approvalNote = '';
  function paintApproval() {
    const syncStatus = source.getSnapshot().sync.sync;
    const list = Array.isArray(syncStatus?.approvals) ? syncStatus.approvals : [];
    const current = list.find(a => `${a.hostId}:${a.code}` === approving) ?? list[0];
    if (!current) {
      approving = '';
      if (approvalDialog?.open) approvalDialog.close();
      return;
    }
    const sig = `${current.hostId}:${current.code}`;
    if (sig === approving && approvalDialog?.open) return;
    if (!approvalDialog) {
      approvalDialog = document.createElement('dialog');
      approvalDialog.className = 'rm-dialog';
      approvalDialog.id = 'plusSyncApproval';
      approvalDialog.setAttribute('aria-labelledby', 'plusSyncApprovalTitle');
      approvalDialog.addEventListener('cancel', e => e.preventDefault());   // Esc で黙って閉じない（決めるまで残す）
      document.body.append(approvalDialog);
    }
    approving = sig;
    const name = current.name || t('settings.plus.syncUnnamedPc');
    const kind = el('p', 'rm-dialog-kind');
    kind.append(el('span', 'card-kind', `◆ ${t('settings.plus.syncApprove.mark')}`));
    const title = el('h2', null, t('settings.plus.syncApprove.title', { name }));
    title.id = 'plusSyncApprovalTitle';
    const os = pcPlatform(current.platform);
    const meta = os && current.app ? t('settings.plus.syncApprove.device', { os, version: current.app }) : (os || current.app || '');
    const state = el('p', 'mp-state rm-dialog-state', approvalNote);
    state.setAttribute('role', 'status');
    approvalNote = '';
    const deny = button(t('settings.plus.syncApprove.deny'), () => decideApproval(current, false, state), 'btn btn-quiet');
    const approve = button(t('settings.plus.syncApprove.approve'), () => decideApproval(current, true, state), 'btn btn-primary');
    deny.dataset.fk = 'syncApproveNo';
    approve.dataset.fk = 'syncApproveYes';
    const actions = el('div', 'rm-dialog-actions');
    actions.append(deny, approve);
    approvalDialog.replaceChildren(kind, title, ...(meta ? [el('p', 'rm-dialog-meta', meta)] : []),
      el('p', 'rm-dialog-label', t('settings.plus.syncCode')), el('p', 'rm-dialog-code', syncCodeText(current.code)),
      el('p', 'rm-dialog-hint', t('settings.plus.syncApprove.hint', { name })), state, actions);
    if (!approvalDialog.open) approvalDialog.showModal();
    deny.focus();   // 既定の居場所は「許可しない」（Enter の押し間違いで許可しない）
  }
  /** 許可する・許可しない。許可する前にコードを読み直し、変わっていたら新しいコードで窓を出し直す */
  async function decideApproval(a, yes, state) {
    for (const b of approvalDialog.querySelectorAll('button')) b.disabled = true;
    try {
      const out = await source.decideApproval(a, yes);
      if (yes && out?.shared === false && out.reason === 'changed') approvalNote = t('settings.plus.syncApprove.changed');
      approving = '';
      source.publishApproval();
    } catch (e) {
      state.textContent = e.message;
      for (const b of approvalDialog.querySelectorAll('button')) b.disabled = false;
    }
  }
  const unsubscribe = source.subscribe(paintApproval);
  paintApproval();
  return () => { unsubscribe(); approvalDialog?.remove(); };
}
