import { ARCHIVE_FOLDER, ROOT_FOLDER } from './channels/thread-folders.mjs';
import { threadFolderItems } from './sidebar-thread-menu.mjs';

export function threadOfRow(id) {
  const match = /^thread:([^:]+):(.+)$/.exec(String(id ?? ''));
  return match ? { channelId: match[1], threadId: match[2] } : null;
}

export function createSidebarThreads({
  side, channelActions, loadThreadIndex, getIndex, sessions, showSidebarMenu, sideNote, t, navigate, copy,
}) {

  /** スレッドの bot の会話の作業場所（最初に見つかった会話の cwd）。無ければ空 */
  function threadCwd(s) {
    const th = (getIndex()?.threads ?? []).find((x) => x.channelId === s.thread.channelId && x.threadId === s.thread.threadId);
    for (const sid of Object.values(th?.sessions ?? {})) { const cwd = sessions().find((z) => z.id === sid)?.cwd; if (cwd) return cwd; }
    return '';
  }

  /** スレッドの状態を変える（脇の行のメニュー。会話と同じ状態のグループ） */
  function setThreadStatusOf({ channelId, threadId }, status) {
    return channelActions.setThreadStatus({ channelId, threadId }, status)
      .then(() => loadThreadIndex())
      .catch((e) => sideNote(t('session.statusFailed', { error: e.message })));
  }

  function organizeThreads(args) {
    return channelActions.organizeThreads(args)
      .catch(e => sideNote(t('channels:side.organizeFailed', { error: e.message })));
  }

  function threadFolderMenu(context, x, y) {
    showSidebarMenu(x, y, threadFolderItems(context, organizeThreads), context.folder?.name ?? context.channel.name);
  }

  /** 開く・作業フォルダーと ID のコピー・スレッドの所属と状態 */
  function threadMenu(s, x, y, placement) {
    const { channelId, threadId } = s.thread;
    const known = side.statusChoices();   // 脇の見出しと同じ候補（web/side.mjs の statusChoices）
    const setStatus = (status) => setThreadStatusOf({ channelId, threadId }, status);
    const move = (folderId, beforeId) => organizeThreads({ channelId, threadId, action: 'moveThread', folderId, beforeId });
    const destinations = placement ? [
      { id: ROOT_FOLDER, name: t('channels:side.noFolder') },
      ...placement.folders,
      { id: ARCHIVE_FOLDER, name: t('channels:side.threadArchive') },
    ] : [];
    showSidebarMenu(x, y, [
      { label: t('channels:side.openThread'), onClick: () => navigate({ channelId, threadId }) },
      { label: t('channels:side.openFeed'), onClick: () => navigate({ channelId }) },
      ...(placement ? [
        { label: t('channels:side.moveThread'), sub: () => [
          ...destinations.map(({ id, name }) => ({
            label: name, checked: id === placement.folderId,
            disabled: id === placement.folderId,
            onClick: () => move(id),
          })),
          ...(placement.previousId ? [{ label: t('channels:side.moveUp'), onClick: () => move(placement.folderId, placement.previousId) }] : []),
          ...(placement.nextId ? [{ label: t('channels:side.moveDown'), onClick: () => move(placement.folderId, placement.afterNextId) }] : []),
        ] },
        ...(placement.folderId === ARCHIVE_FOLDER ? [{
          label: t('channels:side.restoreThread'), onClick: () => organizeThreads({ channelId, threadId, action: 'restoreThread' }),
        }] : []),
      ] : []),
      // 作業フォルダー（スレッドの bot の会話の作業場所）と ID のコピー（Chats の会話の行と同じ）
      ...(threadCwd(s) ? [{ label: t("session.menu.copyCwd"), hint: threadCwd(s), onClick: () => copy(threadCwd(s), t("session.menu.cwdCopied"), t("session.menu.cwdCopyFailed")) }] : []),
      { label: t("session.menu.copyId"), onClick: () => copy(threadId, t("session.menu.idCopied"), t("session.menu.idCopyFailed")) },
      { label: t('session.menu.changeStatus'), hint: s.status || t('session.status.none'), sub: () => [
        { input: { placeholder: t('session.menu.newStatus'), onCommit: (v) => setStatus(v) } },
        ...known.map((k) => ({ label: k, checked: k === s.status, onClick: () => setStatus(k) })),
        { sep: true },
        { label: t('session.menu.clearStatus'), onClick: () => setStatus('') },
      ] },
    ], s.title || t('session.untitled'));
  }
  return { setThreadStatusOf, organizeThreads, threadFolderMenu, threadMenu };
}
