// チャンネルのメモ・設定（脇のチャンネルのメニューから。channels.update）。名前・目的・作業フォルダー・メンバー・ここでの決まり・通知。
// 追加・編集のシートと同じ白い <dialog>（docs/design-system.md「追加・編集のシート」）。メンバーは「一覧に載る bot」で、起こすには投稿の @ が要る。
import { el, dialogCloseButton } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { botIcon } from './bot-icon.mjs';
import { createCwdField } from './cwd-field.mjs';
import { createCheckbox } from '../controls/checkbox.mjs';

const field = (label, control, hint, kind = '') => {
  const wrap = el('label', `cs-field ${kind}`.trim());
  wrap.append(el('span', 'cs-label', label), control);
  if (hint) wrap.append(el('span', 'cs-hint', hint));
  return wrap;
};
const textInput = (value, max) => {
  const i = el('input', 'cs-input');
  i.type = 'text';
  i.value = value ?? '';
  i.maxLength = max;
  return i;
};

/**
 * @param {object} o
 * @param {object} o.host
 * @param {object} o.channel Channel
 * @param {object[]} o.bots bots.list の定義
 * @param {HTMLElement} [o.returnTo] 閉じたときにフォーカスを返す先
 */
export function openChannelSettings({ host, channel, bots, returnTo }) {
  const dlg = el('dialog', 'ch-settings');
  dlg.setAttribute('aria-labelledby', 'chSettingsTitle');
  const form = el('form', 'cs-form');
  form.method = 'dialog';
  const title = el('h2', 'cs-title', t('channels:feed.settings.title', { name: channel.name }));
  title.id = 'chSettingsTitle';
  form.append(title);

  const isDm = channel.kind === 'dm';
  const name = textInput(channel.name, 60);
  const purpose = textInput(channel.purpose, 300);
  const memo = el('textarea', 'cs-input cs-memo');
  memo.rows = 5;
  memo.maxLength = 4000;
  memo.value = channel.memo ?? '';
  const members = new Set(channel.members ?? []);
  // 既定の作業フォルダー: パスの表示・選ぶ面・各 bot の動く場所（web/channels/cwd-field.mjs。メンバーの増減で「動く場所」を描き直す）
  const cwd = isDm ? null : createCwdField({ host, value: channel.cwd ?? '', bots, members });
  if (!isDm) {
    form.append(field(t('channels:feed.settings.name'), name), field(t('channels:feed.settings.purpose'), purpose), cwd.field);
    const list = el('div', 'cs-members');
    for (const bot of bots) {
      const row = el('label', 'cs-member');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = members.has(bot.id);
      box.onchange = () => { if (box.checked) members.add(bot.id); else members.delete(bot.id); cwd.refreshWhere(); };
      row.append(box, botIcon(bot, 'cs-member-icon'), el('span', 'cs-member-name', bot.name));
      list.append(row);
    }
    if (!bots.length) list.append(el('span', 'cs-hint', t('channels:feed.settings.noBots')));
    const wrap = el('div', 'cs-field');
    wrap.append(el('span', 'cs-label', t('channels:feed.settings.members')), list, el('span', 'cs-hint', t('channels:feed.settings.membersHint')));
    form.append(wrap);
  }
  form.append(field(t('channels:feed.settings.memo'), memo, t('channels:feed.settings.memoHint')));
  // 通知: 切ると完了・失敗・@あなた の知らせ（通知の一覧・スマホ・この PC）が止まる。承認・質問の待ちと未読の印は残る。DM でも同じ
  const initialNotify = channel.notify !== false;
  const notifyBox = createCheckbox({ checked: initialNotify });
  form.append(field(t('channels:feed.settings.notifyOn'), notifyBox, t('channels:feed.settings.notifyHint'), 'cs-check'));

  const error = el('p', 'cs-error');
  error.setAttribute('role', 'alert');
  const actions = el('div', 'cs-actions');
  const save = el('button', 'btn btn-primary', t('channels:feed.settings.save'));
  save.type = 'submit';
  actions.append(save);
  form.append(error, actions);
  dlg.append(form, dialogCloseButton(() => close(), 'dialog-close-corner'));
  document.body.append(dlg);

  const close = () => { dlg.close(); };
  dlg.addEventListener('close', () => { dlg.remove(); returnTo?.focus?.({ preventScroll: true }); });
  dlg.addEventListener('click', (e) => {
    if (e.target === dlg) { close(); return; }   // 背後の押下
    if (cwd?.popOpen() && !cwd.owns(e)) cwd.closePop();   // 作業フォルダーの面の外の押下は、その面だけ閉じる
  });
  // Esc は、作業フォルダーの面が開いていればその面だけ閉じる（ダイアログは閉じない）
  dlg.addEventListener('cancel', (e) => { if (cwd?.popOpen()) { e.preventDefault(); cwd.closePop(true); } });

  const run = async (fn) => {
    error.textContent = '';
    save.disabled = true;
    try { await fn(); close(); }
    catch (err) { error.textContent = t('channels:feed.settings.failed', { error: err?.message ?? String(err) }); }
    finally { save.disabled = false; }
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const args = { channelId: channel.id, memo: memo.value };
    if (notifyBox.checked !== initialNotify) args.notify = notifyBox.checked;
    if (!isDm) {
      Object.assign(args, { name: name.value.trim() || channel.name, purpose: purpose.value, cwd: cwd.value() || null, members: [...members] });
    }
    const send = (op, payload) => (host.invokeOn ? host.invokeOn(channel?.hostId, op, payload) : host.invoke(op, payload));
    run(() => send('channels.update', args));
  };
  dlg.showModal();
  (isDm ? memo : name).focus();
  return dlg;
}
