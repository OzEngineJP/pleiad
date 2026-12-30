import { remoteBridge } from '../shell-bridge.mjs';
import { createFolderUpload, entriesFromDirectory, summarize, askDroppedFolder } from '../folder-upload.mjs';
import { t, lang as uiLang } from '../i18n.mjs';
import { normalizeAttachmentPath } from '../timeline.mjs';
import { setupAttachMenu } from '../attach-menu.mjs';
import { wireImageZoom } from '../image-zoom.mjs';
import { hostOrOwn, isOtherHost } from '../host-ref.mjs';
import { createAttachmentOperations } from '../attachment-operations.mjs';

export function createChatAttachments(ports) {
  let folderUpload;

  /** 作業ディレクトリを変える（入力欄のチップ・フォルダーを送り終えたとき）。送信済みの会話は次のターンから */
  function applyCwd(v) {
    if (ports.current) return ports.reserveSettings({ cwd: v });
    ports.draft.cwd = ports.cwd = v;
    // どのホストのフォルダーかを添える。新しい会話を別のホストに作るとき、ほかのホストのパスを使わない（conversation-writes の startNew）
    ports.draft.cwdHost = hostOrOwn(ports.mainHostId?.());
    ports.controls.paint();
    ports.adoptEfforts().catch(() => {});
  }

  /** 添付のボタンの読み上げと title（いつもメニューを開く。開いている間は + が × に回る。style.css の .attach-plus） */
  function syncAttachButton() {
    const b = ports.$("attach");
    b.title = t("chat.attach.source.buttonTitle");
    b.setAttribute("aria-label", b.title);
    b.setAttribute("aria-haspopup", "dialog");
    if (!b.hasAttribute("aria-expanded")) b.setAttribute("aria-expanded", "false");
  }

  /** ホストのファイルをパスのまま添付に積む（送らない。ファイルプレビューの「会話で使う」とホストのファイルの面）。積めたら true */
  function attachHostFiles(files, o) {
    return ports.chatAttach.attachHost(files, o);
  }

  /**
   * この会話の、まだ届いていない添付（送信中・失敗）。札を外した（やめた）ものは数えない。
   * 新しい会話を作っている間（state.current が null）に始めたものは持ち主が null で、会話ができたら adoptUploads がその id へ付け替える
   */
  function uploadsHere() {
    return ports.chatAttach.here();
  }

  /**
   * 新しい会話の欄（持ち主が null）で始めた添付の持ち主を、できた会話 id にする。会話を開く（select の fresh）のと同時に呼ぶので、
   * 作成中から作成後へ変わる間も「送っている途中の添付がある」判定（uploadsHere・uploadBlockReason）が途切れない
   */
  function adoptUploads(id) {
    ports.chatAttach.adoptOwner(null, id);
  }

  /** 送れない理由（送信中・失敗の添付があるとき）。無ければ null */
  function uploadBlockReason() {
    return ports.chatAttach.blockReason();
  }

  /** 添付を字の欄の位置の順に並べる。文中に無いものは後ろ（文末に付く） */
  function orderedAttachments() {
    return ports.chatAttach.ordered();
  }

  /**
   * 添付の実体が替わった。文中に無い添付（古い下書き・予定から戻したもの）は字の欄の末尾に札で置き（一覧の面は無い）、
   * 送信ボタンの状態を合わせる。字の欄の値を入れた後に呼ぶ
   */
  function renderAttached() {
    ports.chatAttach.placeTail();
    ports.chatAttach.render();
    ports.commentTray?.sync();   // 会話を替えた・送った: コメントの束もその会話のものにする
  }

  /** 送れない理由を知らせたとき、理由の札（送信中・失敗）を短く強調する */
  function flashAttachEntry() {
    ports.chatAttach.flash();
  }

  /**
   * 送っている間に別の会話へ移った添付を、その会話の下書きに積む（位置は持たない: 文末に付く）。"" は持ち主の会話が無い欄の下書き。
   * 保存できなければ例外のまま返す（部品が札を消さず、本当の理由つきの失敗にする）
   */
  async function adoptAttachment(owner, item, blank) {
    if (blank) {
      if (!ports.drafts.parkAttachment(blank, item)) ports.drafts.attachToBlankHost(blank, item);
      return;
    }
    const key = owner ?? "";
    const draft = ports.drafts.get(key) ?? { text: "", attached: [] };
    await ports.persistDraft(key, { ...draft, attached: [...(draft.attached ?? []), item], version: 2, dirty: true });
  }

  function attachFiles(files, o) {
    return ports.chatAttach.attachFiles(files, o);
  }

  /**
   * 入力欄の高さの上限を決める。1 行から始めて中身に合わせて伸び（CSS）、上限はマウス 10 行・タッチ 6 行（promptMaxLines）。
   * その先は欄の中でスクロールする（送信の行は常に見える）。画面が低いとき（キーボードが出ている）は画面の 40% でも止める
   */
  function fitPrompt() {
    ports.chatComposer.fit();
  }

  function wireDropZone() {
    // + → 「この端末から / ホストから」のメニュー（web/attach-menu.mjs）。ホストの PC の画面でも同じ面を出す。
    // 「ファイル…」は隠した file input。選んだものはドロップ・貼り付けと同じ列に入る。
    ports.attachMenu = setupAttachMenu({
      button: ports.$("attach"), sources: () => ({ folder: !!folderTarget() }), upload: folderUpload, pickFiles: () => ports.$("fileIn").click(),
      recent: () => isOtherHost(ports.mainHostId()) ? ports.cwdOptions(ports.hostRows?.rows(ports.mainHostId()) ?? []) : ports.cwdOptions(), listFiles: ports.conversationRequests.attachments.listFiles,
      // 「ホストから」は、書いている会話（新しい会話なら作成先）のホスト
      hostId: () => ports.mainHostId?.(),
      hostName: (hostId) => ports.hostNameOf?.(hostId),
      startDir: () => ports.cwd.trim(),
      attachHost: (files) => { if (attachHostFiles(files)) ports.$("prompt").focus(); },
    });
    // クリップを押す前の字の欄の位置を覚える（メニューやファイルの選択でフォーカスが移っても、そこへ札を置く）
    ports.$("attach").addEventListener("pointerdown", ports.chatAttach.rememberAt, true);
    ports.$("attach").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") ports.chatAttach.rememberAt(); }, true);
    syncAttachButton();
    ports.$("fileIn").onchange = () => { attachFiles([...ports.$("fileIn").files]); ports.$("fileIn").value = ""; };
    // 会話に載った画像も同じライトボックスで大きく見る
    const openImage = (src, caption, path, origin) => ports.openLightbox(src, caption, path, origin);
    wireImageZoom(ports.log, openImage);
    // サブエージェントの会話（作業のダイアログ）の画像も。ライトボックスはダイアログの上に重なる
    wireImageZoom(ports.$("workBody"), openImage);
    const zone = document.querySelector("main");
    let depth = 0;
    const show = (on) => zone.classList.toggle("dropping", on);
    // Channels の画面（#channelsView）に落としたファイルは、そこの入力欄（web/channels/ch-attachments.mjs）が受ける。Chats の入力欄へは入れない
    // （受け口の無い所へ落としたときも、ブラウザーがファイルを開いて画面を離れないよう、既定の動作だけは止める）
    const inChannels = (e) => Boolean(e.target?.closest?.("#channelsView"));
    zone.addEventListener("dragenter", (e) => {
      if (![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      if (!inChannels(e)) { depth++; show(true); }
    });
    zone.addEventListener("dragover", (e) => {
      if (![...e.dataTransfer.types].includes("Files")) return;
      e.preventDefault();
      if (!inChannels(e)) e.dataTransfer.dropEffect = "copy";
    });
    zone.addEventListener("dragleave", () => { if (--depth <= 0) { depth = 0; show(false); } });
    zone.addEventListener("drop", (e) => {
      if (!e.dataTransfer.files?.length) return;
      e.preventDefault();
      if (inChannels(e)) return;
      depth = 0; show(false);
      // 別ホストの会話にフォルダーを落としたら、添付するか作業フォルダーとして送るかを聞く。
      // webkitGetAsEntry はイベントの中でしか読めないので、先に取っておく
      if (folderTarget()) {
        const entries = [...e.dataTransfer.items].map((i) => (i.kind === "file" ? i.webkitGetAsEntry?.() : null)).filter(Boolean);
        if (entries.some((x) => x.isDirectory)) { dropFolder(entries); return; }
      }
      // 字の欄の上に落としたら、その位置へ。それ以外はキャレットの位置
      attachFiles([...e.dataTransfer.files], { at: ports.composerEditor.posFromPoint(e.clientX, e.clientY) });
    });
    // 貼り付けで渡すファイル（スクショを撮ってそのまま貼る動線）は、部品が字の欄で受ける（chatAttach.bind）
  }

  /** 別ホストの会話に落としたフォルダー（最初のフォルダーを送る。添付はフォルダーの中のファイルと、一緒に落としたファイル） */
  async function dropFolder(entries) {
    const target = folderTarget();
    const dir = entries.find((x) => x.isDirectory);
    let picked;
    try { picked = await entriesFromDirectory(dir); }
    catch (e) { ports.composerError(t("upload.dropFailed", { error: e?.message ?? String(e) })); return; }
    const excludes = folderUpload.state.excludes;
    const sum = summarize(picked.entries, excludes);
    const choice = await askDroppedFolder({ name: picked.name, files: sum.files, bytes: sum.bytes, excludes });
    if (!target?.current()) return;
    if (choice === "send") {
      if (folderUpload.busy) { ports.composerError(t("upload.busy")); ports.attachMenu?.openUpload(); return; }
      folderUpload.choose(picked, { makeCwd: true });
      ports.attachMenu?.openUpload();
    } else if (choice === "attach") {
      const loose = await Promise.all(entries.filter((x) => x.isFile).map((x) => new Promise((res) => x.file(res, () => res(null)))));
      if (target.current()) attachFiles([...sum.included.map((x) => x.file), ...loose.filter(Boolean)]);
    }
  }

  /** 「会話で使う」: 入力欄の末尾へ字を足す */
  function useGitText(text) {
    const field = ports.$('prompt');
    const end = field.value.length;
    field.setRangeText(`${end ? String.fromCharCode(10) : ''}${text}`, end, end);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    if (!ports.narrowView.matches) field.focus();
  }

  // 手元の PC では直接選べる。会話だけのブラウザー接続にはホストのファイルを書かせない。
  function folderTarget() {
    const hostId = ports.mainHostId();
    if (!hostId || !isOtherHost(hostId) || remoteBridge(window)?.shell === 'mobile') return null;
    const connection = ports.hostConnections.hostConnection(hostId);
    if (connection.state !== 'ready' || (ports.plusHost && connection.ready?.browserAccess !== 'remote')) return null;
    const id = ports.current;
    return { hostId, connection, current: () => hostId === ports.mainHostId() && id === ports.current,
      operations: createAttachmentOperations((cmd, args) => ports.requestHost(cmd, { ...args, hostId })) };
  }

  function initFolderUpload() {
    let unsubscribe;
    folderUpload = createFolderUpload({
      target: folderTarget,
      connected: () => folderUpload.destination?.connection.state === 'ready',
      session: () => ports.current ?? null,
      onDone: async (dest, sessionId, { makeCwd = true } = {}) => {
        if (!makeCwd) return "other";   // 送り先は送る面の「applied.other」が知らせる
        const destination = folderUpload.destination;
        if (destination.current()) {
          const unsent = !sessionId || ports.conversationRows.find(sessionId, destination.hostId)?.unsent;
          await applyCwd(dest);
          return unsent ? "now" : "next";
        }
        if (!sessionId || ports.sessionHost(sessionId) !== destination.hostId) return "other";
        await ports.reserveSettings({ cwd: dest }, sessionId);
        return "next";
      },
      onChange: () => {
        if (folderUpload.state.phase === 'paused' && !unsubscribe) {
          unsubscribe = folderUpload.destination.connection.onState(state => { if (state === 'ready') folderUpload.online(); });
        } else if (folderUpload.state.phase !== 'paused' && unsubscribe) {
          unsubscribe();
          unsubscribe = null;
        }
        ports.attachMenu?.refresh();
      },
    });
    return { folderUpload };
  }

  function initAttachmentLookups() {
    const attachedKey = (path) => `p:${normalizeAttachmentPath(path)}`;
    const attachedByPath = (path) => ports.chatAttach.byPath(path);
    /** 添付の印の言語（会話の言語。まだ決まっていない会話は画面の言語） */
    const composerAgentLang = () => ports.conversationRows.current()?.agentLocale ?? uiLang;
    return { attachedKey, attachedByPath, composerAgentLang };
  }

  return { applyCwd, syncAttachButton, attachHostFiles, uploadsHere, adoptUploads, uploadBlockReason, orderedAttachments, renderAttached, flashAttachEntry, adoptAttachment, fitPrompt, wireDropZone, useGitText, initFolderUpload, initAttachmentLookups };
}
