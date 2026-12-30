// 別の PC から、このホストの Pleiad を使うときの入力欄（web/host-agents.mjs・web/composer-vocab.mjs・web/session-store.mjs・
// web/composer/main-controls.mjs）。入力欄のエージェント・モデル・既定のエージェントは、操作している PC（手元）ではなく、
// 開いている会話のホスト・新しい会話の欄で選んだホストから取る。モデル・エフォート・モードの一覧と鍵はホストごとに分ける。
// 手元だけの使い方（ホスト 1 つ）の鍵・問い合わせは今までと同じ形のまま。
// 新しい会話の作成と最初の送信（そのホストのホーム・エージェントで作る、送る前にそのホストの一覧で確かめる）は tests/unit/composer-new-session.mjs の 7。
import { N } from '../lib/dom-stub.mjs';
import { QueryClient } from '@tanstack/query-core';
import { vocabKey, vocabReady, defaultModelOf, modelsRequest, effortRequest, effortsKeyOf, createEffortsLoader, createEffortsView } from '../../web/composer-vocab.mjs';
import { createSessionStore } from '../../web/session-store.mjs';
import { createHostAgents, fitChoiceToHost, fitChangesToHost, newConversationCwd, pickHostBackend } from '../../web/host-agents.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { createSessionSettings } from '../../web/ui/data/session-settings.mjs';
import { createHostRouter } from '../../web/host-router.mjs';
import { createHostConnections } from '../../web/host-connection.mjs';
import { createStoppedCloudAccess } from '../../web/stopped-cloud-read.mjs';
import { stoppedSettingKey } from '../../web/stopped-settings-key.mjs';
import { STOPPED_CLOUD_AGENTS } from '../../web/stopped-agents.generated.mjs';
import { createHostAccounts } from '../../web/host-accounts.mjs';
import { endpointOf } from '../../web/agent-connections.mjs';
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { portRows } from '../lib/conversation-rows.mjs';

export const name = 'remote-composer-host';
export const title = '別の PC から使うホストの入力欄: エージェント・モデル・既定・フォルダーを、手元ではなく会話のホストから取る';

const tick = () => new Promise((resolve) => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 8; i++) await tick(); };

