import { personalNotice } from '../plus-personal-access.mjs';
import { mountResendBand } from '../generated/react.mjs';
import { rememberComposerTemplate, createComposer, composerEls } from './composer.mjs';
import { t } from '../i18n.mjs';
import { notify } from '../file-actions.mjs';
import { runMark } from '../arc.mjs';
import { announce } from '../message-actions.mjs';
import { createRecall } from './recall.mjs';
import { inputPrefs } from './input-prefs.mjs';
import { ATTACHMENT_LINE } from '../timeline.mjs';
import { createSuggestion } from './suggestion.mjs';
import { setShownOnChange } from '../ui/shown-state.mjs';
import { hostOrOwn, isOwnHost, noHost } from '../host-ref.mjs';
import { settleForSend } from '../host-router.mjs';
import { failureOf } from '../host-connection.mjs';
import { workspaceClaim } from '../current-workspace.mjs';

// 会話がまだ無い間も、初回送信と同じクラウドを起こして実 ID で添付を送る。
export function draftAttachmentHost(ports) {
  const fresh = (status, id) => status?.freshCloud && id === status.host?.id;
  return {
    draftWorkspace: () => workspaceClaim(ports.plusHost).workspaceId,
    draftHost() {
      const request = ports.draft?.creationRequest;
      const id = request ? request.hostId : ports.mainHostId?.();
      return fresh(ports.plusHost?.status, id) ? id : hostOrOwn(id);
    },
    prepareDraftHost(id, workspace) {
      const status = ports.plusHost?.status;
      if (!fresh(status, id)) return null;
      // 仮 ID は別のワークスペースでも同じ。順番待ちの間に替わったら起こさない。
      if (workspace !== undefined && workspace !== this.draftWorkspace()) throw noHost('first cloud');
      const connection = ports.hostConnections.hostConnection(id);
      return wake(connection, status);
    },
  };
  async function wake(connection, status) {
    await settleForSend(connection, { cause: 'first-send' });
    if (connection.state !== 'ready') throw failureOf(connection.hostId, connection.state);
    const current = ports.plusHost.status;
    if (current.tenant?.id !== status.tenant?.id || current.accountId !== status.accountId ||
        !isOwnHost(current.host?.id)) throw noHost('first cloud');
    return current.host.id;
  }
}

