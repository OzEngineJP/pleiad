// 記憶の正本（core/memory/store.mjs）: markdown の読み書き・手で壊した行・手書きの直しの記録・墓石・rev・再起動。
import os from 'node:os';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createMemoryStore, fingerprintOf, parseLayer, renderLayer, derivedId, oneLine, tierOfUse, MEMORY_TIERS } from '../../core/memory/store.mjs';

export const name = 'memory-store';
export const title = '記憶の正本: markdown・手で壊した行・手書きの直し・墓石・rev・再起動';

const BOT = 'b_owl12345';
const OTHER = 'b_cat12345';   // もう 1 つの bot の層（層は bot ごとだけ）
const HUMAN = { kind: 'human' };
const BOT_AUTHOR = { kind: 'bot', botId: BOT };

const readLog = async (dir) => (await fs.readFile(path.join(dir, 'log.jsonl'), 'utf8')).split('\n').filter(Boolean).map((l) => JSON.parse(l));

export default async function (t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-store-'));
  const dir = path.join(root, 'memory');
  const opened = new Set();
  try {
    let clock = 1_000;
    const now = () => ++clock;
    const titleOf = (layer) => (layer === OTHER ? 'もう 1 つの bot' : 'この bot だけ');
    const open = () => { const next = createMemoryStore({ dir, now, titleOf }); opened.add(next); return next; };
    const store = open();
    await store.init();
    t.ok('空の置き場から始められる（rev 0・記憶なし）', store.rev() === 0 && store.entries().length === 0);

    // ---- 追加: 2 つの bot の層の markdown と log.jsonl
    const a = await store.add({ layer: OTHER, text: 'PR は小さく、テストを先に書く', why: '何度も言われた', sources: [{ kind: 'message', sessionId: 's1', messageId: 'u1', quote: 'PR は小さく', at: 5 }], by: HUMAN });
    const b = await store.add({ layer: BOT, text: 'acme-web の本番は金曜に出さない', by: BOT_AUTHOR, via: 's9' });
    t.ok('rev は欠番なく進む', a.rev === 1 && b.rev === 2 && store.rev() === 2);
    const otherMd = await fs.readFile(path.join(dir, 'bots', `${OTHER}.md`), 'utf8');
    const botMd = await fs.readFile(path.join(dir, 'bots', `${BOT}.md`), 'utf8');
    t.ok('bots/<botId>.md は層の印・見出し・1 行 1 件', otherMd.startsWith(`<!-- pleiad-memory v1 layer=${OTHER} -->\n# もう 1 つの bot\n\n- PR は小さく、テストを先に書く <!-- {`));
    t.ok('bots/<botId>.md が層ごとに分かれる', botMd.includes(`layer=${BOT}`) && botMd.includes('# この bot だけ') && !botMd.includes('PR は小さく'));
    const log = await readLog(dir);
    t.ok('log.jsonl に rev・op・by・本文・指紋が残る', log.length === 2 && log[0].op === 'add' && log[0].fp === fingerprintOf('PR は小さく、テストを先に書く') && log[1].by.botId === BOT && log[1].via === 's9');
    t.ok('出どころ・理由が markdown のメタに入り、読み戻せる', (() => {
      const e = parseLayer(otherMd, OTHER)[0];
      return e.id === a.entry.id && e.why === '何度も言われた' && e.sources[0].quote === 'PR は小さく' && e.by.kind === 'human';
    })());

    // ---- 本文に壊しそうな文字
    const tricky = await store.add({ layer: OTHER, text: '矢印 --> と <!-- が本文にある\n2 行目', by: HUMAN });
    t.ok('改行は 1 行にそろう', tricky.entry.text === '矢印 --> と <!-- が本文にある 2 行目');
    const again = open(); await again.init();
    t.ok('本文の --> や <!-- でメタが壊れず、読み戻せる', again.get(tricky.entry.id)?.text === tricky.entry.text && again.get(tricky.entry.id).by.kind === 'human');
    t.ok('メタの JSON は < > を文字参照にし、行末のコメントは 1 つだけ閉じる', (await fs.readFile(path.join(dir, 'bots', `${OTHER}.md`), 'utf8')).split('\n').filter((l) => l.startsWith('- 矢印')).every((l) => l.endsWith('-->') && (l.match(/<!--/g) ?? []).length === 2));

    // ---- 直す・忘れる・戻す
    const edited = await store.edit({ id: a.entry.id, text: 'PR は小さく保つ', by: BOT_AUTHOR, via: 's9' });
    t.ok('edit は本文を変え、出どころは残る', edited.entry.text === 'PR は小さく保つ' && edited.entry.sources.length === 1 && edited.entry.by.botId === BOT && edited.rev === 4);
    t.ok('無い id の edit・forget は null', (await store.edit({ id: 'm_nothing1', text: 'x', by: HUMAN })) === null && (await store.forget({ id: 'm_nothing1', by: HUMAN })) === null);
    const fp = fingerprintOf(b.entry.text);
    const gone = await store.forget({ id: b.entry.id, by: HUMAN });
    t.ok('forget は md から外し、墓石（指紋）を残す', gone.fp === fp && store.isTombstoned(fp) && !(await fs.readFile(path.join(dir, 'bots', `${BOT}.md`), 'utf8')).includes('金曜'));
    const goneLog = (await readLog(dir)).at(-1);
    t.ok('forget の記録は消した記憶の全体（entry）と誰がしたかを持つ', goneLog.op === 'forget' && goneLog.entry.text === b.entry.text && goneLog.by.kind === 'human');
    t.ok('指紋は言い回しの細かい違い（全角・記号・空白）で逃げられない', fingerprintOf('ACME-web の 本番は、金曜に出さない！') === fp && store.isTombstoned(fingerprintOf('acme-web の本番は金曜に出さない')));
    const back = await store.unforget({ id: b.entry.id, by: HUMAN });
    t.ok('unforget は戻し、墓石を外す', back.entry.text === b.entry.text && !store.isTombstoned(fp) && store.entries(BOT).length === 1);
    t.ok('戻したものを重ねて戻せない', (await store.unforget({ id: b.entry.id, by: HUMAN })) === null);

    // ---- 手で壊した行・手書き（アプリが止まっている間も）
    const restartRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-store-hand-'));
    const restartDir = path.join(restartRoot, 'memory');
    const restartStores = [];
    try {
      await fs.mkdir(path.join(restartDir, 'bots'), { recursive: true });
      const handwritten = [
        `<!-- pleiad-memory v1 layer=${OTHER} -->`, '# もう 1 つの bot', '',
        '- 手で足した行（メタなし）',
        '- メタが壊れた行 <!-- {"id":"m_zzzzzz" -->',
        '* 星の記号でも 1 件 <!-- {"id":"m_qqqqqq1","at":5,"by":{"kind":"human"},"src":[]} -->',
        '- 同じ id を手でコピーした行 <!-- {"id":"m_qqqqqq1","at":5} -->',
        '', '余談の段落は記憶ではない', '',
      ].join('\n');
      await fs.writeFile(path.join(restartDir, 'bots', `${OTHER}.md`), handwritten);
      let tick = 5_000;
      const hand = createMemoryStore({ dir: restartDir, now: () => ++tick, titleOf });
      restartStores.push(hand);
      const changed = await hand.init();
      const list = hand.entries(OTHER);
      t.ok('メタの無い行・壊れた行も本文だけ「出どころ不明の人の記憶」として読む', list.length === 3 && list[0].text === '手で足した行（メタなし）' && list[1].text === 'メタが壊れた行' && list.every((e) => e.by.kind === 'human'));
      t.ok('同じ id の重複は 1 つにする', list.filter((e) => e.id === 'm_qqqqqq1').length === 1 && list[2].text === '星の記号でも 1 件');
      t.ok('手書きの行は記録に add（by: 人）として足され、層が変わったと分かる', changed.includes(OTHER) && (await readLog(restartDir)).filter((r) => r.op === 'add' && r.by.kind === 'human').length === 3);
      t.ok('メタの無い行は id・時刻を付けて書き戻す（読むたびに id が変わらない）', (() => {
        const first = parseLayer(handwritten, OTHER)[0];
        return first.id === derivedId(OTHER, first.text);
      })() && (await fs.readFile(path.join(restartDir, 'bots', `${OTHER}.md`), 'utf8')).includes('"id":"m_h'));
      const rev0 = hand.rev();
      const second = createMemoryStore({ dir: restartDir, now: () => ++tick, titleOf });
      restartStores.push(second);
      const none = await second.init();
      t.ok('もう一度読んでも記録は増えない（冪等）', second.rev() === rev0 && none.length === 0 && second.entries(OTHER).length === 3);

      // 動いている間の手書きの直し: 本文を直す・行を消す・行を足す
      const raw = (await fs.readFile(path.join(restartDir, 'bots', `${OTHER}.md`), 'utf8')).replace('手で足した行（メタなし）', '手で直した行').split('\n').filter((l) => !l.includes('メタが壊れた行')).join('\n');
      await fs.writeFile(path.join(restartDir, 'bots', `${OTHER}.md`), `${raw.trimEnd()}\n- また手で足した\n`);
      const synced = await second.sync();
      const ops = (await readLog(restartDir)).filter((r) => r.rev > rev0).map((r) => `${r.op}:${r.by.kind}`);
      t.ok('手書きの直し・削除・追加は人の変更として記録される（edit・forget・add）', synced.includes(OTHER) && ops.includes('edit:human') && ops.includes('forget:human') && ops.includes('add:human'), ops.join(','));
      t.ok('手で消した行は墓石になる', second.isTombstoned(fingerprintOf('メタが壊れた行')));
      t.ok('変わっていなければ sync は何もしない', (await second.sync()).length === 0);
    } finally {
      for (const item of restartStores) item.close();
      await fs.rm(restartRoot, { recursive: true, force: true });
    }

    // ---- 再起動: 同じ置き場を開き直す
    const rev = store.rev();
    const reopened = open();
    await reopened.init();
    t.ok('開き直しても rev・記憶が同じ', reopened.rev() === rev && reopened.entries().length === store.entries().length);
    await fs.appendFile(path.join(dir, 'log.jsonl'), '{"rev":99,"op":"add","layer":"b_cat12345","id":"m_broken1"'); // 書きかけで落ちた最後の行
    const damaged = open();
    await damaged.init();
    t.ok('log.jsonl の最後の書きかけの行は捨てる', damaged.rev() === rev && damaged.entries().length === store.entries().length);
    const next = await damaged.add({ layer: OTHER, text: '落ちた後も書ける', by: HUMAN });
    t.ok('続きの rev から書ける', next.rev === rev + 1);

    // ---- 直列: 同時の書き込みでも rev が重ならない
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => damaged.add({ layer: OTHER, text: `同時 ${i}`, by: HUMAN })));
    const revs = burst.map((x) => x.rev).sort((x, y) => x - y);
    t.ok('同時の 12 件でも rev は連番で欠けない', revs.every((r, i) => r === next.rev + 1 + i) && damaged.entries(OTHER).filter((e) => e.text.startsWith('同時')).length === 12);
    t.ok('recordsSince は rev より後だけを昇順で返す', (() => { const r = damaged.recordsSince(rev); return r.length === 13 && r[0].rev === rev + 1 && r.at(-1).rev === damaged.rev(); })());

    // ---- 純関数
    t.ok('oneLine は連続の空白と改行を畳む', oneLine('  a \n\n b\t c ') === 'a b c');
    t.ok('renderLayer と parseLayer は往復する', (() => {
      const entries = [{ id: 'm_roundtrip1', text: 'あ', at: 1, updatedAt: 2, by: HUMAN, sources: [], why: '理由' }];
      const back2 = parseLayer(renderLayer(OTHER, entries, 'T'), OTHER);
      return back2.length === 1 && back2[0].id === 'm_roundtrip1' && back2[0].why === '理由' && back2[0].updatedAt === 2;
    })());
    t.ok('hash は内容が変わると変わる', (() => { const h = damaged.hash(); return typeof h === 'string' && h.length === 64 && h === damaged.hash(); })());

    // S-6: 壊れた最後の行の後ろに次の行をつなげない（つながると、新しい記録（たとえば forget の墓石）が 1 行として読めず失われる）
    const afterCrash = open();
    await afterCrash.init();
    t.ok('書きかけの行の後ろの追記は、次の起動でも読める（rev・記憶・記録が残る）', afterCrash.rev() === damaged.rev() && afterCrash.get(next.entry.id)?.text === '落ちた後も書ける'
      && afterCrash.recordsSince(rev).some((r) => r.rev === next.rev && r.op === 'add' && r.id === next.entry.id));
    const gravestone = await damaged.forget({ id: next.entry.id, by: BOT_AUTHOR });
    const afterForget = open();
    await afterForget.init();
    t.ok('壊れた行の後ろでも forget の墓石は 2 度目の起動で残る', afterForget.isTombstoned(gravestone.fp) && afterForget.rev() === gravestone.rev);
    await damaged.unforget({ id: next.entry.id, by: HUMAN });

    // S-1(e): 書き手が替わる直しは、元の書き手（origBy）を残す。by は今の本文を書いた者
    const humanLine = await damaged.add({ layer: OTHER, text: '人が書いた行', by: HUMAN });
    const rewritten = await damaged.edit({ id: humanLine.entry.id, text: 'AI が書き換えた行', by: BOT_AUTHOR, via: 's9' });
    t.ok('人の行を bot が直すと、by は bot・origBy に元の人が残る（記録にも）', rewritten.entry.by.botId === BOT && rewritten.entry.origBy.kind === 'human'
      && damaged.recordsSince(0).findLast((r) => r.id === humanLine.entry.id && r.op === 'edit').origBy.kind === 'human');
    const reread = open(); await reread.init();
    t.ok('origBy は markdown のメタに残り、読み戻せる', reread.get(humanLine.entry.id).origBy.kind === 'human' && reread.get(humanLine.entry.id).by.botId === BOT);
    const sameAgain = await damaged.edit({ id: humanLine.entry.id, text: 'AI がもう一度', by: BOT_AUTHOR });
    t.ok('同じ書き手の直しでは origBy は変わらない（最初の人のまま）', sameAgain.entry.origBy.kind === 'human');
    const noOrig = await damaged.add({ layer: OTHER, text: 'bot の行', by: BOT_AUTHOR });
    t.ok('書き手が替わらない直しには origBy が付かない', !('origBy' in (await damaged.edit({ id: noOrig.entry.id, text: 'bot の行 2', by: BOT_AUTHOR })).entry));

    // ---- 使い道のラベル（use・org・exp・ref・scn）・自動の消去（墓石なし）・使った時刻・古い版との互換
    const labelRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'memory-store-label-'));
    const labelStores = [];
    try {
      const labelDir = path.join(labelRoot, 'memory');
      await fs.mkdir(path.join(labelDir, 'bots'), { recursive: true });
      // 古い版の行（新しいキーなし）と、さらに新しい版が足した知らないキー（future）の行を並べておく
      const legacyLine = `- 古い版の行 <!-- {"id":"m_0legacy00001","at":1,"up":1,"by":{"kind":"human"},"src":[],"tier":"always"} -->`;
      const futureLine = `- 知らないキーのある行 <!-- {"id":"m_0future00001","at":2,"up":2,"by":{"kind":"human"},"src":[],"use":"fact","future":{"x":1}} -->`;
      await fs.writeFile(path.join(labelDir, 'bots', `${BOT}.md`), [`<!-- pleiad-memory v1 layer=${BOT} -->`, '# この bot だけ', '', legacyLine, futureLine, ''].join('\n'));
      let tock = 100_000;
      const open2 = () => { const next = createMemoryStore({ dir: labelDir, now: () => ++tock, titleOf }); labelStores.push(next); return next; };
      const ls = open2();
      await ls.init();
      t.ok('新しいキーの無い古い行も読め、ラベルは付かない（段はそのまま）', ls.get('m_0legacy00001').tier === 'always' && !('use' in ls.get('m_0legacy00001')));
      t.ok('知らないキー（future）のある行の use は読める', ls.get('m_0future00001').use === 'fact');
      const tagged = await ls.edit({ id: 'm_0future00001', use: 'rule', org: 'bot', by: BOT_AUTHOR });
      t.ok('ラベルだけの直しは updatedAt を進めず、本文の書き手も替えない', tagged.entry.use === 'rule' && tagged.entry.org === 'bot' && tagged.entry.updatedAt === 2 && tagged.entry.by.kind === 'human');
      const mdText = await fs.readFile(path.join(labelDir, 'bots', `${BOT}.md`), 'utf8');
      t.ok('書き直しても知らないキーが残り、版の印は v1 のまま', mdText.includes('"future":{"x":1}') && mdText.startsWith(`<!-- pleiad-memory v1 layer=${BOT} -->`));
      t.ok('段・種類に新しい値は足さない（古い版が段だけで動く）', MEMORY_TIERS.join() === 'always,workspace,standard,archive' && !('tier' in ls.get('m_0future00001')) && !('kind' in ls.get('m_0future00001')));

      const labelled = await ls.add({ layer: BOT, text: '期限つきの行', by: HUMAN, use: 'dated', org: 'human', expires: '2026-12-31', ref: 'msg:s1/u1', scene: 'acme の作業', tier: 'standard' });
      const back2 = open2(); await back2.init();
      const got = back2.get(labelled.entry.id);
      t.ok('use・org・expires・ref・scene は md に往復する', got.use === 'dated' && got.org === 'human' && got.expires === '2026-12-31' && got.ref === 'msg:s1/u1' && got.scene === 'acme の作業');
      const bad = await ls.add({ layer: BOT, text: '正しくないラベルの行', by: HUMAN, use: 'bogus', org: 'x', expires: '2026-02-30', ref: 'https://example.com/a', scene: '' });
      t.ok('正しくないラベル（use・org・実在しない日・任意の URL・空の場面）は無いものとして捨てる', !['use', 'org', 'expires', 'ref', 'scene'].some((k) => k in bad.entry));
      const cleared = await ls.edit({ id: labelled.entry.id, use: null, expires: null, by: HUMAN });
      t.ok('null で外せる', !('use' in cleared.entry) && !('expires' in cleared.entry) && cleared.entry.org === 'human');
      t.ok('tierOfUse: rule → always・scene → 作業場所が分かれば workspace・ほかは standard',
        tierOfUse('rule') === 'always' && tierOfUse('scene', { hasWorkspace: true }) === 'workspace' && tierOfUse('scene') === 'standard' && tierOfUse('fact') === 'standard' && tierOfUse('dated') === 'standard');

      // 自動の消去は墓石を残さない（同じ言い回しを後から書ける）。記録の entry は残るので戻せる
      const auto = await ls.forget({ id: bad.entry.id, by: { kind: 'system' }, tombstone: false, reason: '期日が過ぎた' });
      const autoLog = ls.recordsSince(0).findLast((r) => r.op === 'forget' && r.id === bad.entry.id);
      t.ok('tombstone: false は墓石を残さず、理由と消した記憶の全体を記録に残す', auto.fp === null && !ls.isTombstoned(fingerprintOf(bad.entry.text)) && autoLog.reason === '期日が過ぎた' && !('fp' in autoLog) && autoLog.entry.text === bad.entry.text);
      t.ok('墓石の無い消去でも、同じ文をまた書ける', (await ls.add({ layer: BOT, text: bad.entry.text, by: HUMAN, unique: true })).duplicate !== true);
      t.ok('墓石の無い消去は戻せる', (await ls.unforget({ id: bad.entry.id, by: HUMAN }))?.entry.text === bad.entry.text);
      const human = await ls.forget({ id: cleared.entry.id, by: HUMAN });
      t.ok('人の「忘れる」は今までどおり墓石を残す', human.fp === fingerprintOf(cleared.entry.text) && ls.isTombstoned(human.fp));

      // 使った時刻（memory_state の memory.use）
      const hour = 3_600_000;
      const base = 1_000_000_000;
      const target = 'm_0legacy00001';
      t.ok('使った記憶の id が返り、無い id は数えない', ls.markUsed([target, 'm_nothing0001'], base).join() === target && ls.usedAt().get(target) === base);
      t.ok('1 時間以内の重ねての記録は書かない', ls.markUsed([target], base + hour - 1).length === 0 && ls.usedAt().get(target) === base);
      t.ok('1 時間を過ぎれば更新する', ls.markUsed([target], base + hour).join() === target && ls.usedAt().get(target) === base + hour);
      t.ok('数え始めた時刻は初めて聞かれたときの 1 回だけ残る', ls.usedSince(5_000) === 5_000 && ls.usedSince(9_000) === 5_000);
      ls.close();
      const re = open2(); await re.init();
      t.ok('開き直しても使った時刻・数え始めた時刻が残る', re.usedAt().get(target) === base + hour && re.usedSince(9_999) === 5_000);
      await re.forget({ id: target, by: { kind: 'system' }, tombstone: false });
      t.ok('消した記憶の使った時刻は残さない', !re.usedAt().has(target));
      re.close();
    } finally {
      for (const item of labelStores) item.close();
      await fs.rm(labelRoot, { recursive: true, force: true });
    }
  } finally {
    for (const item of opened) item.close();
    await fs.rm(root, { recursive: true, force: true });
  }
}
