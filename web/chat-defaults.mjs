// 新しい会話と設定画面で同じフォルダーの行を読む。ホストとアカウントはすでに prefs に重なっている。
export const PER_BACKEND_KEYS = ['mode', 'model', 'effort', 'account'];
const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value);

/** フォルダーの行の、エージェント 1 つ分の値（mode・model・effort・account・endpoint）。無ければ null */
export function folderRowFor(row, backendId) {
  if (!isObject(row)) return null;
  if (isObject(row.backends)) return isObject(row.backends[backendId]) ? row.backends[backendId] : null;
  if (row.backend !== backendId) return null;
  return Object.fromEntries([...PER_BACKEND_KEYS, 'endpoint'].filter((key) => Object.hasOwn(row, key) && row[key] !== undefined).map((key) => [key, row[key]]));
}

/**
 * フォルダー（repoDefaultKey でまとめたパス）の設定。新しい会話の既定・送る前の予約に使う。無ければ null。
 * { backend, worktree, rowFor(backendId) }。rowFor はそのエージェントの値（無ければ null）
 */
export function folderChoice(prefs, folder) {
  const row = prefs?.scopes?.folders?.[folder];
  if (!isObject(row)) return null;
  return { backend: row.backend, worktree: row.worktree, rowFor: (backendId) => folderRowFor(row, backendId) };
}
