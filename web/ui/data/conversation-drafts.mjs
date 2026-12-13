import { randomId } from '../../dom.mjs';
import { currentWorkspaceId, currentWorkspaceReady, onCurrentWorkspace } from '../../current-workspace.mjs';
import { t as translate } from '../../i18n.mjs';
import { createSaveOperation } from './save-operation.mjs';
import { setShownOnChange } from '../shown-state.mjs';

const storageKey = 'pleiad-drafts-v1';
const delay = 400;
const unchanged = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** sessions.get で会話の有無を確かめる。見つからないときだけ false、確かめられなければ投げる */
export function createDraftSessionExists(invoke) {
  return async id => {
    try {
      await invoke('sessions.get', { sessionId: id, includeInternal: true });
      return true;
    } catch (error) {
      if (error?.code === 'SESSION_NOT_FOUND') return false;
      throw error;
    }
  };
}

/** Owns both the local recovery copy and the ordered writes for each conversation. */
export function createConversationDrafts({ request, storage, randomId, changed, generation, notConnected, sessionExists }) {
  const drafts = new Map();
  try {
    for (const [id, draft] of JSON.parse(storage?.getItem(storageKey) ?? '[]')) drafts.set(id, draft);
  } catch { /* The host copy remains available. */ }
  const pending = new Map();
  const lastSaved = new Map();
  const writes = new Map();
  const saves = new Map();

  function store() {
    try { storage?.setItem(storageKey, JSON.stringify([...drafts])); } catch { /* Report the host result. */ }
  }

  function save(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    const value = drafts.get(id);
    const previous = writes.get(id);
    if (previous && (!value || previous.value === value)) return previous.promise;
    if (!value?.dirty) return Promise.resolve();
    store();
    lastSaved.set(id, Date.now());
    if (!id) return Promise.resolve();
    const operation = saves.get(id) ?? createSaveOperation(null, (_old, patch) => patch);
    saves.set(id, operation);
    operation.settle(value.revision);
    const opened = generation();
    const write = { value };
    write.promise = operation.save(value.revision, value, async () => {
      if (opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
      await request({ sessionId: id, ...value });
      for (const entry of operation.store.getState().operations) {
        if (entry.id === value.revision || entry.status === 'unknown') operation.settle(entry.id);
      }
    }).then(() => {
      if (drafts.get(id) !== value) return;
      drafts.set(id, { ...value, dirty: false });
      store();
      changed(id, 'saved', drafts.get(id));
    }, error => {
      if (drafts.get(id) === value) changed(id, 'failed', value, error);
      throw error;
    }).finally(() => {
      if (writes.get(id) === write) writes.delete(id);
      if (!operation.store.getState().operations.length && saves.get(id) === operation) saves.delete(id);
    });
    writes.set(id, write);
    changed(id, 'saving', value);
    return write.promise;
  }

  function edit(id, { revision, dirty, version, ...fields }, { debounce = true } = {}) {
    id ??= '';
    const current = drafts.get(id);
    const value = { ...fields, version: 2, revision: revision ?? randomId(), dirty: true };
    if (current) {
      const { revision: oldRevision, dirty: oldDirty, version: oldVersion, ...old } = current;
      if (unchanged(old, fields) && oldVersion === 2) return debounce ? Promise.resolve() : save(id);
      if (current.revision === value.revision) value.revision = randomId();
    }
    drafts.set(id, value);
    changed(id, 'edited', value);
    if (!debounce) return save(id);
    const wait = (lastSaved.get(id) ?? 0) + delay - Date.now();
    if (wait <= 0) save(id).catch(() => {});
    else if (!pending.has(id)) pending.set(id, setTimeout(() => { save(id).catch(() => {}); }, wait));
    return Promise.resolve();
  }

  function replace(id, value) {
    drafts.set(id, value);
  }

  function discard(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    lastSaved.delete(id);
    if (drafts.delete(id)) store();
  }

  return {
    get: id => drafts.get(id ?? ''),
    edit,
    replace,
    discard,
    write(id, value) {
      replace(id, value);
      return save(id);
    },
    save,
    flush() {
      const sessions = new Set([...drafts.keys(), ...writes.keys()]);
      sessions.delete('');
      return Promise.all([...sessions].map(async id => {
        try { await save(id); }
        catch (error) {
          // 消えた会話の下書きはどこにも保存できない。更新・再起動の前だけ、有無を確かめて無ければ捨てる
          let missing = false;
          if (sessionExists) {
            try { missing = !(await sessionExists(id)); }
            catch { missing = false; }
          }
          if (!missing) throw error;
          discard(id);
        }
      }));
    },
    restore(id, draft, atOpen) {
      const local = drafts.get(id);
      if (local?.dirty || local !== atOpen) return false;
      const attached = (draft?.attached ?? []).map(item => ({
        ...item, dataUri: local?.attached?.find(old => old.path === item.path)?.dataUri,
      }));
      const value = { ...draft, text: draft?.text ?? '', attached, revision: draft?.revision ?? randomId(), dirty: false };
      drafts.set(id, value);
      changed(id, 'restored', value);
      return true;
    },
    transfer(id, blank) {
      const current = drafts.get('');
      if (!blank || current !== blank) return;
      discard('');
      const { creationRequest, ...value } = blank;
      if (value.text || value.attached?.length || value.editing || value.edit) return edit(id, value, { debounce: false });
    },
    dispose() {
      for (const timer of pending.values()) clearTimeout(timer);
      pending.clear();
    },
  };
}

const draftClock = {
  now: Date.now,
  setTimeout: (callback, wait) => setTimeout(callback, wait),
  clearTimeout: timer => clearTimeout(timer),
};

export function mountMainConversationDrafts(ports) {
  const {
    state, conversationRequests, transport, chatEdit,
    $, chatAttach, editTarget,
    storage = globalThis.localStorage, clock = draftClock,
    t = translate,
  } = ports;

  // ---------------------------------------------------------------- 下書き
  // 書きかけの文章と添付をセッションごとに持つ。共有にすると A で書いたものが B から送れてしまう。

  const draftKey = () => state.current ?? "";
  const drafts = createConversationDrafts({
    request: conversationRequests.saveDraft,
    storage: {
      getItem: key => storage.getItem(key),
      setItem: (key, value) => storage.setItem(key, value),
    },
    randomId,
    generation: () => transport.generation,
    notConnected: () => t('app.notConnected'),
    sessionExists: createDraftSessionExists((op, args) => transport.request('invoke', { op, args })),
    changed(id, status, draft) {
      if (status === 'saved') {
        const session = state.sessions.find(session => session.id === id);
        if (session) session.hasDraft = Boolean(draft.text || draft.attached?.length);
      }
      if (state.current === id) setDraftNote(status);
    },
  });
  // 打鍵ごとの保存は間引く（長い下書きを毎打鍵ぶん localStorage とサーバーへ書かない）。静かな間の最初の打鍵はすぐ保存し、
  // 続く打鍵は DRAFT_THROTTLE_MS ごとに 1 回（最後の打鍵の分は必ず保存する）。会話の切り替え・送信・ページを離れる・欄を離れるときは直ちに保存する
  const DRAFT_THROTTLE_MS = 400;
  let draftTimer = null, draftSavedAt = 0;
  function saveDraftSoon() {
    ports.draftRevision = randomId();
    const wait = draftSavedAt + DRAFT_THROTTLE_MS - clock.now();
    if (wait <= 0) saveDraft().catch(() => {});
    else if (draftTimer === null) draftTimer = clock.setTimeout(() => saveDraft().catch(() => {}), wait);
  }
  /** 間引いて待っている保存があれば、いま保存する */
  function flushDraft() { if (draftTimer !== null) saveDraft().catch(() => {}); }
  function saveDraft() {
    if (draftTimer !== null) clock.clearTimeout(draftTimer);
    draftTimer = null;
    draftSavedAt = clock.now();
    const id = draftKey();
    if (id && ports.openingDraft?.id === id && (!ports.openingDraft.editable || !ports.openingDraft.transferDraft && ports.openingDraft.revision === ports.draftRevision)) return Promise.resolve();
    // シェルの形の欄は `!` を頭に戻して残す（復元ではシェルの形に入らない。web/shell-composer.mjs）
    // text は文中の添付の印（[添付] パス）を含む Markdown（位置が残る）。version: 2 より前の下書きは印が無く、添付は「文末に付く」になる
    const text = ports.shellComposer.draftText();
    const old = drafts.get(id);
    const attached = state.attached.slice();
    if (old?.revision === ports.draftRevision && (text !== old.text || JSON.stringify(attached) !== JSON.stringify(old.attached))) ports.draftRevision = randomId();
    const creationRequest = !id ? state.draft.creationRequest ?? old?.creationRequest : null;
    const value = { text, attached, editing: ports.shellComposer.active ? undefined : ports.composerEditor.snapshotEditing(), version: 2, revision: ports.draftRevision, dirty: true, ...(creationRequest ? { creationRequest } : {}) };
    // 「編集中」も下書きと一緒に残す（会話を切り替えても、読み込み直しても続く。web/composer/edit-mode.mjs の snapshot）
    const edit = chatEdit.snapshot();
    if (edit) value.edit = edit;
    return persistDraft(id, value);
  }
  function persistDraft(id, value) { return drafts.write(id, value); }
  /**
   * 新しい会話の欄の下書き（キー ""）を消す。本物の会話が引き取った後に残すと、
   * 後で current が null に戻ったとき（開いていた会話が消された等）に古い字が欄に戻ってくる
   */
  function dropBlankDraft() { drafts.discard(""); }

  // 新しい会話の欄の下書き（キー ""）は、ワークスペースごとに持つ。今の "" がどのワークスペースの分か（owner。個人は ""）と、
  // ほかのワークスペースの分（parked）を端末に残す。切り替えたら今の "" を前のワークスペースへ預け、新しいワークスペースの分を "" に戻す
  const blankBookKey = "pleiad-blank-drafts-v1";
  function readBlankBook() {
    try {
      const book = JSON.parse(storage.getItem(blankBookKey) ?? "null");
      if (book && typeof book === "object") {
        return { owner: typeof book.owner === "string" ? book.owner : null, parked: book.parked && typeof book.parked === "object" ? book.parked : {} };
      }
    } catch { /* 読めなければ預けた分は無いものとする */ }
    return { owner: null, parked: {} };
  }
  function writeBlankBook(book) {
    try { storage.setItem(blankBookKey, JSON.stringify(book)); } catch { /* 預けられなくても今の欄は残る */ }
  }
  /** 今の "" の持ち主がまだ決まっていなければ、今のワークスペースにする（起動して最初にワークスペースが読めたとき） */
  function claimBlankDraft(workspaceId) {
    const book = readBlankBook();
    if (book.owner === null) writeBlankBook({ ...book, owner: workspaceId ?? "" });
  }
  /**
   * ワークスペースを切り替えたときに呼ぶ（web/client-wire/session.mjs。作成・送信が終わってから、会話を開き直す前）。
   * 新しい会話の欄にいれば、欄の字を先に "" へ書いてから預け、新しいワークスペースの分を欄に読み込む
   */
  function switchBlankDraft(workspaceId) {
    const next = workspaceId ?? "";
    const book = readBlankBook();
    if (book.owner === next) return;
    if (state.current === null) saveDraft().catch(() => {});
    const parked = { ...book.parked };
    if (book.owner !== null) {
      const blank = drafts.get("");
      const { creationRequest: _request, ...value } = blank ?? {};
      if (value.text || value.attached?.length) parked[book.owner] = { ...value, dirty: false };
      else delete parked[book.owner];
    }
    const restored = parked[next];
    delete parked[next];
    drafts.discard("");
    if (restored) persistDraft("", { ...restored, dirty: true }).catch(() => {});
    writeBlankBook({ owner: next, parked });
    if (state.current === null) loadDraft();
  }
  if (currentWorkspaceReady()) claimBlankDraft(currentWorkspaceId());
  onCurrentWorkspace(workspaceId => { if (currentWorkspaceReady()) claimBlankDraft(workspaceId); });
  /**
   * 下書きの保存の状態。state は saving | saved | failed | restored。保存できている間は何も出さず、失敗だけを
   * 行の空き（「保存できませんでした … · 再試行」）に出す。700px 以下は行に出さず、チップの行の上の一行（#draftFail）に出す
   * （行の隙間では文が途中で切れるため。style.css）
   */
  function setDraftNote(st) {
    const b = $("draftSaved");
    const failed = st === "failed";
    const fail = $("draftFail"), failText = $("draftFailText");
    b.dataset.state = st;
    // 隠す動きの間は字を残し、動きが終わって（まだ失敗が戻っていなければ）から空にする
    if (failed) {
      b.textContent = t("chat.draft.saveFailed");
      failText.textContent = t("chat.draft.saveFailedNote");
    }
    const settle = () => { if (b.dataset.state !== "failed" && b.hidden) { b.textContent = ""; failText.textContent = ""; } };
    void setShownOnChange(b, failed, { kind: "fast" }).then(settle);
    void setShownOnChange(fail, failed, { kind: "fast" });
  }
  function loadDraft() {
    const d = drafts.get(draftKey());
    chatEdit.reset();
    ports.shellComposer.reset();
    // 添付の実体を先に置く（本文の印は、ここにあるものだけが札になる。無い印・古い下書きの添付は「文末に付く」）
    state.attached = Array.isArray(d?.attached) ? d.attached.slice() : [];
    chatAttach.dropFailed();
    ports.composerEditor.restoreDraft(typeof d?.text === "string" ? d.text : "", d?.editing);
    ports.draftRevision = d?.revision ?? randomId();
    ports.fitPrompt();
    ports.renderAttached();
    // ホストのファイルの面で選んでいたもの・開いていた場所は会話ごと（次は新しい会話の作業ディレクトリから）
    ports.attachMenu?.reset();
    setDraftNote("restored");
    // 編集中だった会話は、元の発言がまだあれば「編集中」に戻す（無ければ脇の書きかけを足して編集をやめる）
    if (d?.edit && state.current) chatEdit.restore(d.edit, id => { const f = editTarget(id); return f ? { tail: f.tail } : null; });
  }
  $("draftSaved").onclick = () => saveDraft().catch(() => {});
  // 狭い幅の「再試行」。押すと一行は「保存中…」で消えるので、フォーカスは入力欄へ（失敗すれば一行が出直す）
  $("draftFailRetry").onclick = () => { $("prompt").focus(); saveDraft().catch(() => {}); };

  return {
    drafts, saveDraftSoon, flushDraft, saveDraft, persistDraft,
    dropBlankDraft, loadDraft, switchBlankDraft,
  };
}
