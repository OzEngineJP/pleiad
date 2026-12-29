// 会話の行の取り口（web/conversation-rows.mjs）・ほかのホストの行の控え（web/host-rows.mjs）と、同じ会話を自分のホスト（A）と
// ほかのホスト（B）に置いたときに同じ結果になること。画面の通しは tests/browser/host-parity-current.mjs。
// 一覧を id で直に探す所が増えていないことは scripts/lint-host-ref.mjs が見る。
import { createConversationRows } from '../../web/conversation-rows.mjs';
import { createHostRows } from '../../web/host-rows.mjs';
import { createResumeStrip } from '../../web/interrupt.mjs';
import { createHistoryTitle } from '../../web/history/title.mjs';
import { createChatShell } from '../../web/composer/chat-shell.mjs';
import { createClientAgents } from '../../web/client-agents.mjs';
import { childRoute } from '../../web/child-route.mjs';
import { createNotificationNavigation } from '../../web/notifications.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createAgentAuthentication } from '../../web/agent-connections.mjs';
import { createHostAgents } from '../../web/host-agents.mjs';
import { N } from '../lib/dom-stub.mjs';

export const name = 'conversation-rows';
export const title = '会話の行の取り口: 自分のホストとほかのホストの会話が同じ結果になる（中断の再開・コンテキスト・!・閲覧用・作業場所・子の会話）';

const OWN = 'hostownzzzzzzzzzzzzl56od73';
const OTHER = 'hostbzzzzzzzzzzzzzzq4kuqxt';

export default async function (t) {
  setOwnHostSource(() => OWN);
  try {
    accessor(t);
    await hostRowsCache(t);
    await resumeStrip(t);
    contextParity(t);
    shellParity(t);
    agentParity(t);
    await childParity(t);
    await webSearchParity(t);
    await hostPrefs(t);
  } finally { setOwnHostSource(null); }
}

/** 自分のホストに置くか（hostId ''）、ほかのホストに置くか。同じ行で、画面の部品に渡す取り口を作る */
function place(row, hostId) {
  const state = { sessions: hostId ? [] : [row], current: row?.id ?? 'c' };
  const rows = createConversationRows({ list: () => state.sessions, currentId: () => state.current, currentHost: () => hostId || OWN,
    isOwnHost: id => id === OWN, held: (id, host) => (host === hostId && row?.id === id ? row : null) });
  return { state, rows };
}

function accessor(t) {
  const local = { id: 'same', title: '手元' }, remote = { id: 'same', title: 'ほか' };
  let held = null, current = OTHER;
  const rows = createConversationRows({ list: () => [local], currentId: () => 'same', currentHost: () => current, isOwnHost: id => id === OWN,
    held: () => held, hostRow: () => null, knownHost: () => null });
  t.ok('ほかのホストの会話は、行が読めるまで null（同じ番号の手元の行へ倒さない）', rows.current() === null);
  held = remote;
  t.ok('読めたら、そのホストの行', rows.current() === remote && rows.hostOf('same') === OTHER);
  t.ok('手元を指せば手元の行', rows.find('same', '') === local && rows.find('same', OWN) === local);
  current = OWN;
  t.ok('自分のホストの会話は手元の一覧の行', rows.current() === local && rows.hostOf('same') === '');
}

async function hostRowsCache(t) {
  const asked = [];
  let ready = false;
  const cache = createHostRows({ isReady: () => ready, request: async (command, args) => {
    asked.push({ command, args });
    return [{ id: 'a', title: '前', interrupted: { reason: 'update', at: 10 } }];
  } });
  await cache.ensure(OTHER);
  t.ok('つながっていないホストには聞かない（開くだけでは起こさない）', asked.length === 0);
  ready = true;
  await cache.ensure(OTHER);
  await cache.ensure(OTHER);
  t.ok('そのホストの sessions.list を hostId を付けて 1 回だけ読む', asked.length === 1 && asked[0].command === 'invoke'
    && asked[0].args.op === 'sessions.list' && asked[0].args.hostId === OTHER, JSON.stringify(asked));
  cache.receive(OTHER, { type: 'turnEnd', sessionId: 'a', interrupted: null });
  t.ok('ターンの終わりで中断の記録を直す', cache.find(OTHER, 'a').interrupted === null);
  cache.receive(OTHER, { type: 'turnEnd', sessionId: 'a', interrupted: { reason: 'restart', at: 20 } });
  cache.receive(OTHER, { type: 'running', turns: [{ sessionId: 'a' }] });
  t.ok('走り出した会話は中断ではない', cache.find(OTHER, 'a').interrupted === null);
  cache.receive(OTHER, { type: 'title', sessionId: 'a', title: '後' });
  cache.receive(OTHER, { type: 'sessionsChanged', sessionId: 'b', session: { id: 'b', title: '子' } });
  t.ok('題と、増えた会話を足す', cache.find(OTHER, 'a').title === '後' && cache.rows(OTHER).length === 2);
  cache.drop(OTHER);
  t.ok('切れたホストの行は持たない', cache.rows(OTHER).length === 0 && cache.loaded().length === 0);
}

