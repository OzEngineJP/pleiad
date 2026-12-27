// 起動の直後の個人のホストの一覧（web/workspace-host-gate.mjs・core/plus/reach-watch.mjs）: ログインが遅れて戻る・最初の問い合わせが
// 失敗する、のどちらでも、止まっている個人のクラウドが送り先の候補と左の一覧（web/rows/other-rows.mjs）に出ること。
// サーバーの「まだ分からない」の答え（core/server.mjs の workspaceHosts）は、本物のサーバーと偽の Plus で見る。LLM は使わない。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { createStore } from 'zustand/vanilla';
import { watchCurrentWorkspace } from '../../web/current-workspace.mjs';
import { createWorkspaceHostGate } from '../../web/workspace-host-gate.mjs';
import { createOtherRows } from '../../web/rows/other-rows.mjs';
import { channelHosts } from '../../web/workspace-hosts.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { createPlusReachWatch } from '../../core/plus/reach-watch.mjs';
import { sampleRow } from '../../relay/rows/conformance.mjs';
import { startPlusHost } from '../lib/plus-host.mjs';
import { open } from '../lib/ws-client.mjs';

export const name = 'plus-hosts-boot';
export const title = '起動の直後の個人のホスト: ログインが遅れて戻っても、最初の問い合わせが失敗しても、止まっているクラウドが候補と一覧に出る';

const [OWN, PC, CLOUD] = ['a', 'b', 'c'].map(c => c.repeat(26));
const HOSTS = [{ id: PC, name: 'Mac', kind: 'pc', status: 'ready' }, { id: CLOUD, name: 'Cloud', kind: 'cloud', status: 'stopped' }];

async function until(ok) {
  for (let i = 0; i < 100 && !ok(); i++) await wait(10); // wait: 読み直しと一覧の読み込みを待つ（上限 1 秒）
  return ok();
}

function rows(hostId, id) {
  const { hash, ...row } = sampleRow(id, { kind: 'chat', channelId: null, title: id, activityAt: 100 });
  const reply = { epoch: 'e', seq: 1, rows: [{ ...row, hostId }], removed: [], hosts: [], next: null, olderThan: null };
  return { list: async () => reply, changes: async () => ({ ...reply, rows: [] }), read: async () => {}, watch: () => () => {} };
}

/**
 * 起動の直後の画面 1 つ。server は偽の状態: login（ログインの状態）と down（host-catalog が失敗する）。
 * answer は core/server.mjs の workspaceHosts と同じ順に答え、announce は同じく reach-watch を通して知らせる
 */
function boot({ login, down = false, retryMs = [1, 1, 1] }) {
  const server = { login, down, refuse: false, calls: 0, toasts: 0 };
  const watch = createPlusReachWatch(), target = new EventTarget();
  watch(server.login);
  const gate = createWorkspaceHostGate({
    target, retryMs, enabled: () => true, includePersonal: true, onError: () => { server.toasts++; },
    onChange: () => { void others.sync(); },
    request: async () => {
      server.calls++;
      if (server.refuse) throw Object.assign(new Error('host only'), { code: 'host_only' });
      const { signedIn, loginKnown } = server.login;
      if (!signedIn) return { workspaceId: null, hosts: [], localShared: false, ...(loginKnown === false && { pending: true }) };
      if (server.down) { watch.missed(); throw new Error('workspace hosts unavailable'); }
      return { workspaceId: null, hosts: HOSTS, localShared: false };
    },
  });
  const host = { ownHostId: () => OWN, plusHosts: () => gate.personalHosts, remoteHosts: () => ({}), workspace: () => null };
  const link = hostId => {
    const at = rows(hostId, 'クラウドの会話');
    return { cloud: hostId === CLOUD, state: 'cloud-stopped', command: async (_, { op }) => op === 'rows.watch' ? {} : at[op.slice(5)](),
      subscribe: () => () => {}, onState: () => () => {} };
  };
  const links = { [PC]: link(PC), [CLOUD]: link(CLOUD) };
  const disk = new Map();
  const others = createOtherRows({
    stores: async () => [{ key: 'plus', target: 'plus', plus: true, ...rows(PC, 'PC の会話') }],
    hosts: () => channelHosts(host), connectionOf: id => links[id],
    workspaceId: () => null, workspaceReady: async () => {}, isHome: () => false, onChange() {},
    storage: { getItem: k => disk.get(k) ?? null, setItem: (k, v) => disk.set(k, v), removeItem: k => disk.delete(k) },
  });
  return {
    server, gate, others,
    announce(next) {
      server.login = { ...server.login, ...next };
      if (watch(server.login)) target.dispatchEvent(new Event('pleiad:workspace-hosts-changed'));
    },
    picker: () => channelHosts(host).map(h => h.id),
    titles: () => others.view().rows.map(r => r.title).sort().join(),
  };
}

