// sessions.*・settings.*・delegation.* の中身（core/ops/）。サーバーを立てずに、純粋な部分と、偽の依存を渡した invoke で確かめる。
//   - sessions.list: 絞り込み・新しい順・ページ送り（cursor は更新時刻と id）・壊れた cursor・自動で走った会話を出さない
//   - sessions.read: messageId の前後・末尾・上限（件数・1 件の字数・合計）・見つからない発言
//   - sessions.setTitle / setStatus: AI は sessionId を省けば自分の会話・人間は省けない・見つからない会話
//   - settings.*: human-only は agent に出ない・値の既定・危険度の riskOf（広げる向きだけ guarded）
//   - delegation.*: 本文を載せない一覧・offset で読む結果
import { registry, createRegistry, defineOp } from '../../core/ops/index.mjs';
import { OpError } from '../../core/ops/registry.mjs';
import { MESSAGE_BODY_MAX, LIST_DEFAULT, LIST_MAX, READ_CHARS_DEFAULT, READ_CHARS_MAX, READ_SIDE_MAX, READ_TOTAL_MAX, decodeCursor, listRowOf, pageSessions, readWindow } from '../../core/ops/sessions.mjs';
import { settings } from '../../core/ops/settings.mjs';
import { isAutomatedOrigin } from '../../core/external-origin.mjs';
import { passesFilters } from '../../core/session-search.mjs';
import { taskRow } from '../../core/ops/delegation.mjs';
import { skillList } from '../../core/context-scan.mjs';
import { createSecretMasker } from '../../core/secret-mask.mjs';

export const name = 'ops-sessions';
export const title = '操作の一覧（会話・設定・委譲）: 一覧のページ送り・本文の範囲と上限・題と状態・設定の見え方';

const row = (id, over = {}) => ({ id, title: `会話 ${id}`, backend: 'claude', status: null, cwd: 'D:\\dev\\pleiad', lastModified: 1000, createdAt: '2026-10-01T00:00:00Z', parent: null, delegation: null, claudeAccount: 'acct', compatEndpoint: 'ep', ...over });
const msgs = (n, over = () => ({})) => Array.from({ length: n }, (_, i) => ({ uuid: `m${i}`, role: i % 2 ? 'assistant' : 'user', text: `本文 ${i}`, at: `2026-10-01T00:00:${String(i).padStart(2, '0')}Z`, ...over(i) }));
const throwsCode = (fn) => { try { fn(); return null; } catch (e) { return e instanceof OpError ? e.code : `other:${e.message}`; } };

