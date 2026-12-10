// チャンネルのスレッドの状態（チャットの状態とは別の、ワークスペースに 1 組の状態）。画面とホストで共有する形と決まり。
// 組は { id, name, icon? }[] の並び（左・上から）。「状態なし」（id なし）と「アーカイブ」（ARCHIVE_STATUS）は固定で、組には入れない。
// スレッドは ThreadState.statusId に id を持つ（無い・組に無い id = 状態なし）。

/** アーカイブの固定の id */
export const ARCHIVE_STATUS = 'archive';
/** 状態の名前の字数の上限（チャットの状態と同じ） */
export const STATUS_NAME_MAX = 60;
/** 1 つのワークスペースの状態の数の上限（固定の 2 つを除く） */
export const STATUS_COUNT_MAX = 100;

const fold = (s) => String(s ?? '').normalize('NFKC').trim().toLowerCase();

/** 固定の 2 つと取り違える名前（言語を問わず断る。前の版のフォルダーの名前はこれを避けて読み替える） */
// i18n-ignore: 名前の突き合わせに使う値（画面には出さない）
const RESERVED = new Set(['状態なし', 'アーカイブ', 'no status', 'archive', 'archived'].map(fold));
export const isReservedStatusName = (name) => RESERVED.has(fold(name));
export const sameStatusName = (a, b) => fold(a) === fold(b);

/** スレッドの今の状態の id。組に無い id（消した状態）は状態なし（''）として読む */
export function statusIdOf(thread, set) {
  const id = thread?.statusId;
  if (!id) return '';
  if (id === ARCHIVE_STATUS) return ARCHIVE_STATUS;
  return (set ?? []).some((s) => s.id === id) ? id : '';
}

/** アーカイブから戻す先（アーカイブ前の状態。消えていれば状態なし） */
export function restoreTargetOf(thread, set) {
  const id = thread?.prevStatusId;
  return id && id !== ARCHIVE_STATUS && (set ?? []).some((s) => s.id === id) ? id : '';
}