const UNKNOWN = { loginKnown: false, signedIn: false, reachable: true, account: null, uid: null };
const READY = { loginKnown: true, signedIn: true, reachable: true, account: { uid: 'u1' }, uid: 'u1' };

async function screen(t) {
  const workspaces = createStore(() => ({ current: null, items: [], status: 'ready' }));
  const unwatch = watchCurrentWorkspace(workspaces);
  setOwnHostSource(() => OWN);
  const made = [];
  const start = options => { const at = boot(options); made.push(at); return at; };
  const shown = async (at, label) => {
    await until(() => at.picker().includes(CLOUD));
    t.ok(label + ': 止まっているクラウドが送り先の候補に出る', at.picker().includes(CLOUD), at.picker().join());
    await until(() => at.titles().includes('クラウドの会話'));
    t.ok(label + ': クラウドの会話が左の一覧に出る', at.titles() === 'PC の会話,クラウドの会話', at.titles());
  };
  try {
    {
      const at = start({ login: UNKNOWN });
      await at.gate.load();
      t.ok('ログインを読み終える前の答えは、ホスト 0 台と覚えない（失敗とも知らせない）', at.gate.personalHosts === null && at.server.toasts === 0,
        JSON.stringify(at.gate.personalHosts));
      at.announce({ loginKnown: true, signedIn: true, uid: 'u1' }); // アカウントはまだ読めていない
      await shown(at, 'ログインが遅れて戻る');
    }
    {
      const at = start({ login: UNKNOWN });
      await at.gate.load();
      at.announce({ loginKnown: true });
      await until(() => at.gate.personalHosts !== null);
      t.ok('読み終えてサインアウトと分かったら、読み直して 0 台にする', at.gate.personalHosts?.length === 0 && at.server.calls === 2, String(at.server.calls));
    }
    {
      // 知らせは出し終えた後で、最初の問い合わせだけが失敗する
      const at = start({ login: READY, down: true, retryMs: [20, 20] });
      await at.gate.load();
      at.server.down = false;
      await shown(at, '最初の問い合わせが失敗する');
    }
    {
      const at = start({ login: READY, down: true });
      await at.gate.load();
      await until(() => at.server.calls === 4);
      await wait(20); // wait: 読み直しが上限で止まることを確かめる
      t.ok('失敗が続けば上限で止まり、知らせは 1 回だけ', at.server.calls === 4 && at.server.toasts === 1, `${at.server.calls} / ${at.server.toasts}`);
      at.server.down = false;
      at.announce({}); // 次のアカウントの読み直し（定期）
      await shown(at, '失敗が長引いた後、Plus がまた答える');
      const calls = at.server.calls;
      at.announce({});
      await at.gate.settled();
      t.ok('その後の定期の読み直しでは読み直さない', at.server.calls === calls, String(at.server.calls - calls));
      at.server.down = true;
      await at.gate.load();
      t.ok('読み直しに失敗しても、前に読めた候補を残す', at.picker().includes(CLOUD), at.picker().join());
    }
    {
      const at = start({ login: READY });
      at.server.refuse = true;
      await at.gate.load();
      await wait(30); // wait: 読み直しが起きないことを確かめる
      t.ok('恒久の断り（host_only）は読み直さない', at.server.calls === 1, String(at.server.calls));
    }
  } finally {
    workspaces.setState({ status: 'loading' });
    unwatch();
    for (const at of made) at.others.dispose();
  }
}

// 保管したログインを読めない間（safeStorage が使えない）は、サインアウトと同じ形に pending を付けて答える
async function pendingAnswer(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-plus-hosts-boot-'));
  for (const locked of [true, false]) {
    const dir = path.join(dataDir, String(locked));
    await fs.mkdir(dir);
    if (locked) await fs.writeFile(path.join(dir, 'plus-secrets.json'),
      JSON.stringify({ version: 1, entries: { 'plus:session': { enc: 'safeStorage', data: 'AAAA', at: new Date().toISOString() } } }) + '\n', 'utf8');
    const server = await startPlusHost({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_BIND: '127.0.0.1' }, dataDir: dir, signedIn: false });
    const client = await open({ port: server.port, token: server.token });
    try {
      let status;
      for (let i = 0; i < 100; i++) {
        status = await client.cmd('plusStatus');
        if (locked ? status.error?.code === 'locked' : status.loginKnown) break;
        await wait(50); // wait: サーバーがログインを読み終えるのを待つ
      }
      const answer = await client.cmd('workspaceHosts');
      t.ok(locked ? 'ログインを読めない間の答えは pending（0 台とは言わない）' : 'サインアウトと分かっていれば pending を付けない',
        answer.hosts.length === 0 && (answer.pending === true) === locked, JSON.stringify(answer));
    } finally {
      client.close();
      await server.stop();
    }
  }
}

export default async function (t) {
  await screen(t);
  await pendingAnswer(t);
}
