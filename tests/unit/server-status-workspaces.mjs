// 状態グループの改名・一覧が、本物のサーバーでワークスペースごとに閉じること。
// 偽の Plus（tests/lib/fake-plus.mjs）で個人と 2 つの組織を選び直し、会話・スレッド・空の器・アイコンをそれぞれに置く。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { openRaw, dbPath } from '../../core/db.mjs';

export const name = 'server-status-workspaces';
export const title = '状態グループのワークスペース: 改名・器・アイコン・スレッド・AI の一覧はそのワークスペースだけ';

const ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false } };
const PERSONAL = 'tenant-personal';
const TEAM_A = 'tenant-team-a';
const TEAM_B = 'tenant-team-b';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-status-ws-server-'));
  const capture = path.join(dir, 'external.log');
  const selectionFile = path.join(dir, 'plus-workspace.json');
  const plus = await startFakePlus();
  plus.route('GET', '/v1/tenants', async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tenants: [
      { id: PERSONAL, kind: 'personal', name: 'Personal', role: 'owner', plan: 'plus' },
      { id: TEAM_A, kind: 'organization', name: 'Team A', role: 'owner', plan: 'plus' },
      { id: TEAM_B, kind: 'organization', name: 'Team B', role: 'owner', plan: 'plus' },
    ] }));
  });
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
    const sessionId = (await client.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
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
  const threadRows = async () => (await invoke('channels.threads', { all: true })).threads ?? [];
  const threadStatus = async (threadId) => (await threadRows()).find((x) => x.threadId === threadId)?.status ?? null;
  const controlToken = async (sessionId) => {
    await client.runTurn({ sessionId, cwd: dir, backend: 'fake', mode: 'bypass', prompt: 'control-info' }, { ms: 30_000 });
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

    // A で改名する。B と個人の会話・スレッド・器・アイコンは残る
    const renamed = await invoke('statuses.rename', { from: '共有状態', to: 'Aの状態' });
    t.ok('A での改名は A の会話とスレッドの 2 件を移す', renamed.moved === 2 && !renamed.failed, JSON.stringify(renamed));
    const afterA = await rows();
    t.ok('A の会話は新しい状態', afterA.find((x) => x.id === convA)?.status === 'Aの状態', JSON.stringify({ convA, rows: afterA.map((x) => [x.id, x.status]) }));
    t.ok('A のスレッドは新しい状態', await threadStatus(threadA.threadId) === 'Aの状態', JSON.stringify({ threadA, rows: await threadRows() }));
    const listA = await statusNames();
    const iconA = (await statusRows()).find((x) => x.status === 'Aの状態')?.icon;
    const oldA = (await statusRows()).find((x) => x.status === '共有状態');
    t.ok('A の器とアイコンは新しい名前へ移る（旧名は履歴だけで、残った器やアイコンは無い）',
      listA.includes('Aの状態') && iconA === 'A' && (!oldA || (!oldA.kept && !oldA.icon && oldA.currentCount === 0)), JSON.stringify({ rows: await statusRows(), iconA }));

    await restartTo(TEAM_B, 'organization');
    const rowsB = await rows();
    t.ok('B の会話は元の状態のまま', rowsB.find((x) => x.id === convB)?.status === '共有状態' && !rowsB.some((x) => x.id === convA), JSON.stringify(rowsB.map((x) => [x.id, x.status])));
    t.ok('B のスレッドは元の状態のまま', await threadStatus(threadB.threadId) === '共有状態');
    const listB = await statusNames();
    const iconB = (await statusRows()).find((x) => x.status === '共有状態')?.icon;
    t.ok('B の器とアイコンは元の名前に残る', listB.includes('共有状態') && listB.includes('Bだけ') && !listB.includes('Aだけ') && iconB === 'B', JSON.stringify({ listB, iconB }));

    await restartTo(PERSONAL, 'personal');
    const rowsP = await rows();
    t.ok('個人の会話は元の状態のまま', rowsP.find((x) => x.id === personalConv)?.status === '共有状態' && !rowsP.some((x) => x.id === convA || x.id === convB));
    // スレッドの書き換えに失敗したときは、その件数を移した数に入れず、旧名の器と改名の記録を残さないままにする
    await restartTo(TEAM_A, 'organization');
    const failing = await makeThread('status-fail', '失敗状態');
    await invoke('statuses.setIcon', { status: '失敗状態', icon: '!' });
    await threadStatus(failing.threadId);   // スレッドの索引をサーバー側の cache に載せてから、保存表だけを落とす
    const db = openRaw(dbPath(dir));
    try { db.exec('DROP TABLE channel_threads'); } finally { db.close(); }
    const failed = await invoke('statuses.rename', { from: '失敗状態', to: '移せない' });
    t.ok('スレッドの書き換えに失敗すると failed を返し、移した数に入れない', failed.moved === 0 && failed.failed === 1, JSON.stringify(failed));
    const statusFile = JSON.parse(await fs.readFile(path.join(dir, 'statuses.json'), 'utf8'));
    t.ok('失敗が残るときは旧名の器（アイコン）を残す', statusFile.workspaces?.[TEAM_A]?.['失敗状態']?.icon === '!' && !statusFile.workspaces?.[TEAM_A]?.['移せない'], JSON.stringify(statusFile).slice(0, 500));

    const renames = JSON.parse(await fs.readFile(path.join(dir, 'status-renames.json'), 'utf8')).renames;
    const hit = renames.find((x) => x.from === '共有状態' && x.to === 'Aの状態');
    t.ok('改名の記録にはワークスペース A が残る', hit?.workspaceId === TEAM_A, JSON.stringify(renames));
    t.ok('失敗した改名は修復用の記録に残さない', !renames.some((x) => x.from === '失敗状態'), JSON.stringify(renames));
  } finally {
    client?.close?.();
    await server?.stop().catch(() => {});
    await plus.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
