// 承認のカードに答えられる人（第 2 段 A6。docs/specs/host.md「承認のカードに答えられる人」・core/approval-answerers.mjs）。
//   - 答えられるのは 呼んだ人・組織の owner と admin・ホストのオーナー。ほかの人は断る（4 通り）
//   - カードを呼んだ人（A7）: メンバーが呼んだ bot のターンはそのメンバー、オーナーが呼べば今と同じ null
//   - 組織の名簿（Plus の directory）: 覚える・期限で読み直す・読めないときは役割なし（覚えない）・同時の読みは 1 回
//   - 画面: answerable:false のカードは答えるボタンを出さず「〇〇の承認待ち」。人が答えた決着（by:'person'）は「〇〇が許可した」
//   - ホスト: resolvePermission が答える前に断る（NOT_ANSWERER）。オーナーの接続は名簿を読まない
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canAnswerCard, cardRequesterUid, createCardRoster, CARD_ANSWER_ROLES, ROSTER_TTL_MS } from '../../core/approval-answerers.mjs';
import { actorFromArgs, createSharedTurnLedger } from '../../core/remote/shared-host.mjs';
import { orgRosterReader } from '../../core/plus/org-roles.mjs';
import { createHistoryApprovals } from '../../web/history-approvals.mjs';
import { createHistoryApprovalCards } from '../../web/history-approval-cards.mjs';
import { flushSync, historyBodies, withReactHistory } from '../lib/history-react.mjs';

export const name = 'approval-answerers';
export const title = '承認のカードに答えられる人: 呼んだ人・admin・ほかの人・オーナーの 4 通り、組織の名簿、答えられない人のカード、ホストで断る';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const TENANT = 'org-a';
const REQUESTER = 'u_requester';
const ADMIN = 'u_admin';
const OWNER_ROLE = 'u_org_owner';
const OTHER = 'u_other';
const ROLES = { [REQUESTER]: 'member', [ADMIN]: 'admin', [OWNER_ROLE]: 'owner', [OTHER]: 'member' };