async function resumeStrip(t) {
  const row = id => ({ id, interrupted: { reason: 'update', at: 100 } });
  const run = async (hostId, startedAt = 200) => {
    let shown = null;
    const resumed = [];
    const resume = { pending: () => false, startAll: async (ids, eligible) => { resumed.push(...ids.filter(eligible)); return []; } };
    const strip = createResumeStrip({ resume, sessions: () => (hostId ? [] : [row('s')]), startedAt: () => (hostId ? 50 : startedAt),
      others: () => (hostId ? [{ hostId, sessions: [row('s')], startedAt }] : []),
      applying: () => false, storage: { getItem: () => null, setItem() {} }, present: value => { shown = value; } });
    strip.sync();
    await strip.startAll();
    return { visible: shown.visible || resumed.length > 0, text: shown.text, resumed, host: strip.hostOf?.('s') };
  };
  const a = await run(''), b = await run(OTHER);
  t.ok('更新で中断した会話の帯と一括の再開は、A と B で同じ', a.visible && b.visible && a.resumed.join() === b.resumed.join() && b.resumed.join() === 's',
    JSON.stringify({ a, b }));
  t.ok('ほかのホストの会話の再開は、そのホストへ', a.host === undefined && b.host === OTHER);
  const before = await run(OTHER, 90);
  t.ok('起動し直していないホストの分は数えない（そのホストの起動時刻で見る）', before.resumed.length === 0, JSON.stringify(before));
}

function contextParity(t) {
  const row = { id: 'c', autoCompactionOff: true, contextLimit: 150_000, bot: null };
  const info = hostId => {
    const { state, rows } = place({ ...row }, hostId);
    Object.assign(state, { contextWindow: { usedTokens: 1000, windowTokens: 200_000 }, compactionAt: null,
      prefs: { autoCompaction: hostId ? { enabled: false } : { enabled: true, percent: 50 } },
      backends: [{ id: 'claude', capabilities: {} }] });
    const hostAgents = { prefsOn: () => ({ autoCompaction: { enabled: true, percent: 50 } }), listOn: () => [{ id: 'claude', capabilities: {} }] };
    const title = createHistoryTitle({ activeBackendId: () => 'claude', capsOf: () => ({}), state, conversationRows: rows, hostAgents,
      selectedBackend: () => 'claude', canCompactHere: () => true, labelOf: id => id });
    return title.conversationContext();
  };
  const a = info(''), b = info(OTHER);
  t.ok('コンテキストの量と自動圧縮の状態は、A と B で同じ（手元の設定を混ぜない）', JSON.stringify(a) === JSON.stringify(b), JSON.stringify({ a, b }));
}

function shellParity(t) {
  const availability = hostId => {
    const { state, rows } = place({ id: 'c', backend: 'codex', unsent: false }, hostId);
    // 今のエージェントは本物の部品で決める（手元の既定は claude。会話は codex）
    const agents = createClientAgents({ sessions: () => state.sessions, currentId: () => state.current, getDefaultBackend: () => 'claude',
      sessionStore: {}, currentRow: () => rows.current(), remoteHost: () => rows.hostOf('c'), remoteDefaultBackend: () => 'claude' });
    const caps = id => (id === 'codex' ? { shell: 'native' } : {});
    let shell;
    const chatShell = createChatShell({ conversationRows: rows, sessions: state.sessions, current: 'c', freshSessionId: null, labelOf: id => id,
      activeBackendId: () => agents.activeBackendId(), currentCapsOf: caps, capsOf: caps,
      chatComposer: { useShell: options => { shell = options; return {}; } } });
    chatShell.mountShell();
    return shell.availability();
  };
  const a = availability(''), b = availability(OTHER);
  t.ok('! が使えるかは、A と B で同じ（手元の既定ではなく会話のエージェントで決める）', a.ok === true && b.ok === true, JSON.stringify({ a, b }));
}

