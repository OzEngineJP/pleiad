// bot が「ほかのスレッド・DM で進めている自分の作業」を毎ターンの末尾で受け取る一覧（core/bots/other-threads.mjs）。
// 材料の集め方（collectRows）・文と差分（otherThreadsContext）・ToDo の数え方（turnCounts）と、todos.list { botId: 'self' } を確かめる。
// dispatch への組み込み（1 ターン目に付く・2 ターン目は付かない・圧縮の後は全部）は bot-dispatch の G で、fake バックエンドのサーバー越しに確かめている。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTodos } from '../../core/todos.mjs';
import { registry } from '../../core/ops/index.mjs';
import { OTHER_THREADS_TOKENS, OTHER_THREADS_WINDOW_MS, collectRows, otherThreadsContext, turnCounts } from '../../core/bots/other-threads.mjs';

export const name = 'bot-other-threads';
export const title = 'ほかのスレッドの自分の作業: 2 スレッド＋DM の行・作業中は予算を超えても全部・溢れは「ほかに n 件」・2 回目は差分だけ・古い待機は載せない・todos.list { botId: self }';

const MIN = 60_000;
const HOUR = 3_600_000;

export default async function (t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-other-threads-'));
  try {
    // ---- 数え方（follow-ups.mjs の turnOf と同じ 4 つ）
    const counts = turnCounts([
      { status: 'doing' }, { status: 'todo' }, { status: 'done' },
      { status: 'todo', humanWaiting: true },
      { status: 'todo', taskId: 'task_1' }, { status: 'todo', taskId: 'task_2', taskIssue: 'failed' },
      { status: 'todo', followUp: { wakeOn: { at: 1 } } },
      { status: 'todo', followUp: { status: 'expired' } },
    ]);
    t.ok('turnCounts: 完了・期限切れは数えない／自分 3（問題のある子も自分の番）・人 1・子 1・時刻 1', JSON.stringify(counts) === JSON.stringify({ own: 3, human: 1, task: 1, time: 1 }), JSON.stringify(counts));

    // ---- 材料（実物の ToDo の保管 + 索引・会話の表の代わり）
    const now = 1_800_000_000_000;
    const todos = createTodos({ dataDir: dir, now: () => now });
    const by = { kind: 'user' };
    const sess = (id) => ({ kind: 'session', id });
    todos.add(sess('s_a'), { entries: [{ text: 'API の型を直す', status: 'doing' }, { text: '試験を足す' }], by });
    todos.add(sess('s_b'), { entries: [{ text: 'ログを読む' }], by });
    todos.add(sess('s_dm'), { entries: [{ text: '朝の要約を書く', status: 'doing' }], by });

    const bot = { id: 'b1', name: 'Owl', icon: '🦉' };
    const threads = [
      { channelId: 'c_dev', threadId: 'p_a', sessions: { b1: 's_a' } },
      { channelId: 'c_ops', threadId: 'p_b', sessions: { b1: 's_b', b2: 's_x' } },
      { channelId: 'c_ops', threadId: 'p_old', sessions: { b1: 's_old' } },
      { channelId: 'c_dev', threadId: 'p_cur', sessions: { b1: 's_cur' } },
      { channelId: 'c_dev', threadId: 'p_other', sessions: { b2: 's_y' } },
      { channelId: 'c_dm', threadId: 'p_dm', sessions: { b1: 's_dm' } },
    ];
    const index = {
      c_dev: [
        { threadId: 'p_a', title: '型の見直し', lastAt: now - 1 * MIN, state: 'idle', live: { b1: 'working' } },
        { threadId: 'p_cur', title: '今のスレッド', lastAt: now, state: 'idle', live: {} },
      ],
      c_ops: [
        { threadId: 'p_b', title: '障害の振り返り', lastAt: now - 2 * HOUR, state: 'idle', live: {} },
        { threadId: 'p_old', title: '古い話', lastAt: now - OTHER_THREADS_WINDOW_MS - HOUR, state: 'idle', live: {} },
      ],
    };
    index.c_dm = [{ threadId: 'p_dm', title: '朝の要約', lastAt: now - 10 * MIN, state: 'idle', live: {} }];
    const channels = {
      threads: { list: async () => threads },
      get: async ({ channelId }) => (channelId === 'c_dm' ? { id: channelId, name: 'Owl', kind: 'dm', botId: 'b1' } : { id: channelId, name: { c_dev: 'dev', c_ops: 'ops' }[channelId], kind: 'channel' }),
      threadIndex: async ({ channelId }) => ({ threads: index[channelId] }),
    };
    const metas = {
      s_a: { title: '🦉 Owl · #dev › 型の見直し', cwd: 'D:/work/app', lastModified: now - MIN },
      s_b: { title: '🦉 Owl · #ops › 障害の振り返り', cwd: 'D:/work/other', lastModified: now - 2 * HOUR },
      s_dm: { title: '🦉 Owl › 朝の要約', cwd: 'D:/work/app', lastModified: now - 10 * MIN },
    };
    const host = { store: { get: async (sid) => metas[sid] ?? null }, todos };
    const collect = (over = {}) => collectRows({ bot, sessionId: 's_cur', cwd: 'D:/work/app', channels, host, runningOf: () => false, now, ...over });

    const rows = await collect();
    const keys = rows.map((r) => r.key).sort();
    t.ok('行: この bot が会話を持つ、今の会話以外のスレッドと DM。ほかの bot だけのスレッド・3 日より古い待機は入れない',
      JSON.stringify(keys) === JSON.stringify(['c_dev/p_a', 'c_dm/p_dm', 'c_ops/p_b']), JSON.stringify(keys));

    const first = otherThreadsContext({ rows, previous: {}, locale: 'ja', now, wrap: (s) => `<w>${s}</w>` });
    const lines = first.text.split('\n');
    const lineA = lines.find((l) => l.includes('threadId=p_a'));
    const lineB = lines.find((l) => l.includes('threadId=p_b'));
    const lineDm = lines.find((l) => l.includes('sessionId=s_dm'));
    t.ok('文は材料として包まれ、見出しが付く（会話の始まりは全部）', first.text.startsWith('<w>同じ bot が参加しているほかのスレッドの作業') && first.text.endsWith('</w>') && lines.length === 4, first.text);
    t.ok('スレッドの行: #チャンネル・スレッドの題・状態・相対時刻・threadId と sessionId', Boolean(lineA && lineA.includes('#dev「型の見直し」') && lineA.includes('作業中・1 分前') && lineA.includes('sessionId=s_a')), lineA);
    t.ok('スレッドの行: 会話の題がスレッドの題と同じなら出さない／進行中の ToDo の本文と数', Boolean(lineA && !lineA.includes('会話の題') && lineA.includes('進行中: API の型を直す') && lineA.includes('自分の番 2')), lineA);
    t.ok('cwd は今の会話と違うときだけ', Boolean(lineB && lineB.includes('cwd=D:/work/other') && !lineA.includes('cwd=') && !lineDm.includes('cwd=')), `${lineA}\n${lineB}`);
    t.ok('DM のスレッドの行: DM「題」（# を付けない）・待機・進行中', Boolean(lineDm && lineDm.startsWith('- DM「朝の要約」') && lineDm.includes('threadId=p_dm') && lineDm.includes('待機・10 分前') && lineDm.includes('進行中: 朝の要約を書く')), lineDm);
    t.ok('並び: 作業中が先、あとは新しい順', lines.indexOf(lineA) < lines.indexOf(lineDm) && lines.indexOf(lineDm) < lines.indexOf(lineB));

    // 英語でも同じ形（辞書は会話の言語）
    const en = otherThreadsContext({ rows, previous: {}, locale: 'en', now });
    t.ok('en: 同じ行が英語の文で出る', /working/.test(en.text) && /sessions\.send/.test(en.text) && en.text.includes('threadId=p_a'), en.text.slice(0, 200));

    // ---- 2 回目は差分だけ
    const same = otherThreadsContext({ rows, previous: first.versions, locale: 'ja', now: now + 5 * MIN });
    t.ok('2 回目: 変わりが無ければ何も付けない（相対時刻が進んだだけでは送り直さない）', same.text === null && JSON.stringify(same.versions) === JSON.stringify(first.versions), String(same.text));
    todos.add(sess('s_b'), { entries: [{ text: '報告を書く', status: 'doing' }], by });
    const changed = otherThreadsContext({ rows: await collect(), previous: first.versions, locale: 'ja', now });
    t.ok('2 回目: 変わった行だけ（ほかの行は送らない）', Boolean(changed.text) && changed.text.includes('threadId=p_b') && changed.text.includes('進行中: 報告を書く') && !changed.text.includes('threadId=p_a') && !changed.text.includes('sessionId=s_dm'), String(changed.text));
    // 外れた行（スレッドが一覧から消えた）
    threads.splice(0, 1);
    const gone = otherThreadsContext({ rows: await collect(), previous: changed.versions, locale: 'ja', now });
    t.ok('外れた行: 「一覧から外れた」に ID だけ出す', Boolean(gone.text) && gone.text.includes('一覧から外れた') && gone.text.includes('p_a') && !gone.text.includes('threadId='), String(gone.text));
    threads.unshift({ channelId: 'c_dev', threadId: 'p_a', sessions: { b1: 's_a' } });

    // ---- 作業中は予算を超えても全部。待機の溢れは「ほかに n 件」
    const many = [];
    for (let i = 0; i < 12; i++) {
      many.push({ key: `c_x/p_${i}`, place: 'x', threadId: `p_${i}`, sessionId: `s_${i}`, title: `作業 ${i}`, convTitle: '', cwd: '',
        lastAt: now - (i + 1) * MIN, state: i % 4 === 0 ? 'working' : 'idle', working: i % 4 === 0, counts: { own: 1, human: 0, task: 0, time: 0 }, doing: '' });
    }
    const tight = otherThreadsContext({ rows: many, previous: {}, locale: 'ja', now, budget: 1 });
    const shownIds = tight.text.split('\n').filter((l) => l.startsWith('- ')).map((l) => /threadId=(p_\d+)/.exec(l)[1]);
    t.ok('予算を超えても、作業中（0・4・8）は全部載る。待機は載らない', JSON.stringify(shownIds) === JSON.stringify(['p_0', 'p_4', 'p_8']), JSON.stringify(shownIds));
    t.ok('溢れた待機 9 件は「ほかに 9 件」の 1 行', tight.text.includes('3 日以内に、ほかに 9 件動いている（channels.threads で見られる）'), tight.text.split('\n').at(-1));
    const roomy = otherThreadsContext({ rows: many, previous: {}, locale: 'ja', now, budget: 260 });
    const roomyIds = roomy.text.split('\n').filter((l) => l.startsWith('- ')).map((l) => /threadId=(p_\d+)/.exec(l)[1]);
    t.ok('予算に余りがあれば、待機も新しい順に収まる分だけ載る。残りは件数の 1 行（件数の上限は無い）',
      roomyIds.includes('p_1') && roomyIds.length > 3 && roomyIds.length < 12 && !roomyIds.includes('p_11') && new RegExp(`ほかに ${12 - roomyIds.length} 件動いている`).test(roomy.text), JSON.stringify(roomyIds));
    const wide = otherThreadsContext({ rows: many, previous: {}, locale: 'ja', now });
    t.ok(`既定の予算（${OTHER_THREADS_TOKENS} トークン）に収まる 12 件は、全部載せて件数の行は付けない`, !wide.text.includes('ほかに') && wide.text.split('\n').filter((l) => l.startsWith('- ')).length === 12);
    const again = otherThreadsContext({ rows: many, previous: tight.versions, locale: 'ja', now: now + HOUR, budget: 1 });
    t.ok('溢れの件数が同じなら、次の回は何も付けない', again.text === null, String(again.text));
    const fewer = otherThreadsContext({ rows: many.filter((r) => r.working || r.sessionId !== 's_1'), previous: tight.versions, locale: 'ja', now, budget: 1 });
    t.ok('溢れの件数が変わると、その 1 行だけ送り直す', Boolean(fewer.text) && fewer.text.includes('ほかに 8 件') && !fewer.text.includes('threadId='), String(fewer.text));

    // ---- 子の作業が動いている待機は、日数にかかわらず「作業中」として載る
    todos.add(sess('s_old'), { entries: [{ text: '子に任せた作業', taskId: 'ply-task-00000000-0000-4000-8000-000000000001' }], by });
    const rowsTask = await collect();
    const old = rowsTask.find((r) => r.key === 'c_ops/p_old');
    t.ok('子の作業を待つ古い待機は、日数にかかわらず作業中として載せる（子の作業待ち 1）', Boolean(old) && old.working === true && old.state === 'working' && old.counts.task === 1, JSON.stringify(old));

    // ---- todos.list { botId: 'self' }
    const sessionsDep = { get: async (id) => ({ row: { id, backend: 'fake' }, children: [], history: [] }) };
    const deps = {
      locale: 'ja', sessions: sessionsDep, todos, modeOf: async () => ({ scope: 'workspace', autonomy: 'ask' }), audit: () => {},
      bots: { get: async ({ botId }) => (botId === 'b1' ? bot : null) },
      botOfSession: async (id) => (id === 's_cur' ? { botId: 'b1', kind: 'thread' } : null),
    };
    const agent = (sessionId) => ({ by: 'agent', via: 'mcp', sessionId });
    todos.add({ kind: 'bot', id: 'b1' }, { entries: [{ text: 'bot の共通の宿題' }], by });
    const self = await registry.invoke(agent('s_cur'), 'todos.list', { botId: 'self' }, deps);
    t.ok("todos.list { botId: 'self' }: bot の会話から自分の bot の ToDo を読む", self.ok && self.result.scopeKind === 'bot' && self.result.botId === 'b1' && self.result.items.length === 1 && self.result.items[0].text === 'bot の共通の宿題', JSON.stringify(self).slice(0, 300));
    const plainChat = await registry.invoke(agent('s_chat'), 'todos.list', { botId: 'self' }, deps);
    t.ok("botId: 'self' は bot でない会話からは断る（INVALID）", !plainChat.ok && plainChat.code === 'INVALID', JSON.stringify(plainChat));
    const both = await registry.invoke(agent('s_cur'), 'todos.list', { botId: 'self', sessionId: 's_cur' }, deps);
    t.ok("botId と sessionId の同時指定は断る", !both.ok && both.code === 'INVALID');
    const selfAdd = await registry.invoke(agent('s_cur'), 'todos.add', { botId: 'self', items: [{ text: '共通に足す' }] }, deps);
    t.ok("todos.add { botId: 'self' } でも自分の bot に書く", selfAdd.ok && selfAdd.result.botId === 'b1' && todos.list({ kind: 'bot', id: 'b1' }).items.length === 2, JSON.stringify(selfAdd).slice(0, 200));
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}
