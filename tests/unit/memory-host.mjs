// 覚えたホストの印（正本の h）: チームの権限と表示の区別・1 台だけの人に渡る文は変わらない（hostId がリモートの入切で変わっても）・
// 別のホストの分は見出しの下にまとめる・別のホストの作業場所は同じ場所とみなさない・学び直しで環境の事実を混ぜない（好み・決まりはまとめる）。
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { backend as fake } from '../../core/backends/fake.mjs';
import { createChannelService } from '../../core/channels/service.mjs';
import { createMemoryService } from '../../core/memory/service.mjs';
import { createMemoryLearner } from '../../core/memory/learn.mjs';
import { hostBound } from '../../core/memory/tail.mjs';
import { registry } from '../../core/ops/index.mjs';
import { clock } from '../../core/routines/clock.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';
import { testPlaces } from '../lib/test-places.mjs';
import { until } from '../lib/computer-harness.mjs';
import { canReadItem, canWriteItems, hostMarkOf, ItemError, viewerOf } from '../../relay/items/contract.mjs';
import { memoryPlaces as channelPlaces } from '../lib/places.mjs';
import { readOld } from '../../core/place/kinds/memory.mjs';
import { writeOldMemory } from '../lib/old-memory.mjs';

export const name = 'memory-host';
export const title = '覚えたホストの印: 1 台だけなら渡る文は変わらない・別のホストの分は見出しの下・作業場所と学び直しで混ぜない';

const BOT = 'b_owl12345';
const HUMAN = { kind: 'human' };
const BOT_AUTHOR = { kind: 'bot', botId: BOT };
const [MINE, OTHER, NEXT] = ['a', 'b', 'c'].map((c) => c.repeat(26));
const AT = new Date(2026, 9, 3, 10, 41).getTime();
const QUOTE = 'ビルドの前に必ず型の検査を流してほしい';

