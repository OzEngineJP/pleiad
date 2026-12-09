// 認証の取り直し（web/agent-connections.mjs の refreshAuth）: 案内の窓の判定（onboarding.refresh）が失敗しても、auth の行は必ず描く。
// 順序は「窓の判定 → 行の描き直し」（案内の窓が開く間に会話内の一覧を重ねないため）。失敗は呼び出し側へ返す
import { N } from '../lib/dom-stub.mjs';
import { createAgentAuthentication } from '../../web/agent-connections.mjs';

export const name = 'agent-auth-refresh-failure';
export const title = 'refreshAuth: onboarding.refresh が失敗しても renderAuth（authNeed の行）は描かれ、失敗はそのまま返る';

export default async function test(t) {
  const globals = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { createElement: (tag) => new N(tag), createTextNode: (text) => { const n = new N('span'); n.textContent = text; return n; }, documentElement: { lang: 'en' } };
  globalThis.window = {};
  try {
    const nodes = new Map();
    const $ = (id) => { if (!nodes.has(id)) { const n = new N('div'); n.id = id; n.hidden = true; nodes.set(id, n); } return nodes.get(id); };
    const order = [];
    let failure = null;
    const state = { backends: [{ id: 'claude', label: 'Claude', capabilities: {} }], auth: new Map(), sessions: new Map(), current: '' };
    const auth = createAgentAuthentication({
      state, $, settingsOperations: { authStatus: async () => ({ supported: true, installed: true, loggedIn: false }) },
      onboarding: { refresh: async () => { order.push('refresh'); throw new Error('status unreadable'); }, paint() {}, gated: () => false },
      noAgent: { sync: () => order.push('sync') },
      syncAuthDot: () => order.push('dot'), repaintSendFailures() {},
      compatEndpoints: { load: async () => [] },
      capsOf: () => ({}), accountList: () => [], loadAccounts: async () => {}, forgetVocab() {}, syncTopbar() {},
    });
    await auth.refreshAuth().catch((e) => { failure = e; });
    t.ok('onboarding.refresh の失敗はそのまま返る', failure?.message === 'status unreadable');
    t.ok('失敗しても auth の行が描かれる（authNeed が出る）', $('authNeed').hidden === false && order.includes('dot'));
    t.ok('窓の判定の後に行を描く', order.indexOf('refresh') >= 0 && order.indexOf('refresh') < order.indexOf('dot'));
  } finally {
    globalThis.document = globals.document;
    globalThis.window = globals.window;
  }
}
