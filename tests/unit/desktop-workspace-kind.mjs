// 組織を選んだデスクトップ（core/server.mjs の desktopWorkspaceNow・relearnWorkspaceKind・desktopWorkspaceId）。
// 古い版が plus-workspace.json を書き直して種類（kind）が落ちたまま起動すると、ホストは Plus の一覧を裏で 1 回読んで種類を覚え直す。
//   - 一覧・操作は、その覚え直しを待たない（Plus の一覧の口が遅くても、すぐ返る。覚え直すまでは個人として見せる）
//   - 覚え直して所が変わったら、画面へ一覧の取り直し（sessionsChanged）を 1 回送る
//   - 会話を作るときだけ、起動の直後の覚え直しを最長 3 秒待つ（間に合えばその所の会話、過ぎたら個人の会話）
//   - 組織の所を選んでいる間は、作った会話にその所が付き、一覧・検索はその所の会話だけ
// 偽の Plus（tests/lib/fake-plus.mjs）だけと話す。ログインは plus-main-port が拾う外に開く URL を fetch で辿る。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer, ROOT } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { startFakePlus } from '../lib/fake-plus.mjs';

export const name = 'desktop-workspace-kind';
export const title = '組織を選んだデスクトップ: 種類の覚え直しを一覧が待たない・作る会話に所が付き、一覧と検索が狭まる';

const ACCOUNT = { uid: 'user-1', email: 'user@example.com', provider: 'google.com', status: 'plus', plan: { name: 'Pleiad Plus' },
  limits: { hosts: 3, creditsPerMonth: 500, syncBytes: 100 }, usage: { credits: 120, resetAt: '2026-11-01T00:00:00+09:00' }, sync: { enabled: false } };
