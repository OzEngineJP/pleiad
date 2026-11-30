import { shortPath } from './worktree-ui.mjs';
import { t } from './i18n.mjs';
import { el, svgEl, dotsIcon } from './dom.mjs';
import { whenText, leftText } from './schedule-times.mjs';

// 送信待ちが何を待っているか（core/message-queue.mjs の waiting）。待ちの理由が無い送信待ち（受け付けたばかり）は「送信中」
function queuedLabel(wait) {
  // 次のターンの設定の予約がある間は、main の返答が終わった時点（裏だけを待つ間も含む）で流れる（core/message-queue.mjs）
  if (wait?.reason === 'turn') return wait.detail === 'reserved' ? t('outbox.waitReply') : t('outbox.waitTurn');
  if (wait?.reason === 'order') return t('outbox.waitOrder');
  if (wait?.reason === 'preparing') return t('outbox.preparing');
  return t('chat.delivery.sending');
}

/**
 * 送った発言の吹き出しの下の 1 行を、渡るまでの間の姿へ描く（docs/design-system.md「送信の表示」）。
 * 送信待ち・保留・結果不明・送れなかったものは、入力欄の上のカードではなく、会話の中の吹き出しの下に出す。
 *   queued   送信待ち（待っている理由）            ［取り消す］（act.edit があれば［編集］も）
 *   paused   送信を保留中（中断のあと）             ［再送する］［取り消す］
 *   unknown  送信結果を確認できません ＋ 注意の一文  ［再送する］［取り消す］
 *   failed   ✕ 送れませんでした · 理由              ［再送する］［取り消す］
 * 「送信中」（渡る前の弧と一言）は conversation-view.mjs の markDelivery が描く。
 * @param {HTMLElement} status 吹き出しの下の .outbox-status
 * @param {'queued'|'paused'|'unknown'|'failed'} kind
 * @param {{ waiting?: object|null, error?: string, act?: Record<string, () => Promise<unknown>> }} [o]
 *   act: 押したときの動き（retry・cancel・edit のうち使うもの）。失敗したら行の中に理由を出す
 */
export function paintUnsent(status, kind, { waiting = null, error = '', act = {} } = {}) {
  status.classList.remove('outbox-status-mark', 'outbox-fix', 'conn-fail');
  status.classList.add('outbox-status-failed');
  delete status.dataset.connectors;
  if (kind === 'failed') status.replaceChildren(el('b', null, t('chat.delivery.failed')), document.createTextNode(error ? ` · ${error}` : ''));
  else if (kind === 'unknown') status.replaceChildren(el('b', null, t('outbox.status.unknown')), el('span', 'hint', t('outbox.unknownHint')));
  else status.replaceChildren(document.createTextNode(kind === 'paused' ? t('outbox.status.paused') : queuedLabel(waiting)));
  unsentActions(status, kind === 'queued' ? ['edit', 'cancel'] : ['retry', 'cancel'], act);
}

/** 吹き出しの下の行に操作のボタンを足す（act に無いものは出さない）。押して失敗したら、行の最後に理由を出す */
export function unsentActions(status, names, act) {
  for (const name of names) {
    if (!act[name]) continue;
    const button = el('button', 'btn', name === 'retry' ? t('outbox.retry') : name === 'edit' ? t('schedule.rowEdit') : t('outbox.cancel'));
    button.type = 'button';
    button.onclick = async () => {
      button.disabled = true;
      status.querySelector(':scope > .hint.err')?.remove();
      try { await act[name](); }
      catch (e) { status.append(el('span', 'hint err', e?.message ?? String(e))); }
      finally { button.disabled = false; }
    };
    status.append(button);
  }
}

// 画面に出した送信予定の id。新しく増えた行だけ、下から滑り込ませる
const seenSchedules = new Set();

/**
 * 送信予定の 1 行（docs/design-system.md「送信日時の指定」）。時刻を強い字、「あと 7 時間」と本文を弱い字にして 1 行に畳む。
 * 操作は［今すぐ送る］［編集］［取り消す］。枠が 540px より狭ければ ⋯ にまとめる。
 * 時刻を過ぎても送らなかった予定（entry.held）は「9:00 を過ぎました」と理由を出し、［今すぐ送る］［取り消す］で確かめさせる。
 */
