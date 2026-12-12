import { createConversationView } from '../../web/conversation-view.mjs';
import { historyBodies } from './history-react.mjs';

const noop = () => {};
const element = className => {
  const node = document.createElement('div');
  node.className = className;
  return node;
};

export function conversationView(role, hooks = {}) {
  const thread = document.querySelector('main');
  const log = element('log');
  document.body.append(log);
  log.append(thread);
  const message = (kind, uuid, text = '') => {
    const node = element('m ' + kind);
    if (uuid) node.dataset.uuid = uuid;
    node.textContent = text;
    const who = element('who');
    who.append(document.createElement('span'));
    node.prepend(who);
    return node;
  };
  const view = createConversationView({
    log, thread, frame: log, role,
    hooks: {
      currentSession: () => 'target', isBusy: () => false, isLoadingSession: () => false,
      isEditing: () => false, isRunning: () => false, stopping: () => false, behind: () => null,
      backgroundCounts: () => ({ live: 0, ended: 0 }), turnStart: () => null,
      userMsg: (text, { uuid }) => message('user', uuid, text),
      aiMsg: ({ uuid, cont }) => message(cont ? 'ai cont' : 'ai', uuid), finalizing: () => false, setUuid: noop,
      spine: () => {
        const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
        svg.classList.add('spine');
        return svg;
      },
      historyBodies: historyBodies(), backendVocab: () => null, systemHistoryNode: noop,
      syncEdit: noop, paintCompactions: noop, paintDelegateStates: noop, placeJunctions: noop,
      updateBranches: noop, outbox: () => [], batchPaint: fn => fn(), onActivity: noop,
      subagentToolsOf: () => new Set(), isBoundaryTool: () => false,
      paintable: item => item, activeBackendId: () => 'fake', noteEndpointFailure: noop,
      paintInterruptLine: noop, syncToolExpandAll: noop, ...hooks,
    },
  });
  return { view, thread, log, pane: view.historyPane };
}
