import { t } from './i18n.mjs';

export function threadFolderItems({ channel, folder, index, onOpen, onOpenSettings, onToggleArchive, onDelete }, organizeThreads) {
  const channelId = channel.id;
  const hostId = channel.hostId && channel.hostId !== 'local' ? channel.hostId : undefined;
  if (hostId && !folder) {
    return onOpen ? [{ label: t('channels:routines.openChannel'), onClick: () => onOpen(channel) }] : [];
  }
  const at = hostId ? { hostId } : {};
  const folders = channel.threadFolders?.folders ?? [];
  const move = (beforeId) => organizeThreads({ channelId, ...at, action: 'moveFolder', folderId: folder.id, beforeId });
  return folder ? [
    { label: t('channels:side.renameFolder'), sub: () => [
      { input: { value: folder.name, placeholder: t('channels:side.folderName'), onCommit: name => organizeThreads({ channelId, ...at, action: 'renameFolder', folderId: folder.id, name }) } },
    ] },
    ...(index > 0 ? [{ label: t('channels:side.moveUp'), onClick: () => move(folders[index - 1].id) }] : []),
    ...(index < folders.length - 1 ? [{ label: t('channels:side.moveDown'), onClick: () => move(folders[index + 2]?.id) }] : []),
  ] : [
    { label: t('channels:side.channelSettings'), onClick: () => onOpenSettings?.(channel) },
    { label: channel.archivedAt ? t('channels:side.unarchiveChannel') : t('channels:side.archiveChannel'), onClick: () => onToggleArchive?.(channel) },
    ...(channel.archivedAt
      ? [{ label: t('channels:channelDelete.menu'), danger: true, onClick: () => onDelete?.(channel) }]
      : [{ label: t('channels:side.createFolder'), sub: () => [
        { input: { placeholder: t('channels:side.folderName'), onCommit: name => organizeThreads({ channelId, ...at, action: 'createFolder', name }) } },
      ] }]),
  ];
}
