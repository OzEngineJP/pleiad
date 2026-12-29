import { createAuxSlot, beginAux, settleAux, clearAux, auxState, auxData } from './composer-aux.mjs';
import { hostIdOf } from './host-ref.mjs';
import { t } from './i18n.mjs';
import { busyPlan, shortPath } from './worktree-ui.mjs';

const normDir = path => String(path ?? '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
function insideDir(dir, parent) {
  const child = normDir(dir);
  const root = normDir(parent);
  return Boolean(child && root) && (child === root || child.startsWith(root + '/'));
}

export function createRepositoryStatus({ sessionStore, selection, embedded: embeddedOption, gitChanged, worktreeChanged }) {
  const embeddedNow = typeof embeddedOption === 'function' ? embeddedOption : () => Boolean(embeddedOption);
  const git = createAuxSlot();
  const worktree = createAuxSlot();
  let gitKey = null;
  let gitSessionId = null;

  async function refreshGit({ force = false } = {}) {
    const { sessionId, cwd, session, hostId } = selection();
    if (embeddedNow() || !cwd) return;
    const reserved = Boolean(session?.cwd && cwd !== session.cwd);
    // 会話の id で聞けない照会（新しいチャット・移動の予約先）は、書いている会話のホストへ聞く。分からなければ手元へ聞かずに失敗にする
    const addressed = reserved || !sessionId ? hostId ?? null : null;
    const key = JSON.stringify([sessionId, cwd, reserved, addressed]);
    if (!force && gitKey === key) return;
    const previousScope = git.scope;
    const switched = Boolean(gitSessionId && sessionId && gitSessionId !== sessionId);
    const ticket = beginAux(git, { scope: addressed ? JSON.stringify([addressed, cwd]) : cwd });
    if (previousScope !== git.scope || switched) gitChanged({ reset: true });
    gitKey = key;
    gitSessionId = sessionId;
    const ask = async () => sessionStore.gitStatus(reserved || !sessionId ? { cwd, hostId: hostIdOf(addressed, 'gitStatus') } : { sessionId }, { cwd, fresh: force });
    const result = await ask()
      .then(response => ({ ok: true, data: response?.git ?? null }), () => ({ ok: false }));
    const current = selection();
    if (sessionId !== current.sessionId || cwd !== current.cwd || !settleAux(git, ticket, result)) return;
    if (result.ok) sessionStore.rememberGitRoot(cwd, result.data?.root);
    gitChanged();
  }

  async function refreshWorktree() {
    const { sessionId, cwd, backend, mode, hostId } = selection();
    const owner = sessionId ?? '';
    if (!cwd || embeddedNow()) {
      clearAux(worktree, owner);
      worktreeChanged();
      return;
    }
    const addressed = sessionId ? null : hostId ?? null;
    const ticket = beginAux(worktree, { scope: JSON.stringify(addressed ? [addressed, cwd, backend, mode] : [cwd, backend, mode]), owner });
    worktreeChanged();
    const ask = async () => sessionStore.worktree({ ...(sessionId ? { sessionId } : { hostId: hostIdOf(addressed, 'worktreeCheck') }), cwd, backend, mode });
    const result = await ask()
      .then(response => response === undefined ? null : { ok: true, data: response?.git ? response : null }, () => ({ ok: false }));
    if (result && selection().sessionId === sessionId && settleAux(worktree, ticket, result)) worktreeChanged();
  }

  function worktreeTurnsChanged(before, after) {
    const key = turn => JSON.stringify([turn.sessionId, turn.cwd, turn.mode, turn.backend]);
    const oldKeys = new Set(before.map(key));
    const newKeys = new Set(after.map(key));
    const changed = [...before.filter(turn => !newKeys.has(key(turn))), ...after.filter(turn => !oldKeys.has(key(turn)))];
    if (!changed.length) return;
    const current = selection();
    let refreshCurrent = false;
    sessionStore.invalidateWorktrees((args, result, root) => {
      const affected = changed.some(turn => turn.sessionId !== args.sessionId &&
        (insideDir(turn.cwd, root || args.cwd) || insideDir(args.cwd, turn.cwd) ||
          result?.conflicts?.some(conflict => conflict.sessionId && conflict.sessionId === turn.sessionId)));
      if (affected && args.sessionId === current.sessionId && args.cwd === current.cwd) refreshCurrent = true;
      return affected;
    });
    if (refreshCurrent) refreshWorktree().catch(() => {});
  }

  return {
    refreshGit, refreshWorktree, worktreeTurnsChanged,
    invalidateGit() { gitKey = null; },
    receiveGit(data) {
      git.data = data;
      git.dataOwner = '';
      git.status = 'confirmed';
      gitChanged();
    },
    get git() { return git.data; },
    get worktree() { return worktree.data; },
    worktreeBusyPlan() {
      const { sessionId, running } = selection();
      return busyPlan(auxData(worktree, sessionId ?? ''), { running });
    },
    worktreeCheckState() { return auxState(worktree, selection().sessionId ?? ''); },
    worktreeNextText(cwd) {
      const current = worktree.data?.current;
      return current && insideDir(cwd, current.path) ? t('worktree.next', { path: shortPath(current.path) }) : null;
    },
    worktreeLineMode(note) {
      const { session, cwd } = selection();
      const actual = session?.cwd ?? cwd ?? '';
      const reserved = session?.nextSettings?.cwd ?? '';
      if (!note?.path || !insideDir(actual, note.path)) return 'back';
      return reserved && !insideDir(reserved, note.path) ? 'backing' : 'here';
    },
  };
}

export function createConversationRepository(dependencies) {
  const {
    sessionStore, state, paintMoreEntry, paintSettingsNotice,
    paintWorktreeLines, plusBrowser, browserAccess = () => null, composerHost = () => null,
    conversationOnly = () => browserAccess() === 'conversation' || (Boolean(plusBrowser) && browserAccess() !== 'remote'),
  } = dependencies;

  // Plus のブラウザーの接続のうち、会話だけを許された接続（組織のワークスペースや古いホスト）には、ホストが git・worktree の
  // 確かめを返さない（core/remote/browser-workspace.mjs）。確かめると毎回「確かめられませんでした」になるので、
  // 確かめない。リモートと同じ接続（'remote'）は端末と同じく確かめる
  const repository = createRepositoryStatus({
    sessionStore, embedded: conversationOnly,
    selection() {
      const sessionId = state.current;
      const session = state.sessions.find(row => row.id === sessionId);
      return {
        sessionId, session, cwd: state.cwd, mode: state.mode, hostId: composerHost() || null,
        backend: state.shownBackend ?? session?.backend ?? state.backendId ?? null,
        running: Boolean(sessionId && (dependencies.currentActivity?.() ?? state).runningIds.has(sessionId)),
      };
    },
    gitChanged({ reset } = {}) {
      if (reset) dependencies.panels.resetGit();
      paintMoreEntry();
      dependencies.controls.paint();
    },
    worktreeChanged() {
      dependencies.controls.paint();
      paintSettingsNotice();
      paintWorktreeLines();
    },
  });
  const { refreshGit, refreshWorktree, worktreeTurnsChanged, worktreeLineMode,
    worktreeBusyPlan, worktreeCheckState, worktreeNextText } = repository;

  return {
    repository, refreshGit, refreshWorktree, worktreeTurnsChanged, worktreeLineMode, worktreeBusyPlan,
    worktreeCheckState,
    worktreeNextText
  };
}