export default async function (t) {
  // ---- 上限が定義に書いてある
  t.ok('上限: 一覧は既定 30・最大 100、本文は前後 20 件・1 件 8000 字・合計 40000 字', LIST_DEFAULT === 30 && LIST_MAX === 100 && READ_SIDE_MAX === 20 && READ_CHARS_MAX === 8000 && READ_CHARS_DEFAULT === 2000 && READ_TOTAL_MAX === 40000);
  const readOp = registry.get('sessions.read');
  const shape = readOp.input.shape;
  t.ok('入力のスキーマも上限を持つ（before・after は 20、maxChars は 8000 まで）', !shape.before.safeParse(21).success && shape.before.safeParse(20).success && !shape.maxChars.safeParse(8001).success && !shape.after.safeParse(-1).success);
  t.ok('sessions.list の limit は 100 まで', !registry.get('sessions.list').input.shape.limit.safeParse(101).success);

  // ---- 一覧: 絞り込み
  const rows = [
    row('a', { lastModified: 5000, title: 'ネイティブの検索', status: '進行中', backend: 'codex', cwd: 'D:/dev/other' }),
    row('b', { lastModified: 4000, status: '進行中' }),
    row('c', { lastModified: 3000, parent: 'b', delegation: { taskId: 't' } }),
    row('d', { lastModified: 3000, title: 'Docs の修正' }),
    row('x', { lastModified: 100, unsent: true }),
    row('e', { lastModified: 2000, cwd: 'D:\\dev\\pleiad\\sub', parent: { sessionId: 'b' } }),
  ];
  const ids = (page) => page.sessions.map((s) => s.id).join();
  t.ok('新しい順、同じ時刻は id の昇順。まだ送っていない下書きは出さない', ids(pageSessions(rows, {})) === 'a,b,c,d,e', ids(pageSessions(rows, {})));
  t.ok('total は絞った件数', pageSessions(rows, {}).total === 5 && pageSessions(rows, { status: '進行中' }).total === 2);
  t.ok('backend・状態・親・題で絞る（題は大文字小文字・全角半角を区別しない）', ids(pageSessions(rows, { backend: 'codex' })) === 'a' && ids(pageSessions(rows, { status: '進行中' })) === 'a,b'
    && ids(pageSessions(rows, { parent: 'b' })) === 'c,e' && ids(pageSessions(rows, { query: 'docs' })) === 'd' && ids(pageSessions(rows, { query: 'ＤＯＣＳ' })) === 'd');
  t.ok('状態が空の文字列なら状態の無い会話', ids(pageSessions(rows, { status: '' })) === 'c,d,e');
  t.ok('場所はそのフォルダーとその下（区切りと大文字小文字を区別しない）。前方一致で別のフォルダーを拾わない',
    ids(pageSessions(rows, { cwd: 'd:/DEV/pleiad' })) === 'b,c,d,e' && ids(pageSessions(rows, { cwd: 'D:\\dev\\plei' })) === '');
  t.ok('委譲の子を除ける', ids(pageSessions(rows, { includeDelegated: false })) === 'a,b,d,e');
  // 自動で走った会話（codex exec・claude -p）は画面の一覧と同じ判定（isAutomatedOrigin）で外し、検索の作成元の絞り込みでは今までどおり届く
  const made = [
    row('h', { lastModified: 800, origin: { by: 'external', place: 'terminal' } }),
    row('m', { lastModified: 700, origin: { by: 'automated', place: 'terminal' } }),
    row('p', { lastModified: 600 }),
  ];
  t.ok('自動で走った会話は一覧に出さず、数えない。外で作った会話・Pleiad の会話は出す', ids(pageSessions(made, {})) === 'h,p' && pageSessions(made, {}).total === 2
    && ids(pageSessions(made, { query: '会話 m' })) === '' && ids(pageSessions(made, { backend: 'claude' })) === 'h,p');
  t.ok('一覧と画面が同じ判定を使う（自動の印だけが真）', isAutomatedOrigin(made[1].origin) && !isAutomatedOrigin(made[0].origin) && !isAutomatedOrigin(undefined));
  const searchFilter = { includeDelegated: true, since: null, until: null };
  t.ok('検索（作成元の絞り込みを含む）からは、自動で走った会話も今までどおり届く', passesFilters(made[1], searchFilter) && passesFilters(made[1], { ...searchFilter, origin: 'external' })
    && !passesFilters(made[1], { ...searchFilter, origin: 'pleiad' }));
  t.ok('出す欄は決まっていて、アカウント・接続先・下書きなどは出さない', Object.keys(listRowOf(rows[0])).join() === 'id,title,backend,status,cwd,parent,delegated,lastModified,createdAt');

  // ---- 一覧: ページ送り
  const many = Array.from({ length: 7 }, (_, i) => row(`s${i}`, { lastModified: 9000 - Math.floor(i / 2) * 10 }));
  const p1 = pageSessions(many, { limit: 3 });
  const p2 = pageSessions(many, { limit: 3, cursor: p1.next });
  const p3 = pageSessions(many, { limit: 3, cursor: p2.next });
  t.ok('cursor で続きから返し、全部をちょうど 1 回ずつ読める（時刻が同じ会話をまたいでも）',
    ids(p1) === 's0,s1,s2' && ids(p2) === 's3,s4,s5' && ids(p3) === 's6' && p3.next === null && p1.total === 7, [ids(p1), ids(p2), ids(p3)].join(' | '));
  const grown = [row('s9', { lastModified: 9999 }), ...many];
  t.ok('間に会話が増えても、続きは重複しない（cursor は位置ではなく更新時刻と id）', ids(pageSessions(grown, { limit: 3, cursor: p1.next })) === 's3,s4,s5');
  t.ok('最後の行を超える cursor は空', pageSessions(many, { cursor: encode('s6', many) }).sessions.length === 0);
  t.ok('壊れた cursor は INVALID', throwsCode(() => pageSessions(many, { cursor: 'zzz' })) === 'INVALID' && decodeCursor('zzz') === null && decodeCursor(Buffer.from('[1]').toString('base64url')) === null);

  // ---- 本文: 範囲
  const all = msgs(30);
  const mid = readWindow(all, { messageId: 'm10', before: 2, after: 3 });
  t.ok('messageId の前後だけを返し、位置と全体の数・続きの有無を添える', mid.messages.map((m) => m.uuid).join() === 'm8,m9,m10,m11,m12,m13' && mid.total === 30 && mid.from === 8 && mid.to === 13 && mid.hasMoreBefore && mid.hasMoreAfter);
  const tail = readWindow(all, {});
  t.ok('messageId を省くと末尾を中心にする（既定は前 4 件）', tail.messages.map((m) => m.uuid).join() === 'm25,m26,m27,m28,m29' && !tail.hasMoreAfter && tail.hasMoreBefore);
  t.ok('先頭・末尾を超えない', readWindow(all, { messageId: 'm0', before: 5, after: 1 }).messages.length === 2 && !readWindow(all, { messageId: 'm0' }).hasMoreBefore);
  t.ok('見つからない発言は MESSAGE_NOT_FOUND', throwsCode(() => readWindow(all, { messageId: 'nope' })) === 'MESSAGE_NOT_FOUND');
  t.ok('空の会話は空', readWindow([], {}).messages.length === 0 && readWindow([], {}).total === 0);
  t.ok('人とエージェントの発言だけ（システムの行・ツールの行は数えない）', readWindow([{ uuid: 's', role: 'system', text: 'x' }, ...msgs(2)], {}).total === 2);
  const withTools = readWindow(msgs(2, (i) => (i === 1 ? { toolCalls: [{ name: 'Read' }, { name: 'Grep' }] } : {})), {});
  t.ok('ツールは名前だけ載せる（入力・結果は載せない）', withTools.messages[1].tools.join() === 'Read,Grep' && !JSON.stringify(withTools).includes('input'));

  // ---- 本文: 上限
  const long = msgs(3, () => ({ text: 'あ'.repeat(5000) }));
  const cut = readWindow(long, { maxChars: 100 });
  t.ok('1 件は maxChars 字で切り、切ったことを truncated で知らせる', cut.messages.every((m) => m.text.length === 100 && m.truncated === true));
  const fits = readWindow(msgs(2), { maxChars: 100 });
  t.ok('収まるものは truncated: false', fits.messages.every((m) => m.truncated === false));
  const big = readWindow(msgs(30, () => ({ text: 'x'.repeat(8000) })), { messageId: 'm0', after: 20, maxChars: 8000 });
  const total = big.messages.reduce((n, m) => n + m.text.length, 0);
  t.ok('返り全体の本文は 40000 字まで。超えた分は返さず hasMoreAfter で知らせる', total <= READ_TOTAL_MAX && big.messages.length === 5 && big.hasMoreAfter === true && big.to === 4, `${total} 字・${big.messages.length} 件`);
  const aggregateSecret = 'x'.repeat(8) + '-aggregate-' + 'a'.repeat(24);
  const aggregateMasker = createSecretMasker();
  aggregateMasker.set([aggregateSecret]);
  const aggregateMessages = [
    ...Array.from({ length: 5 }, (_, i) => ({ uuid: `a${i}`, role: 'assistant', text: 'q'.repeat(7000), at: null })),
    { uuid: 'a5', role: 'assistant', text: 'q'.repeat(4990) + aggregateSecret + ' tail more', at: null },
  ];
  const aggregateCut = JSON.stringify(readWindow(aggregateMessages, { messageId: 'a5', before: 5, after: 0, maxChars: 8000, masker: aggregateMasker }));
  t.ok('合計の上限で切る前にも伏せ、値の前半・後半を残さない', aggregateCut.includes('*** tail m') && !aggregateCut.includes(aggregateSecret.slice(0, 8)) && !aggregateCut.includes(aggregateSecret.slice(-8)), aggregateCut.slice(-200));

  // ---- invoke: 偽の依存（会話の本体はサーバーが渡す）
  const human = { by: 'human', via: 'ui', local: true };
  const agent = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
  const calls = [];
  const sessionsDep = {
    list: async () => rows,
    get: async (id) => (id === 'a' || id === 'me' ? { row: row(id, { mode: 'default', model: 'smart', effort: '' }), children: ['c'], history: Array.from({ length: 12 }, (_, i) => ({ at: `2026-10-0${1 + (i % 9)}T00:00:00Z`, by: i === 11 ? 'agent' : 'human', ...(i === 11 ? { via: 'mcp', bySession: 'me' } : {}), field: 'title', from: `t${i}`, to: `t${i + 1}`, reason: null })) } : null),
    read: async (id) => (id === 'a' ? all : null),
    messageBody: async (id, messageId) => (id !== 'a' ? null : { message: all.find((m) => m.uuid === messageId) ?? (messageId === 'big' ? { uuid: 'big', role: 'assistant', text: 'あ'.repeat(MESSAGE_BODY_MAX + 5), at: null } : null), presents: [{ kind: 'visualization', i: 0 }] }),
    setTitle: async (id, title, opts) => { calls.push(['title', id, title, opts]); },
    setStatus: async (id, status, opts) => { calls.push(['status', id, status, opts]); return ['k']; },
  };
  const audits = [];
  const deps = { locale: 'ja', sessions: sessionsDep, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: (entry) => audits.push(entry) };
  const run = (p, id, args) => registry.invoke(p, id, args, deps);

  const list = await run(agent('me'), 'sessions.list', { limit: 2 });
  t.ok('sessions.list は件数・行・next を返す', list.ok && list.result.sessions.length === 2 && list.result.total === 5 && typeof list.result.next === 'string');
  const bad = await run(agent('me'), 'sessions.list', { cursor: 'zzz' });
  t.ok('壊れた cursor は INVALID（文は辞書から）', !bad.ok && bad.code === 'INVALID' && /cursor/.test(bad.error), bad.error);
  const got = await run(agent('me'), 'sessions.get', { sessionId: 'a' });
  t.ok('sessions.get はメタ・子・最近の変更（新しい方から 10 件）を返し、変えた主体と口と会話を残す', got.ok && got.result.children.join() === 'c' && got.result.changes.length === 10
    && got.result.changes[0].by === 'agent' && got.result.changes[0].via === 'mcp' && got.result.changes[0].bySession === 'me' && got.result.mode === 'default', JSON.stringify(got.result?.changes?.[0]));
  // 画面（人）には一覧の行と同じ欄（次のターンの予約・自動選択）も添える。ほかのホストの開いている会話の入力欄は、この 1 行だけをそのホストから読む
  const withNext = { nextSettings: { backend: 'codex', model: 'gpt' }, autoPick: { on: true } };
  const getDeps = { ...deps, sessions: { ...sessionsDep, get: async (id) => (id === 'a' ? { row: row(id, { mode: 'plan', model: 'smart', effort: 'high', ...withNext }), children: [], history: [] } : null) } };
  const uiGot = await registry.invoke(human, 'sessions.get', { sessionId: 'a' }, getDeps);
  t.ok('画面（人）の sessions.get は、その会話の設定（予約・自動選択・モード・モデル・エフォート）も返す', uiGot.ok && uiGot.result.nextSettings?.backend === 'codex'
    && uiGot.result.autoPick?.on === true && uiGot.result.mode === 'plan' && uiGot.result.model === 'smart' && uiGot.result.effort === 'high' && uiGot.result.backend === 'claude', JSON.stringify(uiGot.result));
  const aiGot = await registry.invoke(agent('me'), 'sessions.get', { sessionId: 'a' }, getDeps);
  t.ok('AI の sessions.get の形は今までどおり（予約・接続先などを出さない）', aiGot.ok && !('nextSettings' in aiGot.result) && !('autoPick' in aiGot.result) && !('claudeAccount' in aiGot.result)
    && Object.keys(aiGot.result).join() === 'id,title,backend,status,cwd,parent,delegated,lastModified,createdAt,mode,model,effort,children,changes', Object.keys(aiGot.result).join());
  const miss = await run(human, 'sessions.get', { sessionId: 'nope' });
  t.ok('無い会話は SESSION_NOT_FOUND', !miss.ok && miss.code === 'SESSION_NOT_FOUND' && miss.error.includes('nope'));
  const read = await run(human, 'sessions.read', { sessionId: 'a', messageId: 'm5', before: 1, after: 1 });
  t.ok('sessions.read は範囲を返す', read.ok && read.result.messages.map((m) => m.uuid).join() === 'm4,m5,m6' && read.result.sessionId === 'a');
  t.ok('sessions.read の無い会話は SESSION_NOT_FOUND、無い発言は MESSAGE_NOT_FOUND', (await run(human, 'sessions.read', { sessionId: 'z' })).code === 'SESSION_NOT_FOUND'
    && (await run(human, 'sessions.read', { sessionId: 'a', messageId: 'zz' })).code === 'MESSAGE_NOT_FOUND');
  t.ok('上限を超える入力は INVALID', (await run(human, 'sessions.read', { sessionId: 'a', after: 99 })).code === 'INVALID');
  const body = await run(human, 'sessions.messageBody', { sessionId: 'a', messageId: 'm5' });
  t.ok('sessions.messageBody は 1 件の全文と提示（図）を返す', body.ok && body.result.uuid === 'm5' && body.result.truncated === false && body.result.presents.length === 1, JSON.stringify(body.result));
  const huge = await run(human, 'sessions.messageBody', { sessionId: 'a', messageId: 'big' });
  t.ok('異常に大きい発言だけ上限で切り、切ったと知らせる', huge.ok && huge.result.text.length === MESSAGE_BODY_MAX && huge.result.truncated === true);
  t.ok('messageBody の無い会話・無い発言は SESSION_NOT_FOUND・MESSAGE_NOT_FOUND', (await run(human, 'sessions.messageBody', { sessionId: 'z', messageId: 'm5' })).code === 'SESSION_NOT_FOUND'
    && (await run(human, 'sessions.messageBody', { sessionId: 'a', messageId: 'zz' })).code === 'MESSAGE_NOT_FOUND');
  t.ok('messageBody は画面だけの操作（AI・CLI の口には出さない）', !registry.ops.find((o) => o.id === 'sessions.messageBody').surfaces.mcp && !registry.ops.find((o) => o.id === 'sessions.messageBody').surfaces.cli);

  const own = await run(agent('me'), 'sessions.setTitle', { title: '  新しい題  ', reason: '整理' });
  t.ok('AI は sessionId を省けば自分の会話の題を変える（前後の空白は削る）', own.ok && own.result.sessionId === 'me' && own.result.title === '新しい題' && calls[0].join('|').startsWith('title|me|新しい題'), JSON.stringify(calls[0]));
  t.ok('変えた主体（actor）が本体へ渡る（by・via・会話）', calls[0][3].actor.by === 'agent' && calls[0][3].actor.via === 'mcp' && calls[0][3].actor.sessionId === 'me' && calls[0][3].reason === '整理');
  const other = await run(agent('me'), 'sessions.setTitle', { sessionId: 'a', title: '別の会話' });
  const audit = audits.at(-1);
  t.ok('別の会話のタイトルを変えると依頼元の会話 ID と操作経路を監査に残す',
    other.ok && calls[1][1] === 'a' && audit?.op === 'sessions.setTitle'
    && audit.actor.sessionId === 'me' && audit.actor.via === 'mcp' && audit.actor.by === 'agent');
  const needId = await run(human, 'sessions.setTitle', { title: 'x' });
  t.ok('人間（画面）は sessionId を省けない', !needId.ok && needId.code === 'INVALID');
  t.ok('束縛されない CLI も省けない', (await run({ by: 'agent', via: 'cli' }, 'sessions.setStatus', { status: 'x' })).code === 'INVALID');
  t.ok('空の題・長すぎる題は INVALID', (await run(human, 'sessions.setTitle', { sessionId: 'a', title: '   ' })).code === 'INVALID' && (await run(human, 'sessions.setTitle', { sessionId: 'a', title: 'x'.repeat(201) })).code === 'INVALID');
  t.ok('無い会話は SESSION_NOT_FOUND で、書かない', (await run(human, 'sessions.setTitle', { sessionId: 'nope', title: 'x' })).code === 'SESSION_NOT_FOUND' && calls.length === 2);
  const st = await run(agent('me'), 'sessions.setStatus', { sessionId: 'a', status: '完了', alone: true });
  t.ok('sessions.setStatus は移した会話の id を返す', st.ok && st.result.moved.join() === 'k' && calls[2][3].alone === true);
  const ro = await registry.invoke(agent('me'), 'sessions.setTitle', { title: 'x' }, { ...deps, modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }) });
  t.ok('読み取り専用の会話の AI は題を変えられない（READ_ONLY_MODE）。読むのは通る', ro.code === 'READ_ONLY_MODE'
    && (await registry.invoke(agent('me'), 'sessions.list', {}, { ...deps, modeOf: async () => ({ scope: 'readonly', autonomy: 'ask' }) })).ok);

  // ---- 共通の返り口と、会話の文を切る操作
  const value = 'fabricated-value-for-reading-tests';
  const mask = createSecretMasker();
  mask.set([value]);
  const heading = { title: value };
  const front = 'm'.repeat(80) + value + ' end';
  const workDeps = { ...deps, secretMaskForActor: async () => mask,
    sessions: { ...sessionsDep, list: async () => [row('a', heading)], get: async () => ({ row: row('a', heading) }),
      read: async () => [{ role: 'assistant', text: front }] },
    sessionWork: {
      background: async () => ({ task: { output: 'start' + value + 'o'.repeat(80), command: 'x'.repeat(101) } }),
      backgroundTasks: async () => [{ ...heading, command: value }],
      subagents: async () => [{ agentId: 'sub', description: value }],
      readSubagent: async () => ({ agentId: 'sub', sessionId: 'a', prompt: front, messages: [{ role: 'assistant', text: front }] }),
    },
    channels: { get: async () => heading, threadIndex: async () => ({ threads: [heading] }), read: async () => ({ posts: [{ text: value }] }) },
    delegation: { get: () => ({ taskId: 't', result: value }), instructions: () => ({ taskId: 't', instructions: [{ text: 'i'.repeat(990) + value }] }) },
    conversations: { outbox: async () => [{ args: { text: 'p'.repeat(480) + value } }, { args: { prompt: 'p'.repeat(499) + value } }] },
  };
  const readAsAgent = (id, args) => registry.invoke(agent('me'), id, args, workDeps).then(r => r.result);
  const fresh = createRegistry({ ops: [defineOp({ ...readOp, id: 'example.read', summary: 'agent:ops.example.read.summary',
    handler: () => ({ nested: [heading] }) })] });
  {
    const failing = error => fresh.invoke(agent('me'), 'example.read', { sessionId: 'a' },
      { ...workDeps, narrow: () => { throw error; } });
    const expected = new OpError('INVALID', value);
    const broken = createRegistry({ ops: [defineOp({ ...readOp, handler: () => { throw expected; } })] });
    const reject = p => broken.invoke(p, 'sessions.read', { sessionId: 'a' }, workDeps);
    t.ok('操作の失敗にも読み手の伏せ字を適用する', (await reject(agent('me'))).error === '***' && (await reject(human)).error === value);
    t.ok('操作の範囲を決めるときの文も伏せる', (await failing(expected)).error === '***');
    const risky = createRegistry({ ops: [defineOp({ ...readOp, riskOf: () => { throw expected; }, confirm: () => '' })] });
    const risk = await risky.invoke(agent('me'), 'sessions.read', { sessionId: 'a' }, workDeps);
    t.ok('危険度の判定にも同じ伏せ字を適用する', risk.error === '***');
    const unexpected = Object.assign(new TypeError(value), { code: 'TEST' });
    const crash = createRegistry({ ops: [defineOp({ ...readOp, handler: () => { throw unexpected; } })] });
    const caught = await crash.invoke(agent('me'), 'sessions.read', { sessionId: 'a' }, workDeps).catch(e => e);
    t.ok('例外の型と発生場所を保つ', caught instanceof TypeError && caught.code === 'TEST' && caught.message === '***'
      && caught.stack.includes('ops-sessions.mjs') && unexpected.message === value);

    const prefix = 'x'.repeat(85), suffix = 'z'.repeat(7985);
    const body = prefix + value, shownBody = prefix + '***';
    const ctx = { principal: agent('me'), actor: agent('me'), secretMask: mask,
      git: { diff: () => ({ diff: { hunks: [{ header: body }] } }) },
      context: { session: () => ({ report: { entries: [{ content: body }] } }), pleiadSkills: () => ({ body }),
        diff: () => ({ files: [{ before: body, after: body + prefix }] }) },
      agents: { list: () => [{ description: prefix + body }], modes: () => ({ modes: { a: { note: prefix + body } } }) },
    };
    const handle = (id, args = {}) => registry.get(id).handler(ctx, { maxChars: 100, ...args });
    const shell = output => registry.get('shell.run').handler(
      { ...ctx, shell: { run: () => ({ runId: 'r' }), wait: () => output } }, { command: 'test' });
    const invalid = await registry.getSetting('effort').normalize(ctx, 'q'.repeat(25) + value).catch(e => e);
    t.ok('設定の入力を説明する文も伏せる', invalid instanceof OpError && invalid.message.includes('***'));
    const streams = await shell({ stdout: value + suffix, stderr: 'passed-example' + value + suffix });
    t.ok('シェルの出力は伏せた後の末尾を返す', streams.stdout === '***' + suffix && streams.stderr === ('passed-example***' + suffix).slice(-8000) && streams.truncated);
    const small = await shell({ stdout: value + suffix, stderr: 'passed-example' });
    t.ok('シェルの字数は読み手に見える文で数える', !small.truncated && small.stderr === 'passed-example');
    const limited = await shell({ stdout: prefix + value.slice(0, 12), truncated: true });
    t.ok('シェルの出力上限も反映する', limited.truncated && limited.stdout === shownBody);
    const { diff } = await handle('git.diff', { path: 'example' });
    t.ok('差分の字数は伏せた後に数える', diff.patch === shownBody && !diff.truncated);
    const part = value.slice(0, 12);
    ctx.git.commit = ({ hash }) => ({ commit: { body: prefix + part, bodyTruncated: hash === 'long' } });
    t.ok('コミット本文の上限と読み手の範囲', (await handle('git.commit', { hash: 'long' })).commit.body === shownBody
      && (await handle('git.commit', { hash: 'short' })).commit.body === prefix + part);
    const lead = 'w'.repeat(600 - part.length);
    const side = { segments: [{ text: lead + part.slice(0, 5), common: true }, { text: part.slice(5) + '…', common: false }] };
    ctx.context.findings = () => ({ duplicates: [{ sides: [side] }], missing: [] });
    const findings = await handle('context.findings', { cwd: '.', backend: 'fake' });
    t.ok('指示ファイルの引用の省略記号を保つ', findings.duplicates[0].sides[0].segments.map(s => s.text).join('') === lead + '***…'
      && side.segments[1].text === part.slice(5) + '…');
    ctx.context.skills = (_dir, _agent, options) => skillList({ entries: [
      { kind: 'skill', status: 'candidate', name: 'example', content: 's'.repeat(105) + value },
    ] }, options?.masker);
    const skills = await handle('context.skills', { cwd: '.', backend: 'fake' });
    t.ok('スキルの説明の字数は伏せた後に数える', skills.skills[0].description === 's'.repeat(105) + '***');
    ctx.sessions = { get: () => ({ row: row('a'), history: [{ field: 'setting', to: { value: prefix + part + '…' } }] }) };
    const changes = await handle('sessions.get', { sessionId: 'a' });
    t.ok('設定の変更履歴の省略記号を保つ', changes.changes[0].to.value === shownBody + '…');
    const entry = (await handle('context.session')).report.entries[0];
    const skill = await handle('context.pleiadSkills');
    const file = (await handle('context.diff')).files[0];
    t.ok('文脈の本文とスキルの字数', entry.content === shownBody && !entry.truncated && skill.body === shownBody && !skill.truncated);
    t.ok('文脈の変更前と変更後の字数', file.before === shownBody && file.after === (shownBody + prefix).slice(0, 100) && file.truncated);
    t.ok('エージェントの説明と選択肢の注記', (await handle('agents.list')).agents[0].description === prefix + shownBody
      && (await handle('agents.modes')).modes[0].note === prefix + shownBody);
  }
  const sample = p => fresh.invoke(p, 'example.read', { sessionId: 'a' }, workDeps);
  t.ok('新しい読み取りにも共通の伏せ字を適用し、画面は送信時に任せる',
    (await sample(agent('me'))).result.nested[0].title === '***' && (await sample(human)).result.nested[0].title === value);
  for (const [id, args] of [
    ['sessions.list', {}], ['sessions.get', { sessionId: 'a' }], ['sessions.subagents', { sessionId: 'a' }],
    ['channels.get', { channelId: 'c' }], ['channels.threads', {}], ['delegation.status', { taskId: 't' }],
  ]) {
    const shown = JSON.stringify(await readAsAgent(id, args));
    t.ok(id + ' に共通の伏せ字を適用する', shown?.includes('***') && !shown.includes(value), shown);
  }
  const backgroundList = await readAsAgent('sessions.background', { sessionId: 'a' });
  t.ok('裏の作業一覧の題とコマンド', backgroundList.tasks[0].title === '***' && backgroundList.tasks[0].command === '***');
  const bg = await readAsAgent('sessions.background', { sessionId: 'a', taskId: 'b1', maxChars: 100 });
  t.ok('裏の作業の出力は伏せた後の末尾を返す', bg.task.output === 'start***' + 'o'.repeat(80) && bg.task.command.length === 100 && bg.task.truncated);
  const sub = await readAsAgent('sessions.readSubagent', { sessionId: 'a', agentId: 'sub', maxChars: 100 });
  const expected = 'm'.repeat(80) + '*** end';
  t.ok('子の依頼と発言は伏せた後の字数で返す', sub.prompt === expected && sub.messages[0].text === expected && !sub.messages[0].truncated);
  const pending = await readAsAgent('sessions.listMessages', { sessionId: 'a' });
  t.ok('送信待ちの本文は伏せた後の字数で返す', pending.messages[0].text === 'p'.repeat(480) + '***' && !pending.messages[0].truncated
    && pending.messages[1].text === 'p'.repeat(499) + '*' && pending.messages[1].truncated);
  const instructions = await readAsAgent('delegation.instructions', { taskId: 't' });
  t.ok('委譲の指示は伏せた後の字数で返す', instructions.instructions[0].text === 'i'.repeat(990) + '***' && !instructions.instructions[0].truncated);
  const voice = (id, args) => registry.invoke(human, id, args, { ...workDeps, secretMask: mask }).then(r => r.result);
  t.ok('音声入力の会話と投稿は読み取り時に伏せる',
    (await voice('sessions.read', { sessionId: 'a', maxChars: 100 })).messages[0].text === expected
    && (await voice('channels.read', { channelId: 'c' })).posts[0].text === '***');

  // ---- 設定
  const prefs = { chromeIdleCloseMinutes: 37, memoryLearnAt: '03:30', agentSitePermissions: [{ origin: 'https://a.example', mode: 'always', token: 'SECRET-X' }], mode: 'bypass' };
  const sdeps = { locale: 'ja', prefs: async () => prefs, compactionSettings: () => ({ enabled: false, minTokens: 200000 }) };
  const listed = (await registry.invoke(agent(undefined), 'settings.list', {}, sdeps)).result.settings.map((s) => s.key);
  const legacyKeys = ['memoryLearnBackend', 'memoryLearnAt', 'memoryLearnPaused', 'memoryAutoLearn'];
  const humanListed = (await registry.invoke(human, 'settings.list', {}, sdeps)).result.settings.map((s) => s.key);
  t.ok('settings.list は agent に承認モードと旧全体設定を出さない', !listed.includes('mode') && legacyKeys.every((key) => !listed.includes(key))
    && listed.includes('chromeIdleCloseMinutes') && listed.includes('compaction.auto'));
  t.ok('settings.list は human に承認モードと記憶の学習時刻を出す', humanListed.includes('mode') && humanListed.includes('memoryLearnAt'));

  t.ok('settings.list は prefix で絞る', (await registry.invoke(human, 'settings.list', { prefix: 'compaction.' }, sdeps)).result.settings.map((s) => s.key).join() === 'compaction.auto');
  const hidden = await registry.invoke(agent(undefined), 'settings.get', { key: 'mode' }, sdeps);
  const unknownKey = await registry.invoke(agent(undefined), 'settings.get', { key: 'nothing' }, sdeps);
  t.ok('agent が human-only の設定を引くと、無い設定と同じ SETTING_NOT_FOUND', hidden.code === 'SETTING_NOT_FOUND' && unknownKey.code === 'SETTING_NOT_FOUND' && hidden.error.replace('mode', 'X') === unknownKey.error.replace('nothing', 'X'));
  t.ok('human は承認モードの既定を読める', (await registry.invoke(human, 'settings.get', { key: 'mode' }, sdeps)).result.value === 'bypass');
  for (const key of legacyKeys) {
    const legacy = await registry.invoke(agent(undefined), 'settings.get', { key }, sdeps);
    t.ok('agent が旧全体設定 ' + key + ' を引くと、無い設定と同じ SETTING_NOT_FOUND', legacy.code === 'SETTING_NOT_FOUND' && legacy.error.replace(key, 'X') === unknownKey.error.replace('nothing', 'X'));
  }
  const learnAt = await registry.invoke(human, 'settings.get', { key: 'memoryLearnAt' }, sdeps);
  t.ok('human は記憶の学習時刻の現在値と既定値を読める', learnAt.ok && learnAt.result.value === '03:30' && learnAt.result.default === '02:00');
  const got1 = await registry.invoke(agent(undefined), 'settings.get', { key: 'chromeIdleCloseMinutes' }, sdeps);
  t.ok('settings.get は現在値・既定値・危険度・読むだけか（書ける設定は false）を返す', got1.ok && got1.result.value === 37 && got1.result.default === 1440 && got1.result.risk === 'write' && got1.result.readOnly === false);
  t.ok('未設定は既定値を返す', (await registry.invoke(agent(undefined), 'settings.get', { key: 'locale' }, sdeps)).result.value === 'auto');
  t.ok('モジュールが持つ値（自動圧縮）はその値を返す', (await registry.invoke(agent(undefined), 'settings.get', { key: 'compaction.auto' }, sdeps)).result.value.minTokens === 200000);
  const masked = await registry.invoke(agent(undefined), 'settings.get', { key: 'agentSitePermissions' }, sdeps);
  t.ok('秘密らしい名前の欄は伏せて返す（最後の網）', !JSON.stringify(masked.result).includes('SECRET-X') && masked.result.value[0].token === '••••');
  const sch = await registry.invoke(agent(undefined), 'settings.schema', { key: 'locale' }, sdeps);
  t.ok('settings.schema は JSON Schema と既定値を返す', sch.result.settings[0].schema.enum.join() === 'auto,ja,en' && sch.result.settings[0].default === 'auto');
  const schemaKeys = (await registry.invoke(agent(undefined), 'settings.schema', {}, sdeps)).result.settings.map((s) => s.key);
  const visibleKeys = settings.filter((s) => s.risk !== 'human-only' && !s.agentHidden).map((s) => s.key);
  t.ok('settings.schema は key を省くと agent に見える設定を全て返す', schemaKeys.sort().join() === visibleKeys.sort().join());

  // 広げる向きだけ guarded（settings.set の規則。書く側の検査は ops-settings）
  const def = (key) => registry.getSetting(key);
  t.ok('確認を切る向きは guarded、付ける向きは write（confirmAgentSites・confirmExternalLoads）', ['confirmAgentSites', 'confirmExternalLoads'].every((k) => def(k).riskOf(true, false) === 'guarded' && def(k).riskOf(false, true) === 'write' && def(k).riskOf(true, true) === 'write'));
  t.ok('computer use は有効にする・全アプリを許可する・常に許可を足す向きだけ guarded', def('computerUse').riskOf({ enabled: false }, { enabled: true }) === 'guarded'
    && def('computerUse').riskOf({}, { allowAllApps: true }) === 'guarded' && def('computerUse').riskOf({ alwaysAllowed: [] }, { alwaysAllowed: [{ id: 'x' }] }) === 'guarded'
    && def('computerUse').riskOf({ enabled: true }, { enabled: false }) === 'write' && def('computerUse').riskOf({ alwaysAllowed: [{ id: 'x' }] }, { alwaysAllowed: [] }) === 'write');
  t.ok('承認モードとアカウントは human-only。秘密を持つものは設定に無い', def('mode').risk === 'human-only' && def('claudeAccount').risk === 'human-only' && !settings.some((s) => /key|token|secret|password/i.test(s.key)));
  t.ok('書ける設定は、内部だけが更新する表などを除いて全部', settings.filter((s) => s.readOnly).map((s) => s.key).sort().join() === 'repoDefaults');

  // ---- 委譲
  const tasks = [
    { taskId: 't1', title: '調査', status: 'running', backend: 'codex', model: 'm', cwd: '/x', parentSessionId: 'p', sessionId: 'c1', createdAt: 10, updatedAt: 20, result: 'long result', queue: [{ text: 'secret prompt' }], instructions: [], context: 'ctx', routing: { kind: 'investigate', mode: 'auto', target: { backend: 'codex', model: 'm', account: 'acct' } } },
    { taskId: 't2', status: 'completed', parentSessionId: 'q', createdAt: 30 },
    { taskId: 't3', status: 'completed', parentSessionId: 'p', createdAt: 20 },
  ];
  const ddeps = { locale: 'ja', delegation: { list: (owner) => tasks.filter((r) => !owner || r.parentSessionId === owner), get: (id, offset) => { const r = tasks.find((x) => x.taskId === id); return r ? { ...r, result: (r.result ?? '').slice(offset), resultOffset: offset, resultLength: (r.result ?? '').length, nextOffset: null } : null; } } };
  const dl = await registry.invoke(agent('me'), 'delegation.tasks', { status: 'completed' }, ddeps);
  t.ok('delegation.tasks は新しい順で、状態・依頼元で絞れる', dl.result.tasks.map((x) => x.taskId).join() === 't2,t3' && (await registry.invoke(agent('me'), 'delegation.tasks', { parentSessionId: 'p' }, ddeps)).result.total === 2);
  const row1 = (await registry.invoke(agent('me'), 'delegation.tasks', { parentSessionId: 'p', limit: 1 }, ddeps)).result.tasks[0];
  t.ok('一覧の行は依頼・結果・コンテキストを載せず、振り分けの要約だけ（アカウントは載せない）', row1.taskId === 't3' && !('result' in row1) && !('queue' in row1) && taskRow(tasks[0]).routing.backend === 'codex' && !JSON.stringify(taskRow(tasks[0])).includes('acct') && !JSON.stringify(taskRow(tasks[0])).includes('secret prompt'));
  const ds = await registry.invoke(human, 'delegation.status', { taskId: 't1', offset: 5 }, ddeps);
  t.ok('delegation.status は結果を offset から返す', ds.ok && ds.result.result === 'result' && ds.result.resultOffset === 5 && ds.result.resultLength === 11);
  t.ok('無いタスクは TASK_NOT_FOUND', (await registry.invoke(human, 'delegation.status', { taskId: 'zz' }, ddeps)).code === 'TASK_NOT_FOUND');

  // ---- 一覧: どの口に出すか
  const direct = registry.list({ by: 'agent', via: 'mcp' }).filter((o) => o.surfaces.mcp === 'direct').map((o) => o.id).filter((id) => id !== 'sessions.search').sort().join();
  t.ok('MCP に直に出す操作は 会話の取得・本文・設定の読み書き（検索 sessions.search は別の定義）', direct === 'sessions.get,sessions.read,settings.get,settings.set', direct);
}

function encode(id, rows) {
  const r = rows.find((x) => x.id === id);
  return Buffer.from(JSON.stringify([r.lastModified, r.id])).toString('base64url');
}
