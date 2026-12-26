import { threadFolderItems } from './sidebar-thread-menu.mjs';

export function threadOfRow(id) {
  const match = /^thread:([^:]+):(.+)$/.exec(String(id ?? ''));
  return match ? { channelId: match[1], threadId: match[2] } : null;
}

export function createSidebarThreads({
  channelActions, loadThreadIndex, getIndex, sessions, showSidebarMenu, sideNote, t, copy, channelMenu, carryItems = () => [],
}) {
  /** スレッドの bot の会話の作業場所（最初に見つかった会話の cwd）。無ければ空 */
  function threadCwd(s) {
    const th = (getIndex()?.threads ?? []).find((x) => x.channelId === s.thread.channelId && x.threadId === s.thread.threadId);
    for (const sid of Object.values(th?.sessions ?? {})) { const cwd = sessions().find((z) => z.id === sid)?.cwd; if (cwd) return cwd; }
    return '';
  }

  /** スレッドの状態を変える（脇の行を移動したとき） */
  function setThreadStatusOf({ channelId, threadId }, status) {
    return channelActions.setThreadStatus({ channelId, threadId }, status)
      .then(() => loadThreadIndex())
      .catch((e) => sideNote(t('session.statusFailed', { error: e.message })));
  }

  function threadFolderMenu(context, x, y) {
    const opener = document.activeElement;
    const actions = {
      ...context,
      onOpenSettings: (channel) => channelMenu.openSettings(channel, opener)
        .catch(error => sideNote(t('channels:side.settingsFailed', { error: error.message }))),
      onDelete: (channel) => channelMenu.delete(channel, opener),
      onToggleArchive: (channel) => channelMenu.toggleArchive(channel)
        .catch(error => sideNote(t('channels:side.archiveFailed', { error: error.message }))),
    };
    showSidebarMenu(x, y, threadFolderItems(actions), context.channel.name);
  }

  /** 作業フォルダーと ID のコピー（検索の当たりなど、スレッドの会話の行の ⋮） */
  function threadMenu(s, x, y) {
    const { threadId } = s.thread;
    const cwd = s.cwd || threadCwd(s);
    showSidebarMenu(x, y, [
      ...carryItems(s),
      // 作業フォルダー（スレッドの bot の会話の作業場所）と ID のコピー（Chats の会話の行と同じ）
      ...(s.workFolders ? [{
        label: t('sidebar.workFolders', { count: s.workFolders.length }),
        sub: () => s.workFolders.map(path => ({
          label: path, onClick: () => copy(path, t('session.menu.cwdCopied'), t('session.menu.cwdCopyFailed')),
        })),
      }] : cwd ? [{ label: t("session.menu.copyCwd"), hint: cwd, hintTitle: cwd, onClick: () => copy(cwd, t("session.menu.cwdCopied"), t("session.menu.cwdCopyFailed")) }] : []),
      { label: t("session.menu.copyId"), onClick: () => copy(threadId, t("session.menu.idCopied"), t("session.menu.idCopyFailed")) },
    ], s.title || t('session.untitled'));
  }
  return { setThreadStatusOf, threadFolderMenu, threadMenu };
}