export function createMainComposer(ports) {
  let chatComposer, chatAttach, composerEditor, composerWait, chatEdit, chatRecall, chatSuggestion;

  let composerPlain = false, composerShellMode = null;

  function setShellMode(active, mode) {
    composerPlain = active;
    composerShellMode = mode;
  }

  // 入力欄の ↑ で送信済みのメッセージを呼び出す（web/composer/recall.mjs。設定 › 入力）。並びはこの会話 → ほかの会話の新しい順
  // （sessions.sentMessages。検索の写しはターンの終わりに追いつくので、このページで送ったばかりの分を先に足す）
  const recentSent = [];

  const RECENT_SENT_MAX = 50;

  function noteSent(sessionId, text, shell = false) {
    if (!sessionId || !String(text ?? '').trim()) return null;
    const item = { sessionId, title: '', uuid: '', at: new Date().toISOString(), text: String(text), shell };
    recentSent.unshift(item);
    recentSent.length = Math.min(recentSent.length, RECENT_SENT_MAX);
    return item;
  }

  async function loadSentMessages(shell, { offset = 0, limit = 1 } = {}) {
    const { items = [], nextOffset = null } = await ports.conversationRequests.sentMessages({ sessionId: ports.current, shell, limit, offset });
    const local = offset === 0 ? recentSent.filter(r => r.shell === shell && r.sessionId === ports.current) : [];
    const seen = new Set();
    const merged = [...local, ...items].filter(r => { const key = r.text.trim(); if (!key || seen.has(key)) return false; seen.add(key); return true; })
      .map(r => (r.title || r.sessionId !== ports.current ? r : { ...r, title: ports.conversationRows.find(r.sessionId)?.title ?? '' }));
    return { items: merged, nextOffset };
  }

  /** 呼び出したものを欄に入れる。文中の添付の印があれば、その発言の添付も戻す（再送信と同じ。recalledAttachments） */
  function putRecalled(item) {
    ports.attached = [];
    ports.$('prompt').value = item.text;
    ports.fitPrompt(); ports.renderAttached();
    if (!ports.shellComposer.active && item.uuid && item.text.split(/\r?\n/).some(line => ATTACHMENT_LINE.test(line.trim()))) void recalledAttachments(item);
  }

  async function recalledAttachments(item) {
    const data = await ports.conversationRequests.loadSession(item.sessionId).catch(() => null);
    const index = data?.messages?.findIndex(row => row.uuid === item.uuid) ?? -1;
    if (index < 0 || ports.$('prompt').value !== item.text || !chatRecall.active) return;
    ports.attached = ports.messageAttachments(data, index);
    // 印は添付の実体があるときだけ札になる。実体を置いたので値を入れ直す（入れ直さないと印が字のまま残り、末尾にも札が付く）
    ports.$('prompt').value = item.text;
    ports.fitPrompt();
    ports.renderAttached();
  }

  // 次のメッセージの候補（web/composer/suggestion.mjs。設定 › 入力）。会話ごとに最後に届いたもの（promptSuggestion の出来事）を持つ。
  // 送った・別の端末から発言が入ったら捨てる
  const suggestions = new Map();

  function dropSuggestion(sessionId) {
    if (!suggestions.delete(sessionId) && sessionId !== ports.current) return;
    if (sessionId === ports.current) chatSuggestion.set(null);
  }

  // 開いていない会話の候補も覚え、開いている会話の候補はすぐ表示する。
  function receiveSuggestion(ev) {
    suggestions.set(ev.sessionId, ev.text);
    if (ev.sessionId === ports.current) chatSuggestion.set(ev.text);
  }

  function receiveWorktreePending(ev) {
    const row = ports.conversationRows.find(ev.sessionId);
    if (row) row.worktreePending = ev.worktreePending;
  }

  /** 実行状態から見た目を合わせる。走っている本数ではなく「この画面が走っているか」で決める。 */
  function syncRunState() {
    const here = ports.isRunningHere();
    const row = ports.conversationRows.current();
    const deletedBot = row?.deletedBot;
    // Pleiad の外で作った Antigravity の会話は閲覧用。理由を入力欄の上に出し、入力欄は消さずに薄くして送れなくする
    const readOnly = personalNotice();
    const viewOnly = Boolean(readOnly) || (!deletedBot && Boolean(row?.viewOnly));
    const notice = readOnly || (deletedBot ? t('deletedBotReadOnly') : viewOnly ? ports.retiredHere() : '');
    const noticeEl = ports.$('deletedBotNotice'), composerEl = ports.$('composer');
    setShownOnChange(noticeEl, Boolean(notice));
    noticeEl.textContent = notice;
    // 入力欄が見えている間（閲覧用）の理由は、入力欄の中の先頭に置く。入力欄は履歴の下端に重なるので、外に置くと入力欄に隠れる
    // （入力欄の高さは履歴の末尾の余白が測っている）。消えた bot の会話は入力欄ごと隠すので、これまでどおり外に置く
    if (viewOnly && noticeEl.parentElement !== composerEl) composerEl.prepend(noticeEl);
    else if (!viewOnly && noticeEl.parentElement === composerEl) composerEl.before(noticeEl);
    setShownOnChange(composerEl, !deletedBot);
    ports.$('composer').classList.toggle('view-only', viewOnly);
    // 入力を閉じる（開き直しや切り替えで外れても、ここで閉じ直す）。閲覧用でなくなったら、ここで閉じた分だけ開ける
    const prompt = ports.$('prompt');
    if (viewOnly) { prompt.disabled = true; prompt.dataset.viewOnly = ''; }
    else if (prompt.dataset.viewOnly !== undefined) { delete prompt.dataset.viewOnly; prompt.disabled = false; }
    ports.voiceUi.sync();
    ports.nav.syncRunning();
    // エージェント・作業ディレクトリは実行中も次のターンの分を予約できる（チップは無効にしない）
    // 新規会話は会話の ID を受け取ったら、履歴の応答を待たずに送れる
    ports.$("send").disabled = ports.submittingMessages.has(ports.current)
      || ports.loadingSession === ports.current && Boolean(ports.current) && ports.current !== ports.freshSessionId
      || ports.noAgent.blocks() || ports.composerWait.blocksSend() || Boolean(ports.retiredHere()) || ports.connStatus.blocksSend() || Boolean(composerShellMode ? null : ports.uploadBlockReason());
    // 送れない理由（送信中・失敗の添付）は送信ボタンの title に出す
    const sendBtn = ports.$("send"), upReason = composerShellMode ? null : ports.uploadBlockReason();
    if (upReason) { if (sendBtn.dataset.upBlock === undefined) sendBtn.dataset.upBlock = sendBtn.getAttribute("title") ?? ""; sendBtn.setAttribute("title", upReason); }
    else if (sendBtn.dataset.upBlock !== undefined) { sendBtn.setAttribute("title", sendBtn.dataset.upBlock); delete sendBtn.dataset.upBlock; }
    ports.syncStopAndResume();
    ports.syncEditTail();   // 編集中の帯の「走っている返答は止まる」
    ports.chatSuggestion.refresh();   // 次のメッセージの候補は、返答が終わってから出す
    ports.controls.fit();   // 中断が出入りすると行の幅の配分が変わる
    if (!here) {
      ports.closeTurnEl();
      // ターンは終わったが裏の作業が残っている。末尾の節は消さずに衛星にする（中断は出さない）
      // 待てないもの（端末・裏のコマンド）だけが残っているときも、止める口（バックグラウンド N）のために行を残す
      if ((ports.behindHere() || ports.backgroundCounts().live) && !ports.loadingSession) ports.activity.show(ports.activity.text || t("activity.waitingBackground"));
      else ports.activity.hide();
    }
  }

  function captureTemplate() {
    // 入力欄の骨組みを写しておく（スレッドの入力欄はこの写しから作る。web/composer/composer.mjs）
    rememberComposerTemplate(ports.$("composer"));
  }

  function mountInput() {
    chatComposer = createComposer({
      els: composerEls(""), t, pill: true,
      attach: {
        host: { operations: ports.conversationRequests.attachments, whenOnline: (err) => ports.whenOnline(err), openImage: (src, name, path) => ports.openLightbox(src, name, path),
          filePreview: { open: (...a) => ports.filePreview.open(...a) },
          ...draftAttachmentHost(ports) },
        owner: () => ports.current ?? null,
        store: { get: () => ports.attached, set: (items) => { ports.attached = items; } },
        accepts: () => composerWait.accepts(),
        say: (text) => ports.composerError(text),
        notify: (text) => notify(text),
        onChange: ports.saveDraftSoon,
        changeOnAtoms: false,
        onRender: () => syncRunState(),
        adopt: (...args) => ports.adoptAttachment(...args),
        thumbnails: true,
        locale: () => ports.composerAgentLang(),
      },
      isPlain: () => composerPlain,
      wait: { runMark, onChange: () => syncRunState() },
      // 入力欄の `!` と「/」の候補が開いている間は、その操作を先に取る（Ctrl+Enter は送信のまま）。次に候補の Tab、↑ の呼び出し
      keys: [(e) => ports.shellComposer.keydown(e), (e) => ports.slashSkills.keydown(e), (e) => chatSuggestion.keydown(e), (e) => chatRecall.keydown(e)],
      onSubmit: () => ports.submit(),
      onSchedule: () => ports.sendMenu.open(),
    });
    chatAttach = chatComposer.attach, composerEditor = chatComposer.editor, composerWait = chatComposer.wait;
    // 発言の ⋯ › 「編集して再送信」「再送信」は、いつもの入力欄を「編集中」にする（web/composer/edit-mode.mjs）。関数は下で宣言する
    chatEdit = chatComposer.useEdit({
      mountBand: mountResendBand,
      announce: (text) => announce(text),
      host: {
        read: () => ports.editRead(), write: (content) => ports.editWrite(content),
        send: (ctx) => ports.editSend(ctx), branch: (ctx) => ports.editBranch(ctx),
        decorate: (id, on, tail) => ports.editDecorate(id, on, tail), locate: (id) => ports.editLocate(id),
        takeExtra: () => ports.editTakeExtra(), putExtra: (extra) => ports.editPutExtra(extra),
        change: () => ports.saveDraftSoon(),
      },
    });
    chatRecall = createRecall({
      prompt: ports.$('prompt'), box: ports.$('cbox'), t,
      enabled: () => inputPrefs(ports.prefs).historyRecall,
      blocked: () => chatEdit.active || ports.slashSkills.isOpen?.(),
      shell: () => ports.shellComposer.active,
      load: options => loadSentMessages(options.shell, options),
      current: () => ports.current,
      take: () => ({ text: ports.$('prompt').value, attached: ports.attached.slice(), editing: composerEditor.snapshotEditing() }),
      restore: (draft) => { ports.attached = draft?.attached ?? []; composerEditor.restoreDraft(draft?.text ?? '', draft?.editing); ports.fitPrompt(); ports.renderAttached(); },
      put: (item) => putRecalled(item),
      // タッチの画面は欄の右に履歴のボタン。候補を入れるボタンが出ている間は譲る
      touch: () => matchMedia('(pointer:coarse)').matches,
      covered: () => chatSuggestion.visible,
    });
    chatSuggestion = createSuggestion({
      prompt: ports.$('prompt'), box: ports.$('cbox'), t,
      touch: () => matchMedia('(pointer:coarse)').matches,
      enabled: () => inputPrefs(ports.prefs).suggestions,
      blocked: () => !ports.current || ports.current === ports.freshSessionId || ports.isRunningHere() || chatEdit.active || chatRecall.active
        || ports.shellComposer.active || ports.shellComposer.blocked || Boolean(ports.loadingSession),
      accept: (text) => {
        suggestions.delete(ports.current);
        const prompt = ports.$('prompt');
        prompt.value = text;
        prompt.setSelectionRange?.(text.length, text.length);
        prompt.dispatchEvent(new Event('input', { bubbles: true }));
        prompt.focus();
      },
      announce: (text) => announce(text),
      // Esc で消した候補は、次の返答で新しい候補が届くまで出さない
      dismiss: () => suggestions.delete(ports.current),
      painted: () => chatRecall.refresh(),
    });
    ports.$('prompt').addEventListener('input', () => { chatRecall.input(); chatSuggestion.refresh(); });
    ports.$('prompt').addEventListener('focus', () => chatSuggestion.refresh());
    // プレビューで付けたコメントの束（web/ui/preview/CommentTray.tsx）。今の会話のものだけを出し、会話が替わると renderAttached（下書きを読み直す）から描き直す
    const trayHost = ports.$('commentTray');
    const commentTray = trayHost ? ports.mountCommentTray(trayHost, {
      scope: () => ports.current ?? null,
      // パスの無いもの（会話の中の画像・図・コード）は、会話の中の元の要素から開き直す（web/ui/side-tools/conversation-panels.mjs）
      open: (c) => c.path ? ports.filePreview.open({ path: c.path, line: null }, null)
        : document.dispatchEvent(new CustomEvent('pleiad-chat-reopen', { detail: { id: c.file } })),
    }) : null;
    return { chatComposer, chatAttach, composerEditor, composerWait, chatEdit, chatRecall, chatSuggestion, commentTray };
  }

  function initPlaceholder() {
    // 入力欄の既定の案内。指で使う画面には Ctrl+Enter が無いので、送信のボタンを案内する
    const promptPlaceholder = () => (matchMedia("(pointer:coarse)").matches ? t("chat.composer.placeholderTouch") : t("chat.composer.placeholder"));
    return { promptPlaceholder };
  }

  function watchDraft() {
    ports.$("prompt").addEventListener("input", ports.saveDraftSoon);
    ports.$("prompt").addEventListener("blur", ports.flushDraft);
    document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden") ports.flushDraft(); });
  }

  return { shellMode: () => composerShellMode, setShellMode, noteSent, suggestions, dropSuggestion, receiveSuggestion, receiveWorktreePending, syncRunState, captureTemplate, mountInput, initPlaceholder, watchDraft };
}
