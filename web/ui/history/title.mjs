import { createConversationTitleSaves } from '../../generated/react.mjs';
import { t } from '../../i18n.mjs';
import { compactTime } from '../../context-strip.mjs';

export function createHistoryTitle(dependencies) {
  const {
    activeBackendId, canCompactHere, capsOf, composerError, contextMenu, labelOf, narrowView,
    openConversationMenu, paintHeaderEntries, rowMenu, selectedBackend, sideNote, state, transport, uiStore,
    updateHeaderEntry,
  } = dependencies;
  // AI がタイトルを考えている会話。その間は欄に書き込ませず、途中で一覧が更新されても開け直さない
  const titleGenerating = new Set();

  const titleSaves = createConversationTitleSaves({
    write: (sessionId, title, reasonKey) => transport.request('setTitle', { sessionId, title, reasonKey }),
    changed: id => { if (id === state.current) syncTitle(); },
  });

  function syncTitle(s = state.sessions.find((x) => x.id === state.current)) {
    const id = state.current;
    const held = !s && dependencies.bootHold && (!id || dependencies.bootHold.id === id) ? dependencies.bootHold.title : null;
    if (s && dependencies.bootHold?.id === s.id) dependencies.bootHold = null;
    const { title, titleStatus } = titleSaves.view(id, s?.title ?? held ?? "");
    uiStore.setState({ header: {
      id, title: title === "(no title)" ? "" : title, titleStatus,
      busy: titleGenerating.has(id), suggest: capsOf(activeBackendId()).suggestTitle !== false, unsent: Boolean(s?.unsent),
    } });
  }

  function syncTitleControls(s = state.sessions.find(x => x.id === state.current)) {
    syncTitle(s);
    // この会話の操作（脇の行の「…」と同じメニュー）。一覧に載っている会話だけ
    updateHeaderEntry('more', { hidden: !s });
    // 会話の ToDo（ADR 0342）。一覧に載っている（送った）会話だけ。入口の出し入れは session-todo.mjs
    dependencies.sessionTodo.load(s && !s.unsent ? s.id : null);
    paintHeaderEntries();
  }

  function selectedMode(s, bid, modes, chosen = null) {
    const prefs = (state.prefs.backends ? state.prefs.backends[bid] : state.prefs) ?? {};
    const mode = chosen?.mode ?? (chosen?.reset ? undefined : s?.nextSettings?.mode) ?? (s?.backend === bid ? s.mode : prefs.mode);
    return mode in modes ? mode : "default" in modes ? "default" : Object.keys(modes)[0] ?? "";
  }

  async function commitTitle(sessionId, title, reason = 'manual') {
    const session = state.sessions.find(row => row.id === sessionId);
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
    const s = state.sessions.find((x) => x.id === state.current);
    if (!s) return;
    const r = button.getBoundingClientRect();
    if (narrowView.matches) openConversationMenu(s, r);
    else rowMenu(s, r.right, r.bottom + 4);
  }

  function conversationContext() {
    const session = state.sessions.find(s => s.id === state.current);
    const auto = state.prefs.autoCompaction;
    const backend = selectedBackend();
    const key = state.backends.find(b => b.id === backend)?.idleCompaction;
    return { usage: state.contextWindow, auto: { ...auto, enabled: auto?.enabled && auto?.[key]?.enabled }, session,
      compact: canCompactHere(), agent: labelOf(backend),
      scheduled: state.compactionAt ? compactTime(state.compactionAt) : null };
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
    titleSaves, syncTitleControls, selectedMode, commitTitle, openMainConversationMenu, conversationContext,
    suggestTitle,
  };
}
