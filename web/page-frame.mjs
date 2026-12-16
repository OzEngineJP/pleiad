import { samePath } from './file-actions.mjs';

export { pageRequestOf, framePoint, MERMAID_SOURCE_MAX } from './page-request.mjs';

/** Resolve aliases on the server before choosing a tab; no Chrome startup or chooser. */
export function createFilePageRouter({ pageOpen, resolvePath, caps, openTab, tabs = () => [], focusTab, flashTab, resolved = () => {}, getGeneration = () => 0 } = {}) {
  return async function open(ref, context = {}, element) {
    const sessionId = context.sessionId;
    if (!caps()?.pages || !sessionId) return false;
    const generation = getGeneration();
    // 開く先はサーバーが決める（pageOpen。パスの確かめもその中で済む）。頼めない環境は従来どおり resolvePath で確かめる
    const opened = await pageOpen({ sessionId, kind:'file', path:ref.path, ...(ref.line ? { line:ref.line } : {}) }).catch(() => null);
    const where = opened?.path ? { path:opened.path, kind:opened.kind === 'dir' ? 'directory' : 'file', cwd:opened.cwd ?? context.cwd }
      : await resolvePath({ ...context, path:ref.path });
    if (generation !== getGeneration() || !caps()?.pages) return false;
    resolved(where);
    const page = where.kind === 'directory' ? 'dir' : 'file';
    if (openTab) {
      const existing = tabs(sessionId).find(tab => tab.local && tab.page?.kind !== 'viz' && samePath(tab.path ?? tab.page?.path, where.path));
      if (existing && focusTab) { await focusTab(existing, sessionId); flashTab?.(existing, sessionId); return true; }
      await openTab({ sessionId, path:where.path, kind:page, line:ref.line }); return true;
    }
    return false;
  };
}
