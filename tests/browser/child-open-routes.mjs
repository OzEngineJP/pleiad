import { scrollToHistory } from '../lib/scroll-history.mjs';
import '../lib/source-read-guard.cjs';
// 委譲の子（孫を含む）の会話は、メインの画面には出ない。会話を開く入口は、依頼元の根の会話をメインに、子をモーダルで出す。実ブラウザー。
//   1. 電話の承認通知の ?open=<子の id>: 根がメイン（pleiad-current）・子がモーダル。Esc で根に戻る（モーダルが閉じるだけ）
//   2. ?open=<孫の id>: 孫でも同じ（根まで辿る）
//   3. 依頼元の会話を消した子は根として扱い、メインで開く（モーダルは開かない）
//   4. 保存していた「開いていた会話」が子の id なら、起動で根になる（モーダルは復元しない）
//   5. 脇の検索（委譲した会話を含める）の結果を押す: 根がメイン・子がモーダルで、一致した発言のところへ着く
//   6. モーダルの見出しに「会話として開く ↗」が無く、メインの見出しに「↖ 依頼元」の入口が無い
//   7. 開く途中の入れ替わり: 子の結果を押した直後（0〜1.5 秒）に別の会話の結果を押すと、後の会話だけが開く（子のモーダルを後から重ねない）
//   8. 子 → 孫を続けて開くと、最後に呼んだ孫で終わる
//   8b. 子 A のモーダルを開いている最中・開いたあとに、別の根の子 B を開く（モーダルを閉じてすぐ開き直す）: ページのエラー無し・B のモーダルが正しく出る
//   9. ベル（通知の一覧）の「あなた待ち」の行（宛先が根・子・孫）: 根がメイン・子（孫）がモーダル。根の行はモーダルを開かない
// 実行: node tests/browser/child-open-routes.mjs   （CHILD_OPEN_SHOTS=<dir> で画面も撮る）
// 本物のサーバー（fake バックエンド・一時のデータ置き場・別ポート）だけと話す。実データには触れない。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { agentBrowser } from '../lib/agent-browser-sync.mjs';
import { startServer, ROOT } from '../lib/server.mjs';
import { open } from '../lib/ws-client.mjs';

