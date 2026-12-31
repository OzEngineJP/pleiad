import { t, lang as uiLang } from '../i18n.mjs';
import { tailInfo, penGlyph } from '../resend-band.mjs';
import { messageMenuPlan, CHILD_MENU, copyToClipboard, reportAiContent, setupMessageMenu, announce,
  messageMenuTitle, menuAsSheet } from '../message-actions.mjs';
import { messageLink, copyMessageLink } from '../message-refs.mjs';
import { ATTACHMENT_LINE, normalizeAttachmentPath, attachmentLine } from '../timeline.mjs';
import { randomId, el } from '../dom.mjs';
import { notify } from '../file-actions.mjs';
import { writeClipboard } from '../clipboard.mjs';
import { selectableText } from '../text-copy.mjs';

// 「引用して返信」で入力欄に入れる、発言の頭の字数（長い返答は … で切る）
const QUOTE_CHARS = 280;

export function createMessageEditing(ports) {
  async function resendFrom(m, edit) {
    if (ports.busy || m.dataset.resending || ports.rewindingNow === ports.current || ports.chatEdit.sending) return;
    const source = ports.current;
    m.dataset.resending = '1';
    try {
      const data = await ports.conversationRequests.loadSession(source);
      if (ports.current !== source || !m.isConnected || ports.busy) return;
      const index = data.messages.findIndex(row => row.uuid === m.dataset.uuid);
      if (index < 0) throw new Error(t('chat.message.notSaved'));
      const attached = ports.messageAttachments(data, index);
      // 印（[添付] / [Attachment]）は本文の位置のまま入力欄へ戻す。文中の位置を保つ（編集で印を消した添付は送らない。resendPayload）
      const content = { text: data.messages[index].text ?? '', attached };
      // 委譲された作業の会話は同じ会話では送り直せない（サーバーも断る）。分岐して送るだけにする
      const forkOnly = Boolean(ports.conversationRows.find(source)?.delegation);
      const tail = tailInfo(data.messages, index, { running: ports.isRunningHere(), forkOnly });
      // 何も消えない再送信は、確かめずにすぐ送り直す
      if (!edit && !tail.any && !forkOnly) { void rewindSend({ m, source, tail, text: content.text, attached }); return; }
      ports.chatEdit.begin({ id: m.dataset.uuid, time: m.querySelector(':scope > .who .when')?.textContent ?? '', tail }, content, { focus: edit ? 'text' : 'send' });
    } catch (e) { ports.composerError(t('chat.message.resendPrepareFailed', { error: e.message })); }
    finally { delete m.dataset.resending; }
  }

  /**
   * 発言のメニューを開く。hit.m は触れた発言、hit.part は続きの発言（見出しの行が無い）を右クリックしたとき。
   * at: { via } ⋯ のボタンの下に右を揃えて出す / { x, y } 押した位置 / { key: true } キーボード（⋯ の下）
   */
  function openMessageMenu({ m, part = false }, at = {}) {
    const head = ports.replyHead(m);
    const owner = part ? head : m;
    const more = (part ? head : m).querySelector(':scope > .who .who-more');
    const user = m.dataset.role === 'user';
    const kind = user ? (m.classList.contains('cmd') ? 'cmd' : 'user') : 'ai';
    const target = kind === 'ai' && !part ? ports.forkAtReplyEnd(m) : (m.dataset.uuid ? m : null);
    const canFork = Boolean(target) && ports.capsOf(ports.activeBackendId()).fork !== false;
    const command = kind === 'cmd' ? m.shellCommand?.() : null;
    const child = Boolean(m.closest('#workBody'));
    // 子の会話（作業のダイアログ）の行は data-uuid を持たず、この会話の入力欄とも別なので、引用は置かずリンクは無効
    const linkTarget = !child && m.dataset.uuid ? { sessionId: ports.current, uuid: m.dataset.uuid } : null;
    const link = linkTarget ? messageLink(linkTarget) : null;
    const sheet = menuAsSheet();
    const text = sheet ? selectableText(ports.copiedMessages(m), ':scope > .body', at.y) : null;
    const plan = messageMenuPlan({ kind, part, select: Boolean(text), canFork, shell: Boolean(command), source: kind === 'user', editable: Boolean(m.dataset.uuid),
      link: true, reply: child ? '' : t('chat.message.replyQuote'), ...(child ? CHILD_MENU : {}) });
    const busy = ports.busy || Boolean(ports.retiredHere());
    const run = {
      reply: () => quoteToComposer(ports.messageCopyText(m)),
      linkCopy: () => copyMessageLink(linkTarget),
      copy: () => copyToClipboard(ports.messageCopyText(m), owner.querySelector(':scope > .who .who-copy')),
      toComposer: () => ports.copyShellToComposer(command),
      fork: () => ports.forkFrom(target, { pending: more }),
      edit: () => resendFrom(m, true),
      resend: () => resendFrom(m, false),
      source: () => ports.showMessageSource({ text: ports.userRaw(m), at: m.querySelector(':scope > .who .when')?.textContent ?? '',
        opener: more }),
      report: reportAiContent,
    };
    // 会話の発言には絵文字を付ける先が無いので、頭の絵文字の列は置かない（Channels の投稿だけ）
    const items = plan.map(p => {
      if (p.sep) return { sep: true };
      const row = { label: p.label, icon: p.icon, disabled: busy && ['fork', 'edit', 'resend'].includes(p.key), onClick: run[p.key], ...(p.confirm ? { confirm: true } : {}) };
      if (p.key === 'selectText') row.text = () => text;
      if (p.key === 'linkCopy' && !link) Object.assign(row, { disabled: true, title: t('chat.message.linkUnavailable') });
      return row;
    });
    // シート・タッチは「時刻 · 送った人」（時刻を出す手段が押すことしか無いので）。マウスの浮きメニューは見出しなし（今のまま）
    const when = m.querySelector(':scope > .who .when')?.textContent ?? '';
    const name = user ? t('chat.message.you') : (head ?? m).querySelector(':scope > .who > span:not(.row-be):not(.when)')?.textContent ?? '';
    const title = messageMenuTitle({ time: when, name, pointer: undefined });
    let x = at.x, y = at.y, alignRight = false;
    if (at.via || at.key || (!x && !y)) {
      const r = (more ?? m).getBoundingClientRect();
      x = more ? r.right : r.left + 8; y = r.bottom + 4; alignRight = Boolean(more);
    }
    ports.closeMenu();
    owner.classList.add('menu-open');
    more?.setAttribute('aria-expanded', 'true');
    // シートに隠れるなら、押した発言を上へ送る（reveal）
    ports.showMenu(x, y, items, title, { alignRight, opener: more, sheet, reveal: owner, className: 'msg-menu', onClose: () => {
      owner.classList.remove('menu-open');
      more?.setAttribute('aria-expanded', 'false');
    } });
  }

  /** 「引用して返信」: 発言の頭を Markdown の引用（> ）にして入力欄の終わりへ足す（「入力欄に写す」と同じ足し方） */
  function quoteToComposer(text) {
    const flat = String(text ?? '').trim();
    const head = flat.length > QUOTE_CHARS ? `${flat.slice(0, QUOTE_CHARS).trimEnd()}…` : flat;
    if (!head) return;
    const quote = `${head.split(/\r?\n/).map(line => `> ${line}`.trimEnd()).join('\n')}\n\n`;
    const prompt = ports.$('prompt');
    ports.composerEditor.append(prompt.value && !prompt.value.endsWith('\n') ? `\n${quote}` : quote);
    prompt.dispatchEvent(new Event('input', { bubbles: true }));
    prompt.focus();
  }

  /** 送り直す発言の後ろの行（送り直すと消える範囲） */
  function rowsAfter(m) {
    const rows = [];
    for (let w = m.closest('.mw')?.nextElementSibling; w; w = w.nextElementSibling) if (!w.classList.contains('spine')) rows.push(w);
    return rows;
  }

  /** 送り直す本文と添付（入力欄の送信と同じ決め方: 文中に印の無い添付だけ末尾に印を足す） */
  function resendPayload(text, attached, sessionId) {
    const agentLang = ports.conversationRows.find(sessionId)?.agentLocale ?? uiLang;
    const marked = new Set(String(text).split(/\r?\n/).map(line => ATTACHMENT_LINE.exec(line.trim())?.[1]).filter(Boolean).map(normalizeAttachmentPath));
    const unmarked = attached.filter(a => !marked.has(normalizeAttachmentPath(a.path)));
    return {
      prompt: [text.trim(), unmarked.map(a => attachmentLine(agentLang, a.path)).join('\n')].filter(Boolean).join('\n\n'),
      attachments: attached.map(a => ({ path: a.path, name: a.name, mime: a.mime ?? '' })),
    };
  }

  /**
   * 同じ会話の中で送り直す（sendMessage の rewind）。消える範囲は先に畳み、サーバーが巻き戻して送り終えたら履歴を読み直して
   * 消えた発言を片付け、新しい発言の吹き出しを置く（会話は切り替えない）。送れなかったら畳んだ範囲を戻して理由を出す。成功したら true。
   * 押した時点の実行中の判定は、帯を開いたときのものではなく今のもの（開いたあとに走り出していたら、入力欄の帯を作り直して、もう一度押してもらう）。
   * 実行中かは送り直す会話（source）で見る（画面がいま開いている会話ではない）。止めてよいかは、押した時に見せた帯（tail.running）で決める。
   * 送る中身と設定は押した時に決め、巻き戻しと受け付けはサーバーの 1 つの操作（sendMessage の rewind）。設定を添えたら保存は待たない。
   * 巻き戻しは済んで受け付けだけが失敗したときは、rewind を外して同じ messageId で送り直す（起点の発言はもう無いので、巻き戻し直せない）
   */
  async function rewindSend({ m, source, tail, text, attached, editing = false, after = null }) {
    if (ports.runningIds.has(source) && !tail.running) {
      const next = { ...tail, running: true, any: true };
      if (editing) ports.chatEdit.setTail(next);
      return false;
    }
    const { prompt, attachments } = resendPayload(text, attached, source);
    const messageId = randomId();
    const doomed = rowsAfter(m);
    for (const w of doomed) w.classList.add('leaving');
    if (attached.length) ports.provisionalByMessage.set(messageId, attached.map(ports.provisionalPresent));
    ports.rewindingNow = source;
    // 設定は押した時の入力欄のもの（送り直す会話を開いているときだけ。メインの送信と同じ settings）。開いていなければ会話の保存済みの設定で届ける
    const captured = ports.current === source ? ports.captureSendSettings() : null;
    const settings = typeof captured?.worktreePending === 'boolean' ? captured : null;
    const request = { sessionId: source, messageId, prompt, ...(settings ? { settings } : {}), ...(attachments.length ? { attachments } : {}) };
    const done = async () => {
      ports.$('settingsError').textContent = '';
      announce(tail.users > 0 ? t('chat.resend.doneUsers', { count: tail.users }) : tail.saved > 0 ? t('chat.resend.doneReplies') : t('chat.resend.done'));
      // 履歴を読み直す。同じ先頭の行は残し、巻き戻した所から後ろだけ描き替える（消えた発言と新しい発言）
      if (ports.current === source) await ports.select(source, { reload: true });
      // 読み直せなかったときに、畳んだ行が隠れたまま残らないように（高さ 0・不透明度 0 のまま）
      for (const w of doomed) if (w.isConnected) w.remove();
      // 呼び手の後始末（ログインし直して自動で送ったときの「送りました」の行。resendFailedTurn）
      if (ports.current === source) after?.();
      return true;
    };
    try {
      if (!settings) {
        await ports.settingsWrites.get(source)?.catch(() => {});
        await ports.modeWrites.get(source);
      }
      await ports.conversationRequests.sendMessage({ ...request, rewind: { beforeMessageId: m.dataset.uuid, ...(tail.running ? { stopRunning: true } : {}) } });
      return await done();
    } catch (e) {
      for (const w of doomed) w.classList.remove('leaving');
      // サーバーの見立ては「実行中」だった（開いたあとに走り出した）。帯を作り直して、もう一度押してもらう
      if (e.code === 'SESSION_RUNNING' && !tail.running && editing) ports.chatEdit.setTail({ ...tail, running: true, any: true });
      ports.composerError(t('chat.resend.failed', { error: e.message }));
      const data = await ports.conversationRequests.loadSession(source).catch(() => null);
      const uuids = list => (list ?? []).map(x => x.uuid).join();
      if (data && ports.current === source && uuids(data.messages?.slice(ports.base)) !== uuids(ports.messages)) {
        // 巻き戻しは済んでいる（受け付けだけが失敗した）。同じ本文を、巻き戻さずに同じ messageId で送る
        try {
          await ports.conversationRequests.sendMessage(request);
          return await done();
        } catch (retry) {
          ports.provisionalByMessage.delete(messageId);
          const copied = await writeClipboard(prompt);
          ports.composerError(copied ? t('chat.resend.failedCopied', { error: retry.message }) : t('chat.resend.failed', { error: retry.message }));
          ports.select(source, { reload: true }).catch(() => {});
          return false;
        }
      }
      ports.provisionalByMessage.delete(messageId);
      return false;
    } finally { ports.rewindingNow = null; }
  }

  /** 元の発言の行 */
  function editRow(id) {
    return [...ports.thread.querySelectorAll('.m[data-uuid]')].find(x => x.dataset.uuid === id) ?? null;
  }

  /** 履歴から見た元の発言と、送り直すと消えるものの見立て。無ければ null */
  function editTarget(id) {
    if (!ports.current) return null;
    const local = ports.messages.findIndex(x => x.uuid === id);
    if (local < 0) return null;
    const forkOnly = Boolean(ports.conversationRows.current()?.delegation);
    return { index: ports.base + local, tail: tailInfo(ports.messages, local, { running: ports.isRunningHere(), forkOnly }) };
  }

  function editWrite({ text, attached, editing }) {
    ports.shellComposer.reset();
    ports.attached = attached.slice();
    ports.chatAttach.dropFailed();
    ports.composerEditor.restoreDraft(text, editing);
    ports.fitPrompt();
    ports.renderAttached();
  }

  function editTakeExtra() {
    const at = ports.schedules.armed(ports.current);
    if (at === undefined) return undefined;
    ports.schedules.disarm(ports.current);
    ports.paintArmed();
    return at;
  }

  function editPutExtra(at) {
    if (ports.current) ports.schedules.arm(ports.current, at);
    ports.paintArmed();
  }

  let editObserver = null;

  /** 元の発言に「編集中」の札を付け、消える範囲の行を薄くする。帯を開いたあとに（走っている返答などで）増える行にも付ける */
  function editDecorate(id, on, tail) {
    editObserver?.disconnect();
    editObserver = null;
    for (const w of ports.thread.querySelectorAll('.mw.doomed')) w.classList.remove('doomed');
    for (const x of ports.thread.querySelectorAll('.editing-tag')) x.remove();
    for (const x of ports.thread.querySelectorAll('.edit-src')) x.classList.remove('edit-src');
    if (!on) return;
    const m = editRow(id);
    if (!m) return;
    m.classList.add('edit-src');
    const tag = el('span', 'editing-tag');
    tag.append(penGlyph(), t('chat.resend.tag'));
    const name = m.querySelector(':scope > .who > span:not(.row-be):not(.when)');
    (name ?? m.querySelector(':scope > .who'))?.after(tag);
    if (!tail?.any || tail.forkOnly) return;
    for (const w of rowsAfter(m)) w.classList.add('doomed');
    const mw = m.closest('.mw');
    if (typeof MutationObserver !== 'function' || !mw) return;
    editObserver = new MutationObserver((records) => {
      for (const record of records) for (const node of record.addedNodes) {
        if (node.nodeType === 1 && node.classList.contains('mw') && (mw.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING)) node.classList.add('doomed');
      }
    });
    editObserver.observe(ports.thread, { childList: true });
  }

  function editLocate(id) {
    const m = editRow(id);
    const row = m?.closest('.mw');
    if (m && row) ports.nav.scrollToRow(row, 90, () => ports.flashMessage(m));
  }

  /** 送れない理由（設定の保存待ち・送っている途中の添付）があれば、理由を出して true */
  function editBlocked() {
    if (ports.composerWait.held) { ports.composerWait.point(); return true; }
    const reason = ports.uploadBlockReason();
    if (reason) { notify(reason); ports.flashAttachEntry(); return true; }
    return false;
  }

  async function editSend({ id, text, attached, tail }) {
    if (editBlocked()) return false;
    const m = editRow(id);
    if (!m) { ports.chatEdit.targetLost(); return false; }
    return rewindSend({ m, source: ports.current, tail, text, attached, editing: true });
  }

  async function editBranch({ id, text, attached }) {
    if (editBlocked()) return false;
    const m = editRow(id);
    const found = editTarget(id);
    if (!m || !found) { ports.chatEdit.targetLost(); return false; }
    const source = ports.current;
    const stash = ports.chatEdit.stashed();
    const made = await ports.forkFrom(m, { draft: { text, attached, editing: ports.composerEditor.snapshotEditing(), index: found.index } });
    // 分岐の先へ移ったなら、元の会話の下書きは編集前の書きかけに戻す（直した内容は分岐の先へ渡った）。移れなかったら（理由は forkFrom が出した）開いたまま。
    // 分岐の先へ送れたのに移れなかったときは、編集を終える（開いたままだと、同じ内容をもう一度送れてしまう）
    if (ports.current === source) return Boolean(made?.sent);
    ports.persistDraft(source, { text: stash?.text ?? '', attached: stash?.attached ?? [], editing: stash?.editing, version: 2, dirty: true }).catch(() => {});
    if (stash?.extra !== undefined) ports.schedules.arm(source, stash.extra);
    announce(t('chat.resend.doneBranch'));
    return false;
  }

  /** 履歴を描き直したあと: 元の発言がまだあれば札と薄めを付け直し、無ければ編集をやめる（送っている間は rewindSend が読み直すので触らない） */
  function syncEdit() {
    if (!ports.chatEdit.active || ports.chatEdit.sending) return;
    const found = editTarget(ports.chatEdit.id);
    if (!found) { ports.chatEdit.targetLost(); return; }
    ports.chatEdit.setTail(found.tail);
  }

  /** 走り出した・止まったとき、帯の「走っている返答は止まる」とボタンの名前だけを合わせる */
  function syncEditTail() {
    const tail = ports.chatEdit.tail;
    if (!tail || ports.chatEdit.sending) return;
    const running = ports.isRunningHere();
    if (running === tail.running) return;
    ports.chatEdit.setTail({ ...tail, running, any: tail.saved > 0 || running });
  }

  function setUuid(m, uuid) {
    if (!uuid) return;
    m.dataset.uuid = uuid;   // ⋯ のメニューの「ここから分岐」は、uuid が分かった発言だけに出る（openMessageMenu）
  }

  function mountMessageMenus() {
    setupMessageMenu(ports.thread, {
      resolve: (target) => {
        const m = target.closest('.m[data-role]');
        if (!m) return null;
        return { m, part: m.classList.contains('ai') && m.classList.contains('cont') };
      },
      open: (hit, at) => openMessageMenu(hit, at),
    });
    // 作業のダイアログの子の会話の発言も、同じメニュー（項目は CHILD_MENU で絞る）
    setupMessageMenu(ports.$('workBody'), {
      resolve: (target) => {
        const m = target.closest('.m[data-role]');
        if (!m) return null;
        return { m, part: m.classList.contains('ai') && m.classList.contains('cont') };
      },
      open: (hit, at) => openMessageMenu(hit, at),
    });
    const editRead = () => ({ text: ports.shellComposer.draftText(), attached: ports.orderedAttachments(), editing: ports.shellComposer.active ? undefined : ports.composerEditor.snapshotEditing() });
    return { editRead };
  }

  return { resendFrom, openMessageMenu, resendPayload, rewindSend, editTarget, editWrite, editTakeExtra, editPutExtra, editDecorate, editLocate, editSend, editBranch, syncEdit, syncEditTail, setUuid, mountMessageMenus };
}
