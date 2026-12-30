// 自分のホストの口の状態を追って、会話の一覧とエージェントの一覧を合わせる配線（web/own-host-sync.mjs）の試験。
// 止まったクラウドだけのワークスペースをブラウザーで開くと、ready フレームは来ない。それでも
// Plus の土台のホストが分かった時点で口を張り、会話の一覧（sessionsOnly）とエージェントの一覧（仮の 1 つ）を読む。
import { mountOwnHostSync } from '../../web/own-host-sync.mjs';

export const name = 'own-host-sync';
export const title = '止まったクラウドを開いたブラウザー: ready が無くても口を張り、一覧とエージェント候補を読む';

const OWN = 'hostbzzzzzzzzzzzzzzq4kuqxt';

function harness({ backends = [] } = {}) {
  const log = [];
  let own = null;
  let listener = null;
  const conn = {
    state: 'cloud-stopped',
    canReadStopped: true,
    onState(fn) { listener = fn; return () => { listener = null; }; },
  };
  const status = new Set();
  const frames = new Set();
  const loaded = { sessions: true, stoppedRetry: null };
  const dispose = mountOwnHostSync({
    ownHostId: () => own,
    connectionOf: (id) => { log.push(`connect:${id}`); return conn; },
    subscribeFrames: (fn) => { frames.add(fn); return () => frames.delete(fn); },
    subscribeStatus: (fn) => { status.add(fn); return () => status.delete(fn); },
    sessionList: { stoppedPrefs: () => log.push('prefs'), invalidate: () => log.push('invalidate'), refresh: async (options) => { log.push(`refresh:${JSON.stringify(options)}`); } },
    listLoaded: loaded,
    state: { sessions: [], backends },
    renderSessions: () => log.push('render'),
    reloadBackends: async (options) => { log.push(`backends:${JSON.stringify(options)}`); },
    onPlusState: (state) => log.push(`plus:${state}`),
  });
  return {
    log, conn, dispose, frames,
    setOwn(id) { own = id; },
    emitStatus(state) { for (const fn of [...status]) fn({ state }); },
    emitState(state) { conn.state = state; conn.canReadStopped = state === 'cloud-stopped'; listener?.(state); },
  };
}

export default async function (t) {
  {
    // 起動時には自分の ID が分からず、ready も来ない。Plus の状態の知らせで ID が分かったら口を張る
    const h = harness();
    t.ok('ID が分かるまでは口を張らない', !h.log.some(l => l.startsWith('connect:')));
    h.setOwn(OWN);
    h.emitStatus('cloud-stopped');
    t.ok('ready フレームが無くても、Plus の状態の知らせで自分のホストの口を張る', h.log.includes(`connect:${OWN}`), h.log.join());
    t.ok('止まったクラウドの会話の一覧は sessionsOnly で読む', h.log.includes('refresh:{"sessionsOnly":true}'), h.log.join());
    t.ok('エージェントの一覧が空なら、仮の一覧（止まったクラウド用）を読む', h.log.includes('backends:{"replace":true}'), h.log.join());
    t.ok('止まった・起動中・起きたの描き直しも従来どおり', h.log.includes('plus:cloud-stopped'));
    h.emitStatus('cloud-stopped');
    t.ok('2 回目の知らせで口を張り直さない', h.log.filter(l => l.startsWith('connect:')).length === 1);
    t.ok('停止中の知らせを重ねても設定を読むのは一度だけ', h.log.filter(l => l === 'prefs').length === 1);
    h.log.length = 0;
    h.emitState('ready');
    t.ok('起きたら、仮のエージェントの一覧をホストの本物の答えに替える', h.log.includes('backends:{"replace":true}'), h.log.join());
    h.dispose();
  }

  {
    // 一覧に本物のエージェントがもうあるなら、止まった仮の一覧で読み直さない
    const h = harness({ backends: [{ id: 'codex' }] });
    h.setOwn(OWN);
    h.emitStatus('cloud-stopped');
    t.ok('エージェントの一覧が既にあれば、止まっている間は読み直さない', !h.log.some(l => l.startsWith('backends:')), h.log.join());
    t.ok('それでも会話の一覧は読む', h.log.includes('refresh:{"sessionsOnly":true}'));
    h.dispose();
  }

  {
    // 動いているクラウド・手元: ready フレームで ID が分かる今までの道は変えない
    const h = harness();
    h.conn.canReadStopped = false;
    h.conn.state = 'ready';
    t.ok('hello 待ちの購読が付く', h.frames.size === 1);
    h.setOwn(OWN);
    for (const fn of [...h.frames]) fn({ kind: 'ready' });
    t.ok('ready フレームで口を張る', h.log.includes(`connect:${OWN}`));
    t.ok('動いているホストでは、一覧もエージェントも止まった読み方をしない', !h.log.some(l => l.startsWith('refresh:') || l.startsWith('backends:')), h.log.join());
    h.dispose();
  }
}