fs.mkdirSync(path.join(ROOT, 'temporary'), { recursive: true });
const base = fs.mkdtempSync(path.join(ROOT, 'temporary', 'child-open-routes-'));
const work = path.join(base, 'work');
fs.mkdirSync(work);
const shots = process.env.CHILD_OPEN_SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
const ab = agentBrowser(base);
// errors は --json でないと本文が出ない（素の出力は行頭の印だけで、中身の無い「✗」になり、文字列の検査が素通りする）
const pageErrorLog = () => JSON.stringify(JSON.parse(ab('errors', '--json')).data.errors);
const clearPageErrors = () => { ab('errors', '--clear', '--json'); };
const evaluate = (fn, arg) => {
  const code = `(${fn.toString()})(${JSON.stringify(arg) ?? ''})`;
  return JSON.parse(ab('eval', '--json', '--base64', Buffer.from(code).toString('base64'))).data.result;
};
const sleep = ms => new Promise(r => setTimeout(r, ms));
const wait = async (fn, label, ms = 30_000) => {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    if (await fn()) return;
    await sleep(150);
  }
  throw new Error(`timeout: ${label}`);
};
const shot = (name) => { if (shots) { try { ab('screenshot', path.join(shots, `${name}.png`)); } catch (e) { console.log('shot failed', name, e.message.slice(0, 80)); } } };
let server, client;
try {
  server = await startServer({ dataDir: path.join(base, 'data'), env: { PLEIAD_BACKENDS: 'fake', PLEIAD_LOCALE: 'ja' } });
  console.log(`fake server pid=${server.child.pid} port=${server.port}`);
  client = await open({ ...server });
  await client.cmd('authLogin', { backend: 'fake' });
  await client.cmd('completeSetup', { backend: 'fake' });

  const ply = (name, args) => 'ply:' + JSON.stringify({ name, arguments: args });
  const delegate = async (parent, args) => {
    const mark = client.mark();
    for (let tries = 0; ; tries++) {
      try { await client.cmd('runTurn', { sessionId: parent, prompt: ply('pleiad_delegate', { backend: 'fake', kind: 'mechanical', ...args }) }); break; }
      catch (error) { if (tries >= 80) throw error; await sleep(250); }
    }
    const res = await client.waitFor(e => e.sessionId === parent && e.type === 'tool.result', { from: mark, ms: 30_000 });
    return JSON.parse(res.text);
  };
  const completed = async (taskId) => {
    await wait(async () => (await client.cmd('agentTasks')).find(r => r.taskId === taskId)?.status === 'completed', `task ${taskId} completed`, 60_000);
    return (await client.cmd('agentTasks')).find(r => r.taskId === taskId);
  };

  // 根 → 子 → 孫
  const first = await client.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:根の会話' });
  const root = first.sessionId;
  const kid = await delegate(root, { title: '子の仕事', task: `echo:子のしるし ${'KIDMARK'}` });
  const kidRow = await completed(kid.taskId);
  const grand = await delegate(kidRow.sessionId, { title: '孫の仕事', task: 'echo:孫のしるし GRANDMARK' });
  const grandRow = await completed(grand.taskId);
  // 依頼元を消した子（別の木）
  const second = await client.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:消す根' });
  const orphanTask = await delegate(second.sessionId, { title: '取り残された子', task: 'echo:取り残しのしるし' });
  const orphanRow = await completed(orphanTask.taskId);
  // 依頼元のターンがまだ終わっていないと消せない（CANNOT_DELETE）。終わるまで待つ
  for (let tries = 0; ; tries++) {
    try { await client.cmd('deleteSession', { sessionId: second.sessionId }); break; }
    catch (error) { if (error.code !== 'CANNOT_DELETE' || tries >= 80) throw error; await sleep(250); }
  }
  // 別の根（検索で子と並ぶ結果。開く途中の入れ替わりの相手）と、根の会話の埋め草（根を読み込む間を長くする）
  const third = await client.runTurn({ backend: 'fake', cwd: work, prompt: 'echo:別の根 KIDMARK GRANDMARK OTHERROOT' });
  for (let i = 0; i < 30; i++) await client.runTurn({ sessionId: root, prompt: `echo:埋め草 ${i} ${'あ'.repeat(120)}` });
  // 別の根の子（子 A のモーダルを開いたまま、別の根の子 B を開く場面の B）
  const thirdKidTask = await delegate(third.sessionId, { title: '別の根の子', task: 'echo:別の根の子 GRANDMARK THIRDKIDMARK' });
  const thirdKidRow = await completed(thirdKidTask.taskId);
  // あなた待ち（承認待ち）の子・孫・ひ孫。通知は「依頼を出した会話」が宛先なので、根・子・孫の 3 つの行ができる
  const taskSession = async (taskId) => (await client.cmd('agentTasks')).find(r => r.taskId === taskId)?.sessionId;
  const askKid = await delegate(root, { title: '承認待ちの子', task: 'ask' });
  await wait(() => taskSession(askKid.taskId), 'ask child session');
  const askKidId = await taskSession(askKid.taskId);
  const askGrand = await delegate(kidRow.sessionId, { title: '承認待ちの孫', task: 'ask' });
  await wait(() => taskSession(askGrand.taskId), 'ask grandchild session');
  const askGrandId = await taskSession(askGrand.taskId);
  await client.waitFor(e => e.type === 'permission' && e.sessionId === askKidId, { from: 0, ms: 30_000 });
  await client.waitFor(e => e.type === 'permission' && e.sessionId === askGrandId, { from: 0, ms: 30_000 });
  const askGreat = await delegate(grandRow.sessionId, { title: '承認待ちのひ孫', task: 'ask' });
  await wait(() => taskSession(askGreat.taskId), 'ask great-grandchild session');
  const askGreatId = await taskSession(askGreat.taskId);
  await client.waitFor(e => e.type === 'permission' && e.sessionId === askGreatId, { from: 0, ms: 30_000 });
  console.log('root', root, 'child', kidRow.sessionId, 'grandchild', grandRow.sessionId, 'orphan', orphanRow.sessionId);

  const pageUrl = `http://127.0.0.1:${server.port}/?token=${server.token}`;
  ab('set', 'viewport', '1280', '800');
  const boot = (extra = '') => {
    ab('open', pageUrl + extra);
  };
  const current = () => evaluate(() => localStorage.getItem('pleiad-current'));
  const modal = () => evaluate(() => ({ open: document.getElementById('workDialog').open, sessionId: document.getElementById('workBody').dataset.sessionId ?? null, kind: document.getElementById('workBody').dataset.paneKind ?? null }));
  const ready = async () => {
    await wait(() => evaluate(() => !!document.querySelector('#groups .row[data-session], #groups [role=treeitem]')), 'session list');
    evaluate(() => document.getElementById('onboardingDialog')?.close());
  };

  // ---- 1. ?open=<子>
  boot(`&open=${kidRow.sessionId}`);
  await ready();
  await wait(async () => (await modal()).open && (await modal()).sessionId === kidRow.sessionId, 'the child opens in the modal');
  assert.equal(await current(), root, 'the root conversation is the main one');
  assert.equal(evaluate(() => document.getElementById('parentChatEntry')), null, 'no "requester" entry in the main heading');
  assert.equal(evaluate(() => document.querySelectorAll('#workHead .bg-open').length), 0, 'no "open as conversation" arrow in the modal heading');
  await wait(() => evaluate(scrollToHistory, { body: 'workBody', text: 'KIDMARK' }), 'scroll to the original request');
  assert.ok(evaluate(() => document.getElementById('workBody').textContent.includes('KIDMARK')), 'the child thread is shown');
  shot('child-1280');
  ab('press', 'Escape');
  await wait(async () => !(await modal()).open, 'Esc closes the modal');
  assert.equal(await current(), root, 'Esc returns to the root (the main conversation never changed)');
  console.log('PASS: ?open=<child> → root in main, child in the modal, Esc returns to the root');

  // ---- 2. ?open=<孫>
  boot(`&open=${grandRow.sessionId}`);
  await ready();
  await wait(async () => (await modal()).open && (await modal()).sessionId === grandRow.sessionId, 'the grandchild opens in the modal');
  assert.equal(await current(), root, 'a grandchild also puts the root in main');
  await wait(() => evaluate(scrollToHistory, { body: 'workBody', text: 'GRANDMARK' }), 'scroll to the original request');
  assert.ok(evaluate(() => document.getElementById('workBody').textContent.includes('GRANDMARK')), 'the grandchild thread is shown');
  ab('press', 'Escape');
  await wait(async () => !(await modal()).open, 'Esc closes the modal (grandchild)');
  console.log('PASS: ?open=<grandchild> → root in main, grandchild in the modal');

  // ---- 3. 依頼元を消した子は根: メインで開く
  boot(`&open=${orphanRow.sessionId}`);
  await ready();
  await wait(async () => (await current()) === orphanRow.sessionId, 'the orphan child opens in main');
  assert.equal((await modal()).open, false, 'no modal for a child whose requester was deleted');
  console.log('PASS: a child whose requester was deleted opens in main');

  // ---- 4. 保存していた子の id は、起動で根になる
  evaluate((id) => localStorage.setItem('pleiad-current', id), kidRow.sessionId);
  boot();
  await ready();
  await wait(async () => (await current()) === root, 'the saved child id becomes the root');
  await sleep(600);
  assert.equal((await modal()).open, false, 'the modal is not restored');
  console.log('PASS: a saved child id is remapped to the root on start; the modal is not restored');

  // ---- 5. 脇の検索（委譲した会話を含める）
  evaluate(() => { const q = document.getElementById('q'); q.focus(); });
  evaluate(() => { const q = document.getElementById('q'); q.value = 'GRANDMARK'; q.dispatchEvent(new Event('input', { bubbles: true })); });
  await sleep(600);
  evaluate(() => document.querySelector('.filter-mount .notion-filter-trigger').click());
  await sleep(300);
  evaluate(() => [...document.querySelectorAll('.notion-filter-pop .notion-filter-kind-row')].find(n => /含める/.test(n.textContent))?.click());
  await sleep(300);
  evaluate(() => { const li = [...document.querySelectorAll('.notion-filter-pop .notion-filter-check-row')].find(n => /委譲の子と bot の会話/.test(n.textContent)); li?.querySelector('input')?.click(); });
  await wait(() => evaluate(() => !!document.querySelector('#groups .row.res[data-session]')), 'a search result row');
  // 依頼元の子の会話にも孫への依頼文（GRANDMARK）が残るので、結果は複数。孫の行を選ぶ
  const ids = evaluate(() => [...document.querySelectorAll('#groups .row.res[data-session]')].map((n) => n.dataset.session));
  assert.ok(ids.includes(grandRow.sessionId), 'the grandchild is in the results when delegated conversations are included: ' + ids.join(','));
  // 着いた発言に輪（flash）が付く瞬間は 1.3 秒しかないので、押す前に見張りを置く
  evaluate(() => {
    window.__hit = { flashed: false, uuid: null };
    new MutationObserver((list) => {
      for (const r of list) if (r.type === 'attributes' && r.target.classList?.contains('flash') && r.target.closest('#workBody')) {
        window.__hit.flashed = true; window.__hit.uuid = r.target.closest('[data-hit-uuid]')?.dataset.hitUuid ?? null;
      }
    }).observe(document.getElementById('workDialog'), { attributes: true, subtree: true, attributeFilter: ['class'] });
  });
  evaluate((id) => [...document.querySelectorAll('#groups .row.res[data-session]')].find((n) => n.dataset.session === id).click(), grandRow.sessionId);
  await wait(async () => (await modal()).open && (await modal()).sessionId === grandRow.sessionId, 'the result opens in the modal');
  assert.equal(await current(), root, 'the root is in main after opening a result');
  await wait(() => evaluate(() => window.__hit.flashed), 'the matched message is flashed inside the modal thread');
  const hit = evaluate(() => window.__hit);
  assert.ok(hit.uuid, 'the flashed message is a real message row (data-hit-uuid)');
  shot('search-1280');
  console.log('PASS: a search result for a grandchild → root in main, grandchild in the modal');

  // ---- 7・8. 開く途中の入れ替わり（脇の検索の結果を、間を空けて続けて押す）
  const results = () => evaluate(() => [...document.querySelectorAll('#groups .row.res[data-session]')].map((n) => n.dataset.session));
  const pressResults = (steps) => evaluate((list) => { for (const [id, ms] of list) setTimeout(() => document.querySelector(`#groups .row.res[data-session="${id}"]`)?.click(), ms); }, steps);
  const searchTerm = async (term, expectIds) => {
    evaluate((v) => { const q = document.getElementById('q'); q.focus(); q.value = v; q.dispatchEvent(new Event('input', { bubbles: true })); }, term);
    await wait(async () => { const r = await results(); return expectIds.every((id) => r.includes(id)); }, `search results for ${term}`);
  };
  const settleModal = () => sleep(2600);
  await searchTerm('GRANDMARK', [kidRow.sessionId, grandRow.sessionId, third.sessionId, thirdKidRow.sessionId]);
  // 出発点: 別の根をメインに（モーダルは閉じる）
  const goThird = async () => {
    if ((await modal()).open) { evaluate(() => document.querySelector('#workDialog [data-close]').click()); await wait(async () => !(await modal()).open, 'close modal before starting'); }
    await wait(async () => (await results()).includes(third.sessionId), 'results are back');
    pressResults([[third.sessionId, 0]]);
    await wait(async () => (await current()) === third.sessionId, 'the other root is in main');
    await sleep(400);
  };
  clearPageErrors();
  for (const gap of [0, 100, 300, 700, 1500]) {
    await goThird();
    pressResults([[kidRow.sessionId, 0], [third.sessionId, gap]]);
    await sleep(gap + 300);
    await settleModal();
    const m = await modal();
    assert.equal(await current(), third.sessionId, `gap ${gap}: the later-selected conversation stays in main`);
    assert.equal(m.open, false, `gap ${gap}: no child modal is stacked on the later conversation (modal=${JSON.stringify(m)})`);
  }
  console.log('PASS: choosing another conversation soon after a child result opens only the later one (no stale modal)');

  // 子 → 孫を続けて。最後に呼んだ孫で終わる（同じ瞬間・少し間を空けて）
  for (const gap of [0, 250]) {
    await goThird();
    pressResults([[kidRow.sessionId, 0], [grandRow.sessionId, gap]]);
    await wait(async () => (await modal()).open && (await modal()).sessionId === grandRow.sessionId, `gap ${gap}: the grandchild shows`);
    await settleModal();
    assert.equal((await modal()).sessionId, grandRow.sessionId, `gap ${gap}: the grandchild is still the one shown after settling`);
    assert.equal(await current(), root, `gap ${gap}: the root is in main`);
  }
  const pageErrors = pageErrorLog();
  assert.ok(!/Cannot set properties of null|TypeError/.test(pageErrors), 'no page error (bg.view null) while opening in a row: ' + pageErrors.slice(0, 300));
  console.log('PASS: child then grandchild in a row ends on the grandchild (last call wins)');

  // 子 A のモーダルを開いている（最中・開き終わり）まま、別の根の子 B を開く。A のモーダルを閉じてすぐ B を開き直す道で、
  // 閉じる側の close イベントが非同期のため、開き直した B の view を null にして "Cannot set properties of null" になっていなかった
  clearPageErrors();
  for (const [label, settled, gap] of [['A open', true, 0], ['A in flight, gap 0', false, 0], ['A in flight, gap 100', false, 100]]) {
    await goThird();
    pressResults(settled ? [[kidRow.sessionId, 0]] : [[kidRow.sessionId, 0], [thirdKidRow.sessionId, gap]]);
    if (settled) {
      await wait(async () => (await modal()).open && (await modal()).sessionId === kidRow.sessionId, `${label}: A shows`);
      await sleep(600);
      pressResults([[thirdKidRow.sessionId, 0]]);
    }
    await wait(async () => (await modal()).open && (await modal()).sessionId === thirdKidRow.sessionId, `${label}: B shows in the modal`);
    await settleModal();
    const m = await modal();
    assert.equal(m.sessionId, thirdKidRow.sessionId, `${label}: B is still the modal after settling (modal=${JSON.stringify(m)})`);
    assert.ok(m.open, `${label}: the modal is open`);
    assert.equal(await current(), third.sessionId, `${label}: B's root is in main`);
    assert.ok(evaluate(() => document.getElementById('workBody').textContent.includes('THIRDKIDMARK')), `${label}: B's thread is painted in the modal`);
  }
  const openErrors = pageErrorLog();
  assert.ok(!/Cannot set properties of null|TypeError/.test(openErrors), 'no page error (bg.view null) when opening another root\'s child over an open child: ' + openErrors.slice(0, 300));
  console.log('PASS: opening another root\'s child over (or right after) a child modal shows it, with no page error');

  // ---- 9. 通知の画面（レールの 🔔）: あなた待ちの子・孫
  const bellRows = () => evaluate(() => [...document.querySelectorAll('.nlist .row[data-n]')].map((n) => n.textContent.replace(/\s+/g, ' ').trim()));
  const openBell = async () => {
    if ((await modal()).open) { evaluate(() => document.querySelector('#workDialog [data-close]').click()); await wait(async () => !(await modal()).open, 'close modal before the bell'); }
    evaluate(() => { if (!document.querySelector('.nlist')) document.getElementById('faceNotifications').click(); });
    await wait(async () => (await bellRows()).length > 0, 'the notifications screen lists notifications');
  };
  const pressApprovalRow = (index) => evaluate((i) => { const rows = [...document.querySelectorAll('.nlist .row[data-n]')].filter((n) => n.textContent.includes('承認を待っています')); rows[i]?.click(); return rows.length; }, index);
  await goThird();
  // 承認待ちの行（根・子・孫それぞれが「あなた待ち」の宛先）をすべて押す。根は根がメインのまま、子・孫は根がメイン・子（孫）がモーダルで開く
  // 通知は「依頼を出した会話」が宛先: 承認待ちの子 → 根、承認待ちの孫 → 子、承認待ちのひ孫 → 孫
  const outcomes = [];
  let approvalRows = 3;
  for (let i = 0; i < approvalRows; i++) {
    await openBell();
    if (i === 0) console.log('bell rows:', JSON.stringify((await bellRows()).slice(0, 4)));
    approvalRows = await pressApprovalRow(i);
    assert.ok(approvalRows >= 3, `the three approval-waiting rows are in the bell (${approvalRows})`);
    await wait(async () => (await current()) === root, `bell row ${i}: the root is in main`);
    await sleep(1200);
    const m = await modal();
    outcomes.push(m.open ? m.sessionId : 'root');
    assert.equal(await current(), root, `bell row ${i}: the root is in main after settling`);
  }
  assert.deepEqual([...outcomes].sort(), ['root', kidRow.sessionId, grandRow.sessionId].sort(), `the bell reached the root (no modal), the child and the grandchild (${JSON.stringify(outcomes)})`);
  console.log('PASS: bell ("waiting for you") rows for root / child / grandchild → root in main, the child (grandchild) in the modal');
  shot('bell-grandchild-1280');

  // ---- 画面の撮影（CHILD_OPEN_SHOTS のときだけ）: 1280・760・360・暗い画面で、モーダルの見出し（↗ なし）と検索から開いた直後
  if (shots) {
    const variants = [['760', 760, 800, false], ['360', 360, 760, false], ['dark', 1280, 800, true]];
    for (const [label, w, h, dark] of variants) {
      ab('set', 'viewport', String(w), String(h));
      ab('set', 'media', dark ? 'dark' : 'light');
      boot(`&open=${grandRow.sessionId}`);
      await wait(async () => (await modal()).open && (await modal()).sessionId === grandRow.sessionId, `shot ${label}: the grandchild opens`);
      evaluate(() => document.getElementById('onboardingDialog')?.close());
      await sleep(500);
      shot(`child-${label}`);
      ab('press', 'Escape');
      await wait(async () => !(await modal()).open, `shot ${label}: Esc closes the modal`);
      // 検索から開いた直後。狭い画面は脇が引き出しなので、開いてから探す
      try {
        if (w <= 700) { evaluate(() => document.getElementById('openSidebar')?.click()); await sleep(500); }
        evaluate(() => { const q = document.getElementById('q'); q.focus(); q.value = 'GRANDMARK'; q.dispatchEvent(new Event('input', { bubbles: true })); });
        await sleep(600);
        // 「委譲した会話を含める」は保存されるので、入っていなければ入れる（入っているものを押すと切れる）
        evaluate(() => document.querySelector('.filter-mount .notion-filter-trigger').click());
        await sleep(300);
        evaluate(() => [...document.querySelectorAll('.notion-filter-pop .notion-filter-kind-row')].find(n => /含める/.test(n.textContent))?.click());
        await sleep(300);
        evaluate(() => { const input = [...document.querySelectorAll('.notion-filter-pop .notion-filter-check-row')].find(n => /委譲の子と bot の会話/.test(n.textContent))?.querySelector('input'); if (input && !input.checked) input.click(); });
        await sleep(300);
        ab('press', 'Escape');
        await sleep(300);
        await wait(() => evaluate(() => !!document.querySelector('#groups .row.res[data-session]')), `shot ${label}: a search result row`, 10_000);
        evaluate((id) => [...document.querySelectorAll('#groups .row.res[data-session]')].find((n) => n.dataset.session === id)?.click(), grandRow.sessionId);
        await wait(async () => (await modal()).open && (await modal()).sessionId === grandRow.sessionId, `shot ${label}: the result opens in the modal`, 10_000);
        await sleep(300);
        shot(`search-${label}`);
      } catch (error) { console.log(`shot search-${label} skipped:`, error.message); }
    }
  }
  console.log('ALL PASS');
} finally {
  try { ab('close'); } catch { /* 開いていなくてもよい */ }
  client?.close();
  await server?.stop();
  fs.rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
