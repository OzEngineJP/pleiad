import { isOwnHost, noHost } from './host-ref.mjs';
import { t } from './i18n.mjs';
import { settleForSend } from './host-router.mjs';
import { creationGate } from './workspace-hosts.mjs';
import { openDialog, closeDialog } from './motion.mjs';

const READ_TIMEOUT_MS = 3000; // wait: 設定の読み取りが返らなくても、bot の面の一覧を押せないままにしない

// 停止中は bots.enabled も一斉メンションのプレビューも読めない。先に宛先を起こす。
// 案内つきの停止（blocked）は、起こさずに止める。
// 初回起動では作成先の実 ID がここで決まる。起動前の印を設定の確認や作成に使わない。
export async function waitForBotHost(host, at) {
  const status = host.plusHost?.status;
  const gate = creationGate(host.hostConnections, status, at);
  if (gate === 'blocked') return null;
  const fresh = status?.freshCloud && status.host?.id === at;
  const account = status?.accountId;
  const tenant = status?.tenant?.id;
  if (gate) {
    const connection = host.hostConnections.hostConnection(at);
    await settleForSend(connection, { cause: 'bot-access' });
    if (connection.state !== 'ready') throw new Error(t('channels:bot.hostUnavailable'));
  }
  if (fresh) {
    // 仮の行から実 ID に替わるときは、共有一覧の更新を待ってから作成・投稿先を確かめる。
    await host.workspaceHostsSettled?.();
    const current = host.plusHost.status;
    if (current.tenant?.id !== tenant || current.accountId !== account || current.host?.kind !== 'cloud'
        || !isOwnHost(current.host.id)) throw noHost('first cloud');
    at = current.host.id;
  }
  return at;
}

export async function requestBotAccess(host, at, anchor = undefined) {
  at = await waitForBotHost(host, at);
  if (!at) return null;
  const enablement = host.botEnablementOn ? host.botEnablementOn(at) : host.botEnablement;
  if (enablement && !await enablement.request(anchor, { throwOnError: true })) return null;
  return at;
}

export function createBotEnablement(invoke, { hostName = null } = {}) {
  const key = 'botEnabled';
  const read = async options => {
    try { return (await invoke('bots.enabled', {}, options)).value; }
    catch (error) {
      if (error?.code !== 'NOT_FOUND') throw error;
      return (await invoke('settings.get', { key }, options)).value;
    }
  };
  const write = async (value) => (await invoke('settings.set', { key, value })).value;
  let checking;
  let decisionPending;

  async function confirm(anchor) {
    const dialog = document.getElementById('botEnableDialog');
    const cancel = document.getElementById('botEnableCancel');
    const enable = document.getElementById('botEnableConfirm');
    const feedback = document.getElementById('botEnableError');
    feedback.textContent = '';
    const title = [...dialog.children].find(element => element.tagName === 'H2');
    const host = typeof hostName === 'function' ? hostName() : hostName;
    if (title) title.textContent = host ? t('settings.memory.enableTitleHost', { host }) : t('settings.memory.enableTitle');
    dialog.returnValue = '';
    let closing = false;   // 閉じる動きの間に、もう一方のボタンで結果を替えない
    const finish = (value) => { if (closing) return; closing = true; closeDialog(dialog, value); };
    const decision = new Promise(resolve => {
      dialog.addEventListener('close', () => {
        const activated = dialog.returnValue === 'enable';
        if (!activated) anchor?.focus();
        resolve(activated);
      }, { once: true });
    });
    enable.onclick = async () => {
      enable.disabled = true;
      cancel.disabled = true;
      feedback.textContent = '';
      try {
        await write(true);
        finish('enable');
      } catch {
        feedback.textContent = t('settings.memory.act.saveFailed');
      } finally {
        enable.disabled = false;
        cancel.disabled = false;
        if (dialog.open) enable.focus();
      }
    };
    cancel.onclick = () => { if (!enable.disabled) finish('cancel'); };
    const onCancel = (event) => { if (enable.disabled) event.preventDefault(); };
    const onKey = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        if (!enable.disabled) finish('cancel');
        return;
      }
      if (event.key !== 'Tab' || enable.disabled) return;
      if ((event.shiftKey && document.activeElement === cancel) || (!event.shiftKey && document.activeElement === enable)) {
        event.preventDefault();
        (event.shiftKey ? enable : cancel).focus();
      }
    };
    dialog.addEventListener('cancel', onCancel);
    dialog.addEventListener('keydown', onKey);
    openDialog(dialog);
    cancel.focus();
    try { return await decision; }
    finally {
      dialog.removeEventListener('cancel', onCancel);
      dialog.removeEventListener('keydown', onKey);
      enable.onclick = null;
      cancel.onclick = null;
    }
  }

  // 脇の一覧を押せなくして待つ読み取りは、返事が来ないままでも解けるよう上限を付ける
  const readWithin = () => read({ timeoutMs: READ_TIMEOUT_MS });

  async function check(anchor, current = () => true) {
    let on;
    try { on = await readWithin(); }
    catch {
      await new Promise(resolve => setTimeout(resolve, 300));
      if (!current()) return false;
      on = await readWithin();
    }
    if (!current() || typeof on !== 'boolean') return false;
    if (on) return 'on';
    decisionPending ??= confirm(anchor).finally(() => { decisionPending = null; });
    return await decisionPending ? 'enabled' : 'cancelled';
  }

  return {
    read, write, check,
    request(anchor = document.activeElement, { throwOnError = false } = {}) {
      checking ??= check(anchor).then(answer => {
        if (!answer) throw new Error(t('channels:bot.hostUnavailable'));
        return answer === 'cancelled' ? false : answer;
      }).finally(() => { checking = null; });
      // 作成・投稿では読み取りの失敗と取り消しを区別する。
      return throwOnError ? checking : checking.catch(() => false);
    },
  };
}

/**
 * ホストごとの「bot を使う」の確認（botEnabled はホストごとの設定）。自分のホストは local をそのまま返し、ほかのホストはそのホストの口で読み書きする。
 * ほかの PC に作る bot・ルーティンや、ほかの PC のチャンネルへの投稿で、この PC の bot を ON にしない
 * @param {ReturnType<typeof createBotEnablement>|null|undefined} local
 * @param {(hostId: string, op: string, args?: object) => Promise<any>} invokeOn
 * @param {{ ownHostId?: () => string|null|undefined, create?: typeof createBotEnablement }} [options] ownHostId: この PC のホストの id（それも手元）
 * @returns {(hostId?: string|null) => ReturnType<typeof createBotEnablement>|null}
 */
export function createHostBotEnablements(local, invokeOn, { ownHostId = () => null, hostName = () => null, create = createBotEnablement } = {}) {
  const byHost = new Map();
  return (hostId) => {
    if (!local) return null;
    if (!hostId) throw noHost('botEnablement');
    if (hostId === ownHostId()) return local;
    if (!byHost.has(hostId)) byHost.set(hostId, create((op, args) => invokeOn(hostId, op, args), { hostName: () => hostName(hostId) }));
    return byHost.get(hostId);
  };
}
