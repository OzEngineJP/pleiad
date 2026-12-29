// ほかのホストの行にできること。つながっていない間は、開くと ID のコピーだけ（題と状態はそのホストが持つので変えられない）。
import { t } from '../i18n.mjs';

/**
 * @param {object} o
 * @param {object} o.otherRows web/rows/other-rows.mjs
 * @param {object} o.side web/side.mjs
 * @param {(command: string, args: object) => Promise<any>} o.requestHost hostId の付いた引数は、そのホストへ届く
 * @param {(place: object, status: string) => Promise<any>} o.setThreadStatus
 * @param {(id: string, hostId: string) => void} o.open
 * @param {Function} o.showMenu
 * @param {Function} o.copy
 * @param {Function} o.sideNote
 */
export function createOtherRowActions({ otherRows, side, requestHost, setThreadStatus, open, showMenu, copy, carryItems = () => [], sideNote }) {
  const titleOf = s => s.title && s.title !== '(no title)' ? s.title : t('session.untitled');

  function setStatus({ hostId, id }, status) {
    const s = otherRows.find(hostId, id);
    if (!s || (s.status ?? '') === status) return;
    const before = s.status ?? '';
    side.keep(status);
    otherRows.change(s, { status: status || null }, () => s.thread
      ? setThreadStatus({ channelId: s.thread.channelId, threadId: s.thread.threadId, hostId }, status)
      : requestHost('setStatus', { sessionId: id, status, reasonKey: 'manual', alone: true, hostId }))
      .then(() => side.showUndo(t('session.undo.status', { title: titleOf(s), status: status || t('session.status.none') }), () => setStatus(s, before)),
        e => sideNote(t('session.statusFailed', { error: e.message })));
  }

  const rename = (s, title) => otherRows.change(s, { title }, () => requestHost('setTitle', { sessionId: s.id, title, reasonKey: 'menu', hostId: s.hostId }))
    .catch(e => sideNote(t('session.titleFailed', { error: e.message })));

  // 行はフォルダーの名前だけを持つので、パスは押した時にホストへ聞く
  const copyCwd = s => requestHost('invoke', { op: 'sessions.get', args: { sessionId: s.id }, hostId: s.hostId })
    .then(row => copy(row.cwd, t('session.menu.cwdCopied'), t('session.menu.cwdCopyFailed')), () => sideNote(t('session.menu.cwdCopyFailed')));

  function menu(s, x, y) {
    return showMenu(x, y, [
      { label: t('session.menu.open'), onClick: () => open(s.id, s.hostId) },
      ...(s.thread ? carryItems(s) : []),
      ...(s.thread || otherRows.offline(s.hostId) ? [] : [
        { label: t('session.menu.rename'), sub: () => [
          { input: { placeholder: t('session.menu.newTitle'), value: s.title === '(no title)' ? '' : s.title, onCommit: title => rename(s, title) } },
        ] },
        { label: t('session.menu.changeStatus'), hint: s.status ?? t('session.status.none'), sub: () => [
          { input: { placeholder: t('session.menu.newStatus'), onCommit: status => setStatus(s, status) } },
          ...side.statusChoices().map(status => ({ label: status, checked: status === s.status, onClick: () => setStatus(s, status) })),
          { sep: true },
          { label: t('session.menu.clearStatus'), onClick: () => setStatus(s, '') },
        ] },
        ...carryItems(s),
        ...(s.cwd ? [{ label: t('session.menu.copyCwd'), hint: s.cwd, onClick: () => copyCwd(s) }] : []),
      ]),
      { label: t('session.menu.copyId'), onClick: () => copy(s.thread?.threadId ?? s.id, t('session.menu.idCopied'), t('session.menu.idCopyFailed')) },
    ], titleOf(s));
  }

  return { menu, setStatus };
}
