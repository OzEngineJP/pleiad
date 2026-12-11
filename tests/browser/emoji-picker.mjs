// node tests/browser/emoji-picker.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// 絵文字ピッカー（web/emoji-picker.mjs）を実ブラウザーで確かめる。開く口はボードの列の ⋮ →「アイコンを変える…」。
// 見えている行と前後 1 画面分だけを描く（全部の 1363 個は描かない）／描かない行の分も高さは空けてあり、どこまでスクロールしても
// 行が抜けず、各絵文字の位置は全部を描いたときと同じ（行の高さ 32px・節は詰めて並ぶ）／タブで飛ぶ・検索と Enter・今の印・
// 最近使った・既定に戻す・Esc・Tab で 1 つずつ送る（描いた範囲の端を越えても進む）は今までどおり。
import assert from 'node:assert/strict';
import { startRig } from '../lib/child-modal-rig.mjs';

const menu = '.pop.menu.shared-popover';
const ROW = 32; // ボタン 30px + 行の間 2px（style.css の .egrid）
const rig = await startRig({ tag: 'emoji-picker' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const channel = await invoke('channels.create', { name: 'Picker' });
  const created = await invoke('channels.organizeThreads', { channelId: channel.id, action: 'createStatus', name: '進行中', icon: '🚧' });
  const status = created.threadStatuses.find((s) => s.name === '進行中');
  const page = rig.page;
  await page.addInitScript(() => localStorage.setItem('pleiad-channel-view', JSON.stringify({ view: 'board', layout: 'cols' })));
  await page.goto(rig.url + '#pleiad/channels/channel/' + encodeURIComponent(channel.id));
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  const column = page.locator(`.bd-host [data-board-group="${status.id}"]`);
  await column.waitFor();

  const pop = page.locator('#iconPop');
  const open = async () => {
    await column.locator('.bd-col-head').hover();
    await column.locator('.bd-ib[aria-haspopup="menu"]').click();
    await page.locator(`${menu} .li`, { hasText: 'アイコンを変える' }).click();
    await pop.locator('.egrid button').first().waitFor();
    // 開くときの拡大の動きが終わるまで待つ（位置を測るので）
    await pop.evaluate((p) => Promise.all(p.getAnimations({ subtree: true }).map((a) => a.finished.catch(() => {}))));
  };
  const frame = () => page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const scrollTo = async (top) => { await pop.locator('.ebody').evaluate((b, y) => { b.scrollTop = y; }, top); await frame(); };
  /** 描いているボタンと節の位置（.ebody の中）。行の位置は格子の上端からの差 */
  const snapshot = () => pop.locator('.ebody').evaluate((body) => ({
    scrollTop: body.scrollTop, height: body.clientHeight, scrollHeight: body.scrollHeight,
    secs: [...body.querySelectorAll('.esec')].map((sec) => {
      const grid = sec.querySelector('.egrid');
      // .ebody の中での位置（見出しの高さは端数があるので、丸めずに測る）。開くときの拡大の動きが終わってから測る
      const origin = body.getBoundingClientRect().top - body.scrollTop;
      const round = (v) => Math.round(v * 100) / 100;
      const rect = (n) => n.getBoundingClientRect();
      const gridTop = round(rect(grid).top - origin);
      const left = rect(grid).left;
      return {
        cat: sec.dataset.cat, top: round(rect(sec).top - origin), bottom: round(rect(sec).bottom - origin), gridTop, gridHeight: round(rect(grid).height),
        cols: getComputedStyle(grid).gridTemplateColumns.split(' ').length,
        buttons: [...grid.querySelectorAll('button')].map((b) => ({ e: b.dataset.e, y: Math.round(rect(b).top - origin - gridTop), x: Math.round(rect(b).left - left), on: b.classList.contains('on') })),
      };
    }),
  }));

  // ---- 開いた直後: 見えている行と、その下の 1 画面分だけ（下の 1 画面分は、出た後のコマで 1/4 画面ずつ足す）
  await open();
  await page.waitForFunction((row) => {
    const body = document.querySelector('#iconPop .ebody');
    const last = [...body.querySelectorAll('.egrid button')].at(-1);
    return last && last.getBoundingClientRect().bottom >= body.getBoundingClientRect().top + 2 * body.clientHeight - row;
  }, ROW);
  const first = await snapshot();
  const count = (s) => s.secs.reduce((n, sec) => n + sec.buttons.length, 0);
  // 描いてよいのは 3 画面分の行（見えている 1 画面 + 前後 1 画面ずつ）と、節の境で端数を切り上げる分まで
  const most = (Math.ceil((3 * first.height) / ROW) + 4) * 8;
  assert.ok(count(first) > 50, `見えている行は描く（${count(first)} 個）`);
  assert.ok(count(first) <= most, `見えていない行を描かない（${count(first)} 個。全部は 1363 個）`);
  const below = first.secs.flatMap((s) => s.buttons.map((b) => s.gridTop + b.y)).filter((y) => y >= first.scrollTop + first.height);
  assert.ok(below.length >= 8, `見えている範囲の下の 1 画面分も描いておく（${below.length} 個）`);
  assert.deepEqual(first.secs.map((s) => s.cat), ['smileys', 'nature', 'food', 'activity', 'travel', 'objects', 'symbols', 'flags'], '節と見出しは全部置く');

  // ---- 上から下まで 1 画面より短い幅で送り、各絵文字の位置・行の抜け・描く数を見る
  const seen = new Map(); // `${節}:${絵文字}` -> 格子の中での位置
  const heights = new Map();
  let maxButtons = 0;
  for (let y = 0; ; y += 140) {
    await scrollTo(y);
    const s = await snapshot();
    maxButtons = Math.max(maxButtons, count(s));
    let prevBottom = 0;
    for (const sec of s.secs) {
      if (prevBottom) assert.ok(Math.abs(sec.top - prevBottom) < 0.05, `節は詰めて並ぶ（${sec.cat}: ${sec.top} / ${prevBottom}）`);
      prevBottom = sec.bottom;
      if (heights.has(sec.cat)) assert.equal(sec.gridHeight, heights.get(sec.cat), `${sec.cat} の格子の高さは送っても変わらない`);
      heights.set(sec.cat, sec.gridHeight);
      for (const b of sec.buttons) {
        const key = `${sec.cat}:${b.e}`;
        const at = `${b.x},${b.y}`;
        if (seen.has(key)) assert.equal(at, seen.get(key), `${key} の位置は送っても変わらない`);
        seen.set(key, at);
      }
      // 見えている範囲に掛かる行は全部描いてある
      const rowsTop = sec.gridTop + 2;
      const rowsBottom = sec.gridTop + sec.gridHeight - 6;
      const from = Math.max(s.scrollTop, rowsTop);
      const to = Math.min(s.scrollTop + s.height, rowsBottom);
      if (from < to) {
        const ys = sec.buttons.map((b) => sec.gridTop + b.y);
        assert.ok(ys.length && Math.min(...ys) <= from + 2 && Math.max(...ys) + 30 >= to, `${sec.cat} の見えている行が抜けない（${s.scrollTop}px）`);
      }
    }
    if (s.scrollTop + s.height >= s.scrollHeight - 1) break;
  }
  assert.ok(maxButtons <= most, `送っても描く数は 3 画面分まで（最大 ${maxButtons} 個）`);
  // 各節の格子: 行は 32px おきに上から隙間なく並び、高さは行の数 × 32px + 上下の余白（全部を描いたときと同じ）
  for (const [cat, height] of heights) {
    const ys = [...seen].filter(([k]) => k.startsWith(`${cat}:`)).map(([, at]) => Number(at.split(',')[1]));
    const rows = new Set(ys);
    const n = ys.length;
    const cols = first.secs.find((s) => s.cat === cat).cols;
    assert.equal(rows.size, Math.ceil(n / cols), `${cat} の行は抜けずに全部描いた（${n} 個・${rows.size} 行）`);
    assert.deepEqual([...rows].sort((a, b) => a - b), Array.from({ length: rows.size }, (_, i) => 2 + i * ROW), `${cat} の行は 32px おき`);
    // 上の余白 2px + 行 × 30px + 行の間 (行 - 1) × 2px + 下の余白 6px
    assert.ok(Math.abs(height - (rows.size * ROW + 6)) < 0.05, `${cat} の格子の高さは全部を描いたときと同じ（${height}）`);
  }
  assert.ok(seen.size > 1300, `全部の絵文字に届く（${seen.size} 個）`);
  const current = [...seen.keys()].filter((k) => k.endsWith(':🚧'));
  assert.ok(current.length >= 1, '今のアイコンも一覧にある');

  // ---- タブで飛ぶ: 節の頭が上に来て、その行を描いている
  for (const [i, cat] of [[7, 'flags'], [4, 'travel'], [0, 'smileys']]) {
    await pop.locator('.etab').nth(i).click();
    await frame();
    const s = await snapshot();
    const sec = s.secs.find((x) => x.cat === cat);
    assert.ok(Math.abs(sec.top - s.scrollTop) <= 1 || s.scrollTop + s.height >= s.scrollHeight - 1, `${cat} のタブで節の頭へ飛ぶ`);
    assert.ok(sec.buttons.some((b) => b.y === 2), `${cat} の先頭の行を描いている`);
  }
  // 今のアイコンに印（その節へ飛んで、見えるところまで送る）
  const [onCat] = current[0].split(':');
  await pop.locator('.etab').nth(first.secs.findIndex((s) => s.cat === onCat)).click();
  await frame();
  const onSec = (await snapshot()).secs.find((x) => x.cat === onCat);
  await scrollTo(onSec.gridTop + Number(seen.get(current[0]).split(',')[1]) - 100);
  assert.equal(await pop.locator('.egrid button.on').first().getAttribute('data-e'), '🚧', '今のアイコンに印が付く');

  // ---- 検索: 件数の見出し・Enter で先頭を選ぶ
  const field = pop.locator('input.field');
  await field.fill('cat');
  await pop.locator('.esec[data-cat="search"]').waitFor();
  assert.match(await pop.locator('.esec[data-cat="search"] .head').textContent(), /^\d+ 件$/, '検索の見出しは件数');
  const top = await pop.locator('.egrid button').first().getAttribute('data-e');
  await field.fill('該当しない語zzz');
  await pop.locator('.ebody .empty', { hasText: '該当なし' }).waitFor();
  await field.fill('cat');
  await pop.locator('.esec[data-cat="search"]').waitFor();
  await scrollTo(10000); // 下へ送っていても、Enter は先頭の候補
  await field.press('Enter');
  await pop.waitFor({ state: 'hidden' });
  await page.waitForFunction(([sel, e]) => document.querySelector(sel)?.textContent.includes(e), [`.bd-host [data-board-group="${status.id}"] .bd-col-head`, top]);

  // ---- 最近使った: 次に開くと先頭に、選んだ絵文字
  await open();
  const recent = pop.locator('.esec[data-cat="recent"]');
  await recent.waitFor();
  assert.equal(await recent.locator('.egrid button').first().getAttribute('data-e'), top, '選んだ絵文字が最近使ったの先頭に出る');
  assert.equal(await recent.locator('.egrid button').first().getAttribute('class'), 'on', '今のアイコン（選んだもの）に印が付く');
  // 押して選ぶ
  const second = await pop.locator('.esec[data-cat="nature"] .egrid button').first();
  await pop.locator('.etab').nth(1).click();
  const picked = await second.getAttribute('data-e');
  await second.click();
  await pop.waitFor({ state: 'hidden' });
  await page.waitForFunction(([sel, e]) => document.querySelector(sel)?.textContent.includes(e), [`.bd-host [data-board-group="${status.id}"] .bd-col-head`, picked]);

  // ---- 既定に戻す・Esc
  await open();
  await pop.locator('button.li', { hasText: '既定に戻す' }).click();
  await pop.waitFor({ state: 'hidden' });
  await page.waitForFunction((sel) => !document.querySelector(sel)?.textContent.trim(), `.bd-host [data-board-group="${status.id}"] .bd-col-head .ts-chip-icon`);
  await open();
  await field.press('Escape');
  await pop.waitFor({ state: 'hidden' });

  // ---- Tab で 1 つずつ順に送る。開いた直後に描いた範囲（200 個より少ない）の端を越えても次の絵文字へ進み、Shift+Tab で同じ道を戻る
  await open();
  const focused = () => page.evaluate(() => {
    const b = document.activeElement;
    const grid = b?.closest('#iconPop .egrid');
    if (!grid) return null;
    const r = b.getBoundingClientRect();
    const g = grid.getBoundingClientRect();
    return { e: b.dataset.e, cat: b.closest('.esec').dataset.cat, x: Math.round(r.left - g.left), y: Math.round(r.top - g.top) };
  });
  await pop.locator('.esec[data-cat="smileys"] .egrid button').first().focus();
  const forward = [await focused()];
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press('Tab');
    forward.push(await focused());
  }
  const left = forward[0].x;
  for (let i = 1; i < forward.length; i++) {
    const [a, b] = [forward[i - 1], forward[i]];
    assert.ok(b, `Tab ${i} 回目も絵文字の上`);
    const next = a.cat === b.cat
      ? (b.y === a.y && b.x === a.x + ROW) || (b.y === a.y + ROW && b.x === left)
      : b.y === 2 && b.x === left;
    assert.ok(next, `Tab ${i} 回目は次の絵文字（${JSON.stringify(a)} → ${JSON.stringify(b)}）`);
  }
  const back = [forward.at(-1)];
  for (let i = 0; i < 200; i++) {
    await page.keyboard.press('Shift+Tab');
    back.push(await focused());
  }
  assert.deepEqual(back.map((s) => s?.e), forward.map((s) => s.e).reverse(), 'Shift+Tab で同じ道を戻る');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'hidden' });

  assert.deepEqual(rig.pageErrors, [], 'ページのエラーが無い');
  console.log('emoji-picker: ok');
} finally {
  await rig.close();
}
