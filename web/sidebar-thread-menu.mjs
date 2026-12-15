import { t } from './i18n.mjs';
import { isOwnHost } from './host-ref.mjs';

/**
 * 脇のチャンネルの行の ⋮。チャンネルの設定とアーカイブだけ（スレッドの整理はチャンネルの画面の状態で行う）。
 * ほかのホストのチャンネルは「設定」と「開く」だけ（アーカイブ・削除はそのホストの画面で）。
 * 設定はどのホストの行でも同じ入口で、送り先は行のホスト（止まっていれば設定を開く側で起こす）。
 */
export function threadFolderItems({ channel, onOpen, onOpenSettings, onToggleArchive, onDelete }) {
  const hostId = channel.hostId && !isOwnHost(channel.hostId) ? channel.hostId : undefined;
  const settings = { label: t('channels:side.channelSettings'), onClick: () => onOpenSettings?.(channel) };
  if (hostId) {
    return [settings, ...(onOpen ? [{ label: t('channels:routines.openChannel'), onClick: () => onOpen(channel) }] : [])];
  }
  return [
    settings,
    { label: channel.archivedAt ? t('channels:side.unarchiveChannel') : t('channels:side.archiveChannel'), onClick: () => onToggleArchive?.(channel) },
    ...(channel.archivedAt ? [{ label: t('channels:channelDelete.menu'), danger: true, onClick: () => onDelete?.(channel) }] : []),
  ];
}
