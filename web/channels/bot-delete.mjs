// チャンネル・bot の削除確認。
export function createDeleteConfirmation(host) {
  const { t } = host;
  const el = (tag, text) => { const node = document.createElement(tag); if (text) node.textContent = text; return node; };
  const dialog = el('dialog');
  dialog.className = 'bot-delete';
  dialog.setAttribute('aria-labelledby', 'botDeleteTitle');
  dialog.setAttribute('aria-describedby', 'botDeleteLead');
  const title = el('h2'); title.id = 'botDeleteTitle';
  const lead = el('p', t('channels:botDelete.irreversible')); lead.id = 'botDeleteLead'; lead.className = 'lead';
  const list = el('ul');
  const why = el('p'); why.className = 'why'; why.setAttribute('role', 'status');
  const error = el('p'); error.className = 'err'; error.setAttribute('role', 'alert');
  const actions = el('div'); actions.className = 'actions';
  const cancel = el('button', t('channels:botDelete.cancel')); cancel.className = 'btn'; cancel.type = 'button'; cancel.autofocus = true;
  const confirm = el('button', t('channels:botDelete.confirm')); confirm.className = 'btn danger'; confirm.type = 'button';
  actions.append(cancel, confirm); dialog.append(title, lead, list, why, error, actions); document.body.append(dialog);
  let target = null, opener = null, channel = false, submitting = false, sequence = 0;
  const focusBack = () => {
    if (opener?.isConnected && !opener.closest('[hidden]')) opener.focus();
    else {
      const key = target && CSS.escape((channel ? 'c:' : 'b:') + target.id);
      const row = key && document.querySelector(`#groups [data-key="${key}"][role="treeitem"]`);
      if (row && !row.closest('[hidden]')) { row.focus(); return; }
      const notice = channel ? null : document.querySelector('#botView:not([hidden]) .bp-gone:not([hidden])');
      (notice ?? document.querySelector('#groups .botsec-head, #faceChannels'))?.focus();
    }
  };
  const close = () => { if (!submitting) { sequence++; dialog.close(); focusBack(); target = null; } };
  dialog.addEventListener('cancel', event => { event.preventDefault(); close(); });
  cancel.addEventListener('click', close);
  async function refresh() {
    const current = ++sequence;
    confirm.disabled = true;
    try {
      const bot = await host.invoke('bots.get', { botId: target.id });
      if (current !== sequence || submitting || !dialog.open) return;
      const info = bot.deletion;
      title.textContent = t('channels:botDelete.title', { name: bot.name });
      list.replaceChildren(el('li', t('channels:botDelete.remove')));
      if (info?.conversations) list.append(el('li', t('channels:botDelete.conversations', { count: info.conversations })));
      if (info?.routines) list.append(el('li', t('channels:botDelete.routines', { count: info.routines })));
      why.textContent = info?.blockedReason ?? '';
      confirm.disabled = Boolean(info?.blockedReason || bot.plain);
    } catch (e) { if (current === sequence) error.textContent = e.message; }
  }
  function open(record, from, isChannel) {
    if (dialog.open) return;
    target = record; opener = from; channel = isChannel; submitting = false;
    title.textContent = channel
      ? t('channels:channelDelete.title', { name: record.name })
      : t('channels:botDelete.title', { name: record.name });
    list.replaceChildren();
    if (channel) list.append(el('li', t('channels:channelDelete.remove')));
    why.textContent = ''; error.textContent = ''; cancel.disabled = false; confirm.disabled = !channel;
    dialog.showModal();
    cancel.focus();
    if (!channel) void refresh();
  }
  host.deleteBot = (bot, from = document.activeElement) => {
    if (!bot.plain) open(bot, from, false);
  };
  host.deleteChannel = (row, from = document.activeElement) => {
    if (row.archivedAt) open(row, from, true);
  };
  confirm.addEventListener('click', async () => {
    if (submitting || confirm.disabled || !target) return;
    submitting = true; sequence++; cancel.disabled = true; confirm.disabled = true;
    confirm.textContent = t('channels:botDelete.deleting'); error.textContent = '';
    try {
      if (channel) await host.invoke('channels.deleteChannel', { channelId: target.id });
      else await host.invoke('bots.delete', { botId: target.id });
      submitting = false; close();
    } catch (e) {
      submitting = false; cancel.disabled = false;
      error.textContent = t('channels:botDelete.failed', { error: e.message });
      if (channel) confirm.disabled = false;
      else await refresh();
    } finally { confirm.textContent = t('channels:botDelete.confirm'); }
  });
  return { onEvent(event) { if (dialog.open && !channel && !submitting && ['botsChanged', 'running', 'waiting', 'outbox', 'routinesChanged'].includes(event.type)) void refresh(); } };
}
