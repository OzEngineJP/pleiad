import { createConversationTitleSaves } from '../generated/react.mjs';
import { t } from '../i18n.mjs';
import { compactTime } from '../context-strip.mjs';
import { contextInfoOf } from '../conversation-usage.mjs';
import { pickMode } from '../mode-defaults.mjs';

export function createHistoryTitle(dependencies) {
  const {
    activeBackendId, canCompactHere, capsOf, composerError, contextMenu, labelOf, narrowView,
    openConversationMenu, paintHeaderEntries, rowMenu, selectedBackend, sideNote, state, transport, uiStore,
    remoteRow = () => undefined, currentHostId = () => null,
  } = dependencies;
  // AI がタイトルを考えている会話。その間は欄に書き込ませず、途中で一覧が更新されても開け直さない
  const titleGenerating = new Set();

  const titleSaves = createConversationTitleSaves({
    write: (sessionId, title, reasonKey) => transport.request('setTitle', { sessionId, title, reasonKey }),
    changed: id => { if (id === state.current) syncTitle(); },
  });

  function currentRow() {
    const id = state.current;
    const remote = id ? remoteRow(id) : undefined;
    if (remote !== undefined) return remote;
    return dependencies.conversationRows.find(id, '') ?? undefined;
  }

  function syncTitle(s = currentRow()) {
    const id = state.current;
    const held = !s && dependencies.bootHold && (!id || dependencies.bootHold.id === id) ? dependencies.bootHold.title : null;
    if (s && dependencies.bootHold?.id === s.id) dependencies.bootHold = null;
    // ほかのホストの会話は手元の一覧に無い。脇の一覧が持つ行の題を使う（止まったクラウドでは sessions.get が読めず、起こして読むこともしない）
    const base = s?.title ?? held ?? "";
    const { title, titleStatus } = titleSaves.view(id, base);
    uiStore.setState({ header: {
      id, title: title === "(no title)" ? "" : title, titleStatus,
      busy: titleGenerating.has(id), suggest: capsOf(activeBackendId()).suggestTitle !== false, unsent: Boolean(s?.unsent),
    } });
  }

  function syncTitleControls(s = currentRow()) {
    syncTitle(s);
    // この会話の操作（脇の行の「…」と同じメニュー）の出し入れは paintMoreEntry（狭い画面に切り替わったときも描き直す）
    // 会話の ToDo。一覧に載っている（送った）会話だけ。入口の出し入れは session-todo.mjs
    const sent = s && !s.unsent;
    dependencies.sessionTodo.load(sent ? s.id : null, sent ? currentHostId() : null);
    paintHeaderEntries();
  }

  function selectedMode(s, bid, modes, chosen = null) {
    const prefs = (state.prefs.backends ? state.prefs.backends[bid] : state.prefs) ?? {};
    const mode = chosen?.mode ?? (chosen?.reset ? undefined : s?.nextSettings?.mode) ?? (s?.backend === bid ? s.mode : prefs.mode);
    return pickMode(modes, mode);
  }

  async function commitTitle(sessionId, title, reason = 'manual') {
    const session = sessionId === state.current ? currentRow() : dependencies.conversationRows.find(sessionId);
    if (!session || reason === 'manual' && state.current !== sessionId) return;
    try {
      await titleSaves.save(sessionId, title, session.title ?? '', reason);
    } catch (e) {
      const message = e.commandRejected ? t("session.titleFailed", { error: e.message }) : t("session.titleUnknown");
      if (state.current === sessionId) composerError(message);
      else sideNote(message);
    }
  }

  function openMainConversationMenu(button) {
    if (contextMenu.isOpenFor(button)) return contextMenu.close(true);
    const s = dependencies.conversationRows.current() ?? undefined;
    const r = button.getBoundingClientRect();
    // 700px 以下は一覧に載る前の新しい会話でも開く（通話などの会話に依らない項目だけ）
    if (narrowView.matches) return void openConversationMenu(s, r);
    const host = dependencies.conversationRows.hostOf(state.current);
    if (!host) { if (s) rowMenu(s, r.right, r.bottom + 4); return; }
    const side = dependencies.otherRows?.find(host, state.current);
    if (side) dependencies.otherRowMenu?.(side, r.right, r.bottom + 4);
  }

  function conversationContext() {
    const session = dependencies.conversationRows.current() ?? undefined;
    const backend = selectedBackend();
    // 自動圧縮の設定とエージェントの一覧は、会話のホストのもの（読めるまでは出さず、手元の値で代わりをしない）
    const host = dependencies.conversationRows.hostOf(state.current);
    const prefs = host ? dependencies.hostAgents.prefsOn(host) : state.prefs;
    const backends = host ? dependencies.hostAgents.listOn(host) ?? [] : state.backends;
    return contextInfoOf({ usage: state.contextWindow, auto: prefs.autoCompaction, backend: backends.find(b => b.id === backend), session,
      compact: canCompactHere(), agent: labelOf(backend),
      scheduled: state.compactionAt ? compactTime(state.compactionAt) : null });
  }

  async function suggestTitle(id) {
    if (id !== state.current || titleGenerating.has(id)) return;
    titleGenerating.add(id);
    syncTitleControls();
    try {
      const result = await transport.request("suggestTitle", { sessionId: id });
      return result.title;
    } catch (e) {
      composerError(t("session.titleSuggestFailed", { error: e.message }));
    } finally {
      titleGenerating.delete(id);
      syncTitleControls();
    }
  }

  return {
    titleSaves, syncTitle, syncTitleControls, selectedMode, commitTitle, openMainConversationMenu, conversationContext,
    suggestTitle,
  };
}