export default async function (t) {
  setOwnHostSource(() => 'hostownzzzzzzzzzzzzl56od73');
  t.after?.(() => setOwnHostSource(null));
  {
    const local = {}, id = 'hostbzzzzzzzzzzzzzzq4kuqxt', reads = [];
    const connection = {
      state: 'ready', kind: 'peer', cloud: true, ready: { browserAccess: 'conversation' },
      async command(name, args) {
        if (name === 'invoke' || name === 'compatEndpoints') t.ok(name + ' は B の接続に hostId を含めず届く', !Object.hasOwn(args, 'hostId'));
        reads.push(name);
        if (name === 'compatEndpoints') return { endpoints: [{ id: 'e', name: 'B', agent: 'fake' }] };
        if (name === 'providerUsage') return { quota: { windows: [{ usedPercent: 76 }] } };
        throw new Error('unsupported');
      },
    };
    const hosts = createHostAccounts({ local, hostConnections: { hostStateIfOpen: () => connection.state, hostConnection: hostId => hostId === id ? connection : null },
      agents: () => ({ capsOn: () => ({ accounts: 'agent', compatEndpoints: true }) }),
      onChange() {}, repaint() {} });
    t.ok('手元は同じ控え。会話だけの権限では登録も使用量も読まない',
      hosts.of('hostownzzzzzzzzzzzzl56od73') === local && !hosts.of(id) && !reads.length);
    connection.ready.browserAccess = 'remote';
    const b = hosts.of(id);
    await b.loadAccounts('fake');
    t.ok('未対応の一覧を空の登録として扱わない', !b.hasAccounts('fake'));
    await b.compatEndpoints.load();
    await hosts.of(id).compatEndpoints.load();
    t.ok('互換の一覧を共有し、使用量はまだ読まない', b.endpointLabel('e') === 'B' && reads.join() === 'invoke,compatEndpoints');
    b.activate(true);
    await b.usageSource.load('fake');
    b.activate(false);
    hosts.changed(id, { type: 'usageChanged' });
    connection.state = 'cloud-stopped';
    await hosts.of(id).compatEndpoints.load();
    t.ok('停止中は起こさず、最後に読めた登録と使用量を出す',
      hosts.of(id).endpointLabel('e') === 'B' && b.usageSource.get('fake').quota.windows[0].usedPercent === 76 && reads.length === 3);
    hosts.forget(id);
    t.ok('控えがない停止中のホストでは出さない', !hosts.of(id));
  }
  // ---- 一覧の鍵と問い合わせ: ほかのホストはホストを足して分ける。手元は今までと同じ形 ----
  {
    const local = vocabKey({ backend: 'codex', account: '', cwd: '/w' });
    t.ok('手元の鍵は今までと同じ形（エージェント・アカウント・作業場所の 3 つ）', local === JSON.stringify(['codex', '', '/w'])
      && vocabKey({ backend: 'codex', cwd: '/w', hostId: 'hostownzzzzzzzzzzzzl56od73' }) === local && vocabKey({ backend: 'codex', cwd: '/w', hostId: '' }) === local);
    t.ok('ほかのホストの鍵は、同じエージェント・作業場所でも手元の鍵と違い、ホストごとにも違う',
      vocabKey({ backend: 'codex', cwd: '/w', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' }) !== local
      && vocabKey({ backend: 'codex', cwd: '/w', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' }) !== vocabKey({ backend: 'codex', cwd: '/w', hostId: 'hostczzzzzzzzzzzzzzbt5w52p' }));
    t.ok('モデルの一覧の問い合わせは、ほかのホストならホストを付ける（手元は付けない）',
      modelsRequest({ backend: 'codex', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' }).hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && !('hostId' in modelsRequest({ backend: 'codex', hostId: 'hostownzzzzzzzzzzzzl56od73' })));
    t.ok('エフォートの問い合わせと段の鍵も、ほかのホストならホストを付けて分ける',
      effortRequest({ backend: 'codex', model: 'm', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' }).hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && !('hostId' in effortRequest({ backend: 'codex', model: 'm' }))
      && effortsKeyOf({ backend: 'codex', model: 'm', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' }) !== effortsKeyOf({ backend: 'codex', model: 'm' }));
  }

  // ---- 一覧の控え（session-store）: ほかのホストの一覧はそのホストへ問い合わせ、手元の一覧と混ぜない ----
  {
    const reads = [];
    const store = createSessionStore({ queryClient: new QueryClient(), cmd: async (command, args) => {
      reads.push({ command, args });
      if (command === 'modes') return { [args.hostId ? 'remote-mode' : 'local-mode']: {} };
      return { [args.hostId ? 'remote-model' : 'local-model']: {} };
    } });
    const remoteKey = vocabKey({ backend: 'codex', cwd: '/home/b', hostId: 'hostbzzzzzzzzzzzzzzq4kuqxt' });
    const localKey = vocabKey({ backend: 'codex', cwd: 'C:/w' });
    const remote = await store.vocab.get(remoteKey);
    const local = await store.vocab.get(localKey);
    t.ok('ほかのホストのモデル・モードの一覧は、hostId を付けてそのホストへ問い合わせる',
      reads.some(r => r.command === 'models' && r.args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && r.args.cwd === '/home/b')
      && reads.some(r => r.command === 'modes' && r.args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'), JSON.stringify(reads));
    t.ok('手元のモデル・モードの問い合わせには hostId を付けない（今までと同じ）',
      reads.filter(r => !r.args.hostId).length === 2 && reads.some(r => r.command === 'modes' && r.args.backend === 'codex' && Object.keys(r.args).length === 1));
    t.ok('ほかのホストの一覧と手元の一覧は別に持つ',
      'remote-model' in remote.models && 'remote-mode' in remote.modes && 'local-model' in local.models && 'local-mode' in local.modes);
    t.ok('手元の一覧を探すときに、ほかのホストの一覧を手元の代わりにしない',
      'local-model' in (store.vocab.find('codex', '', false)?.models ?? {}));
    await store.refreshVocab('codex', '', '/home/b', 'hostbzzzzzzzzzzzzzzq4kuqxt');
    t.ok('読み直しもそのホストへ問い合わせる', reads.filter(r => r.command === 'models' && r.args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt').length === 2);
  }

  // ---- そのホストに合わせる（選んだエージェント・持ち越す変更・フォルダー） ----
  {
    const list = [{ id: 'codex' }];
    t.ok('既定は prefs のエージェント（使えるなら）、無ければ使える先頭',
      pickHostBackend(list, 'codex') === 'codex' && pickHostBackend(list, 'claude') === 'codex' && pickHostBackend(list, 'devin') === 'codex'
      && pickHostBackend([], 'codex') === null);
    const choice = { backend: 'claude', model: 'opus', effort: 'high', mode: 'plan', endpoint: '', account: 'a', cwd: '/x', status: null };
    t.ok('そのホストに無いエージェントを選んでいたら、エージェントとそれに付く値を外す（ほかの値は残す）',
      JSON.stringify(fitChoiceToHost(choice, list)) === JSON.stringify({ cwd: '/x', status: null }));
    t.ok('そのホストにあるエージェント・一覧が読めていない・手元（一覧が null）なら、そのまま',
      fitChoiceToHost({ ...choice, backend: 'codex' }, list).model === 'opus' && fitChoiceToHost(choice, null) === choice);
    const changes = [{ backend: 'claude', model: '' }, { model: 'gpt-5' }, { cwd: '/home/b/x' }];
    t.ok('持ち越す変更から、そのホストに無いエージェントの変更を外す（後で選んだモデル・フォルダーは残す）',
      JSON.stringify(fitChangesToHost(changes, list)) === JSON.stringify([{ model: 'gpt-5' }, { cwd: '/home/b/x' }]));
    t.ok('一覧が読めていなければ持ち越す変更はそのまま', fitChangesToHost(changes, null) === changes);

    t.ok('手元に作るときは今までどおり（入力欄のフォルダー → 手元のホーム）',
      newConversationCwd({ composerCwd: 'C:/w', localHome: 'C:/home' }) === 'C:/w' && newConversationCwd({ localHome: 'C:/home' }) === 'C:/home');
    t.ok('ほかのホストに作るとき、入力欄のフォルダーが手元のものなら、そのホストのホーム',
      newConversationCwd({ composerCwd: 'C:/w', cwdHost: 'hostownzzzzzzzzzzzzl56od73', host: 'hostbzzzzzzzzzzzzzzq4kuqxt', hostHome: '/home/b', localHome: 'C:/home' }) === '/home/b');
    t.ok('そのホストで選んだフォルダーなら、それを使う',
      newConversationCwd({ composerCwd: '/home/b/repo', cwdHost: 'hostbzzzzzzzzzzzzzzq4kuqxt', host: 'hostbzzzzzzzzzzzzzzq4kuqxt', hostHome: '/home/b' }) === '/home/b/repo');
    t.ok('そのホストのホームが分からなければ空（サーバーがそのホストのホームにする）。手元のパスは送らない',
      newConversationCwd({ composerCwd: 'C:/w', cwdHost: 'hostownzzzzzzzzzzzzl56od73', host: 'hostbzzzzzzzzzzzzzzq4kuqxt', localHome: 'C:/home' }) === '');
    t.ok('明示の cwd はどのホストでも優先', newConversationCwd({ cwd: '/given', composerCwd: 'C:/w', host: 'hostbzzzzzzzzzzzzzzq4kuqxt', hostHome: '/home/b' }) === '/given');
  }

  // ---- ホストごとのエージェントの一覧・既定・ログインの状態（createHostAgents） ----
  {
    const asked = [];
    let clock = 0, failBackends = false, changes = 0;
    const agents = createHostAgents({
      now: () => clock,
      onChange: () => { changes++; },
      request: async (command, args) => {
        asked.push({ command, args });
        if (command === 'backends') {
          if (failBackends) throw new Error('offline');
          return [{ id: 'codex', label: 'Codex', capabilities: { accounts: false } }, { id: 'devin', label: 'Devin' }];
        }
        if (command === 'prefs') return { backend: 'devin', backends: { devin: { model: 'swe' } } };
        if (command === 'authStatus') return { supported: true, loggedIn: args.backend === 'devin' };
        throw new Error(command);
      },
    });
    t.ok('手元は扱わない（一覧は null で、呼ぶ側が手元の一覧を使う）',
      !agents.isRemote('hostownzzzzzzzzzzzzl56od73') && !agents.isRemote('') && agents.listOn('hostownzzzzzzzzzzzzl56od73') === null && agents.defaultOn('hostownzzzzzzzzzzzzl56od73') === null && agents.rowsOn('hostownzzzzzzzzzzzzl56od73') === null);
    t.ok('まだ読めていないホストは null（手元の一覧で代わりにしない）', agents.listOn('hostbzzzzzzzzzzzzzzq4kuqxt') === null && agents.defaultOn('hostbzzzzzzzzzzzzzzq4kuqxt') === null);
    const first = agents.load('hostbzzzzzzzzzzzzzzq4kuqxt');
    t.ok('読んでいる間の呼び出しは同じ約束に相乗りする', agents.load('hostbzzzzzzzzzzzzzzq4kuqxt') === first);
    await first;
    t.ok('そのホストへ hostId を付けて一覧・prefs・ログインの状態を問い合わせる',
      asked.filter(a => a.command === 'backends').length === 1 && asked.every(a => a.args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt')
      && asked.filter(a => a.command === 'authStatus').length === 2, JSON.stringify(asked));
    t.ok('そのホストの一覧・既定（そのホストの prefs）・prefs・能力を返す',
      agents.listOn('hostbzzzzzzzzzzzzzzq4kuqxt').map(b => b.id).join() === 'codex,devin' && agents.defaultOn('hostbzzzzzzzzzzzzzzq4kuqxt') === 'devin'
      && agents.prefsOn('hostbzzzzzzzzzzzzzzq4kuqxt').backends.devin.model === 'swe' && agents.capsOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'codex').accounts === false);
    t.ok('ログインの状態はホストごと', agents.authOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'devin')?.loggedIn === true && agents.authOn('hostbzzzzzzzzzzzzzzq4kuqxt', 'codex')?.loggedIn === false
      && agents.authOn('hostczzzzzzzzzzzzzzbt5w52p', 'devin') === undefined);
    t.ok('読めたら描き直しを頼む', changes >= 2);
    t.ok('エージェントの行の部品はホストごとに 1 つ', agents.rowsOn('hostbzzzzzzzzzzzzzzq4kuqxt') === agents.rowsOn('hostbzzzzzzzzzzzzzzq4kuqxt') && agents.rowsOn('hostbzzzzzzzzzzzzzzq4kuqxt') !== agents.rowsOn('hostczzzzzzzzzzzzzzbt5w52p'));

    failBackends = true;
    asked.length = 0;
    await agents.load('hostczzzzzzzzzzzzzzbt5w52p');
    t.ok('読めなかったホストは null のまま', agents.listOn('hostczzzzzzzzzzzzzzbt5w52p') === null);
    const afterFail = asked.length;
    agents.listOn('hostczzzzzzzzzzzzzzbt5w52p'); await settle();
    t.ok('読めなかったホストは、間を置くまで読み直さない（描き直しのたびに問い合わせを重ねない）', asked.length === afterFail);
    failBackends = false;
    clock += 60_000;
    agents.listOn('hostczzzzzzzzzzzzzzbt5w52p'); await settle();
    t.ok('間を置いたら読み直す', agents.listOn('hostczzzzzzzzzzzzzzbt5w52p')?.length === 2);

    agents.forget('hostbzzzzzzzzzzzzzzq4kuqxt');
    asked.length = 0;
    agents.listOn('hostbzzzzzzzzzzzzzzq4kuqxt'); await settle();
    t.ok('つなぎ直したホストは読み直す', asked.some(a => a.command === 'backends' && a.args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'));
  }

  // ---- 一覧だけの読み直し（reloadList）は、ログインの状態を待たない ----
  {
    const host = 'hosteezzzzzzzzzzzzxxxxxxx1';
    let fail = false, listed = 0;
    const agents = createHostAgents({
      request: async (command) => {
        if (command === 'backends') { listed++; if (fail) throw new Error('offline'); return [{ id: 'codex', label: 'Codex' }]; }
        if (command === 'prefs') return {};
        return new Promise(() => {});   // ログインの確認が終わらない
      },
    });
    await agents.reloadList(host);
    t.ok('一覧が届いたところで戻る', agents.listOn(host)?.[0].id === 'codex');
    await agents.reloadList('hostownzzzzzzzzzzzzl56od73');
    t.ok('手元のホストには聞かない', listed === 1);
    fail = true;
    await agents.reloadList('hostfzzzzzzzzzzzzzxxxxxxx2');
    t.ok('読めなくても戻る', listed === 2 && agents.listOn('hostfzzzzzzzzzzzzzxxxxxxx2') === null);
  }

  // ---- ほかのホストの CLI が古いか: モデルの面を開いたときに裏で読み、変わったときだけ描き直す
  {
    const host = 'hostgzzzzzzzzzzzzzzxxxxxxx3';
    let newerVersion = '2.0.0', known = true, changes = 0;
    const asked = [];
    const agents = createHostAgents({
      onChange: () => { changes++; },
      request: async (command, args) => {
        if (command === 'backends') return [{ id: 'codex', label: 'Codex' }];
        if (command === 'prefs') return {};
        if (command !== 'cliSelectionStatus') return { supported: false };
        asked.push(args);
        if (!known) throw new Error('unknown command');
        return { newerVersion };
      },
    });
    agents.readCli(host, 'codex'); await agents.load(host); await settle();
    t.ok('一覧を読んでいないホストには聞かない。読むまでは古いと言わない', asked.length === 0 && !agents.cliOutdatedOn(host, 'codex'));
    const before = changes;
    agents.readCli(host, 'codex'); await settle();
    t.ok('そのホストへ聞き、古ければ 1 回だけ描き直す', agents.cliOutdatedOn(host, 'codex') && changes === before + 1 && asked[0].hostId === host && asked[0].backend === 'codex');
    agents.readCli(host, 'codex'); await settle();
    t.ok('答えが同じなら描き直さない', changes === before + 1);
    known = false;
    agents.readCli(host, 'codex'); await settle();
    t.ok('読めなければ前の答えのまま', agents.cliOutdatedOn(host, 'codex') && changes === before + 1);
    known = true; newerVersion = null;
    agents.readCli(host, 'codex'); await settle();
    t.ok('そのホストで更新したら消える。手元は扱わない', !agents.cliOutdatedOn(host, 'codex') && !agents.cliOutdatedOn('', 'codex'));
  }

  // ---- 止まったクラウドの一覧（Pleiad エージェント 1 件）は、起きたら本物の答えに入れ替わる（30 秒の読み直し待ちを残さない）
  {
    const host = 'hostdzzzzzzzzzzzzzzxxxxxxx';
    let clock = 0, awake = false, release;
    const gate = new Promise((resolve) => { release = resolve; });
    const asked = [];
    const agents = createHostAgents({
      now: () => clock,
      request: async (command) => {
        asked.push(command);
        if (command === 'backends') {
          if (!awake) return [{ id: 'pleiad-agent', label: 'Pleiad Agent' }];
          return [{ id: 'pleiad-agent', label: 'Pleiad Agent' }, { id: 'codex', label: 'Codex' }];
        }
        if (command === 'prefs') return {};
        throw new Error(command);
      },
    });
    agents.listOn(host); await settle();
    t.ok('止まっている間は Pleiad エージェント 1 件を一覧にする', agents.listOn(host)?.map(b => b.id).join() === 'pleiad-agent');
    awake = true;
    agents.forget(host);
    t.ok('起きてつなぎ直したら、待ち時間なしで読み直して本物の一覧に入れ替わる', (agents.listOn(host), await settle(), agents.listOn(host)?.map(b => b.id).join() === 'pleiad-agent,codex'));

    // 止まっている間の問い合わせが返らないうちに起きた: 古い答えを捨てて読み直す（失敗の目印も残さない）
    const slow = 'hostezzzzzzzzzzzzzzyyyyyyy';
    let stale = true;
    const racing = createHostAgents({
      now: () => clock,
      request: async (command) => {
        if (command === 'backends') {
          if (stale) { await gate; return [{ id: 'pleiad-agent', label: 'Pleiad Agent' }]; }
          return [{ id: 'pleiad-agent', label: 'Pleiad Agent' }, { id: 'codex', label: 'Codex' }];
        }
        if (command === 'prefs') return {};
        throw new Error(command);
      },
    });
    const inflight = racing.load(slow);
    stale = false;
    racing.forget(slow);
    release();
    await inflight; await settle();
    t.ok('起きる前に出した問い合わせの古い答えは捨てて、本物の一覧で読み直す', racing.listOn(slow)?.map(b => b.id).join() === 'pleiad-agent,codex');
    clock += 1;
    t.ok('読み直しの目印（失敗の待ち時間）を残さない', racing.listOn(slow)?.length === 2);
  }

  // ---- 自分のクラウドが止まっている間に受け取った仮の一覧（Pleiad エージェント 1 件）を、起きたホストの答えで置き換える
  {
    const { createClientAgents } = await import('../../web/client-agents.mjs');
    let answer = [{ id: 'pleiad-agent', label: 'Pleiad Agent' }];
    const received = [];
    const client = createClientAgents({ sessionStore: {}, fetchBackends: async () => answer, beforeBrands: () => {}, onBackends: (list) => received.push(list.map(b => b.label).join()) });
    await client.loadBackends();
    answer = [{ id: 'pleiad-agent', label: 'Pleiad Agent (host)', capabilities: { accounts: true } }];
    await client.reloadBackends();
    t.ok('顔ぶれ（id）が同じなら、ふつうの取り直しは入れ替えない', received.length === 1);
    await client.reloadBackends({ replace: true });
    t.ok('replace なら顔ぶれが同じでもホストの答えに入れ替える', received.length === 2 && received[1] === 'Pleiad Agent (host)');
    answer = [];
    await client.reloadBackends({ replace: true });
    t.ok('replace でも空・失敗の答えでは今の一覧を消さない', received.length === 2);
  }

  await mainControlsOnRemoteHost(t);
  await openRemoteRow(t);
  await openRemoteConversation(t);
}

/** 開いているほかのホストの会話の行（web/open-remote-session.mjs）: 開いている 1 つだけを読み、移ったら捨てる */
async function openRemoteRow(t) {
  const { createOpenRemoteSession } = await import('../../web/open-remote-session.mjs');
  const asked = [], changed = [];
  const pending = new Map();
  const held = createOpenRemoteSession({
    request: (command, args) => { asked.push({ command, args }); return new Promise((resolve) => pending.set(args.args.sessionId, resolve)); },
    changed: (id) => changed.push(id),
  });
  t.ok('まだ読めていなければ null', held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt') === null);
  held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt'); held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  t.ok('そのホストへ hostId を付けて sessions.get を 1 回だけ問い合わせる（描き直しのたびに重ねない）',
    asked.length === 1 && asked[0].command === 'invoke' && asked[0].args.op === 'sessions.get' && asked[0].args.args.sessionId === 'r1' && asked[0].args.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt',
    JSON.stringify(asked));
  pending.get('r1')({ id: 'r1', backend: 'devin', model: 'swe', nextSettings: null });
  await settle();
  t.ok('読めたら行を返し、描き直しを頼む', held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt')?.backend === 'devin' && changed.join() === 'r1');
  t.ok('予約の知らせを開いている会話の行に重ねる', held.patch('r1', { nextSettings: { backend: 'codex' } }) && held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt').nextSettings.backend === 'codex'
    && held.patch('other', { nextSettings: {} }) === false);
  held.adopt({ id: 'r1', title: '実際の題', cwd: '/work/team/repo', backend: 'devin', lastModified: 1000 }, 'hostbzzzzzzzzzzzzzzq4kuqxt');
  held.adopt({ id: 'r1', title: '表示の題', cwd: 'repo', backend: 'codex', lastModified: 2000 }, 'hostbzzzzzzzzzzzzzzq4kuqxt', { display: true });
  t.ok('脇の一覧の表示用の行は題と状態だけを写し、作業場所などの実データを上書きしない',
    held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt').title === '表示の題' && held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt').cwd === '/work/team/repo'
      && held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt').backend === 'devin');

  // 読んでいる間に別の会話へ移ったら、前の会話の応答は使わない
  held.rowOf('r2', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  held.rowOf('r3', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  pending.get('r2')({ id: 'r2', backend: 'codex' });
  await settle();
  t.ok('移った後に届いた前の会話の応答は捨てる', held.peek('r2') === null && held.peek('r3') === null && !changed.includes('r2'));
  t.ok('手元の会話・新しい会話の欄に移ったら持っている行を捨てる', held.rowOf('r3', '') === null && held.peek('r3') === null);
  const before = asked.length;
  held.rowOf('r1', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  t.ok('開き直したら読み直す（古い行を出し続けない）', asked.length === before + 1);
  pending.get('r1')(null);
  await settle();
  t.ok('読めない（古いホスト・会話だけの権限）ときは null のまま', held.peek('r1') === null);

  // 読めていない間に届いた脇の一覧の表示行は、欠けた会話行を作らない。題は脇の行の側が持つ
  const unreadableAsked = [];
  const unreadable = createOpenRemoteSession({
    request: async (command, args) => { unreadableAsked.push(args.args.sessionId); throw new Error('offline'); },
    changed: () => {},
  });
  unreadable.rowOf('gone', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  await settle();
  const unreadableBefore = unreadableAsked.length;
  const adoptedDisplay = unreadable.adopt({ id: 'gone', title: '表示の題', lastModified: 2000 }, 'hostbzzzzzzzzzzzzzzq4kuqxt', { display: true });
  t.ok('読めていない会話には題だけの欠けた行を作らない', adoptedDisplay === false && unreadable.peek('gone') === null,
    `adopted=${adoptedDisplay} peek=${JSON.stringify(unreadable.peek('gone'))}`);
  for (let i = 0; i < 5; i++) unreadable.rowOf('gone', 'hostbzzzzzzzzzzzzzzq4kuqxt');
  await settle();
  t.ok('読めていない間の描き直しで問い合わせを増やさない', unreadableAsked.length === unreadableBefore, JSON.stringify(unreadableAsked));
  unreadable.retry('hostbzzzzzzzzzzzzzzq4kuqxt');
  await settle();
  t.ok('つながり直したら 1 回読み直す', unreadableAsked.length === unreadableBefore + 1, JSON.stringify(unreadableAsked));
}

/**
 * ほかのホストの開いている会話の入力欄: そのホストの既定ではなく、その会話のエージェント・モデル・エフォート・モード（予約があれば次のターン）を出す。
 * 読むのは開いている会話の分だけ。使用量を読めないホストでは札を隠す。手元の会話は今までどおり
 */
async function openRemoteConversation(t) {
  const globals = { document: globalThis.document, window: globalThis.window };
  const nodes = new Map();
  const $ = (id) => { if (!nodes.has(id)) { const node = new N('div'); node.id = id; nodes.set(id, node); } return nodes.get(id); };
  globalThis.document = { documentElement: { lang: 'en' }, createElement: tag => new N(tag), getElementById: $ };
  globalThis.window = {};
  try {
    const { createMainControls } = await import('../../web/composer/main-controls.mjs');
    const { createOpenRemoteSession } = await import('../../web/open-remote-session.mjs');
    let panel, slash, offline = false;
    const vocabReads = [], sessionReads = [], usage = [];
    const remoteRows = {
      'remote-1': { id: 'remote-1', backend: 'devin', model: 'swe-2', effort: 'high', mode: 'plan', cwd: '/home/b/repo', nextSettings: null },
      'remote-2': { id: 'remote-2', backend: 'codex', model: 'gpt-host', cwd: '/home/b/other', nextSettings: null },
    };
    const hostAgents = createHostAgents({ request: async (command) => {
      if (command === 'backends') return [{ id: 'codex', label: 'Codex', capabilities: {} }, { id: 'devin', label: 'Devin', capabilities: {} }];
      if (command === 'prefs') return { backend: 'codex', backends: { codex: { model: 'gpt-host' } } };
      return { supported: true, loggedIn: true };
    } });
    const ready = (id, homeDir) => ({ hostId: id, state: 'ready', generation: 1, ready: { homeDir }, capabilities: {}, onState() {} });
    const hostConnections = {
      hasTransport: () => true, hostStateIfOpen: () => 'ready',
      hostConnection: (id) => (id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? ready('hostbzzzzzzzzzzzzzzq4kuqxt', '/home/b') : ready('hostownzzzzzzzzzzzzl56od73', 'C:/home')),
    };
    const effortCmd = async () => ({ '': {}, high: {} });
    const effortsLoader = createEffortsLoader({ cmd: effortCmd });
    let controls;
    const openRemote = createOpenRemoteSession({
      request: async (command, args) => { sessionReads.push({ command, ...args }); if (offline) throw new Error('offline'); return remoteRows[args.args.sessionId] ?? null; },
      changed: () => { controls.syncTopbar({ list: false }).catch(() => {}); },
    });
    const localRow = { id: 'local-1', backend: 'claude', model: 'opus-local', mode: 'default', cwd: 'C:/work', nextSettings: null };
    const ports = {
      get conversationRows() { return portRows(ports); },
      sessions: [localRow], current: null, backendId: 'claude', listLoaded: { sessions: true },
      backends: [{ id: 'claude', label: 'Claude' }, { id: 'gemini', label: 'Gemini' }],
      prefs: { backends: { claude: { model: 'opus-local' } } },
      draft: { changes: [], cwd: 'C:/work', childHosts: null }, cwd: 'C:/work', drafts: new Map(),
      runtime: createClientRuntime({ isConnected: () => true }), sessionStore: createSessionStore({ cmd: effortCmd }),
      draftView: (changes, base) => Object.assign({}, base, ...(changes ?? [])), endpointOf,
      vocabKey, vocabReady, defaultModelOf, effortsLoader, effortsView: createEffortsView({ loader: effortsLoader }), noEfforts: () => ({ '': {} }),
      justCreated: () => false, activeBackendId: () => 'claude', turnSettings: createSessionSettings({}),
      capsOf: () => ({ accounts: false, compatEndpoints: false }),
      $, t: k => k, setRemoteOrigin() {}, rememberTitle() {}, syncTitleControls() {},
      headerUsage: { show(next) { usage.push(next); } }, refreshGit: async () => {}, refreshWorktree: async () => {},
      paintSettingsNotice() {}, syncResume() {}, paintContextStrip() {}, renderSessions() {},
      selectedMode: (s, bid, modes, chosen) => chosen?.mode ?? s?.nextSettings?.mode ?? s?.mode ?? 'default',
      loadVocab: async (backend, account, cwd, hostId = '') => { vocabReads.push({ backend, cwd, hostId }); return { modes: { default: {}, plan: {} }, models: { '': {}, 'swe-2': {}, 'gpt-host': {}, 'opus-local': {} } }; },
      chatComposer: { useControls: o => { panel = o; return { paint() {} }; }, useSlash: o => (slash = o) },
      conversationRequests: {}, loadAccounts: async () => [], compatEndpoints: { load: async () => [] },
      hostConnections, hostAgents, remoteHosts: [], cwdOptions: () => [], ownHostId: () => '',
      sessionHost: (id) => (id.startsWith('remote-') ? 'hostbzzzzzzzzzzzzzzq4kuqxt' : null), openRemote,
      usageSource: { get: () => null }, accountList: () => [], repository: {}, worktreeBusyPlan: () => null, worktreeCheckState: () => null,
      labelOf: id => id, switched: null, models: {}, modes: {},
    };
    controls = createMainControls(ports);
    controls.mountControls();
    await hostAgents.load('hostbzzzzzzzzzzzzzzq4kuqxt');
    await settle();

    // 手元の会話は今までどおり（一覧の行のエージェント・モデル。ほかのホストへ問い合わせない・使用量の札を出す）
    ports.current = 'local-1';
    await controls.syncTopbar({ list: false });
    await settle();
    let choice = controls.composerSelection();
    t.ok('手元の会話は一覧の行のエージェント・モデル', choice.backend === 'claude' && choice.model === 'opus-local' && !choice.hostId && !choice.remote, JSON.stringify(choice));
    t.ok('手元の会話では、ほかのホストの会話の行を読まない', sessionReads.length === 0);
    t.ok('手元の会話では使用量の札を出す', usage.length > 0 && usage.every(u => !u.hidden && u.backend === 'claude'), JSON.stringify(usage));

    // ほかのホストの会話を開く
    usage.length = 0; vocabReads.length = 0;
    ports.current = 'remote-1';
    await controls.syncTopbar({ list: false });
    await settle();
    choice = controls.composerSelection();
    t.ok('ほかのホストの会話は、そのホストの既定（codex）ではなく、その会話のエージェント・モデル', choice.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'
      && choice.backend === 'devin' && choice.model === 'swe-2', JSON.stringify(choice));
    t.ok('その会話のエフォート・モード・作業場所を入力欄に出す', ports.effort === 'high' && ports.mode === 'plan' && ports.cwd === '/home/b/repo',
      JSON.stringify({ effort: ports.effort, mode: ports.mode, cwd: ports.cwd }));
    t.ok('モデルの一覧は、その会話のエージェント・作業場所でそのホストへ問い合わせる',
      vocabReads.some(r => r.backend === 'devin' && r.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && r.cwd === '/home/b/repo'), JSON.stringify(vocabReads));
    t.ok('読むのは開いている会話の分だけ（sessions.get を 1 回、hostId 付き）',
      sessionReads.length === 1 && sessionReads[0].op === 'sessions.get' && sessionReads[0].args.sessionId === 'remote-1' && sessionReads[0].hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt',
      JSON.stringify(sessionReads));
    t.ok('送るときは、そのホストに保存済みの設定で送る印（remote）を付ける', choice.remote === true);
    t.ok('使用量を読めないホストでは札を隠す', usage.length > 0 && usage.every(u => u.hidden === true), JSON.stringify(usage));

    // 予約の知らせ（そのホストから届いた nextSettings）を重ねると、次のターンの値を出す
    openRemote.patch('remote-1', { nextSettings: { backend: 'codex', model: 'gpt-host' } });
    choice = controls.composerSelection();
    t.ok('予約があれば次のターンのエージェント・モデル', choice.backend === 'codex' && choice.model === 'gpt-host', JSON.stringify(choice));

    // 手元の会話へ戻ると今までどおり。ほかの会話（remote-2）は開くまで読まない
    usage.length = 0;
    ports.current = 'local-1';
    await controls.syncTopbar({ list: false });
    await settle();
    choice = controls.composerSelection();
    t.ok('手元の会話へ戻ると、手元の行と使用量の札に戻る', choice.backend === 'claude' && !choice.hostId && usage.some(u => u.backend === 'claude' && !u.hidden));
    t.ok('開いていないほかのホストの会話は読まない', !sessionReads.some(r => r.args.sessionId === 'remote-2'));

    offline = true;
    ports.current = 'remote-2';
    const host = ports.sessionHost(ports.current);
    ports.otherRows = { find: (h, id) => h === host && id === 'remote-2' ? { cwd: 'other' } : null };
    ports.repository.git = { branch: 'local' };
    const gitDirs = [];
    ports.refreshGit = async () => { gitDirs.push(ports.cwd); };
    await controls.syncTopbar({ list: false });
    await settle();
    const view = panel.get();
    t.ok('停止中は一覧の末尾だけを表示し、手元のブランチを残さない', view.place.defaultFolder === 'other' && !view.git);
    t.ok('末尾・ホーム・手元の下書きを作業パスにしない', ports.cwd === '' && !slash.cwd() && !controls.vocabCwd(null), ports.cwd);
    offline = false;
    openRemote.retry('another-host');
    t.ok('別のホストの復帰では読み直さない', sessionReads.length === 2);
    openRemote.retry(host);
    await settle();
    t.ok('再接続で開いている会話を読み直し、実際のパスを使う', panel.get().cwd === '/home/b/other' && slash.cwd() === '/home/b/other', ports.cwd);
    t.ok('Git の更新も会話の作業パスで行う', gitDirs.at(-1) === '/home/b/other');
  } finally {
    globalThis.document = globals.document;
    globalThis.window = globals.window;
  }
}

/**
 * 入力欄（main-controls）: 新しい会話の欄でほかのホストを選ぶと、そのホストのエージェント・既定・モデルの一覧を出す。
 * 手元で選んでいたエージェント（そのホストに無いもの）は出さない。手元に戻すと今までどおり
 */
async function mainControlsOnRemoteHost(t) {
  const globals = { document: globalThis.document, window: globalThis.window };
  const nodes = new Map();
  const $ = (id) => { if (!nodes.has(id)) { const node = new N('div'); node.id = id; nodes.set(id, node); } return nodes.get(id); };
  globalThis.document = { documentElement: { lang: 'en' }, createElement: tag => new N(tag), getElementById: $ };
  globalThis.window = {};
  try {
    const { createMainControls } = await import('../../web/composer/main-controls.mjs');
    const vocabReads = [], effortReads = [];
    const hostRequests = [];
    let stoppedRouter;
    // 停止状態が分かる場合でも、画面内の写しを読む経路を止めないことを確かめる。
    const hostAgents = createHostAgents({ hostStateIfOpen: id => hostConnections.hostStateIfOpen(id), request: async (command, args) => {
      if (stoppedRouter) return stoppedRouter.requestHost(command, args);
      hostRequests.push({ command, args });
      if (command === 'backends') return [{ id: 'codex', label: 'Codex (host-b)', capabilities: {} }];
      if (command === 'prefs') return { scopes: { folders: {} }, backend: 'codex', backends: { codex: { model: 'gpt-host', mode: 'old' } } };
      return { supported: true, loggedIn: true };
    } });
    // host-b の状態は試験の最後で止まっているクラウドに変える
    let hostBState = 'ready', browserAccess = 'remote';
    const wakes = [];
    const ready = (id, homeDir) => ({ hostId: id, get state() { return id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? hostBState : 'ready'; }, cloud: id === 'hostbzzzzzzzzzzzzzzq4kuqxt' && hostBState !== 'ready',
      generation: 1, ready: { homeDir, browserAccess }, capabilities: {}, onState() {}, async wake() { wakes.push(id); } });
    const hostConnections = {
      hasTransport: () => true, hostStateIfOpen: () => 'ready',
      hostConnection: (id) => (id === 'hostbzzzzzzzzzzzzzzq4kuqxt' ? ready('hostbzzzzzzzzzzzzzzq4kuqxt', '/home/b') : ready('hostownzzzzzzzzzzzzl56od73', 'C:/home')),
    };
    const effortCmd = async (command, args) => {
      if (stoppedRouter) return stoppedRouter.requestHost(command, args).catch(() => ({}));
      effortReads.push(args);
      return { '': {} };
    };
    const effortsLoader = createEffortsLoader({ cmd: effortCmd });
    let paints = 0, mounted = null;
    const ports = {
      get conversationRows() { return portRows(ports); },
      sessions: [], current: null, backendId: 'claude', listLoaded: { sessions: true },
      backends: [{ id: 'claude', label: 'Claude' }, { id: 'gemini', label: 'Gemini' }],
      prefs: { backends: { claude: { model: 'opus-local' } } },
      draft: { changes: [], cwd: 'C:/work', childHosts: null }, cwd: 'C:/work',
      runtime: createClientRuntime({ isConnected: () => true }), sessionStore: createSessionStore({ cmd: effortCmd }),
      draftView: (changes, base) => Object.assign({}, base, ...(changes ?? [])), endpointOf,
      vocabKey, vocabReady, defaultModelOf, effortsLoader, effortsView: createEffortsView({ loader: effortsLoader }), noEfforts: () => ({ '': {} }),
      justCreated: () => false, activeBackendId: () => 'claude', turnSettings: createSessionSettings({}),
      capsOf: () => ({ accounts: false, compatEndpoints: false }),
      $, t: k => k, setRemoteOrigin() {}, rememberTitle() {}, syncTitleControls() {},
      headerUsage: { show() {} }, refreshGit: async () => {}, refreshWorktree: async () => {},
      paintSettingsNotice() {}, syncResume() {}, paintContextStrip() {}, renderSessions() {}, selectedMode: () => 'default',
      loadVocab: async (backend, account, cwd, hostId = '') => { vocabReads.push({ backend, account, cwd, hostId }); return { modes: { default: {}, plan: { aliases: ['old'] }, bypass: { isDefault: true } }, models: { '': {}, m: {}, 'gpt-host': {}, 'opus-local': {} } }; },
      chatComposer: { useControls: (input) => { mounted = input; return { paint() { paints++; } }; }, useSlash: () => ({}) },
      conversationRequests: {}, loadAccounts: async () => [], compatEndpoints: { load: async () => [] },
      hostConnections, hostAgents, remoteHosts: [], cwdOptions: () => [], ownHostId: () => '',
      applyCwd: (path) => { ports.cwd = path; ports.draft.cwd = path; ports.draft.cwdHost = controls.mainHostId(); },
      usageSource: { get: () => null }, accountList: () => [], repository: {}, worktreeBusyPlan: () => null, worktreeCheckState: () => null,
      labelOf: id => id, switched: null, models: {}, modes: {},
    };
    const controls = createMainControls(ports);
    controls.mountControls();
    await settle();

    ports.plusHost = { status: { freshCloud: true, host: { id: 'cloud:new' } } };
    t.ok('初起動のクラウドはホストに任せる', controls.composerSelection().mode === '' && Boolean(mounted.get().hostMode?.label), JSON.stringify(controls.composerSelection()));
    delete ports.plusHost;
    // 手元（ホスト 1 つ）の使い方は今までどおり
    let choice = controls.composerSelection();
    t.ok('手元では、手元の既定のエージェントを出し、ホストは付けない', choice.backend === 'claude' && !choice.hostId, JSON.stringify(choice));
    t.ok('手元では、手元のエージェントの一覧を出す', mounted.get().backends.map(b => b.id).join() === 'claude,gemini');

    // 新しい会話の欄で host-b を選ぶ（手元で claude / opus を選んでいた）
    ports.draft.changes = [{ backend: 'claude', model: 'opus' }];
    controls.presetDraftHost('hostbzzzzzzzzzzzzzzq4kuqxt');
    choice = controls.composerSelection();
    t.ok('ほかのホストを選ぶと、ホストを付ける', choice.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt');
    await settle();
    choice = controls.composerSelection();
    t.ok('そのホストに無いエージェント（手元で選んだ claude）ではなく、そのホストの既定（prefs）のエージェントを出す',
      choice.backend === 'codex' && choice.model === 'gpt-host', JSON.stringify(choice));
    const view = mounted.get();
    t.ok('エージェントの一覧は、そのホストの一覧（手元にだけあるエージェントを出さない）',
      view.backends.map(b => b.id).join() === 'codex' && view.backend === 'codex' && view.destination.backendLabel('codex') === 'Codex (host-b)', JSON.stringify(view.backends));
    t.ok('登録を読めないホストでは手元の使用量・アカウントを出さない', view.backendUsage('codex') === null && view.backendHasAccounts('codex') === false);

    vocabReads.length = 0; effortReads.length = 0;
    await controls.syncTopbar({ list: false });
    await settle();
    t.ok('モデル・モードの一覧は、そのホストのエージェントで、そのホストのホームを作業場所にしてそのホストへ問い合わせる',
      vocabReads.some(r => r.backend === 'codex' && r.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt' && r.cwd === '/home/b') && !vocabReads.some(r => r.backend === 'claude'),
      JSON.stringify(vocabReads));
    t.ok('既定のモデルはそのホストの prefs（手元の prefs ではない）', ports.model === 'gpt-host', ports.model);
    t.ok('エフォートの問い合わせもそのホストへ', effortReads.length > 0 && effortReads.every(r => r.hostId === 'hostbzzzzzzzzzzzzzzq4kuqxt'), JSON.stringify(effortReads));
    t.ok('入力欄のフォルダーは、手元のフォルダーではなくそのホストのホーム', ports.cwd === '/home/b', ports.cwd);

    browserAccess = 'conversation';
    const member = controls.composerSelection();
    t.ok('別ホストでも会話だけの接続ではホストに任せる', member.mode === '' && member.model === '' && member.followsHost);
    browserAccess = 'remote';
    const key = ports.vocabKey;
    ports.vocabKey = '';
    t.ok('一覧だけを待つ間はホストに任せる', controls.composerSelection().mode === '');
    ports.draft.changes = [{ mode: 'bypass' }];
    t.ok('一覧待ちでも選択済みならそのまま', controls.composerSelection().mode === 'bypass');
    ports.draft.changes = [];
    ports.vocabKey = key;
    t.ok('旧モードを寄せた値を表示と送信で共有する', mounted.get().mode === 'plan' && controls.composerSelection().mode === 'plan');
    ports.draft.changes = [{ mode: 'unknown' }];
    t.ok('不明なモードで全部許可に戻さない', mounted.get().mode === 'default' && controls.composerSelection().mode === 'default');

    // 旧ホストは settings.get の結果に照合したキーを返さない。
    ports.draft.changes = [];
    const folders = hostAgents.prefsOn(choice.hostId).scopes.folders;
    folders['/home/b'] = { backends: { codex: { mode: 'bypass' } } };
    ports.requestHost = async () => ({ value: 'codex' });
    t.ok('フォルダーの照合待ちは毎回確認', mounted.get().mode === 'default');
    await settle();
    t.ok('旧ホストでも照合できなければ毎回確認でモデル未指定', controls.composerSelection().mode === 'default' && controls.composerSelection().unknownModel);
    delete folders['/home/b'];
    const scopes = hostAgents.prefsOn(choice.hostId).scopes;
    const folderKey = ports.cwd;
    scopes.folders = { [folderKey]: { backends: { codex: { mode: 'bypass' } } } };
    ports.requestHost = async () => ({ folderKey });
    controls.composerSelection();
    await settle();
    t.ok('照合後はフォルダーの設定', controls.composerSelection().mode === 'bypass');
    scopes.folders = structuredClone(scopes.folders);
    t.ok('設定更新の直後も照合済みのキーを使う', controls.composerSelection().mode === 'bypass' && !controls.composerSelection().unknownModel);
    scopes.folders = {};

    // そのホストのエージェントを選んだ変更は残す
    ports.draft.changes = [{ backend: 'codex', model: 'm' }];
    choice = controls.composerSelection();
    t.ok('そのホストにあるエージェントを選んだら、そのまま', choice.backend === 'codex' && choice.model === 'm');

    // 手元に戻す
    ports.draft.changes = [{ backend: 'claude', model: 'opus' }];
    controls.presetDraftHost('hostownzzzzzzzzzzzzl56od73');
    choice = controls.composerSelection();
    t.ok('手元に戻すと、手元で選んだエージェントとモデルに戻る', choice.backend === 'claude' && choice.model === 'opus' && !choice.hostId, JSON.stringify(choice));
    t.ok('描き直しを頼んでいる', paints > 0);
    t.ok('手元に戻した後は、ほかのホストへ問い合わせを増やさない（一覧は読み終えている）',
      hostRequests.filter(r => r.command === 'backends' && r.args.hostId !== 'cloud:new').length === 1);

    // 停止中の読みは実際のルーターと写しを通し、外へ出た要求だけを数える。
    hostBState = 'cloud-stopped';
    ports.draft.changes = [];
    const requests = [];
    const cloud = 'hostbzzzzzzzzzzzzzzq4kuqxt';
    const plus = {
      status: { state: hostBState, host: { id: cloud, kind: 'cloud' } },
      async wakeCloud() { requests.push('wake'); return false; },
      openConnection() { requests.push('open'); },
      connect() { requests.push('connect'); },
      async request(name) { requests.push(name); },
    };
    // 設定の保存値を写しから読むのはブラウザー版だけ（web/client-wire/hosts.mjs の savedSettings）。先に PC 版で確かめる
    let savedSettings = false;
    const stoppedRead = createStoppedCloudAccess({ savedSettings: () => savedSettings, read: async (hostId, kind) => {
      requests.push(savedSettings ? `${kind}:${hostId}` : kind);
      return { state: 'ready', entries: { [stoppedSettingKey('agents.models', { backend: STOPPED_CLOUD_AGENTS[0].id })]: { result: { saved: { label: 'Saved model' } } } } };
    } });
    const stopped = createHostConnections({ plus, local: plus, stoppedRead });
    const previous = { ...hostConnections };
    hostConnections.hostConnection = id => id === 'hostownzzzzzzzzzzzzl56od73' ? previous.hostConnection(id) : stopped.hostConnection(id);
    hostConnections.hostStateIfOpen = stopped.hostStateIfOpen;
    stoppedRouter = createHostRouter({ hostConnections, localHostId: 'hostownzzzzzzzzzzzzl56od73', localRequestHost: plus.request });
    ports.hostAccounts = createHostAccounts({
      hostConnections: { ...hostConnections, hostConnection: id => { requests.push('open'); return stopped.hostConnection(id); } },
      agents: () => hostAgents, local: {},
    });
    const loadVocab = ports.loadVocab;
    ports.loadVocab = async (backend, account, cwd, hostId) => {
      const read = name => stoppedRouter.requestHost(name, { backend, hostId }).catch(() => ({}));
      return { models: await read('models'), modes: await read('modes') };
    };
    // 前の一覧が残る場合、実 ID がまだ無い場合、一覧が無い場合。
    controls.presetDraftHost('hostbzzzzzzzzzzzzzzq4kuqxt');
    await controls.syncTopbar({ list: false });
    mounted.get();
    hostAgents.forget('hostbzzzzzzzzzzzzzzq4kuqxt');
    plus.status = { state: hostBState, freshCloud: true, host: { id: 'cloud:new', kind: 'cloud' } };
    controls.presetDraftHost('cloud:new');
    await controls.syncTopbar({ list: false });
    mounted.get();
    await settle();
    plus.status = { state: hostBState, host: { id: cloud, kind: 'cloud' } };
    controls.presetDraftHost(cloud);
    await controls.syncTopbar({ list: false });
    const stoppedBefore = mounted.get();
    t.ok('停止中・作成前の表示で起動・接続・外への読み取りをしない', !requests.length && !wakes.length, JSON.stringify(requests));
    await stoppedBefore.startCloud?.();
    t.ok('発言を送らずに選択中のクラウドだけを起こせる', requests.join() === 'wake' && !wakes.length, JSON.stringify(requests));
    t.ok('止まっているクラウドでは、一覧が未取得でもモデル・エフォート・モードを読み込み中にしない',
      stoppedBefore.cloudStopped === true && stoppedBefore.modelsPending === false && stoppedBefore.effortsPending === false && stoppedBefore.modesPending === false,
      JSON.stringify({ cloudStopped: stoppedBefore.cloudStopped, m: stoppedBefore.modelsPending, e: stoppedBefore.effortsPending, d: stoppedBefore.modesPending }));
    await settle();
    await controls.syncTopbar({ list: false });
    const agent = STOPPED_CLOUD_AGENTS[0], shown = mounted.get();
    t.ok('前の一覧がなくても停止中のクラウドのエージェント名を写しから出す',
      shown.backend === agent.id && shown.destination.backendLabel(agent.id) === agent.label, JSON.stringify(shown.backends.map(b => b.label)));
    ports.models = { cached: { label: 'Cached' } };
    const cached = mounted.get();
    t.ok('停止中でもモデルがあれば通常の欄と起動操作を一緒に出す',
      cached.models.cached && !cached.cloudStopped && typeof cached.startCloud === 'function');
    t.ok('写しの再表示では追加の要求を出さない', requests.join() === 'wake' && !wakes.length, JSON.stringify(requests));
    // ブラウザー版の自分のクラウドは、モデルの取得先としては手元と同じ扱いになる。
    ports.hostAgents = { ...hostAgents, isRemote: () => false };
    t.ok('自分のクラウドも選択中のホストから起動できる', typeof mounted.get().startCloud === 'function');
    ports.hostAgents = hostAgents;
    const starting = cached.startCloud();
    t.ok('起動中に欄を開き直しても押し直せない', !mounted.get().startCloud);
    await Promise.all([starting, cached.startCloud()]);
    t.ok('同じ欄の起動操作を続けて呼んでも起動は一度だけ', requests.join() === 'wake,wake');
    t.ok('起動に失敗したらもう一度起動できる', typeof mounted.get().startCloud === 'function');
    savedSettings = true;
    requests.length = 0;
    hostAgents.forget(cloud);
    plus.status = { state: hostBState, freshCloud: true, host: { id: 'cloud:new', kind: 'cloud' } };
    controls.presetDraftHost('cloud:new');
    await controls.syncTopbar({ list: false });
    mounted.get();
    await settle();
    t.ok('ブラウザー版でも、作成前のクラウドの保存値は読みに行かない', !requests.length && !wakes.length, JSON.stringify(requests));
    plus.status = { state: hostBState, host: { id: cloud, kind: 'cloud' } };
    controls.presetDraftHost(cloud);
    for (let i = 0; i < 3; i++) {
      await controls.syncTopbar({ list: false });
      mounted.get();
      await settle();
    }
    t.ok('ブラウザー版は、止まっているクラウドのモデルを写しから出す', mounted.get().models.saved?.label === 'Saved model', JSON.stringify(mounted.get().models));
    t.ok('写しのモデルが出ている間も、普段の欄から起動できる', !mounted.get().cloudStopped && typeof mounted.get().startCloud === 'function');
    t.ok('写しはそのクラウドの 1 回だけ読み、起動も接続もしない', requests.join() === `settings:${cloud}` && !wakes.length, JSON.stringify(requests));
    Object.assign(hostConnections, previous);
    stoppedRouter = null;
    ports.loadVocab = loadVocab;
    delete ports.hostAccounts;
    hostBState = 'ready';
    hostAgents.forget('hostbzzzzzzzzzzzzzzq4kuqxt');
    await controls.syncTopbar({ list: false });
    await settle();
    const readyAgain = mounted.get();
    t.ok('起動後は起動操作を出さない', !readyAgain.startCloud);
    t.ok('ready になったら止まっている印を外し、そのホストのエージェントの一覧に戻る',
      readyAgain.cloudStopped === undefined && readyAgain.backends.map(b => b.id).join() === 'codex', JSON.stringify({ c: readyAgain.cloudStopped, b: readyAgain.backends }));
  } finally {
    globalThis.document = globals.document;
    globalThis.window = globals.window;
  }
}
