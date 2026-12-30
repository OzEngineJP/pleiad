import { personStorage } from '../../person-storage.mjs';
import { randomId } from '../../dom.mjs';
import { currentWorkspaceId, currentWorkspaceReady, onCurrentWorkspace } from '../../current-workspace.mjs';
import { t as translate } from '../../i18n.mjs';
import { createSaveOperation } from './save-operation.mjs';
import { setShownOnChange } from '../shown-state.mjs';
import { isHostId, parsePlaceKey, placeKey } from '../../host-ref.mjs';
import { blankKey, hasInput, keepWindowDrafts } from '../../window-drafts.mjs';

const storageKey = 'pleiad-drafts-v1';
const delay = 400;
const unchanged = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** 会話があるかを、その会話のホスト（hostId）自身に聞く */
export function createDraftSessionExists(invoke) {
  return async (id, hostId) => {
    try {
      await invoke('sessions.get', { sessionId: id, includeInternal: true }, hostId);
      return true;
    } catch (error) {
      if (error?.code === 'SESSION_NOT_FOUND') return false;
      throw error;
    }
  };
}

/**
 * ホストの口が使えない失敗か（止まったクラウド・切れている・承認待ちなど。web/host-connection.mjs の failureOf と stopped-read の失敗は
 * state を持つ）。会話の id が複数のホストにあって宛先を決められない失敗も含める。
 * この失敗は「書けなかった」だけで、会話があるかどうかは分からない
 */
export function draftHostAway(error) {
  return typeof error?.state === 'string' || error?.code === 'ambiguous-id';
}

/** 前の版が手元の印として保存した hostId（'local' など、HostId の形でないもの）は外す。本文は残し、会話を開いて書いたときにホストが付く */
function withoutStaleHost(draft) {
  if (!draft || typeof draft !== 'object' || !('hostId' in draft) || isHostId(draft.hostId)) return draft;
  const { hostId, ...rest } = draft;
  return rest;
}

/**
 * Owns both the local recovery copy and the ordered writes for each conversation.
 *
 * 下書きは、その会話のホスト（hostId）を持つ。保存も「会話があるか」の確かめも、そのホストへ送る（router の明示の宛先）。
 * hostOf(id) は画面がいま知っている会話のホスト（知らなければ null）。hostReady(hostId) はそのホストの口が今使えるか。
 * hostStopped(hostId) はそのホストが止まっているだけのクラウドか（起き上がる途中も含む）
 */
