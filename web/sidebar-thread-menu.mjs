import { t } from './i18n.mjs';

// 管理操作は行のホストへ送る。接続できない間は設定と移動だけ。
export function threadFolderItems({ channel, onOpen, onOpenSettings, onToggleArchive, onDelete, connected = true }) {
  const settings = { label: t('channels:side.channelSettings'), onClick: () => onOpenSettings?.(channel) };
  const items = [settings, ...(onOpen ? [{ label: t('channels:routines.openChannel'), onClick: () => onOpen(channel) }] : [])];
  if (!connected || channel.readOnly) return items;
  return [
    ...items,
    { label: channel.archivedAt ? t('channels:side.unarchiveChannel') : t('channels:side.archiveChannel'), onClick: () => onToggleArchive?.(channel) },
    ...(channel.archivedAt ? [{ label: t('channels:channelDelete.menu'), danger: true, onClick: () => onDelete?.(channel) }] : []),
  ];
}