export default withReactHistory(async function (t) {
  // ---- 4 通り（呼んだ人・admin・ほかの人・オーナー）
  const card = { requesterUid: REQUESTER };
  let roleReads = 0;
  const roleOf = uid => async () => { roleReads += 1; return ROLES[uid] ?? null; };
  const member = uid => ({ owner: false, uid, tenantId: TENANT });
  t.ok('呼んだ人: 自分が呼んだカードに答えられる（役割は引かない）',
    await canAnswerCard(card, member(REQUESTER), roleOf(REQUESTER)) && roleReads === 0);
  t.ok('admin: 組織の admin はほかの人が呼んだカードに答えられる。owner も同じ',
    await canAnswerCard(card, member(ADMIN), roleOf(ADMIN)) && await canAnswerCard(card, member(OWNER_ROLE), roleOf(OWNER_ROLE)));
  t.ok('ほかの人: 呼んだ人でも owner・admin でもないメンバーは断る',
    !await canAnswerCard(card, member(OTHER), roleOf(OTHER)));
  roleReads = 0;
  t.ok('オーナー: ホストのオーナーは呼んだ人によらず答えられ、名簿を読まない（今と同じ）',
    await canAnswerCard(card, { owner: true }, roleOf(OTHER)) && await canAnswerCard({}, { owner: true }) && roleReads === 0);
  t.ok('呼んだ人の無いカード（オーナーのターン）は、メンバーなら admin だけ',
    !await canAnswerCard({}, member(REQUESTER), roleOf(REQUESTER)) && await canAnswerCard({}, member(ADMIN), roleOf(ADMIN)));
  t.ok('uid の無いメンバー・役割を引けない（投げる・null）ときは断る',
    !await canAnswerCard(card, { owner: false }, roleOf(ADMIN))
    && !await canAnswerCard(card, member(ADMIN), async () => { throw new Error('offline'); })
    && !await canAnswerCard(card, member(ADMIN), async () => null) && !await canAnswerCard(card, member(ADMIN)));
  t.ok('答えられる役割は owner と admin だけ', CARD_ANSWER_ROLES.length === 2 && CARD_ANSWER_ROLES.includes('owner') && CARD_ANSWER_ROLES.includes('admin'));

  // ---- カードを呼んだ人（第 2 段 A7）: bot のターンは呼んだ人の actor（dispatch が runTurn へ渡す actorUid・actorWorkspace）でターンの台帳に載る
  {
    const ledger = createSharedTurnLedger();
    const starterOf = id => ledger.get(id);
    const botActor = actorFromArgs({ actorUid: REQUESTER, actorWorkspace: 'WS_TEAM' });
    ledger.start('s_bot', botActor);
    ledger.start('s_child', null);   // bot が任せた子のターンは actor を持たない（祖先のターンで決まる）
    t.ok('A7: メンバーが呼んだ bot のターンのカードの requesterUid はそのメンバー。委譲の子のカードも祖先のターンの人',
      cardRequesterUid(['s_bot'], starterOf) === REQUESTER && cardRequesterUid(['s_child', 's_bot'], starterOf) === REQUESTER
      && await canAnswerCard({ requesterUid: cardRequesterUid(['s_bot'], starterOf) }, member(REQUESTER), roleOf(REQUESTER)));
    ledger.start('s_bot', null);   // 同じ会話の次のターンはオーナーが呼んだ
    t.ok('A7: オーナーが呼べば今と同じ null（同じ会話でもターンごとに呼んだ人が替わる）',
      cardRequesterUid(['s_bot'], starterOf) === null && cardRequesterUid(['s_child', 's_bot'], starterOf) === null);
    ledger.start('s_bot', botActor);
    ledger.clear('s_bot');
    t.ok('A7: 終わったターン・台帳に無い会話・空の id は null（オーナー）',
      cardRequesterUid(['s_bot', 's_none', null, ''], starterOf) === null && cardRequesterUid([], starterOf) === null && cardRequesterUid(undefined, starterOf) === null);
    const server = await fs.readFile(path.join(ROOT, 'core/server.mjs'), 'utf8');
    t.ok('A7: askPermission はターンの台帳から cardRequesterUid でカードの requesterUid を決める',
      /const requesterUid = cardRequesterUid\(\[sessionId, \.\.\.ancestors\], id => sharedTurns\.get\(id\)\);/.test(server));
  }

  // ---- 組織の名簿
  let clock = 1_000;
  const calls = [];
  let fail = false;
  let syncThrow = false;
  const directory = { tenantId: TENANT, members: [
    { uid: REQUESTER, role: 'member', displayName: '佐藤 美咲' }, { uid: ADMIN, role: 'admin', displayName: 'x'.repeat(300) },
    { uid: OTHER, role: 'member' }, null, { role: 'admin' },
  ] };
  const roster = createCardRoster({ now: () => clock, readRoster: orgRosterReader({}, (method, p) => {
    calls.push(`${method} ${p}`);
    if (syncThrow) throw new Error('not signed in');
    return fail ? Promise.reject(new Error('503')) : Promise.resolve(directory);
  }) });
  const [r1, r2, n1] = await Promise.all([roster.roleOf(TENANT, ADMIN), roster.roleOf('ORG-A', REQUESTER), roster.nameOf(TENANT, REQUESTER)]);
  t.ok('名簿: 同時に引くと 1 回だけ読み、組織の id は大小を区別しない',
    r1 === 'admin' && r2 === 'member' && n1 === '佐藤 美咲' && calls.length === 1 && calls[0] === `GET /v1/tenants/${TENANT}/directory`, JSON.stringify(calls));
  t.ok('名簿: 名前の無い人は null・長い名前は切る・居ない人は null',
    await roster.nameOf(TENANT, OTHER) === null && (await roster.nameOf(TENANT, ADMIN)).length === 120
    && await roster.roleOf(TENANT, 'u_nobody') === null && calls.length === 1);
  clock += ROSTER_TTL_MS;
  fail = true;
  t.ok('名簿: 期限が過ぎたら読み直し、読めないときは役割なし', await roster.roleOf(TENANT, ADMIN) === null && calls.length === 2);
  fail = false;
  t.ok('名簿: 読めなかった結果は覚えない（次で読み直す）', await roster.roleOf(TENANT, ADMIN) === 'admin' && calls.length === 3);
  roster.clear();
  syncThrow = true;
  t.ok('名簿: 呼び出しが同期で投げても null（サインインしていない）で、覚えない',
    await roster.roleOf(TENANT, ADMIN) === null && calls.length === 4);
  syncThrow = false;
  t.ok('名簿: 組織の id が形に合わない・uid が無いときは読まない',
    await roster.roleOf('../x', ADMIN) === null && await roster.roleOf(null, ADMIN) === null && await roster.roleOf(TENANT, '') === null && calls.length === 4);

  // ---- 組織のクラウドのホストの名簿: 人のサインインが無いので、ホストの資格情報で POST /v1/cloud-runtime/directory を読む
  {
    const CLOUD_TENANT = '11111111-2222-4333-8444-555555555555';
    const runtime = { tenantId: CLOUD_TENANT, cloudHostId: '66666666-7777-4888-8999-aaaaaaaaaaaa', generation: 2, token: 'runtime-token-gen2' };
    const cloudCalls = [];
    let reply = { tenantId: CLOUD_TENANT, members: [{ uid: ADMIN, role: 'admin' }, { uid: OTHER, role: 'member' }] };
    const cloudRoster = createCardRoster({ readRoster: orgRosterReader(runtime, async (method, p, opts) => {
      cloudCalls.push({ method, p, opts });
      if (reply instanceof Error) throw reply;
      return reply;
    }) });
    t.ok('クラウドの名簿: ホストの資格情報（Bearer）と { tenantId, cloudHostId, generation } で読み、admin は答えられ member は断る',
      await canAnswerCard(card, { owner: false, uid: ADMIN, tenantId: CLOUD_TENANT }, () => cloudRoster.roleOf(CLOUD_TENANT, ADMIN))
      && !await canAnswerCard(card, { owner: false, uid: OTHER, tenantId: CLOUD_TENANT }, () => cloudRoster.roleOf(CLOUD_TENANT, OTHER))
      && cloudCalls.length === 1 && cloudCalls[0].method === 'POST' && cloudCalls[0].p === '/v1/cloud-runtime/directory'
      && cloudCalls[0].opts.auth === false && cloudCalls[0].opts.headers.authorization === 'Bearer runtime-token-gen2'
      && JSON.stringify(cloudCalls[0].opts.body) === JSON.stringify({ tenantId: CLOUD_TENANT, cloudHostId: runtime.cloudHostId, generation: 2 }),
      JSON.stringify(cloudCalls));
    t.ok('クラウドの名簿: 表示名は返らないので名前は null（役割は引ける）',
      await cloudRoster.nameOf(CLOUD_TENANT, ADMIN) === null && cloudCalls.length === 1);
    t.ok('クラウドの名簿: ほかの組織は Plus を呼ばずに役割なし',
      await cloudRoster.roleOf(TENANT, ADMIN) === null && cloudCalls.length === 1);
    cloudRoster.clear();
    reply = Object.assign(new Error('unauthorized'), { status: 401 });
    t.ok('クラウドの名簿: 401 は役割なしで断る', !await canAnswerCard(card, { owner: false, uid: ADMIN, tenantId: CLOUD_TENANT },
      () => cloudRoster.roleOf(CLOUD_TENANT, ADMIN)) && cloudCalls.length === 2);
    reply = { tenantId: CLOUD_TENANT, members: [{ uid: ADMIN, role: 'admin' }] };
    t.ok('クラウドの名簿: 401 は覚えず、次で読み直す', await cloudRoster.roleOf(CLOUD_TENANT, ADMIN) === 'admin' && cloudCalls.length === 3);
  }

  // ---- 画面: 答えられない人のカードと、人が答えた決着
  const thread = document.querySelector('main');
  const approvals = createHistoryApprovals();
  approvals.cards.set('p-other', { id: 'p-other' });
  approvals.cards.set('q-other', { id: 'q-other' });
  approvals.cards.set('p-mine', { id: 'p-mine' });
  const decided = [];
  let mine;
  const cards = createHistoryApprovalCards({
    approvals, historyBodies: {
      ...historyBodies(),
      permission: node => { const paint = historyBodies().permission(node); return data => { mine = data; paint(data); }; },
    },
    historyActions: { decide: async (id, choice) => { decided.push(id); return choice; }, answer: async () => {} },
    activity: { afterPermission() {}, show() {} },
    wrap: node => { const row = document.createElement('div'); row.className = 'mw'; row.append(node); return row; },
    hhmm: () => '14:13',
  });
  let other, question;
  flushSync(() => { other = cards.permissionCard({ id: 'p-other', toolName: 'Bash', title: 'git push', answerable: false, waitingOn: '佐藤 美咲' }, thread); });
  flushSync(() => { question = cards.questionCard({ id: 'q-other', kind: 'question', title: '質問', answerable: false,
    questions: [{ question: 'Which?', options: [{ label: 'A' }] }] }, thread); });
  t.ok('ほかの人のカード: 答えるボタンを出さず「〇〇の承認待ち」と答えられる人を出す',
    other.textContent.includes('佐藤 美咲 の承認待ち') && other.textContent.includes('owner・admin') && !other.querySelector('button'), other.textContent);
  t.ok('ほかの人のカード: 質問も選択肢を出さない。名前が分からなければ「ほかのメンバーの承認待ち」',
    !question.querySelector('button') && question.textContent.includes('ほかのメンバーの承認待ち'), question.textContent);
  flushSync(() => approvals.open.fold('p-other', { by: 'person', allow: true, peer: '佐藤 美咲' }));
  t.ok('ほかの人のカード: 答えられたら「〇〇が許可した · 時刻」の 1 行に畳む',
    other.textContent.includes('佐藤 美咲 が許可した · 14:13') && !other.textContent.includes('の承認待ち'), other.textContent);
  flushSync(() => approvals.open.fold('q-other', { by: 'person', allow: true, peer: '' }));
  t.ok('名前の分からない人が答えたら「ほかのメンバーが…」', question.textContent.includes('ほかのメンバーが'), question.textContent);

  flushSync(() => cards.permissionCard({ id: 'p-mine', toolName: 'Bash', input: { command: 'ls' } }, thread));
  t.ok('答えられるカード（answerable の無い今の形）は今までどおり許可・拒否を出す', typeof mine.decide === 'function' && mine.settled === undefined);
  flushSync(() => approvals.open.fold('p-mine', { by: 'person', allow: false, peer: '田中 蓮' }));
  t.ok('オーナーの画面でもメンバーが答えた決着は「〇〇が拒否した」', mine.settled?.startsWith('田中 蓮 が拒否した · 14:13'), String(mine.settled));
  t.ok('答えられないカードからは何も送らない', decided.length === 0);

  // ---- ホスト: 答える前に断る（メンバーの接続は Plus の券と 設定 › 共有 の同意が要り、ここでは作らないので、並びを読む）
  const src = await fs.readFile(path.join(ROOT, 'core/server.mjs'), 'utf8');
  const resolve = src.slice(src.indexOf('case "resolvePermission": {'));
  const refuse = resolve.indexOf("'NOT_ANSWERER'");
  t.ok('resolvePermission: 見えるかの検査の後・答えを運ぶ前（中継・決着）に、答えられる人かを確かめて NOT_ANSWERER で断る',
    refuse > 0 && refuse > resolve.indexOf('browserCanSeeCard') && refuse < resolve.indexOf('remoteDelegation.answerCard')
    && /canAnswer\(\{ requesterUid: w\.requesterUid \}, cardAnswerer\(browserScope\)\)/.test(resolve.slice(0, refuse)));
  t.ok('接続ごとのカード: 答えられない人へは answerable:false と名前だけ配り、決着の uid は名前へ直す',
    /cardForAnswerer\(card, who\)/.test(src) && /resolutionForViewer\(r, scope\)/.test(src)
    && /if \(!member && answeredBy === hostOwnerUid\(\)\) return r;/.test(src));
});