const PERSONAL = 'tenant-personal';
const TEAM = 'tenant-team';
const WORD = 'kindrelearnword';

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-ws-kind-'));
  const capture = path.join(dir, 'external.log');
  const selectionFile = path.join(dir, 'plus-workspace.json');
  const plus = await startFakePlus();
  // Plus の所の一覧。delay の間だけ答えを止める（遅い Plus）。答え終えた時点の画面のイベントの目印を残す
  const tenants = { delay: 0, calls: 0, answered: [] };
  let client = null;
  plus.route('GET', '/v1/tenants', async (req, res) => {
    tenants.calls += 1;
    if (tenants.delay) await sleep(tenants.delay);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ tenants: [
      { id: PERSONAL, kind: 'personal', own: true, name: 'Personal', role: 'owner', plan: 'plus' },
      { id: TEAM, kind: 'organization', name: 'Team', role: 'owner', plan: 'plus' },
    ] }));
    tenants.answered.push(client?.mark() ?? 0);
  });
  const env = { PLEIAD_BACKENDS: 'fake', PLEIAD_PLUS_API: plus.url, PLUS_EXTERNAL_CAPTURE: capture, PLEIAD_OS_OPEN: 'dry' };
  const boot = async () => {
    const server = await startServer({ dataDir: dir, entry: path.join(ROOT, 'tests', 'lib', 'plus-main-port.mjs'), env });
    client = await open({ port: server.port, token: server.token });
    return server;
  };
  // 古い版が書き直した選び（組織を選んでいるが kind が無い）
  const writeKindless = () => fs.writeFile(selectionFile, JSON.stringify({ version: 1, uid: ACCOUNT.uid, tenantId: TEAM }) + '\n', 'utf8');
  const savedKind = async () => { try { return JSON.parse(await fs.readFile(selectionFile, 'utf8')).kind ?? null; } catch { return null; } };
  const until = async (fn, ms = 15_000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(50)) if (await fn()) return true;
    return false;
  };
  const listed = async () => (await client.cmd('listSessions')).map(row => row.id);
  const timed = async fn => { const start = Date.now(); const value = await fn(); return { value, ms: Date.now() - start }; };
  const turn = (sessionId, prompt) => client.runTurn({ sessionId, cwd: dir, backend: 'fake', mode: 'bypass', prompt }, { ms: 30_000 });
  const callOp = async (server, token, op, body) => (await fetch(`http://127.0.0.1:${server.port}/api/ops/${op}`, {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) })).json();

  let server = await boot();
  try {
    // ---- サインインして、個人の所で会話を 1 つ作る（検索に載るまで待つ）
    plus.state.accounts[ACCOUNT.uid] = ACCOUNT;
    await client.cmd('plusLogin');
    let url = '';
    await until(async () => {
      const lines = (await fs.readFile(capture, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean);
      url = lines.at(-1) ?? '';
      return Boolean(url);
    }, 10_000);
    await fetch(url).catch(() => {});
    t.ok('Plus にサインインできる', await until(async () => (await client.cmd('plusStatus')).signedIn === true));
    const personalConv = (await client.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    await turn(personalConv, `echo:${WORD} personal`);
    t.ok('個人の会話は検索に載る', await until(async () =>
      (await client.cmd('invoke', { op: 'sessions.search', args: { query: WORD } })).sessions?.some(hit => hit.sessionId === personalConv)));
    await server.stop();

    // ---- 遅い Plus（一覧に 5 秒）・kind の無い選びで起動する
    await writeKindless();
    tenants.delay = 5_000;
    const callsBefore = tenants.calls;
    server = await boot();
    t.ok('起動の直後に、種類を覚え直すために Plus の一覧を読みにいく', await until(() => tenants.calls > callsBefore, 10_000));
    const askedAt = Date.now();
    const first = await timed(listed);
    const byOp = await timed(() => client.cmd('invoke', { op: 'sessions.list', args: {} }));
    const inFlight = Date.now() - askedAt < tenants.delay && tenants.answered.length === callsBefore;
    t.ok(`最初の listSessions と sessions.list は覚え直しを待たない（${first.ms} ms・${byOp.ms} ms。3 秒より十分早い）`,
      first.ms < 1_000 && byOp.ms < 1_000 && inFlight, `inFlight=${inFlight}`);
    t.ok('覚え直す前は、安全な側（個人）の一覧を見せる', first.value.includes(personalConv));

    // 覚え直しが 3 秒より長いと、会話は待ちきれずに個人で作る（作るのは止めない）
    const late = await timed(() => client.cmd('newSession', { backend: 'fake', cwd: dir }));
    t.ok(`作るときの待ちは最長 3 秒（${late.ms} ms）`, late.ms >= 2_000 && late.ms < 4_500 && typeof late.value?.sessionId === 'string');

    // 覚え直したら、画面へ一覧の取り直しを送り、組織の一覧になる
    t.ok('覚え直すと、選びに種類（organization）が戻る', await until(async () => (await savedKind()) === 'organization', 10_000));
    const relearned = await client.waitFor(event => event.type === 'sessionsChanged' && !event.sessionId,
      { from: tenants.answered.at(-1) ?? 0, ms: 5_000 }).catch(() => null);
    t.ok('覚え直して所が変わると、画面へ一覧の取り直し（sessionsChanged）を送る', Boolean(relearned));
    const afterRelearn = await listed();
    t.ok('覚え直した後の一覧は組織の所（前の個人の会話も、待ちきれず個人で作った会話も並べない）',
      !afterRelearn.includes(personalConv) && !afterRelearn.includes(late.value.sessionId), afterRelearn.join());

    // ---- 組織を選んでいる間: 作った会話にその所が付き、一覧と検索はその所の会話だけ
    const teamConv = (await client.cmd('newSession', { backend: 'fake', cwd: dir })).sessionId;
    // 組織の会話は、その組織につないだホストでだけ送れる（Plus の台帳の共有先で決まる）
    let ownHost = null;
    await until(() => (ownHost = Object.values(plus.state.hosts).find(host => host.uid === ACCOUNT.uid) ?? null), 10_000);
    if (!ownHost) throw new Error('この PC が Plus に登録されない');
    ownHost.workspaces = [{ tenantId: TEAM, kind: 'organization', shared: true }];
    await turn(teamConv, `echo:${WORD} team`);
    const teamList = await listed();
    t.ok('組織の所で作った会話は、その所の一覧に並ぶ（個人の会話は並べない）', teamList.includes(teamConv) && !teamList.includes(personalConv), teamList.join());
    let teamSearch = null;
    await until(async () => {
      teamSearch = await client.cmd('invoke', { op: 'sessions.search', args: { query: WORD } });
      return teamSearch.sessions?.some(hit => hit.sessionId === teamConv);
    });
    t.ok('検索は組織の所の会話だけを返す（同じ言葉を持つ個人の会話は返さない）',
      teamSearch?.sessions?.some(hit => hit.sessionId === teamConv) && !teamSearch.sessions.some(hit => hit.sessionId === personalConv),
      JSON.stringify(teamSearch?.sessions?.map(hit => hit.sessionId)));
    // 個人の会話の AI からは、同じ言葉で個人の会話が見える（検索の索引には載っている）
    const info = await turn(personalConv, 'control-info');
    const loaded = await client.cmd('loadSession', { sessionId: info.sessionId });
    const personalToken = JSON.parse(loaded.messages.at(-1).text).token;
    let personalSearch = null;
    await until(async () => {
      personalSearch = await callOp(server, personalToken, 'sessions.search', { query: WORD });
      return personalSearch.result?.sessions?.some(hit => hit.sessionId === personalConv);
    });
    t.ok('個人の会話の AI の検索には個人の会話が出て、組織の会話は出ない',
      personalSearch?.result?.sessions?.some(hit => hit.sessionId === personalConv) && !personalSearch.result.sessions.some(hit => hit.sessionId === teamConv),
      JSON.stringify(personalSearch).slice(0, 300));
    await server.stop();

    // ---- 覚え直しが 3 秒より早く済めば、起動の直後に作る会話はそれを待って組織の所に付く
    await writeKindless();
    tenants.delay = 1_500;
    server = await boot();
    const kindlessAtCall = (await savedKind()) === null;
    const early = await timed(() => client.cmd('newSession', { backend: 'fake', cwd: dir }));
    await until(async () => (await savedKind()) === 'organization', 10_000);
    const earlyList = await listed();
    t.ok(`起動の直後に作る会話は、覚え直しを待って組織の所に付く（${early.ms} ms）`,
      kindlessAtCall && earlyList.includes(early.value.sessionId) && earlyList.includes(teamConv) && !earlyList.includes(personalConv),
      `kindless=${kindlessAtCall} ${earlyList.join()}`);
  } finally {
    client?.close?.();
    await server.stop().catch(() => {});
    await plus.close();
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