export default async function (t) {
  const keepAlive = setInterval(() => {}, 1000);
  const roots = [];
  const stack = [];
  try {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-host-'));
    roots.push(root);
    const repo = path.join(root, 'repo');
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    const channels = createChannelService({ places: channelPlaces(), dir: path.join(root, 'channels') });
    await channels.start();
    stack.push(() => channels.close());
    const channel = await channels.create({ name: 'work' }, HUMAN);
    const post = await channels.post({ channelId: channel.id, text: QUOTE }, HUMAN);
    const grounds = [{ kind: 'post', channelId: channel.id, postId: post.id, quote: QUOTE }];
    const botCtx = { sessions: { read: async () => null, get: async () => null }, botOfSession: async () => ({ botId: BOT }), sessionId: 'sbot', sessionCwd: repo };

    const open = async (dir, options = {}) => {
      const svc = createMemoryService({ dataDir: dir, channels, places: await memoryPlaces([BOT]), ...options });
      await svc.start();
      stack.push(() => svc.stop());
      return svc;
    };
    const ask = (svc, session, extra = {}) => svc.turnContext({ bot: { id: BOT }, session, cwd: repo, now: AT, locale: 'ja', ...extra });
    const start = (svc, extra) => ask(svc, { snapshotDue: true, memRev: 0, delivered: [] }, extra).then((r) => r.notes.join('\n'));
    const since = (svc, rev, extra) => ask(svc, { snapshotDue: false, memRev: rev, delivered: [] }, extra).then((r) => r.notes.join('\n'));

    // ---- 1 台だけ: 書く・渡る文
    let current = MINE;
    const dir = path.join(root, 'one');
    const places = await memoryPlaces([BOT]);
    const one = await open(dir, { places, hostId: () => current });
    const human = await one.write({ layer: BOT, text: '返事は短く書く', tier: 'always' }, HUMAN, {});
    const botLine = await one.write({ layer: BOT, text: 'ビルドの前に型の検査を流す', tier: 'always', sources: grounds }, BOT_AUTHOR, botCtx);
    const local = await one.write({ layer: BOT, text: 'この作業場所は pnpm を使う', tier: 'workspace', sources: grounds }, BOT_AUTHOR, botCtx);
    t.ok('AI・bot が書いた記憶に覚えたホストが付き、人が書いた記憶には付かない', botLine.hostId === MINE && local.hostId === MINE && !('hostId' in human), JSON.stringify([botLine.hostId, human.hostId]));
    t.ok('人が直しても元の印が残る', (await one.edit({ id: botLine.id, text: 'ビルドの前に型の検査と lint を流す' }, HUMAN, {})).hostId === MINE);
    t.ok('正本には h で持つ（人の行には無い）', places.all('memory').filter(({ data }) => data.h === MINE).length === 2 && !('h' in places.of(null).get('memory', human.id).data));
    const before = { start: await start(one), delta: await since(one, 0), fit: await one.coreFit({ layer: BOT, workspace: repo }) };
    const legacy = path.join(root, 'legacy');
    await writeOldMemory(legacy, { bots: [{ id: BOT }], layers: { [BOT]: one.store.entries(BOT) },
      records: one.store.recordsSince(0, BOT).map(({ key, rev, ...record }, i) => ({ ...record, rev: i + 1 })) });
    const migrated = await memoryPlaces([BOT]);
    const writes = await readOld(legacy, { hostId: MINE });
    await migrated.of(null).write(() => writes);
    const moved = await open(legacy, { places: migrated, hostId: () => MINE });
    t.ok('移した後も会話の始まりと差分の文が 1 文字も変わらない', await start(moved) === before.start && await since(moved, 0) === before.delta);
    one.stop();
    // 印を知らない（hostId を渡さない）service は、印を付ける前と同じ出し方。今の文と 1 文字も違わないことを比べる
    const blind = await open(dir, { places });
    const plain = { start: await start(blind), delta: await since(blind, 0), fit: await blind.coreFit({ layer: BOT, workspace: repo }) };
    blind.stop();
    t.ok('1 台だけなら、会話の始まりと差分の文・件数は印が無いときと 1 文字も変わらない', JSON.stringify(before) === JSON.stringify(plain), JSON.stringify({ before, plain }));
    t.ok('（比べた文に記憶が入っている）', before.start.includes('pnpm') && before.delta.includes('返事は短く'));
    current = NEXT;   // リモートを有効にした・アカウントを切り替えた
    const changed = await open(dir, { places, hostId: () => current });
    t.ok('hostId が変わっても、前にこのホストで覚えた記憶は別のホストにしない', await start(changed) === before.start
      && (await changed.list({ layer: BOT })).every((e) => !e.otherHost));
    changed.stop();

    // ---- チーム。管理者の時に届いた写しを持ったまま一般メンバーに変わる
    const teamId = 'tenant-a';
    const teamPlaces = await testPlaces({ workspaces: [null, teamId] });
    await teamPlaces.put('bot', BOT, places.of(null).get('bot', BOT).data, teamId);
    const teamMirror = teamPlaces.of(teamId);
    let teamHost = MINE;
    const team = await open(path.join(root, 'team'), { places: teamPlaces, hostId: () => teamHost, hostNameOf: () => '別の端末' });
    const common = '原稿の見本は /docs/sample に置く';
    const remoteHuman = (await team.store.add({ layer: BOT, text: common, by: HUMAN, tier: 'always', hostId: OTHER })).entry;
    await team.store.add({ layer: BOT, text: '端末限定のメモ', by: BOT_AUTHOR, tier: 'always', hostId: OTHER });
    const headingOfOther = '別の端末 で覚えたこと';
    const grouped = text => text.includes(common) && text.indexOf(common) < text.indexOf(headingOfOther)
      && text.indexOf(headingOfOther) < text.indexOf('端末限定のメモ');
    t.ok('チームでも人が書いた場所指定のない記憶は共通で、別の端末の bot の記憶だけ見出しで分ける',
      grouped(await start(team)) && grouped(await since(team, 0))
      && !(await team.list({ layer: BOT })).find(e => e.id === remoteHuman.id).otherHost);
    const repeat = await team.write({ layer: BOT, text: common }, HUMAN).catch(e => e.code);
    t.ok('人が書いた共通の記憶は本文にパスがあっても別の端末で重複しない', repeat === 'MEMORY_REJECTED');
    const member = () => viewerOf({ uid: 'member', role: 'member', shared: true, hostId: teamHost });
    const write = teamMirror.write;
    teamMirror.write = build => write(view => {
      const items = build(view);
      const data = (kind, id) => view.get(kind, id)?.data;
      if (!canWriteItems(member(), items, data, () => true, (kind, id) => hostMarkOf({ kind, data: data(kind, id) }))) throw new ItemError('FORBIDDEN');
      return items;
    });
    const denied = await team.edit({ id: remoteHuman.id, tier: 'workspace', workspace: repo }, HUMAN).catch(e => e.code);
    t.ok('一般メンバーの印の付け替えは断られ、元の記憶と履歴が残る', denied === 'FORBIDDEN'
      && team.store.get(remoteHuman.id).hostId === OTHER && !team.store.get(remoteHuman.id).workspace && teamMirror.list('memory_log').length === 2);
    for (const host of [MINE, NEXT]) {
      teamHost = host;
      const saved = await team.write({ layer: BOT, text: '次の週報は ' + (host === MINE ? '火曜' : '水曜') }, HUMAN);
      team.store.markUsed([saved.id], AT);
      await until(() => teamMirror.get('memory_use', saved.id));
      const items = ['memory', 'memory_use', 'memory_log'].map(kind => ({ kind, data: kind === 'memory_log'
        ? teamMirror.list(kind).find(r => r.data.id === saved.id).data : teamMirror.get(kind, saved.id).data }));
      t.ok('拒否の後もその時の番号で人の記憶・使用時刻・履歴を書いて読める', items.every(item =>
        hostMarkOf(item) === host && canReadItem(member(), item) && !canReadItem({ ...member(), hostId: OTHER }, item)));
    }

    // ---- 2 台: 別のホストの記憶が混ざった
    const names = { [OTHER]: 'Windows PC' };
    const two = await open(path.join(root, 'two'), { hostId: () => MINE, hostNameOf: (id) => names[id] ?? id });
    const add = (text, extra = {}) => two.store.add({ layer: BOT, text, by: BOT_AUTHOR, tier: 'always', hostId: OTHER, ...extra }).then((r) => r.entry);
    const foreignPath = await add('ffmpeg は C:\\tools\\ffmpeg にある');
    const foreignWs = await add('別の PC のこの作業場所の決まり', { tier: 'workspace', workspace: repo.replaceAll('\\', '/') });
    await add('このホストの ffmpeg は PATH にある', { hostId: MINE });
    const snapshot = await start(two);
    const heading = 'Windows PC で覚えたこと';
    t.ok('別のホストの分は、ホスト名の見出しの下にまとめる（このホストの分が先）', snapshot.includes(heading)
      && snapshot.indexOf('PATH にある') < snapshot.indexOf(heading) && snapshot.indexOf(heading) < snapshot.indexOf('C:\\tools'), snapshot);
    t.ok('別のホストの「この作業場所で」は、同じ場所でも渡さない', !snapshot.includes('別の PC のこの作業場所の決まり'));
    const rev = two.store.rev(BOT);
    await add('別の PC で増えた記憶');
    await add('このホストで増えた記憶', { hostId: MINE });
    const get = two.store.get;
    const reads = new Map();
    two.store.get = (id) => { reads.set(id, (reads.get(id) ?? 0) + 1); return get(id); };
    const delta = await since(two, rev);
    two.store.get = get;
    t.ok('差分の見出しは表示判定で読んだ印を再利用する', reads.size === 2 && [...reads.values()].every(n => n === 1));
    t.ok('差分も見出しで分ける。件数の上限の案内は出ない', delta.indexOf('このホストで増えた記憶') < delta.indexOf(heading)
      && delta.indexOf(heading) < delta.indexOf('別の PC で増えた記憶') && !delta.includes('memory.search'), delta);
    for (let i = 0; i < 25; i++) await add(`別の PC の追加 ${i}`);
    const many = await since(two, rev);
    const shownRows = many.split('\n').filter((l) => l.startsWith('- 追加:')).length;
    t.ok('「ほか n 件」は、見出しの行を数えず、出せなかった記憶の数', many.includes(`ほか ${27 - shownRows} 件`), `${shownRows}\n${many}`);
    await add('zebra-tool は /opt/zebra にある', { tier: 'standard' });
    const found = await since(two, two.store.rev(BOT), { text: 'zebra-tool の場所は' });
    t.ok('発言に関係する記憶も、別のホストの分は見出しの下', found.indexOf(heading) >= 0 && found.indexOf(heading) < found.indexOf('/opt/zebra'), found);
    names[OTHER] = undefined;
    t.ok('名前が分からないホストは「別のホスト（hostId の頭 4 字）」', (await start(two)).includes('別のホスト（bbbb）で覚えたこと')
      && (await start(two, { locale: 'en' })).includes('Learned on another host (bbbb)'));
    names[OTHER] = 'Windows PC';

    // 道具と画面へ返す形
    const listed = await two.list({ layer: BOT });
    t.ok('一覧は別のホストの記憶にだけ otherHost を付ける', listed.find((e) => e.id === foreignPath.id).otherHost?.name === 'Windows PC'
      && listed.filter((e) => e.otherHost).every((e) => e.hostId === OTHER) && !listed.find((e) => e.hostId === MINE).otherHost);
    const viaOps = await registry.invoke({ by: 'human', via: 'ui', local: true }, 'memory.list', { layer: BOT }, { locale: 'ja', memory: two, audit: () => {}, modeOf: async () => ({}) });
    const text = JSON.stringify(viaOps);
    t.ok('道具の結果には hostId の生の値を出さない', viaOps.ok !== false && text.includes('"otherHost":{"id":"bbbb","name":"Windows PC"}') && !text.includes(OTHER) && !text.includes(MINE) && !text.includes('"hostId"'), text.slice(0, 600));
    t.ok('別のホストの作業場所の記憶は、同じ場所を指定した検索でも返さない', !(await two.search({ query: '作業場所の決まり', layer: BOT, workspace: repo })).some((e) => e.id === foreignWs.id));
    const localTool = await add('zebra-tool は /local/zebra にある', { hostId: MINE, tier: 'standard' });
    const clues = await two.related({ layer: BOT, text: 'zebra-tool の場所は' });
    t.ok('場所の自動選択はこのホストの手がかりだけを拾う', clues.some(e => e.id === localTool.id) && !clues.some(e => e.text.includes('/opt/zebra')));
    const ws = foreignWs.workspace;
    const copy = () => two.write({ layer: BOT, text: foreignWs.text, tier: 'workspace', workspace: ws }, HUMAN);
    const written = await copy();
    const duplicate = await copy().catch(e => e.code);
    t.ok('同じ作業場所の同じ本文はホストごとに 1 件だけ書ける', written.id !== foreignWs.id && written.hostId === MINE && duplicate === 'MEMORY_REJECTED');
    const claimed = await add('claimzebra は /opt/claimzebra にある', { tier: 'workspace', workspace: ws });
    const query = { layer: BOT, text: 'claimzebra' };
    const contains = async () => (await two.related(query)).some(e => e.id === claimed.id);
    const hidden = !(await contains());
    const edited = await two.edit({ id: claimed.id, tier: 'workspace', workspace: ws }, HUMAN);
    t.ok('人が同じ作業場所を選び直すと印だけが変わり、検索にも反映する', hidden && edited.hostId === MINE && edited.updatedAt === claimed.updatedAt && await contains());
    two.stop();

    // ---- 学び直しで分ける基準
    t.ok('事実と置き場所・作業場所に付くもの・パスを含むものは、そのホストの事実', [
      { use: 'fact', text: 'ffmpeg が入っていない' }, { tier: 'workspace', text: 'pnpm を使う' }, { text: '置き場はD:\\dev\\app' }, { text: '鍵は ~/.ssh にある' },
      { text: '共有は \\\\nas\\share' }, { text: 'ログは /var/log/app に出る' },
    ].every(hostBound));
    t.ok('好み・決まり（URL や相対パスを含んでも）はホストによらない', ![
      { use: 'rule', text: '返事は短く' }, { kind: 'pref', text: '資料は https://example.com/data/ の書き方に合わせる' }, { text: '試験は tests/unit に置く' }, { text: 'and/or は使わない' },
    ].some(hostBound));

    // ---- 学び直し（fake の internalCall・要約の ask）
    async function fixture(label, answerOf) {
      const at = path.join(root, label);
      const memory = await open(at, { hostId: () => MINE });
      const prompts = [];
      const prefs = { backend: 'fake', memoryAutoLearn: true, memoryLearnFrom: 1000, memoryEpisodeSummary: true };
      const host = {
        store: { getAll: async () => ({}), get: async () => ({}), getPrefs: async () => prefs, setMeta: async () => {}, setMode: async () => {}, setModel: async () => {}, setSessionData: async () => {} },
        getBackend: (id) => (id === 'fake' ? fake : null), listBackends: () => [fake], resolveModel: async () => '', resolveEffort: async () => '',
        internalCall: async (req) => { prompts.push(req.prompt); return { text: answerOf(req.prompt, memory), callId: `call-${prompts.length}` }; },
      };
      const learner = createMemoryLearner({ dataDir: at, channels, bots: { get: async ({ botId }) => ({ id: botId, name: 'owl' }) }, memory, host, clock,
        readPrefs: async () => prefs, readMessages: async () => [], listSessions: async () => [], workspaceOf: (cwd) => cwd,
        ask: async (prompt) => { prompts.push(prompt); return answerOf(prompt, memory); } });
      stack.push(() => learner.close());
      const add = (text, extra = {}) => memory.store.add({ layer: BOT, text, by: BOT_AUTHOR, ...extra }).then((r) => r.entry);
      return { memory, learner, prompts, add };
    }

    // 見直し: 覆した扱いにするか
    const pairs = {};
    const review = await fixture('review', (prompt) => {
      const line = prompt.split('\n').find((l) => l.startsWith('Memories: '));
      if (!line) return JSON.stringify({ items: [] });
      const items = JSON.parse(line.slice('Memories: '.length));
      return JSON.stringify({ items: items.map((i) => ({ id: i.id, use: 'rule', reason: 'r', ...(pairs[i.id] ? { overturned: pairs[i.id] } : {}) })) });
    });
    const oldEnv = await review.add('ffmpeg は C:\\tools\\ffmpeg にある', { hostId: OTHER });
    const newEnv = await review.add('ffmpeg は /usr/local/bin にある', { hostId: MINE });
    const oldPref = await review.add('返事は長めに書く', { hostId: OTHER });
    const newPref = await review.add('返事は短めに書く', { hostId: MINE });
    const oldPlain = await review.add('道具は /opt/old にある');
    const newMarked = await review.add('道具は /opt/new にある', { hostId: MINE });
    Object.assign(pairs, { [oldEnv.id]: newEnv.id, [oldPref.id]: newPref.id, [oldPlain.id]: newMarked.id });
    await review.learner.learnNow();
    const left = (await review.memory.list({ layer: BOT })).map((e) => e.id);
    t.ok('別のホストの環境の事実は、覆したことにしない', left.includes(oldEnv.id) && left.includes(newEnv.id), JSON.stringify(left));
    t.ok('好みは、ホストが違っても覆される', !left.includes(oldPref.id) && left.includes(newPref.id));
    t.ok('印の無い記憶とこのホストの印は同じホスト（今までどおり覆される）', !left.includes(oldPlain.id) && left.includes(newMarked.id));
    t.ok('別のホストの記憶が混ざる束には host と指示の文を足す', review.prompts.some((p) => p.includes('"host":"bbbb"') && p.includes('learned on another host')));

    // 要約の書き換え: 1 行へまとめるか
    let targets = [];
    const episode = await fixture('episode', () => JSON.stringify({ summary: '要約', memories: targets.map(([id, text]) => ({ action: 'edit', id, layer: BOT, text, sourceIndexes: [0] })) }));
    const envLine = await episode.add('ffmpeg は C:\\tools\\ffmpeg にある', { hostId: OTHER });
    const prefLine = await episode.add('資料は長めに書く', { hostId: OTHER });
    targets = [[envLine.id, 'ffmpeg は /usr/local/bin にある'], [prefLine.id, '資料は短めに書く']];
    const made = await episode.learner.summarizeEpisode({ botId: BOT, channelId: channel.id, threadId: post.id, posts: [post] });
    await made?.commit();
    const after = await episode.memory.list({ layer: BOT });
    t.ok('別のホストの環境の事実は書き換えず、このホストの行を足す', after.find((e) => e.id === envLine.id)?.text.includes('C:\\tools')
      && after.some((e) => e.id !== envLine.id && e.text.includes('/usr/local/bin') && e.hostId === MINE), JSON.stringify(after.map((e) => [e.text, e.hostId?.[0]])));
    t.ok('好みは同じ行を書き換える（元の印は残る）', after.find((e) => e.id === prefLine.id)?.text === '資料は短めに書く' && after.find((e) => e.id === prefLine.id)?.hostId === OTHER);
  } finally {
    for (const close of stack.reverse()) await Promise.resolve(close()).catch(() => {});
    for (const dir of roots) await fs.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => {});
    clearInterval(keepAlive);
  }
}
