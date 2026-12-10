import { t } from './i18n.mjs';

/** 脇のチャンネルの行の ⋮。チャンネルの設定とアーカイブだけ（スレッドの整理はチャンネルの画面の状態で行う） */
export function threadFolderItems({ channel, onOpen, onOpenSettings, onToggleArchive, onDelete }) {
  const hostId = channel.hostId && channel.hostId !== 'local' ? channel.hostId : undefined;
  if (hostId) {
    return onOpen ? [{ label: t('channels:routines.openChannel'), onClick: () => onOpen(channel) }] : [];
  }
  return [
    { label: t('channels:side.channelSettings'), onClick: () => onOpenSettings?.(channel) },
    { label: channel.archivedAt ? t('channels:side.unarchiveChannel') : t('channels:side.archiveChannel'), onClick: () => onToggleArchive?.(channel) },
    ...(channel.archivedAt ? [{ label: t('channels:channelDelete.menu'), danger: true, onClick: () => onDelete?.(channel) }] : []),
  ];
}
