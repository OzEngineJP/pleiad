import { samePath } from './file-actions.mjs';

export { pageRequestOf, framePoint, MERMAID_SOURCE_MAX } from './page-request.mjs';

/** Resolve aliases on the server before choosing a tab; no Chrome startup or chooser. */
export function createFilePageRouter({ pageOpen, resolvePath, caps, openTab, openWindow, tabs = () => [], focusTab, flashTab, resolved = () => {}, getGeneration = () => 0 } = {}) {
  /**
   * options.window: { pinned } を渡すと、右パネルを開かずにプレビューの窓（PC 版）で開く（タイムラインの縮み絵。pinned: false は使い回す窓）。
   * 窓が開けなければ false を返す（呼び手が今までの開き方へ戻す）。渡さなければ今までどおり右パネルのタブ
   */
  return async function open(ref, context = {}, element, options = {}) {
    const sessionId = context.sessionId;
    if (!caps()?.pages || !sessionId) return false;
    // 窓で開く頼みは、窓を開ける手段が無ければサーバーへ問い合わせる前に false（呼び手がすぐ今までの開き方へ戻れる）
    if (options.window && !openWindow) return false;
    const generation = getGeneration();
    // 開く先はサーバーが決める（pageOpen。パスの確かめもその中で済む）。頼めない環境は従来どおり resolvePath で確かめる
    const opened = await pageOpen({ sessionId, kind:'file', path:ref.path, ...(ref.line ? { line:ref.line } : {}) }).catch(() => null);
    const where = opened?.path ? { path:opened.path, kind:opened.kind === 'dir' ? 'directory' : 'file', cwd:opened.cwd ?? context.cwd }
      : await resolvePath({ ...context, path:ref.path });
    if (generation !== getGeneration() || !caps()?.pages) return false;
    resolved(where);
    const page = where.kind === 'directory' ? 'dir' : 'file';
    if (options.window) {
      return Boolean(await openWindow({ sessionId, path:where.path, kind:page, line:ref.line, ...(context.commentScope ? { commentScope:context.commentScope } : {}) }, { pinned:options.window.pinned !== false }));
    }
    if (openTab) {
      const existing = tabs(sessionId).find(tab => tab.local && tab.page?.kind !== 'viz' && samePath(tab.path ?? tab.page?.path, where.path));
      if (existing && focusTab) { await focusTab(existing, sessionId); flashTab?.(existing, sessionId); return true; }
      await openTab({ sessionId, path:where.path, kind:page, line:ref.line, ...(context.commentScope ? { commentScope:context.commentScope } : {}) }); return true;
    }
    return false;
  };
}