function agentParity(t) {
  const look = (row, hostId) => {
    const { state, rows } = place(row, hostId);
    const agents = createClientAgents({ sessions: () => state.sessions, currentId: () => state.current, getDefaultBackend: () => 'claude',
      sessionStore: {}, currentRow: () => rows.current(), remoteHost: () => rows.hostOf('c'), remoteDefaultBackend: () => 'codex' });
    return { notice: agents.retiredHere(), backend: agents.activeBackendId() };
  };
  // モードの変更は「今のエージェント」と次回の予約を比べて、今の変更か次回の予約かを決める（web/composer/main-controls.mjs）
  const reserved = { id: 'c', backend: 'codex', nextSettings: { backend: 'claude' } };
  const now = [look(reserved, '').backend, look(reserved, OTHER).backend];
  t.ok('次回の予約と比べる今のエージェントは、A と B で同じ（手元の既定と比べない）', now.join() === 'codex,codex', now.join());
  const viewOnly = { id: 'c', backend: 'antigravity', viewOnly: true };
  const a = look(viewOnly, ''), b = look(viewOnly, OTHER);
  t.ok('閲覧用の会話の理由とエージェントは、A と B で同じ', Boolean(a.notice) && a.notice === b.notice && a.backend === b.backend, JSON.stringify({ a, b }));
  const unread = look(null, OTHER);
  t.ok('ほかのホストの行が読める前は、手元の既定ではなくそのホストの既定', unread.backend === 'codex', JSON.stringify(unread));
  const agents = createClientAgents({ sessions: () => [{ place: 'C:/own', lastModified: 2 }], sessionStore: {} });
  t.ok('最近の作業場所は、渡したホストの行から', agents.cwdOptions([{ place: '/other', lastModified: 1 }]).map(o => o.value).join() === '/other'
    && agents.cwdOptions().map(o => o.value).join() === 'C:/own');
}

async function childParity(t) {
  const family = [{ id: 'root' }, { id: 'kid', delegation: { parentSessionId: 'root', taskId: 't1' } }];
  const cache = createHostRows({ request: async () => family });
  await cache.ensure(OTHER);
  t.ok('子の会話の行き先（根の会話とタスク）は、A と B で同じ',
    JSON.stringify(childRoute('kid', family)) === JSON.stringify(childRoute('kid', cache.rows(OTHER))));

  const opened = [];
  const bot = { channelId: 'ch', threadId: 'th' };
  const nav = createNotificationNavigation({ openSession: async id => { opened.push({ id }); return true; }, openChannel: async target => { opened.push(target); return true; },
    openSettings: () => {}, closeDrawer: () => {}, resolveSession: (id, hostId) => (hostId === OTHER ? bot : null), ensureSession: () => null });
  await nav.open({ sessionId: 'kid', hostId: OTHER });
  t.ok('ほかのホストの bot のスレッドの会話の通知は、そのスレッドへ', opened[0]?.channelId === 'ch' && opened[0]?.threadId === 'th' && opened[0]?.hostId === OTHER, JSON.stringify(opened));
}

async function webSearchParity(t) {
  const saved = { document: globalThis.document, window: globalThis.window };
  globalThis.document = { createElement: tag => new N(tag), documentElement: { lang: 'ja' } };
  globalThis.window = {};
  try {
    const note = async hostId => {
      const { state, rows } = place({ id: 'c', compatEndpoint: 'e1' }, hostId);
      const endpoint = { id: 'e1', name: 'compat-name', agent: 'claude' };
      const asked = [];
      const auth = createAgentAuthentication({ state, conversationRows: rows,
        // 手元の一覧は、ほかのホストの接続先を持たない
        compatEndpoints: { get: id => (hostId ? undefined : id === 'e1' ? endpoint : undefined) },
        requestHost: async (command, args) => { asked.push({ command, args }); return { endpoints: [endpoint] }; },
        settingsConnection: { openSettings: () => {} }, settingsOperations: {}, capsOf: () => ({}), $: () => new N('div') });
      const card = new N('div');
      card.dataset.tool = 'WebSearch';
      card.querySelector = () => null;
      auth.noteEndpointFailure(card, { isError: true }, 'c');
      await new Promise(resolve => setImmediate(resolve));
      return { text: card.textContent, asked };
    };
    const a = await note(''), b = await note(OTHER);
    t.ok('Web 検索が失敗した理由と「詳細」は、A と B で同じ', a.text.includes('compat-name') && a.text === b.text, JSON.stringify({ a: a.text, b: b.text }));
    t.ok('接続先の名前は、会話のホストの一覧から引く', a.asked.length === 0 && b.asked[0]?.command === 'compatEndpoints' && b.asked[0].args.hostId === OTHER,
      JSON.stringify(b.asked));
  } finally {
    globalThis.document = saved.document;
    globalThis.window = saved.window;
  }
}

async function hostPrefs(t) {
  const changed = [];
  const agents = createHostAgents({ onChange: id => changed.push(id), request: async command => (command === 'backends' ? [{ id: 'claude' }]
    : command === 'prefs' ? { backend: 'claude', autoCompaction: { enabled: true } } : { supported: false }) });
  await agents.load(OTHER);
  changed.length = 0;
  agents.receivePrefs(OTHER, { autoCompaction: { enabled: false } });
  t.ok('そのホストの設定の知らせは、そのホストの控えに重ねて描き直させる', agents.prefsOn(OTHER).autoCompaction.enabled === false
    && agents.prefsOn(OTHER).backend === 'claude' && changed.join() === OTHER, JSON.stringify([agents.prefsOn(OTHER), changed]));
  agents.receivePrefs(OWN, { autoCompaction: { enabled: false } });
  t.ok('手元の知らせは控えに入れない', changed.length === 1);
}
