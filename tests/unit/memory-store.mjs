// 記憶の読み書き（core/memory/store.mjs）: 正本の写しの上の追加・直し・忘れる・戻す、墓石・履歴・ラベル・使った時刻、2 台のホスト、切れている間。
// 前の形のファイルから正本へ移す所は place-memory。
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMemoryStore, fingerprintOf, oneLine, tierOfUse, MEMORY_TIERS } from '../../core/memory/store.mjs';
import { memoryPlaces } from '../lib/memory-places.mjs';
import { memoryPlace } from '../lib/test-places.mjs';
import { until } from '../lib/computer-harness.mjs';
import { openPlaces, PC } from '../../core/place/index.mjs';

export const name = 'memory-store';
export const title = '記憶の読み書き: 正本の写し・墓石・履歴・ラベル・使った時刻・2 台のホスト・切れている間';

const BOT = 'b_owl12345';
const OTHER = 'b_cat12345';   // もう 1 つの bot の層（層は bot ごとだけ）
const HUMAN = { kind: 'human' };
const BOT_AUTHOR = { kind: 'bot', botId: BOT };
const codeOf = (promise) => promise.then(() => null, (error) => error.code);
const textsOf = (store, layer) => store.entries(layer).map((e) => e.text);

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-store-'));
  const opened = [];
  try {
    let clock = 1_000;
    const now = () => ++clock;
    const place = memoryPlace();
    /** 1 台のホスト。同じ place を渡すと、同じ正本を見る別のホストになる */
    const host = async (label, options = {}) => {
      const places = options.places ?? await memoryPlaces([BOT, OTHER], { store: place });
      const store = createMemoryStore({ dataDir: path.join(root, label), places, now, ...options });
      opened.push(store);
      return { store, places };
    };
    const { store, places } = await host('a');
    t.ok('空の置き場から始められる（rev 0・記憶なし）', store.rev(BOT) === 0 && store.entries().length === 0);
    t.ok('層は正本にある bot だけ', store.hasLayer(BOT) && !store.hasLayer('b_nothing1') && await store.add({ layer: 'b_nothing1', text: 'x', by: HUMAN }) === null);

    // ---- 追加
    const a = await store.add({ layer: OTHER, text: 'PR は小さく、テストを先に書く', why: '何度も言われた', sources: [{ kind: 'message', sessionId: 's1', messageId: 'u1', quote: 'PR は小さく', at: 5 }], by: HUMAN });
    const b = await store.add({ layer: BOT, text: 'acme-web の本番は金曜に出さない', by: BOT_AUTHOR, via: 's9', hostId: 'a'.repeat(26) });
    t.ok('層ごとに分かれ、足した順に並ぶ', textsOf(store, OTHER).join() === a.entry.text && textsOf(store, BOT).join() === b.entry.text);
    t.ok('履歴に op・by・本文・指紋・書いた会話が残る', (() => {
      const [one] = store.recordsSince(0, OTHER), [two] = store.recordsSince(0, BOT);
      return one.op === 'add' && one.id === a.entry.id && one.fp === fingerprintOf(a.entry.text) && two.by.botId === BOT && two.via === 's9' && two.rev === store.rev(BOT);
    })());
    t.ok('出どころ・理由も読み戻せる', store.get(a.entry.id).why === '何度も言われた' && store.get(a.entry.id).sources[0].quote === 'PR は小さく');
    t.ok('改行は 1 行にそろう', (await store.add({ layer: OTHER, text: '矢印 --> と <!-- が本文にある\n2 行目', by: HUMAN })).entry.text === '矢印 --> と <!-- が本文にある 2 行目');
    t.ok('duplicateOf に当たる記憶が層にあれば足さない', (await store.add({ layer: BOT, text: b.entry.text, by: HUMAN, duplicateOf: (e) => e.text === b.entry.text })).duplicate === true && store.entries(BOT).length === 1);

    // ---- 直す・忘れる・戻す
    const edited = await store.edit({ id: a.entry.id, text: 'PR は小さく保つ', by: BOT_AUTHOR, via: 's9' });
    t.ok('edit は本文を変え、出どころは残る', edited.entry.text === 'PR は小さく保つ' && edited.entry.sources.length === 1 && edited.entry.by.botId === BOT);
    t.ok('人の行を bot が直すと、by は bot・origBy に元の人が残る（履歴にも）', edited.entry.origBy.kind === 'human' && store.recordsSince(0, OTHER).findLast((r) => r.op === 'edit').origBy.kind === 'human');
    t.ok('同じ書き手の直しでは origBy は変わらない', (await store.edit({ id: a.entry.id, text: 'PR はとても小さく', by: BOT_AUTHOR })).entry.origBy.kind === 'human');
    t.ok('書き手が替わらない直しには origBy が付かない', !('origBy' in (await store.edit({ id: b.entry.id, why: '障害を避ける', by: BOT_AUTHOR })).entry));
    t.ok('無い id の edit・forget は null', await store.edit({ id: 'm_nothing1', text: 'x', by: HUMAN }) === null && await store.forget({ id: 'm_nothing1', by: HUMAN }) === null);
    t.ok('ifCurrent が偽なら直さず消さない', await store.edit({ id: b.entry.id, text: 'x', by: HUMAN, ifCurrent: () => false }) === null
      && await store.forget({ id: b.entry.id, by: HUMAN, ifCurrent: () => false }) === null && store.get(b.entry.id).text === b.entry.text);
    const fp = fingerprintOf(b.entry.text);
    const held = store.get(b.entry.id);
    await store.forget({ id: b.entry.id, by: HUMAN });
    t.ok('forget は記憶を外し、墓石と、消した記憶の全体を残す', !store.get(b.entry.id) && store.isTombstoned(fp) && store.forgottenEntry(b.entry.id).text === b.entry.text
      && store.recordsSince(0, BOT).at(-1).op === 'forget' && store.recordsSince(0, BOT).at(-1).by.kind === 'human');
    t.ok('指紋は言い回しの細かい違い（全角・記号・空白）で逃げられない', fingerprintOf('ACME-web の 本番は、金曜に出さない！') === fp);
    const back = await store.unforget({ id: b.entry.id, by: HUMAN });
    t.ok('unforget は中身ごと戻し、墓石を外す', back.entry.text === held.text && back.entry.why === held.why && !store.isTombstoned(fp) && store.entries(BOT).length === 1);
    t.ok('戻したものを重ねて戻せない', await store.unforget({ id: b.entry.id, by: HUMAN }) === null);
    const history = places.all('memory_log').filter(({ data }) => data.id === b.entry.id);
    t.ok('追加・編集・忘れる・戻すの履歴は覚えたホストの印を引き継ぐ', history.length === 4
      && history.every(({ data }) => data.h === b.entry.hostId) && !('h' in store.recordsSince(0, OTHER)[0]));

    // ---- 同時・開き直し
    const mark = store.rev(OTHER);
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => store.add({ layer: OTHER, text: `同時 ${i}`, by: HUMAN })));
    const later = store.recordsSince(mark, OTHER);
    t.ok('同時の 12 件が全部残り、番号は重ならず昇順', burst.every((x) => store.get(x.entry.id)) && later.length === 12
      && later.every((r, i) => !i || r.rev > later[i - 1].rev) && later.at(-1).rev === store.rev(OTHER));
    const reopened = (await host('a2')).store;
    t.ok('開き直しても、番号・記憶・履歴・索引の印が同じ', reopened.rev(OTHER) === store.rev(OTHER) && JSON.stringify(reopened.entries()) === JSON.stringify(store.entries())
      && JSON.stringify(reopened.recordsSince(0, OTHER)) === JSON.stringify(store.recordsSince(0, OTHER)) && reopened.hash() === store.hash());
    const hash = store.hash();
    await store.edit({ id: a.entry.id, hostId: 'b'.repeat(26), by: HUMAN });
    t.ok('覚えたホストの印だけが変わっても、索引の印は変わる', store.hash() !== hash && store.get(a.entry.id).hostId === 'b'.repeat(26));

    // ---- 2 台のホスト
    const changes = [];
    const second = await host('b', { changed: (layers) => changes.push(...layers) });
    const [left, right] = await Promise.all([store.add({ layer: BOT, text: 'ホスト A で覚えた', by: BOT_AUTHOR }), second.store.add({ layer: BOT, text: 'ホスト B で覚えた', by: BOT_AUTHOR })]);
    await until(() => store.get(right.entry.id) && second.store.get(left.entry.id));
    t.ok('2 台が同時に足した記憶が、どちらのホストにも両方残る', textsOf(store, BOT).toSorted().join() === textsOf(second.store, BOT).toSorted().join() && textsOf(store, BOT).length === 3, JSON.stringify(textsOf(store, BOT)));
    await Promise.all([store.edit({ id: left.entry.id, text: 'A が本文を直した', by: BOT_AUTHOR }), second.store.edit({ id: left.entry.id, why: 'B が理由を足した', by: BOT_AUTHOR })]);
    await until(() => store.get(left.entry.id).why && second.store.get(left.entry.id).text === 'A が本文を直した');
    t.ok('同じ記憶の別の欄を同時に直しても、両方の直しが残る', store.get(left.entry.id).text === 'A が本文を直した' && store.get(left.entry.id).why === 'B が理由を足した');
    changes.length = 0;
    await store.forget({ id: left.entry.id, by: HUMAN });
    const stale = await second.store.edit({ id: left.entry.id, text: '消えた後の直し', by: BOT_AUTHOR });
    await until(() => !second.store.get(left.entry.id));
    t.ok('片方で忘れた記憶は、もう片方の直しで戻らず、墓石も届く', stale === null && !store.get(left.entry.id) && second.store.isTombstoned(fingerprintOf('A が本文を直した')) && changes.includes(BOT));

    // ---- 切れている間（手元にためる置き場が無い時は、断る。黙って失わない）
    const before = second.store.entries().length;
    await second.places.cut();
    t.ok('置き場から切れても、写しから読める', second.store.entries().length === before);
    t.ok('書けない間の追加は、成功と言わずに断る', await codeOf(second.store.add({ layer: BOT, text: '切れている間', by: HUMAN })) === 'OFFLINE' && second.store.entries().length === before);

    // ---- bot を消す
    const gone = await memoryPlaces([BOT, OTHER]);
    const own = (await host('gone', { places: gone })).store;
    await own.add({ layer: BOT, text: '消える', by: HUMAN });
    await own.add({ layer: OTHER, text: '残る', by: HUMAN });
    await gone.put('bot', BOT, null);
    t.ok('bot を消すと、その記憶と履歴だけが消える', textsOf(own).join() === '残る' && !own.recordsSince(0, BOT).length && own.recordsSince(0, OTHER).length === 1 && !own.hasLayer(BOT));

    // ---- ラベル（use・org・expires・ref・scene）
    await places.put('memory', 'm_0future00001', { botId: BOT, text: '知らない欄のある行', at: 2, updatedAt: 2, by: HUMAN, use: 'fact', future: { x: 1 } });
    const tagged = await store.edit({ id: 'm_0future00001', use: 'rule', org: 'bot', by: BOT_AUTHOR });
    t.ok('ラベルだけの直しは updatedAt を進めず、本文の書き手も替えない', tagged.entry.use === 'rule' && tagged.entry.org === 'bot' && tagged.entry.updatedAt === 2 && tagged.entry.by.kind === 'human');
    t.ok('新しい版が足した知らない欄は、直しても残る', places.of(null).get('memory', 'm_0future00001').data.future?.x === 1 && !('future' in tagged.entry));
    await store.forget({ id: 'm_0future00001', by: HUMAN });
    await store.unforget({ id: 'm_0future00001', by: HUMAN });
    t.ok('知らない欄は、忘れて戻しても残る', places.of(null).get('memory', 'm_0future00001').data.future?.x === 1);
    t.ok('段に新しい値は足さない（古い版が段だけで動く）', MEMORY_TIERS.join() === 'always,workspace,standard,archive' && !('tier' in tagged.entry));
    const labelled = await store.add({ layer: BOT, text: '期限つきの行', by: HUMAN, use: 'dated', org: 'human', expires: '2026-12-31', ref: 'msg:s1/u1', scene: 'acme の作業', tier: 'standard' });
    const got = store.get(labelled.entry.id);
    t.ok('use・org・expires・ref・scene を読み戻せる', got.use === 'dated' && got.org === 'human' && got.expires === '2026-12-31' && got.ref === 'msg:s1/u1' && got.scene === 'acme の作業');
    const bad = await store.add({ layer: BOT, text: '正しくないラベルの行', by: HUMAN, use: 'bogus', org: 'x', expires: '2026-02-30', ref: 'https://example.com/a', scene: '' });
    t.ok('正しくないラベル（use・org・実在しない日・任意の URL・空の場面）は無いものとして捨てる', !['use', 'org', 'expires', 'ref', 'scene'].some((k) => k in bad.entry));
    const cleared = await store.edit({ id: labelled.entry.id, use: null, expires: null, by: HUMAN });
    t.ok('null で外せる', !('use' in cleared.entry) && !('expires' in cleared.entry) && cleared.entry.org === 'human');
    t.ok('tierOfUse: rule → always・scene → 作業場所が分かれば workspace・ほかは standard',
      tierOfUse('rule') === 'always' && tierOfUse('scene', { hasWorkspace: true }) === 'workspace' && tierOfUse('scene') === 'standard' && tierOfUse('fact') === 'standard' && tierOfUse('dated') === 'standard');

    // ---- 自動の消去は墓石を残さない（同じ言い回しを後から書ける）
    await store.forget({ id: bad.entry.id, by: { kind: 'system' }, tombstone: false, reason: '期日が過ぎた' });
    const auto = store.recordsSince(0, BOT).findLast((r) => r.op === 'forget' && r.id === bad.entry.id);
    t.ok('tombstone: false は墓石を残さず、理由と消した記憶の全体を履歴に残す', !store.isTombstoned(fingerprintOf(bad.entry.text)) && auto.reason === '期日が過ぎた' && !('fp' in auto) && auto.entry.text === bad.entry.text);
    t.ok('墓石の無い消去は戻せる', (await store.unforget({ id: bad.entry.id, by: HUMAN })).entry.text === bad.entry.text);

    // ---- 夜の整理の変更を 1 件ずつ取り消す
    const kept = await store.add({ layer: BOT, text: '整理の前', by: BOT_AUTHOR });
    const added = await store.add({ layer: BOT, text: '整理で足した', by: BOT_AUTHOR, runId: 'run1', reason: 'r' });
    await store.edit({ id: kept.entry.id, text: '整理の後', by: BOT_AUTHOR, runId: 'run1', reason: 'r' });
    const rows = store.runChanges('run1');
    t.ok('整理の変更は前後つきで並び、取り消せる', rows.length === 2 && rows.every((r) => r.canUndo) && rows.find((r) => r.id === kept.entry.id).before.text === '整理の前');
    t.ok('取り消すと、直した行は元へ戻り、足した行は消える', (await Promise.all(rows.map((r) => store.undoRunChange('run1', r.id, r.rev)))).every(Boolean)
      && store.get(kept.entry.id).text === '整理の前' && !store.get(added.entry.id));
    t.ok('取り消した変更は、もう一度取り消せない', await store.undoRunChange('run1', kept.entry.id, rows.find((r) => r.id === kept.entry.id).rev) === false);

    // ---- 使った時刻
    const DAY = 86_400_000, base = new Date(2026, 9, 3, 10).getTime(), id = b.entry.id;
    const usedInPlace = () => places.of(null).get('memory_use', id)?.data.at;
    store.markUsed([id, 'm_nothing0001'], base);
    t.ok('使った時刻は、書き終える前から読める。無い id は数えない', store.usedAt().get(id) === base && !store.usedAt().has('m_nothing0001'));
    await until(() => usedInPlace() === base);
    t.ok('使った時刻にも覚えたホストの印が付く', places.of(null).get('memory_use', id).data.h === b.entry.hostId);
    store.markUsed([id], base + 60_000);
    t.ok('同じ日の 2 回目は書かない', store.usedAt().get(id) === base);
    store.markUsed([id], base + DAY);
    await until(() => usedInPlace() === base + DAY);
    t.ok('次の日の使用で進み、開き直しても残る', (await host('a3')).store.usedAt().get(id) === base + DAY);
    t.ok('数え始めた時刻は初めて聞かれたときの 1 回だけ残る', store.usedSince(5_000) === 5_000 && store.usedSince(9_000) === 5_000);
    await store.forget({ id, by: { kind: 'system' }, tombstone: false });
    t.ok('消した記憶の使った時刻は残さない', !store.usedAt().has(id) && !usedInPlace());

    // 正本へ届かなかった分は、写しから再送する。
    const dataDir = path.join(root, 'offline');
    await fs.mkdir(dataDir);
    const disk = await openPlaces({ dataDir, onError: () => {} });
    const mirror = disk.of(null);
    await mirror.write(m => [m.change('bot', BOT, places.of(null).get('bot', BOT).data)]);
    const offline = createMemoryStore({ dataDir, places: disk, now });
    let pending;
    try {
      await mirror.connect({ ...disk.placeOf(PC), write: async () => { throw new Error('切断'); } });
      pending = (await offline.add({ layer: BOT, text: '切断中の記憶', by: HUMAN })).entry;
      t.ok('切断中は手元で読め、履歴は未送信', offline.get(pending.id)?.text === pending.text
        && !mirror.online && !offline.recordsSince(0, BOT).length);
    } finally { offline.close(); disk.close(); }
    const again = await openPlaces({ dataDir, onError: () => {} });
    const reader = createMemoryStore({ dataDir, places: again, now });
    try {
      await again.of(null).connect(again.placeOf(PC));
      const logs = reader.recordsSince(0, BOT);
      t.ok('再起動してつなぎ直しても記憶と追加履歴は 1 件ずつ', reader.entries(BOT).length === 1
        && logs.length === 1 && logs[0].id === pending.id && logs[0].text === pending.text && reader.get(pending.id)?.text === pending.text);
    } finally { reader.close(); again.close(); }

    // ---- 純関数
    t.ok('oneLine は連続の空白と改行を畳む', oneLine('  a \n\n b\t c ') === 'a b c');
  } finally {
    for (const item of opened) item.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
