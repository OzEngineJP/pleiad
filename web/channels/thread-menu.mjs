// スレッドの項目（流れの根の投稿の ⋯・スレッドの面の ⋮・状態の札）。並びはモック（channel-timeline-ux）のとおり:
//   状態を変更 ▸ ・ アーカイブ／アーカイブから戻す ・ タイトルを変更… ｜ （投稿の項目） ・ 作業ディレクトリをコピー ・ セッション ID をコピー
// 状態の一覧は 状態なし → チャンネルの状態 → ｜ → 新しい状態を作る…（Chats の「新しい状態を作る…」と同じ入力の段）。アーカイブは一覧に入れず、別の項目。
// 書き込みは channels.organizeThreads（core/channels/service.mjs）。アーカイブは確かめずに動かし、12 秒「元に戻す」を出す。
import { ARCHIVE_STATUS } from './thread-statuses.mjs';
import { copyToClipboard } from '../message-actions.mjs';
import { folderIcon, archiveIcon, undoIcon, editTextIcon, copyIcon } from '../icons.mjs';

export const UNDO_MS = 12_000;

/**
 * スレッドの状態・アーカイブ・題の書き込み（流れ・スレッドの面・ボードが同じものを使う）
 * @param {object} o
 * @param {(op: string, args: object, threadId?: string) => Promise<any>} o.invoke threadId は、args に無いが宛先がそのスレッドのホストの書き込み（状態を作る）
 * @param {() => string} o.channelId
 * @param {(key: string, params?: object) => string} o.t
 * @param {(text: string, action?: object|null, opts?: object) => void} o.notify
 * @param {(threadId: string) => string} [o.statusOf] 今の状態（先に動かして、失敗したら戻すため）
 * @param {(threadId: string, statusId: string) => void} [o.local] 画面を先に動かす
 * @param {(channel: object) => void} [o.statuses] 状態を作った後のチャンネル（threadStatuses 付き）
 */
export function threadWrites({ invoke: invokeForThread, channelId, t, notify, statusOf = () => '', local = () => {}, statuses = () => {} }) {
  const organize = (args, threadId) => invokeForThread('channels.organizeThreads', { channelId: channelId(), ...args }, threadId);
  const error = (err) => err?.message ?? String(err);
  const failed = (err) => notify(t('channels:feed.statusFailed', { error: error(err) }));
  async function move(threadId, statusId) {
    const prev = statusOf(threadId);
    if (prev === statusId) return true;
    local(threadId, statusId);
    try { await organize({ action: 'moveThread', threadId, statusId }); return true; }
    catch (err) { local(threadId, prev); failed(err); return false; }
  }
  async function create(threadId, name) {
    try {
      // 作ってすぐそこへ動かすので、動かすスレッドのホストに作る（別のホストに作ると、そのホストに届く前の動かしが断られる）
      const got = await organize({ action: 'createStatus', name }, threadId);
      if (Array.isArray(got?.threadStatuses)) statuses(got);
      if (got?.changed?.status?.id && threadId) await move(threadId, got.changed.status.id);
      return got?.changed?.status ?? null;
    } catch (err) { notify(t('session.menu.createStatusFailed', { error: error(err) })); return null; }
  }
  /** アーカイブ（確かめない。12 秒の［元に戻す］で元の状態へ） */
  async function archive(threadId) {
    if (!(await move(threadId, ARCHIVE_STATUS))) return;
    notify(t('channels:feed.threadArchived'), { label: t('channels:feed.undo'), onClick: () => void restore(threadId, false) }, { ms: UNDO_MS });
  }
  async function restore(threadId, undoable = true) {
    try { await organize({ action: 'restoreThread', threadId }); }
    catch (err) { failed(err); return; }
    if (undoable) notify(t('channels:feed.threadUnarchived'), { label: t('channels:feed.undo'), onClick: () => void archive(threadId) }, { ms: UNDO_MS });
  }
  async function rename(threadId, title) {
    try { await invokeForThread('channels.setThreadTitle', { channelId: channelId(), threadId, title }, threadId); }
    catch (err) { notify(t('channels:thread.renameFailed', { error: error(err) })); }
  }
  return { organize, move, create, archive, restore, rename };
}

/**
 * threadMenuItems の act を、threadWrites とコピーから作る
 * @param {ReturnType<typeof threadWrites>} writes
 * @param {string} threadId
 * @param {{ notify: (text: string) => void, botName?: (botId: string) => string, renamed?: () => void }} o
 */