function scheduleRow(entry, actions, now) {
  const missed = Boolean(entry.held);
  const row = el('div', `sched${missed ? ' missed' : ''}`);
  row.dataset.scheduleId = entry.id;
  const when = el('span', 'when');
  const svg = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(svgEl('circle', { cx: 12, cy: 12, r: 8 }), svgEl('path', { d: 'M12 7v5l3 2' }));
  when.append(svg, document.createTextNode(missed ? t('schedule.rowMissed', { when: whenText(entry.at, now) }) : whenText(entry.at, now)));
  if (!missed) when.append(el('span', 'left', `· ${leftText(entry.at, now)}`));
  const text = el('span', 'txt', missed ? `${t('schedule.rowMissedWhy')} ${entry.args?.prompt ?? ''}` : entry.args?.prompt ?? '');
  text.title = entry.args?.prompt ?? '';
  const acts = el('span', 'acts');
  const button = (name, label, cls) => {
    const b = el('button', `btn${cls ? ` ${cls}` : ''}`, label); b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      try { await actions[name](entry); }
      catch (e) { text.textContent = e.message; b.disabled = false; }
    };
    return b;
  };
  acts.append(button('now', t('schedule.sendNow'), 'btn-blue'), ...(missed ? [] : [button('edit', t('schedule.rowEdit'))]), button('cancel', t('schedule.rowCancel')));
  const more = el('button', 'btn more'); more.type = 'button';
  more.setAttribute('aria-label', t('schedule.rowMore')); more.setAttribute('aria-expanded', 'false');
  more.append(dotsIcon());
  more.onclick = () => { const open = row.classList.toggle('open'); more.setAttribute('aria-expanded', String(open)); };
  row.append(when, text, acts, more);
  if (!seenSchedules.has(entry.id)) {
    seenSchedules.add(entry.id);
    row.classList.add('enter');
    requestAnimationFrame(() => requestAnimationFrame(() => row.classList.remove('enter')));
  }
  return row;
}

/**
 * 入力欄の上の送信予定の行（送信待ちのメッセージは会話の中の吹き出しへ出す。paintUnsent）。
 * @param {object[]} schedules この会話の送信予定（schedule.json の kind: 'send'。時刻順）
 * @param {{ now: Function, edit: Function, cancel: Function }|null} scheduleActions
 */
export function renderOutbox(root, schedules = [], scheduleActions = null) {
  root.replaceChildren();
  if (scheduleActions) {
    const now = Date.now();
    for (const entry of schedules) root.append(scheduleRow(entry, scheduleActions, now));
  }
  root.hidden = !root.children.length;
}

