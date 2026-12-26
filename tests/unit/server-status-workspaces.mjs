// 状態グループの改名・一覧が、本物のサーバーでワークスペースごとに閉じること。
// 偽の Plus（tests/lib/fake-plus.mjs）で個人と 2 つの組織を選び直し、会話・スレッド・空の器・アイコンをそれぞれに置く。
import { parseRead } from '../../relay/items/contract.mjs';
import { openItemStore } from '../../relay/items/sqlite.mjs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { openRaw, dbPath } from '../../core/db.mjs';

/** サーバーの正本の置き場にある、そのワークスペースの状態の見出し（名前 → 中身） */
async function headingsIn(dataDir, workspaceId) {
  const store = openItemStore({ file: path.join(dataDir, 'place.db') });
  try {
    const page = await store.read({ workspaceId, ownerUid: 'owner' }, { uid: 'owner' }, parseRead({ kinds: ['heading'] }));
    return Object.fromEntries(page.items.map(({ id, data }) => [id, data]));
  } finally { store.close(); }
}

export const name = 'server-status-workspaces';
export const title = '状態グループのワークスペース: 改名・器・アイコン・スレッド・AI の一覧はそのワークスペースだけ';

const ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false } };
const PERSONAL = 'tenant-personal';
const TEAM_A = randomUUID();
const TEAM_B = randomUUID();

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-status-ws-server-'));
  const dir = path.join(root, 'data'), cwd = path.join(root, 'work');
  await fs.mkdir(cwd);
  const capture = path.join(dir, 'external.log');
  const selectionFile = path.join(dir, 'plus-workspace.json');
  const plus = await startFakePlus();
  plus.route('GET', '/v1/tenants', async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tenants: [
      { id: PERSONAL, kind: 'personal', own: true, name: 'Personal', role: 'owner', plan: 'plus' },
      { id: TEAM_A, kind: 'organization', name: 'Team A', role: 'owner', plan: 'plus' },
      { id: TEAM_B, kind: 'organization', name: 'Team B', role: 'owner', plan: 'plus' },
    ] }));
  });
  for (const tenantId of [TEAM_A, TEAM_B]) {
    plus.route('GET', `/v1/tenants/${tenantId}/directory`, (req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ tenantId, members: [{ uid: ACCOUNT.uid, role: 'owner' }] }));
    });
  }
  const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry' };
  let server = null;
  let client = null;
  const boot = async () => {
    server = await startServer({ dataDir: dir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'), env });
    client = await open({ port: server.port, token: server.token });
  };
  const until = async (fn, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await fn()) return true;
    return false;
  };
  const invoke = (op, args = {}) => client.cmd('invoke', { op, args });
  const writeSelection = (tenantId, kind) => fs.writeFile(selectionFile, JSON.stringify({ version: 1, uid: ACCOUNT.uid, tenantId, kind }) + '\n', 'utf8');
  const restartTo = async (tenantId, kind) => {
    client?.close?.();
    await server?.stop().catch(() => {});
    await writeSelection(tenantId, kind);
    await boot();
    await until(async () => (await client.cmd('plusStatus')).signedIn === true, 10_000);
  };
  const makeConversation = async (status) => {
    const sessionId = (await client.cmd('newSession', { backend: 'fake', cwd })).sessionId;
    await client.cmd('setStatus', { sessionId, status });
    return sessionId;
  };
  const makeThread = async (name, status) => {
    const channel = await invoke('channels.create', { name, purpose: '', members: [] });
    const root = await invoke('channels.post', { channelId: channel.id, text: `${name} の根`, clientId: `client-${name}` });
    await invoke('channels.setThreadStatus', { channelId: channel.id, threadId: root.id, status });
    return { channelId: channel.id, threadId: root.id };
  };
  const rows = async () => client.cmd('listSessions');
  const statusRows = async () => { const value = await invoke('statuses.list', {}); return Array.isArray(value) ? value : value.statuses ?? []; };
  const statusNames = async () => (await statusRows()).map((x) => x.status);
  const threadRows = async () => (await invoke('channels.threads', { perChannel: 50 })).threads ?? [];
  const threadStatus = async (threadId) => (await threadRows()).find((x) => x.threadId === threadId)?.status ?? null;
  // チャンネルのスレッドの状態（チャンネルの状態の組の名前）
  const channelThreadStatus = async ({ channelId, threadId }) => {
    const row = (await invoke('channels.threads', { channelId, perChannel: 50 })).threads.find((x) => x.threadId === threadId);
    return (await invoke('channels.get', { channelId })).threadStatuses?.find((s) => s.id === row?.statusId)?.name ?? null;
  };
  // 一時チャットのスレッド（会話と同じ状態のグループを使う。一時チャットは個人のもの）
  const makeHomeThread = async (name, status) => {
    const root = await invoke('channels.post', { channelId: 'home', text: `${name} の根`, clientId: `client-${name}` });
    await invoke('channels.setThreadStatus', { channelId: root.channelId, threadId: root.id, status });
    return { channelId: root.channelId, threadId: root.id };
  };
  const controlToken = async (sessionId) => {
    await client.runTurn({ sessionId, cwd, backend: 'fake', mode: 'bypass', prompt: 'control-info' }, { ms: 30_000 });
    const loaded = await client.cmd('loadSession', { sessionId });
    return JSON.parse(loaded.messages.at(-1).text).token;
  };
  const callOp = async (token, op, body) => (await fetch(`http://127.0.0.1:${server.port}/api/ops/${op}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

  try {
    plus.state.accounts[ACCOUNT.uid] = ACCOUNT;
    await boot();
    await client.cmd('plusLogin');
    let url = '';
    await until(async () => {
      const lines = (await fs.readFile(capture, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
      url = lines.at(-1) ?? '';
      return Boolean(url);
    }, 10_000);
    await fetch(url).catch(() => {});
    t.ok('Plus にサインインできる', await until(async () => (await client.cmd('plusStatus')).signedIn === true, 10_000));
    await invoke('settings.set', { key: 'botEnabled', value: true });
    // 組織の会話は、その組織につないだホストでだけ動く（Plus の台帳の共有先で決まる）。この PC を A・B につなぐ
    let ownHost = null;
    await until(() => (ownHost = Object.values(plus.state.hosts).find((host) => host.uid === ACCOUNT.uid) ?? null), 10_000);
    if (!ownHost) throw new Error('この PC が Plus に登録されない');
    await client.cmd('sharedHostPolicySet', { consent: true });
    for (const tenantId of [TEAM_A, TEAM_B]) await client.cmd('sharedHostPolicySet', { tenantId, folders: [cwd], secrets: [] });
    ownHost.workspaces = [TEAM_A, TEAM_B].map((tenantId) => ({ tenantId, kind: 'organization', shared: true }));

    // 個人・A・B に同じ状態を付け、器とアイコンも別々に作る
    await restartTo(PERSONAL, 'personal');
    const personalConv = await makeConversation('共有状態');
    await invoke('statuses.create', { status: '個人だけ' });
    await invoke('statuses.setIcon', { status: '共有状態', icon: '個' });

    await restartTo(TEAM_A, 'organization');
    const convA = await makeConversation('共有状態');
    const threadA = await makeThread('status-a', '共有状態');
    await invoke('statuses.create', { status: 'Aだけ' });
    await invoke('statuses.setIcon', { status: '共有状態', icon: 'A' });

    await restartTo(TEAM_B, 'organization');
    const convB = await makeConversation('共有状態');
    const threadB = await makeThread('status-b', '共有状態');
    await invoke('statuses.create', { status: 'Bだけ' });
    await invoke('statuses.setIcon', { status: '共有状態', icon: 'B' });

    // A の画面に戻す（AI の一覧は会話のワークスペース、画面の操作は選んでいるワークスペースに従う）
    await restartTo(TEAM_A, 'organization');

    // A の会話の AI の一覧には、A の器だけが出る
    const tokenA = await controlToken(convA);
    const aiList = await callOp(tokenA, 'statuses.list', {});
    const aiNames = aiList.result?.statuses?.map((x) => x.status) ?? [];
    t.ok('A の会話の AI の一覧は A の器だけ（B・個人の器は出ない）',
      aiNames.includes('共有状態') && aiNames.includes('Aだけ') && !aiNames.includes('Bだけ') && !aiNames.includes('個人だけ'), JSON.stringify(aiList).slice(0, 400));

    // A で改名する。B と個人の会話・器・アイコンは残る。チャンネルのスレッドの状態は別の組なので動かない
    const renamed = await invoke('statuses.rename', { from: '共有状態', to: 'Aの状態' });
    t.ok('A での改名は A の会話 1 件だけを移す（チャンネルのスレッドは会話の状態を使わない）', renamed.moved === 1 && !renamed.failed, JSON.stringify(renamed));
    const afterA = await rows();
    t.ok('A の会話は新しい状態', afterA.find((x) => x.id === convA)?.status === 'Aの状態', JSON.stringify({ convA, rows: afterA.map((x) => [x.id, x.status]) }));
    t.ok('A のチャンネルのスレッドは、スレッドの状態の組の名前のまま', await channelThreadStatus(threadA) === '共有状態', JSON.stringify({ threadA, rows: await threadRows() }));
    const listA = await statusNames();
    const iconA = (await statusRows()).find((x) => x.status === 'Aの状態')?.icon;
    const oldA = (await statusRows()).find((x) => x.status === '共有状態');
    t.ok('A の器とアイコンは新しい名前へ移る（旧名は履歴だけで、残った器やアイコンは無い）',
      listA.includes('Aの状態') && iconA === 'A' && (!oldA || (!oldA.kept && !oldA.icon && oldA.currentCount === 0)), JSON.stringify({ rows: await statusRows(), iconA }));

    await restartTo(TEAM_B, 'organization');
    const rowsB = await rows();
    t.ok('B の会話は元の状態のまま', rowsB.find((x) => x.id === convB)?.status === '共有状態' && !rowsB.some((x) => x.id === convA), JSON.stringify(rowsB.map((x) => [x.id, x.status])));
    t.ok('B のスレッドは元の状態のまま', await channelThreadStatus(threadB) === '共有状態');
    const listB = await statusNames();
    const iconB = (await statusRows()).find((x) => x.status === '共有状態')?.icon;
    t.ok('B の器とアイコンは元の名前に残る', listB.includes('共有状態') && listB.includes('Bだけ') && !listB.includes('Aだけ') && iconB === 'B', JSON.stringify({ listB, iconB }));

    await restartTo(PERSONAL, 'personal');
    const rowsP = await rows();
    t.ok('個人の会話は元の状態のまま', rowsP.find((x) => x.id === personalConv)?.status === '共有状態' && !rowsP.some((x) => x.id === convA || x.id === convB));
    await restartTo(TEAM_A, 'organization');

    // 端末（scope の無い非ローカルの接続。PC 同士・中継越し）の操作は、受け側が今選んでいる A ではなく、送り側が渡した workspaceId の表に書く。
    // 渡さない古い版の端末は個人として扱う。同じ接続で改名（repair）も、渡した範囲だけを直す
    const device = await open({ port: server.port, token: server.token, headers: { 'x-forwarded-for': 'pleiad-remote' } });
    try {
      const rowsOf = (value) => (Array.isArray(value) ? value : value.statuses ?? []);
      const asDevice = (op, args, workspace) => device.cmd('invoke', { op, args, ...(workspace === undefined ? {} : { workspaceId: workspace }) });
      const deviceNames = async (workspace) => rowsOf(await asDevice('statuses.list', {}, workspace)).map((x) => x.status);
      const deviceRow = async (workspace, status) => rowsOf(await asDevice('statuses.list', {}, workspace)).find((x) => x.status === status);
      const refusal = (promise) => promise.then(() => null, (error) => error?.code ?? 'failed');

      await asDevice('statuses.create', { status: '端末から個人' }, null);
      await asDevice('statuses.create', { status: '端末から A' }, TEAM_A);
      await asDevice('statuses.create', { status: '古い端末' });
      const selectedNames = await statusNames();
      t.ok('個人を渡した端末の作成は、受け側が A を選んでいても個人に入り、A には入らない',
        (await deviceNames(null)).includes('端末から個人') && !(await deviceNames(TEAM_A)).includes('端末から個人') && !selectedNames.includes('端末から個人'),
        JSON.stringify({ personal: await deviceNames(null), a: await deviceNames(TEAM_A), selectedNames }));
      t.ok('A を渡した端末の作成は A に入り、個人には入らない', (await deviceNames(TEAM_A)).includes('端末から A') && !(await deviceNames(null)).includes('端末から A'));
      t.ok('workspaceId を渡さない古い版の端末は個人として扱い、受け側が選んでいる A には書かない',
        (await deviceNames(null)).includes('古い端末') && !selectedNames.includes('古い端末') && !(await deviceNames(TEAM_A)).includes('古い端末'));
      t.ok('workspaceId を渡さない端末の読みも個人の表', (await deviceNames(undefined)).includes('古い端末') && !(await deviceNames(undefined)).includes('Aだけ'));

      // 画面の 操作 が送る形（setStatusIcon・createStatus・renameStatus の直接のコマンド）も同じ
      await device.cmd('createStatus', { status: '直送の器', workspaceId: null });
      await device.cmd('setStatusIcon', { status: '直送の器', icon: '端', workspaceId: null });
      await device.cmd('renameStatus', { from: '直送の器', to: '直送の改名', workspaceId: null });
      const direct = await deviceRow(null, '直送の改名');
      t.ok('直接のコマンドの createStatus・setStatusIcon・renameStatus も、渡した個人にだけ効く',
        direct?.icon === '端' && !(await deviceNames(null)).includes('直送の器') && !(await deviceNames(TEAM_A)).some((x) => x.startsWith('直送の')) && !selectedNames.some((x) => x.startsWith('直送の')),
        JSON.stringify({ direct, a: await deviceNames(TEAM_A) }));
      const aIconBefore = (await deviceRow(TEAM_A, 'Aの状態'))?.icon;
      await device.cmd('setStatusIcon', { status: 'Aの状態', icon: '触', workspaceId: null });
      t.ok('個人を渡したアイコンの変更は A の同じ名前のアイコンを変えない', aIconBefore === 'A' && (await deviceRow(TEAM_A, 'Aの状態'))?.icon === 'A' && (await deviceRow(null, 'Aの状態'))?.icon === '触');

      // 直接の listStatuses（脇の一覧が呼ぶ形）も、組織の workspaceId を付けても INVALID にならず、その組織の表だけを返す
      const directList = await device.cmd('listStatuses', { workspaceId: TEAM_A }).then(
        (value) => ({ ok: true, names: rowsOf(value).map((x) => x.status) }),
        (error) => ({ ok: false, code: error?.code, message: error?.message }));
      t.ok('直接の listStatuses に組織の workspaceId を付けても INVALID にならず、その組織の表だけを返す',
        directList.ok === true && directList.names.includes('Aの状態') && directList.names.includes('Aだけ')
        && !directList.names.includes('Bだけ') && !directList.names.includes('個人だけ'), JSON.stringify(directList));
      const directPersonalList = await device.cmd('listStatuses', { workspaceId: null }).then((value) => rowsOf(value).map((x) => x.status), () => []);
      t.ok('直接の listStatuses に個人を渡すと個人の表を返す',
        directPersonalList.includes('個人だけ') && !directPersonalList.includes('Aだけ'), JSON.stringify(directPersonalList));

      // 直接の renameStatus（脇の一覧の 操作 が呼ぶ形）も、組織の workspaceId を付けても INVALID にならず、その組織だけを改名する
      const madeA = await device.cmd('createStatus', { status: 'Aの直送', workspaceId: TEAM_A });
      const iconedA = await device.cmd('setStatusIcon', { status: 'Aの直送', icon: '直', workspaceId: TEAM_A });
      const directRename = await device.cmd('renameStatus', { from: 'Aの直送', to: 'Aの直送改名', workspaceId: TEAM_A }).then(
        (value) => ({ ok: true, value }), (error) => ({ ok: false, code: error?.code, message: error?.message }));
      t.ok('直接の renameStatus に組織の workspaceId を付けても INVALID にならず、その組織だけが改名される',
        directRename.ok === true && (await deviceNames(TEAM_A)).includes('Aの直送改名') && !(await deviceNames(TEAM_A)).includes('Aの直送')
        && !(await deviceNames(null)).includes('Aの直送改名'), JSON.stringify(directRename));
      t.ok('直接の createStatus・setStatusIcon・renameStatus は、実際に書いた workspaceId を返す（操作 の送り先に使う）',
        madeA?.workspaceId === TEAM_A && iconedA?.workspaceId === TEAM_A && directRename.value?.workspaceId === TEAM_A,
        JSON.stringify({ madeA, iconedA, directRename: directRename.value }));

      // 改名（repair: true の改名）も、渡した範囲だけを直す。受け側が選んでいる A の会話は動かない
      const repaired = await asDevice('statuses.rename', { from: '共有状態', to: '個人の改名後' }, null);
      t.ok('個人を渡した改名は個人の会話だけを移す', repaired.moved === 1 && !repaired.failed, JSON.stringify(repaired));
      const personalRepaired = await deviceRow(null, '個人の改名後');
      const afterRepair = await rows();
      t.ok('改名は A の会話と器を動かさず、個人の表へだけ新しい名前を足す',
        personalRepaired?.currentCount === 1 && afterRepair.find((x) => x.id === convA)?.status === 'Aの状態'
        && !(await deviceNames(TEAM_A)).includes('個人の改名後') && !selectedNames.includes('個人の改名後'),
        JSON.stringify({ personalRepaired, a: await deviceNames(TEAM_A) }));

      // 渡した値の型が違う・空のものは断る（受け側の選択へ落とさない）
      t.ok('型の違う workspaceId は WORKSPACE_MISMATCH で断る',
        await refusal(asDevice('statuses.create', { status: '断る' }, 5)) === 'WORKSPACE_MISMATCH'
        && await refusal(asDevice('statuses.create', { status: '断る' }, '')) === 'WORKSPACE_MISMATCH'
        && !(await deviceNames(null)).includes('断る') && !(await deviceNames(TEAM_A)).includes('断る'));

      // ホストの PC の画面（ローカル）も、渡せば渡した範囲。渡さなければ選んでいる A
      const localPersonal = rowsOf(await client.cmd('invoke', { op: 'statuses.list', args: {}, workspaceId: null })).map((x) => x.status);
      t.ok('ホストの画面でも workspaceId を渡せばその範囲を読み、渡さなければ選んでいる A',
        localPersonal.includes('個人の改名後') && !localPersonal.includes('Aだけ') && selectedNames.includes('Aだけ') && !selectedNames.includes('個人の改名後'), JSON.stringify({ localPersonal, selectedNames }));
    } finally {
      device.close?.();
    }

    // 一時チャットも改名し、同じ状態を後で付けたスレッドは再起動で動かさない。
    await restartTo(PERSONAL, 'personal');
    const original = await makeHomeThread('status-original', '再利用');
    await invoke('statuses.rename', { from: '再利用', to: '移動後' });
    const newer = await makeHomeThread('status-newer', '再利用');
    const newChat = await makeConversation('再利用');
    await restartTo(PERSONAL, 'personal');
    t.ok('改名後に旧名を付けた会話は再起動後も旧名のまま', (await rows()).find(row => row.id === newChat)?.status === '再利用');
    t.ok('改名後に旧名を付けたスレッドは再起動後も旧名のまま',
      await threadStatus(original.threadId) === '移動後' && await threadStatus(newer.threadId) === '再利用');
    const failing = await makeHomeThread('status-fail', '失敗状態');
    await invoke('statuses.setIcon', { status: '失敗状態', icon: '!' });
    await threadStatus(failing.threadId);   // スレッドの索引をサーバー側の cache に載せてから、保存表だけを落とす
    const db = openRaw(dbPath(dir));
    try { db.exec('DROP TABLE channel_threads'); } finally { db.close(); }
    const failed = await invoke('statuses.rename', { from: '失敗状態', to: '移せない' });
    t.ok('スレッドの書き換えに失敗すると failed を返し、移した数に入れない', failed.moved === 0 && failed.failed === 1, JSON.stringify(failed));
    const personal = await headingsIn(dir, null);
    t.ok('このホストで失敗しても保存先の改名を戻さず、再適用できる記録を残す',
      !personal['失敗状態'] && personal['移せない']?.icon === '!'
      && Object.values(personal).some(data => data.renames?.some(r => r.from === '失敗状態' && r.to === '移せない')));
    t.ok('個人の見出しは個人の置き場にだけ入る（組織の見出しは混ざらない）',
      personal['個人の改名後']?.icon === '個' && !Object.hasOwn(personal, 'Aだけ') && !Object.hasOwn(personal, 'Bだけ'), JSON.stringify(personal).slice(0, 500));
  } finally {
    client?.close?.();
    await server?.stop().catch(() => {});
    await plus.close();
    await fs.rm(root, { recursive: true, force: true }).catch(() => {});
  }
}