export function threadActs(writes, threadId, { notify, botName, renamed = () => {} }) {
  return {
    move: (statusId) => void writes.move(threadId, statusId),
    create: (name) => void writes.create(threadId, name),
    archive: () => void writes.archive(threadId),
    restore: () => void writes.restore(threadId),
    rename: (title) => void writes.rename(threadId, title).then(renamed),
    copy: (text, ok, failed) => void copyToClipboard(text).then((done) => notify(done ? ok : failed), () => notify(failed)),
    botName,
  };
}

/**
 * 状態の一覧（状態の札・「状態を変更 ▸」の中身）
 * @param {object} o
 * @param {(key: string, params?: object) => string} o.t
 * @param {{ id: string, name: string, icon?: string }[]} o.statuses チャンネルの状態（状態なし・アーカイブを除く）
 * @param {string} o.current 今の状態（'' は状態なし）
 * @param {(statusId: string) => void} o.move
 * @param {(name: string) => void} o.create 新しい状態を作って、そこへ動かす
 */
export function statusMenuItems({ t, statuses, current, move, create }) {
  return [
    { label: t('session.status.none'), checked: !current, onClick: () => move('') },
    ...statuses.map((s) => ({ label: s.icon ? `${s.icon} ${s.name}` : s.name, checked: s.id === current, onClick: () => move(s.id) })),
    { sep: true },
    { label: t('session.menu.newStatusEllipsis'), sub: () => [
      { input: { placeholder: t('session.menu.statusName'), onCommit: (v) => { const name = String(v ?? '').trim(); if (name) create(name); } } },
    ] },
  ];
}

/**
 * スレッドの項目。head は投稿の絵文字の後（状態・アーカイブ・タイトル）、tail はコピーの後（作業ディレクトリ・セッション ID）
 * @param {object} o
 * @param {(key: string, params?: object) => string} o.t
 * @param {{ statusId?: string, title?: string, cwd?: string|null, sessions?: Record<string, string> }} o.row channels.threads の行
 * @param {{ id: string, name: string, icon?: string }[]} o.statuses
 * @param {{ move: (statusId: string) => void, create: (name: string) => void, archive: () => void, restore: () => void,
 *   rename: (title: string) => void, copy: (text: string, ok: string, failed: string) => void, botName?: (botId: string) => string }} o.act
 * @param {boolean} [o.writable] 書けないとき（読み取り専用・アーカイブ済みのチャンネル・つながりが切れた窓）は押せない
 */
export function threadMenuItems({ t, row, statuses, act, writable = true, carry = [] }) {
  const current = row?.statusId ?? '';
  const archived = current === ARCHIVE_STATUS;
  const off = !writable;
  const sessions = Object.entries(row?.sessions ?? {}).filter(([, id]) => typeof id === 'string' && id);
  const copyId = (id) => act.copy(id, t('session.menu.idCopied'), t('session.menu.idCopyFailed'));
  // 投稿のメニューの項目は左に絵を持つ（web/message-actions.mjs の messageMenuPlan）。同じ列に入れるので揃える
  const head = [
    { label: t('session.menu.changeStatus'), icon: folderIcon, disabled: off, sub: () => statusMenuItems({ t, statuses, current: archived ? '' : current, move: act.move, create: act.create }) },
    archived
      ? { label: t('channels:feed.unarchiveThread'), icon: undoIcon, disabled: off, onClick: act.restore }
      : { label: t('channels:feed.archiveThread'), icon: archiveIcon, disabled: off, onClick: act.archive },
    { label: t('session.menu.rename'), icon: editTextIcon, disabled: off, sub: () => [
      { input: { placeholder: t('session.menu.newTitle'), value: row?.title ?? '', onCommit: (v) => { const title = String(v ?? '').trim(); if (title && title !== row?.title) act.rename(title); } } },
    ] },
    ...(writable && sessions.length ? carry : []),
  ];
  const tail = [
    { label: t('session.menu.copyCwd'), icon: folderIcon, hint: row?.cwd ?? '', hintTitle: row?.cwd ?? '', disabled: !row?.cwd,
      onClick: () => act.copy(row.cwd, t('session.menu.cwdCopied'), t('session.menu.cwdCopyFailed')) },
    sessions.length > 1
      ? { label: t('session.menu.copyId'), icon: copyIcon, sub: () => sessions.map(([botId, id]) => ({ label: act.botName?.(botId) ?? botId, onClick: () => copyId(id) })) }
      : { label: t('session.menu.copyId'), icon: copyIcon, disabled: !sessions.length, onClick: () => sessions[0] && copyId(sessions[0][1]) },
  ];
  return { head, tail };
}