export function createChatOutbox(ports) {
  let scheduleActions, limitOp, schedules;

  /** 入力欄の上は送信予定だけ。送った発言は会話の中の吹き出しに出す（送信待ち・保留は conversation-view.mjs の syncOutboxRows、送りかけは paintReceiptRow） */
  function paintOutbox() {
    renderOutbox(ports.$('outbox'), schedules.forSession(ports.current), scheduleActions);
    paintReceiptRow(ports.mainView, ports.current, () => ports.submit({ retry: true }));
    // 保留の件数で「再開」の字が変わる（renderSessions より先に届くこともある）
    ports.syncResume();
  }

  /**
   * 送りかけの発言の吹き出しを、会話（view。主か子のモーダル）の中に出す・描き直す。応答を待つ間は「送信中」、応答が無かったものは
   * 「送信結果を確認できません」、送れなかったものは「送れませんでした · 理由」。ページを開き直したあとの受け取りは、結果不明として出す。
   * サーバーの送信待ちが持っている発言の姿はそちらが決める（conversation-view.mjs の syncOutboxRows）ので、受け取りは捨てる。
   * retry: 吹き出しの［再送する］（欄ごとの送り直し）
   */
  function paintReceiptRow(view, id, retry) {
    const receipt = ports.receiptFor(id);
    if (!receipt || (view === ports.mainView && ports.loadingSession && ports.loadingSession !== ports.freshSessionId)) return;
    const sending = ports.conversationWrites.isSending(receipt.messageId) || ports.sendingIds.has(receipt.messageId);
    let row = view.messageRow(receipt.messageId);
    // サーバーの送信待ちに載った・もう会話の行になって渡った（送信中の印も、送れなかった印も付いていない）: 役目を終えた
    if ((ports.outboxes.get(id) ?? []).some(m => m.id === receipt.messageId)
      || (!sending && row && !row.dataset.unsent && !row.dataset.deliverySending)) { ports.settleReceipt(receipt.messageId); return; }
    row ??= view.ensureMessageRow(receipt.messageId, receipt.prompt, new Date().toISOString());
    if (sending) {
      if (row.dataset.unsent || !row.dataset.deliverySending) view.markDelivery(row, 'sending');
      return;
    }
    const local = ports.unsentLocal.get(receipt.messageId) ?? { kind: 'unknown' };
    if (row.dataset.unsent === local.kind) return;
    view.paintUnsentRow(row, local.kind, { error: local.error, leave: ['cancel'], act: { retry, cancel: () => ports.cancelReceipt(receipt) } });
  }

  function restoreScheduled(entry) {
    if (ports.current !== entry.sessionId) return;
    const prompt = entry.args?.prompt ?? '';
    const field = ports.$('prompt');
    const current = field.value;
    if (current.trim()) field.setRangeText(`${prompt}\n\n`, 0, 0);
    else field.value = prompt;
    for (const a of entry.args?.attachments ?? []) {
      if (!ports.attachedByPath(a.path)) ports.attached.push({ path: a.path, name: a.name ?? shortPath(a.path), kind: 'file', mime: a.mime ?? '', from: 'host' });
    }
    schedules.arm(entry.sessionId, entry.at);
    ports.renderAttached(); ports.fitPrompt(); paintArmed();
    ports.saveDraft().catch(() => {});
    ports.$('prompt').focus();
  }

  /** 時刻のチップ「◷ 10/4（日）9:00 ×」と、入力欄の下の「送ると、〜の送信予定にし直します」 */
  function paintArmed() {
    const at = schedules.armed(ports.current);
    const chip = ports.$('armedChip'), note = ports.$('armedNote');
    const was = !chip.hidden;
    chip.hidden = !at;
    if (was !== Boolean(at)) ports.controls.fit();
    if (!at) { if (note.dataset.armed) { note.hidden = true; delete note.dataset.armed; } return; }
    ports.$('armedText').textContent = whenText(at);
    note.dataset.armed = '1';
    note.hidden = false; note.classList.remove('quiet');
    note.textContent = t('schedule.armedNoteEdit', { when: whenText(at) });
  }

  function receiveSchedules(ev) {
    schedules.receive(ev.entries);
  }

  /** いま日時を指定して送れるか（送る中身があり、シェルの形でなく、送れる会話か） */
  function canScheduleHere() { return Boolean((ports.$('prompt').value.trim() || ports.attached.length) && !ports.composerShellMode && !ports.retiredHere()); }

  function syncSendMore() { ports.$('sendMore').disabled = !canScheduleHere() || ports.$('send').disabled; }

  function initSubmissions() {
    const submittingMessages = new Set();
    scheduleActions = {
      now: entry => schedules.sendNow(entry.id),
      cancel: entry => schedules.cancel(entry.id),
      async edit(entry) {
        const taken = await schedules.cancel(entry.id);
        if (taken?.entry) restoreScheduled(taken.entry);
      },
    };
    return { submittingMessages };
  }

  function initSchedules() {
    limitOp = ports.conversationSupport.invoke;
    schedules = ports.createConversationSchedules({
      invoke: limitOp,
      generation: () => ports.transport.generation,
      changed() {
        paintOutbox();
        ports.workComposer?.paintOutbox();
        ports.syncWorkResume();
        ports.renderSessions();
        ports.channelsUi.schedulesChanged();
      },
    });
    return { limitOp, schedules };
  }

  function mountSchedule() {
    const sendMenu = ports.chatComposer.useSchedule({
      context: () => ({ available: canScheduleHere() }),
      // 窓を閉じても動き続けるか（常駐しているか）。動き続けないときだけ、面の一言「閉じている間は送れません」を出す
      environment: () => ports.channelActions.scheduleEnvironment(ports.runtime.hostTimeZone),
      onSchedule: (at) => ports.submit({ at }),
      onSendNow: () => ports.submit({ at: null }) });
    ports.$('armedRemove').onclick = () => { schedules.disarm(ports.current); paintArmed(); ports.$('prompt').focus(); };
    // 時刻が近づくと「あと 7 時間」が変わる。予定のある会話を開いている間だけ、30 秒ごとに描き直す
    setInterval(() => { if (ports.current && schedules.forSession(ports.current).some(r => !r.held)) paintOutbox(); }, 30_000);
    return { sendMenu };
  }

  return { paintOutbox, paintReceiptRow, paintArmed, receiveSchedules, syncSendMore, initSubmissions, initSchedules, mountSchedule };
}