export function createConversationDrafts({ request, storage, randomId, changed, generation, notConnected, sessionExists, hostOf = () => null, hostReady = () => true, hostStopped = () => false, plusHosts = () => [] }) {
  const drafts = new Map();
  try {
    for (const [id, draft] of JSON.parse(storage?.getItem(storageKey) ?? '[]')) drafts.set(id, withoutStaleHost(draft));
  } catch { /* The host copy remains available. */ }
  const pending = new Map();
  const lastSaved = new Map();
  const writes = new Map();
  const saves = new Map();

  /** 端末に書く。書けて読み戻せたら true（ストレージがいっぱい・無いときは false。サーバーへの保存の結果とは別に扱う） */
  function store() {
    try {
      const text = JSON.stringify([...drafts]);
      storage.setItem(storageKey, text);
      return storage.getItem(storageKey) === text;
    } catch { return false; }
  }

  /** 保存の済んでいない下書きが、いま端末に残っているか（無ければ残すものが無いので true）。更新の前に、断るかどうかの唯一の確かめ */
  function keep() {
    return ![...drafts.values()].some(value => value.dirty) || store();
  }

  // 同じ会話 ID が複数の PC にあるときも、保存待ち・書き込み中を含めて分ける。
  let blank = '';
  function knownHost(id) {
    try { return hostOf(id); } catch { return null; }
  }

  function keyFor(id) {
    if (!id) return blank;
    const hostId = knownHost(id);
    if (!isHostId(hostId)) return id;
    const key = placeKey(hostId, id);
    // 窓から戻した分は常にホスト付き。通常の ID でも、別の接続中の PC の書きかけなら分ける。
    const other = drafts.get(id)?.hostId;
    return drafts.has(key) || other && other !== hostId && hostReady(other) ? key : id;
  }

  function save(id) {
    const sessionId = parsePlaceKey(id)?.id ?? id;
    clearTimeout(pending.get(id));
    pending.delete(id);
    const value = drafts.get(id);
    const previous = writes.get(id);
    if (previous && (!value || previous.value === value)) return previous.promise;
    if (!value?.dirty) return Promise.resolve();
    const kept = store();
    lastSaved.set(id, Date.now());
    if (!sessionId || sessionId.startsWith('\0') || !value.hostId) return Promise.resolve();
    // 止まっているだけのクラウドへは送らない（起こさない）。保存前の印のまま端末に持ち、口がつながれば flush が送る。
    // 端末に書けなければ文はどこにも残らないので、失敗にする
    if (hostStopped(value.hostId)) {
      changed(sessionId, kept ? 'held' : 'failed', value);
      return kept ? Promise.resolve() : Promise.reject(Object.assign(new Error(notConnected()), { state: 'cloud-stopped' }));
    }
    const operation = saves.get(id) ?? createSaveOperation(null, (_old, patch) => patch);
    saves.set(id, operation);
    operation.settle(value.revision);
    const opened = generation();
    const write = { value };
    write.promise = operation.save(value.revision, value, async () => {
      if (opened !== generation()) throw Object.assign(new Error(notConnected()), { commandRejected: true });
      await request({ ...value, sessionId });
      for (const entry of operation.store.getState().operations) {
        if (entry.id === value.revision || entry.status === 'unknown') operation.settle(entry.id);
      }
    }).then(() => {
      if (drafts.get(id) !== value) return;
      drafts.set(id, { ...value, dirty: false });
      store();
      changed(sessionId, 'saved', drafts.get(id));
    }, error => {
      const held = (error?.state === 'cloud-stopped' || hostStopped(value.hostId)) && kept; // 送る間に止まった
      if (drafts.get(id) === value) changed(sessionId, held ? 'held' : 'failed', value, error);
      if (!held) throw error;
    }).finally(() => {
      if (writes.get(id) === write) writes.delete(id);
      if (!operation.store.getState().operations.length && saves.get(id) === operation) saves.delete(id);
    });
    writes.set(id, write);
    changed(sessionId, 'saving', value);
    return write.promise;
  }

  /** 下書きにその会話のホストを持たせる。いま分かっているホストを優先し、分からなければ前に持たせた分を引き継ぐ */
  function withHost(id, fields, current) {
    if (!id) return fields;
    // 複数のホストが同じ id を名乗っていて決められないときは投げる。そのときは持たせず、前に持たせた分を残す
    const hostId = knownHost(id) ?? fields.hostId ?? current?.hostId;
    return hostId ? { ...fields, hostId } : fields;
  }

  function edit(id, { revision, dirty, version, ...edited }, { debounce = true } = {}) {
    const sessionId = id ?? '';
    id = keyFor(sessionId);
    const current = drafts.get(id);
    const fields = withHost(sessionId, edited, current);
    const value = { ...fields, version: 2, revision: revision ?? randomId(), dirty: true };
    if (current) {
      const { revision: oldRevision, dirty: oldDirty, version: oldVersion, ...old } = current;
      if (unchanged(old, fields) && oldVersion === 2) return debounce ? Promise.resolve() : save(id);
      if (current.revision === value.revision) value.revision = randomId();
    }
    drafts.set(id, value);
    changed(sessionId, 'edited', value);
    if (!debounce) return save(id);
    const wait = (lastSaved.get(id) ?? 0) + delay - Date.now();
    if (wait <= 0) save(id).catch(() => {});
    else if (!pending.has(id)) pending.set(id, setTimeout(() => { save(id).catch(() => {}); }, wait));
    return Promise.resolve();
  }

  function replace(id, value) {
    const key = keyFor(id);
    drafts.set(key, withHost(id, value, drafts.get(key)));
  }

  function discardCurrent(id) {
    discard(keyFor(id));
    if (!id) blank = '';
  }

  function discard(id) {
    clearTimeout(pending.get(id));
    pending.delete(id);
    lastSaved.delete(id);
    if (drafts.delete(id)) store();
  }

  /**
   * 保存に失敗した下書きを、更新を止めずに済ませてよいか（済ませたら true。そうでなければ呼び手が失敗を伝える）。
   *   - そのホストの口が使えない（止まったクラウド・切れている）: 会話があるか分からない。捨てずに端末に残す
   *   - そのホスト自身が「会話が無い」と答えた: 本当に消した会話。下書きを捨てる
   *   - ホストが分からない下書き（hostId の無い、前の版が残したもの）は別のホストの会話かもしれない。捨てずに残す
   * 下書きを送るのも、あるかを聞くのも、下書きの hostId のホストだけ
   */
  async function settleFailure(id, error, value = drafts.get(id)) {
    if (draftHostAway(error)) return true;
    if (!sessionExists) return false;
    const hostId = value?.hostId;
    if (!hostId) return true;
    let exists;
    try { exists = await sessionExists(parsePlaceKey(id)?.id ?? id, hostId); }
    catch (asked) { return draftHostAway(asked); }
    if (exists) return false;
    if (drafts.get(id) === value) discard(id);
    return true;
  }

  // 作り直した本人のクラウドが一覧に載ったときだけ、同じワークスペースで宛先を失った分を引き取る。
  function recoverCloudBlank(hostId, key, workspace) {
    const hosts = plusHosts();
    if (!hosts.some(h => h.id === hostId && h.kind === 'cloud' && h.mine !== false)) return;
    const gone = id => id && !hosts.some(h => h.id === id);
    const local = drafts.get('');
    if (hasInput(local) && (!local.hostId || local.hostId === hostId)) return;
    const adopt = (from, to) => {
      const { creationRequest, ...value } = drafts.get(from);
      drafts.set(to, { ...value, hostId });
      if (from !== to) drafts.delete(from);
    };
    if (hasInput(local) && gone(local.hostId)) return adopt('', '');
    for (const [id, value] of drafts) {
      const ref = parsePlaceKey(id);
      if (ref?.id === '\0' + workspace && gone(ref.hostId) && hasInput(value)) return adopt(id, key);
    }
  }

  return {
    settleFailure: (id, error) => settleFailure(keyFor(id), error),
    get: id => drafts.get(keyFor(id)),
    edit,
    replace,
    discard: discardCurrent,
    write(id, value) {
      replace(id, value);
      return save(keyFor(id));
    },
    save: id => save(keyFor(id)),
    moveBlank(hostId, workspace) {
      // 別の窓から引き取った下書きは鍵にもホストがある。本文と一緒に移して一度で保存する。
      if (!blank) return;
      drafts.delete(blank);
      const local = drafts.get('');
      const key = blankKey(hostId, workspace);
      if (hasInput(local) && local.hostId === hostId) drafts.set(key, local);
      blank = hasInput(local) && local.hostId !== hostId ? key : '';
    },
    // 新しいチャットには会話 ID が無い。空の ID とワークスペースを区切り、会話の鍵と区別する。
    selectBlank(hostId, workspace = currentWorkspaceId() ?? '') {
      const key = isHostId(hostId) ? blankKey(hostId, workspace) : '';
      if (key && !hasInput(drafts.get(key))) recoverCloudBlank(hostId, key, workspace);
      const local = drafts.get('');
      const otherHost = hasInput(local) && local.hostId && local.hostId !== hostId;
      const next = key && (otherHost || hasInput(drafts.get(key)) && !hasInput(local)) ? key : '';
      if (blank === next) return false;
      blank = next;
      return true;
    },
    // 同じ場所の別ホストで書いた本文は動かさず、窓から戻すときと同じホスト別の欄に置く。
    attachToBlankHost({ workspace, hostId }, item) {
      const key = blankKey(hostId, workspace);
      const old = drafts.get(key);
      drafts.set(key, { text: '', version: 2, ...old, hostId, attached: [...(old?.attached ?? []), item], revision: randomId(), dirty: true });
      if (store()) return;
      if (old) drafts.set(key, old);
      else drafts.delete(key);
      throw new Error(translate('chat.draft.saveFailed'));
    },
    takeWindowDrafts(hostId, values) {
      return keepWindowDrafts({ drafts, storage, hostId, values, store });
    },
    keep,
    /**
     * 端末に残した下書きを、そのホストへ送る。更新の前と、再起動・つなぎ直しの後に呼ぶ。失敗は投げない
     * （送れなかった分は端末に dirty のまま残り、次の機会に送り直す。ホストが「無い」と答えた会話の分だけ捨てる）
     */
    async flush() {
      const sessions = new Set([...drafts.keys(), ...writes.keys()]);
      sessions.delete('');
      await Promise.all([...sessions].map(async id => {
        const value = drafts.get(id);
        // 使えないホストの会話の下書きは、起こさず・待たずに端末に残す
        if (parsePlaceKey(id)?.id.startsWith('\0') || value?.dirty && value.hostId && !hostReady(value.hostId)) return;
        try { await save(id); }
        catch (error) { await settleFailure(id, error, value).catch(() => {}); }
      }));
    },
    restore(id, draft, atOpen) {
      const local = drafts.get(keyFor(id));
      if (local?.dirty || local !== atOpen) return false;
      const attached = (draft?.attached ?? []).map(item => ({
        ...item, dataUri: local?.attached?.find(old => old.path === item.path)?.dataUri,
      }));
      const value = { ...draft, text: draft?.text ?? '', attached, revision: draft?.revision ?? randomId(), dirty: false };
      replace(id, value);
      changed(id, 'restored', value);
      return true;
    },
    transfer(id, blank) {
      const current = drafts.get(keyFor(''));
      if (!blank || current !== blank) return;
      discardCurrent('');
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
    storage = personStorage(), clock = draftClock,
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
    sessionExists: createDraftSessionExists((op, args, hostId) => transport.request('invoke', { op, args, ...(hostId ? { hostId } : {}) })),
    hostOf: id => ports.hostOfSession?.(id) ?? null,
    hostReady: hostId => ports.hostReady?.(hostId) ?? true,
    hostStopped: hostId => ports.hostStopped?.(hostId) ?? false,
    plusHosts: () => ports.draftHosts?.() ?? [],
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
    // 最後の文字・添付を人が消したときは、画面を離れる前にその場で確定する。
    if (!state.current && !$("prompt").value && !state.attached.length) return saveDraft({ edited: true }).catch(() => {});
    const wait = draftSavedAt + DRAFT_THROTTLE_MS - clock.now();
    if (wait <= 0) saveInput();
    else if (draftTimer === null) draftTimer = clock.setTimeout(saveInput, wait);
  }
  function saveInput() {
    // 起動中に送り先が決まり直したら、次の入力で移す。切り替えに伴う保存では移さない。
    const previous = !state.current && drafts.get('')?.hostId;
    const host = previous && ports.mainHostId?.();
    const moveTo = isHostId(host) && host !== previous ? host : undefined;
    saveDraft({ moveTo }).catch(() => {});
  }
  /** 間引いて待っている保存があれば、いま保存する */
  function flushDraft() { if (draftTimer !== null) saveDraft().catch(() => {}); }
  function saveDraft({ edited = false, moveTo } = {}) {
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
    // 前の会話を開くときや pagehide では、まだ欄に戻していない下書きを消さない。
    if (!id && !edited && !text && !attached.length && hasInput(old)) return Promise.resolve();
    if (old?.revision === ports.draftRevision && (text !== old.text || JSON.stringify(attached) !== JSON.stringify(old.attached))) ports.draftRevision = randomId();
    const creationRequest = !id && !moveTo ? state.draft.creationRequest ?? old?.creationRequest : null;
    const value = { text, attached, editing: ports.shellComposer.active ? undefined : ports.composerEditor.snapshotEditing(), version: 2, revision: ports.draftRevision, dirty: true, ...(creationRequest ? { creationRequest } : {}) };
    if (!id && hasInput(value)) {
      const hostId = moveTo ?? old?.hostId ?? ports.mainHostId?.();
      if (isHostId(moveTo)) drafts.moveBlank(moveTo, readBlankBook().owner ?? '');
      if (isHostId(hostId)) value.hostId = hostId;
    }
    // 「編集中」も下書きと一緒に残す（会話を切り替えても、読み込み直しても続く。web/composer/edit-mode.mjs の snapshot）
    const edit = chatEdit.snapshot() ?? (ports.openingDraft?.id === id ? ports.openingDraft.pendingEdit : null);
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
  function storeBlankBook(book) {
    const value = JSON.stringify(book);
    storage.setItem(blankBookKey, value);
    if (storage.getItem(blankBookKey) !== value) throw new Error(t("chat.draft.saveFailed"));
  }
  function writeBlankBook(book) {
    try { storeBlankBook(book); } catch { /* 預けられなくても今の欄は残る */ }
  }
  // 別のワークスペースに預けた分だけ。本文のホストが違う場合はホスト別の欄へ。
  function parkAttachment({ workspace, hostId }, item) {
    const book = readBlankBook();
    if (book.owner === workspace) return false;
    const draft = book.parked[workspace] ?? { text: "", version: 2, dirty: false };
    if (draft.hostId && draft.hostId !== hostId) return false;
    book.parked[workspace] = { ...draft, hostId, attached: [...(draft.attached ?? []), item], revision: randomId() };
    storeBlankBook(book);
    return true;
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
    if (book.owner === null) return claimBlankDraft(next);
    if (state.current === null) saveDraft().catch(() => {});
    drafts.selectBlank(null);
    const parked = { ...book.parked };
    const { creationRequest: _request, ...value } = drafts.get("") ?? {};
    if (value.text || value.attached?.length) parked[book.owner] = { ...value, dirty: false };
    else delete parked[book.owner];
    const restored = parked[next];
    delete parked[next];
    drafts.discard("");
    if (restored) persistDraft("", { ...restored, dirty: true }).catch(() => {});
    writeBlankBook({ owner: next, parked });
    drafts.selectBlank(ports.mainHostId?.(), next);
    if (state.current === null) loadDraft();
  }
  if (currentWorkspaceReady()) claimBlankDraft(currentWorkspaceId());
  onCurrentWorkspace(workspaceId => { if (currentWorkspaceReady()) claimBlankDraft(workspaceId); });
  /**
   * 下書きの保存の状態。state は saving | held | saved | failed | restored。保存できている間は何も出さず、失敗だけを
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
  function restoreEdit(edit) {
    if (edit && state.current) chatEdit.restore(edit, id => { const f = editTarget(id); return f ? { tail: f.tail } : null; });
  }
  function loadDraft({ waitForHistory = false, editOnly = false } = {}) {
    const d = drafts.get(draftKey());
    if (editOnly) return restoreEdit(d?.edit);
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
    if (!waitForHistory) restoreEdit(d?.edit);
  }
  // 既に開いている欄には、保存待ちの打鍵・添付・編集が無いときだけ反映する。
  function selectBlankHost(hostId, { keepInput = true } = {}) {
    if (state.current !== null) return;
    if (keepInput && ($("prompt").value || state.attached.length)) {
      saveDraft({ moveTo: hostId }).catch(() => {});
      return;
    }
    flushDraft();
    if (drafts.selectBlank(hostId, readBlankBook().owner ?? '')) loadDraft();
  }

  function takeWindowDrafts(hostId, values) {
    flushDraft();
    const id = draftKey();
    const before = drafts.get(id);
    const changes = drafts.takeWindowDrafts(hostId, values);
    if (!id) selectBlankHost(ports.mainHostId?.(), { keepInput: false });
    else if (before !== drafts.get(id) && !ports.openingDraft && !$("prompt").value && !state.attached.length && !chatEdit.snapshot()) loadDraft();
    return changes;
  }

  $("draftSaved").onclick = () => saveDraft().catch(() => {});
  // 狭い幅の「再試行」。押すと一行は「保存中…」で消えるので、フォーカスは入力欄へ（失敗すれば一行が出直す）
  $("draftFailRetry").onclick = () => { $("prompt").focus(); saveDraft().catch(() => {}); };

  return {
    drafts: { ...drafts, parkAttachment }, saveDraftSoon, flushDraft, saveDraft, persistDraft,
    dropBlankDraft, loadDraft, switchBlankDraft, selectBlankHost, takeWindowDrafts,
  };
}
