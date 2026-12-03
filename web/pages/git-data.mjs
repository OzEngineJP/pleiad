import { setupGitPanel } from '../git-panel.mjs';
import { api, pageUrl, request, requestResult, sessionId, text } from './bridge.mjs';

const reads = { gitPanel:'changes', gitDiff:'diff', gitCommit:'commit', gitHistory:'history',
  gitWorktrees:'worktrees', gitWorktree:'worktree', gitPrs:'prs' };

export function connectGit({ bodySlot, toolbarSlot, branchSlot, onHeader, onRead, views }) {
  const lifetime = new AbortController();
  const read = (command, args) => {
    const kind = reads[command];
    if (!kind) return Promise.reject(new Error('unsupported'));
    const params = Object.fromEntries(Object.entries(args).filter(([key, value]) => key !== 'sessionId' && value != null));
    return api('git', { kind, ...params }, lifetime.signal);
  };
  const hostAction = (action, detail) => requestResult('worktree', { action, ...detail });
  const panel = setupGitPanel({
    read,
    session:() => ({ id:sessionId }),
    presentation:{ views, signal:lifetime.signal, onRead:error => { if (!lifetime.signal.aborted) onRead(error); } },
    jump:event => { request('jump', { event }); return true; },
    use:value => request('use-text', { text:value }),
    worktrees:{
      keep:async (id, kept) => {
        const result = await hostAction('keep', { id, kept });
        if (result != null && result !== false && !lifetime.signal.aborted) panel.reload();
        return result;
      },
      keepFailure:() => text('errors.unavailable'),
      ask:row => hostAction('ask', { row }),
      unask:ask => hostAction('unask', { ask }),
      archive:row => hostAction('archive', { row }),
      discard:row => hostAction('discard', { row }),
      restore:(row, ref) => hostAction('restore', { row, ref }),
    },
    preview:{
      panelOpen:() => !lifetime.signal.aborted,
      openPanel:({ body, toolbar }) => { toolbarSlot.replaceChildren(...toolbar); bodySlot.replaceChildren(body); },
      updatePanel:(_key, { title, subtitle, at }) => {
        branchSlot.replaceChildren(title);
        const folder = String(subtitle ?? '').split(/[\\/]/).filter(Boolean).at(-1);
        document.title = `${folder ? text('gitTitle', { folder }) : text('new.git')} · Pleiad`;
        onHeader(at);
      },
      close:() => { location.href = pageUrl('new'); },
    },
  });
  panel.open(null);
  return { reload:panel.reload, dispose:() => lifetime.abort() };
}
