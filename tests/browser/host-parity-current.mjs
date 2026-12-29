// 「今開いている会話の情報」が、自分のホスト（A）とほかのホスト（B）で同じに動くことの画面試験。
// 同じ会話を 2 台に作り、同じ操作をして、画面の結果と送った先を比べる。土台は tests/lib/multi-host-screen.mjs。
// 会話の行の取り口（web/conversation-rows.mjs）が手元の一覧だけを見るように戻ると、B の側が落ちる。
// PLEIAD_PARITY_SHOTS にフォルダーを渡すと、A と B の画面を撮って置く。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from 'playwright-core';
import { delegateChild, waitChildDone } from '../lib/child-modal-rig.mjs';
import { startDesktopHosts } from '../lib/desktop-hosts.mjs';
import { startMultiHostScreenFixture, multiHostInitScript } from '../lib/multi-host-screen.mjs';
import { ROOT } from '../lib/server.mjs';
import { loadSqlite } from '../../core/db.mjs';

const WAIT = { timeout: 20_000 }; // wait: 2 台のサーバーと画面の起動をまたぐ上限
const WIDE = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };
const SHOTS = process.env.PLEIAD_PARITY_SHOTS;

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label, timeout = 20_000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    last = await read();
    if (last) return last;
    await sleep(150); // wait: 画面とサーバーの反映を待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

const temp = await mkdtemp(path.join(os.tmpdir(), 'pleiad-host-parity-current-'));

/** Antigravity を外で使ったことにする置き場（閲覧だけの会話を 1 つ持つ）。ホームを分けるので、作業場所の既定も分かる */
async function externalHome(side) {
  const home = path.join(temp, `home-${side}`);
  const dir = path.join(home, '.gemini', 'antigravity-cli');
  await mkdir(dir, { recursive: true });
  const { DatabaseSync } = loadSqlite();
  const db = new DatabaseSync(path.join(dir, 'conversation_summaries.db'));
  db.exec(`create table conversation_summaries (conversation_id text primary key, title text, preview text, step_count integer,
    last_modified_time text, workspace_uris text, agent_name text, parent_conversation_id text, nesting_depth integer)`);
  db.prepare('insert into conversation_summaries values (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`ext-${side}`, `外で進めた作業 ${side}`, '', 3,
    new Date(Date.now() - 3600_000).toISOString(), JSON.stringify([pathToFileURL(home).href]), null, null, 0);
  db.close();
  return home;
}

async function hostOptions(side, join) {
  const home = await externalHome(side);
  const bin = name => `node "${path.join(ROOT, 'tests', 'lib', name)}"`;
  return { join, prefs: { rowsNoticeShown: ['relay'] }, env: { HOME: home, USERPROFILE: home,
    PLEIAD_BACKENDS: 'fake,codex,antigravity', PLEIAD_CODEX_BIN: bin('fake-codex.mjs'), PLEIAD_AGY_BIN: bin('fake-agy.mjs') } };
}

/** 実行の途中で Pleiad を更新で止めた会話（再起動の前に作る） */
async function seedStopped(host, side) {
  const pending = host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: 'slow' }).catch(() => null);
  await sleep(1500); // wait: ターンが走り出してから止める
  await host.client.cmd('abort', { reason: 'update' });
  const stopped = (await pending)?.sessionId;
  assert.ok(stopped, `${side}: 中断した会話がある`);
  await host.client.cmd('setTitle', { sessionId: stopped, title: `中断 ${side}` });
  return stopped;
}

/** 本文のある会話と、委譲した子。fake の履歴はプロセスの中だけなので、再起動の後に作る */
async function seedChat(host, side, stopped) {
  const sid = (await host.client.runTurn({ backend: 'fake', cwd: host.cwd, prompt: `echo:parity parent ${side}` })).sessionId;
  await host.client.cmd('setTitle', { sessionId: sid, title: `会話 ${side}` });
  const { taskId } = await delegateChild(host, sid, { title: `子の作業 ${side}`, task: `echo:parity child ${side}` });
  await waitChildDone(host, taskId);
  const rows = await host.client.cmd('invoke', { op: 'sessions.list', args: {} });
  const child = rows.find(row => row.delegation?.taskId === taskId)?.id;
  assert.ok(child, `${side}: 委譲した子の会話がある`);
  return { host, side, sid, child, stopped };
}

let desktop, fixture, browser, page;
const failures = [];
const pageErrors = [];

async function scenario(name, run) {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    await shot(`fail-${failures.length}`);
    console.log(`FAIL ${name}\n     ${error.message.split('\n').slice(0, 8).join('\n     ')}`);
  }
  await page.keyboard.press('Escape').catch(() => {});
  await page.keyboard.press('Escape').catch(() => {});
  await page.setViewportSize(WIDE).catch(() => {});
}

const shot = async name => { if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); };

const isLocal = at => at.host === fixture.local;
const rowOf = (at, id) => page.locator(isLocal(at) ? `#groups .row[data-session="${id}"]` : `[data-remote-session="${id}"][data-host="${at.host.hostId}"]`).first();

const headerTitle = () => page.locator('#conversationTitle input').inputValue(); // 題は書き換えられる欄
const titleIs = title => until(async () => (await headerTitle()).startsWith(title), `題が「${title}」`);

async function select(at, id = at.sid, title = `会話 ${at.side}`) {
  await page.setViewportSize(WIDE);
  await rowOf(at, id).click();
  await titleIs(title);
}

/** 会話を開いて、スマホの幅で頭の ⋯ の項目を読む（menu は開いたまま） */
async function headerMenu(at) {
  await select(at);
  await page.setViewportSize(PHONE);
  await page.locator('#sessionMore').click();
  await page.locator('[role^=menuitem]:visible').first().waitFor(WAIT);
  return (await page.locator('[role^=menuitem]:visible').allInnerTexts()).map(text => text.replace(/\s+/g, ' ').trim());
}

async function contextDialog(at) {
  await headerMenu(at);
  await page.locator('[role^=menuitem]:visible').filter({ hasText: 'コンテキスト' }).click();
  const dialog = page.locator('dialog[open]');
  await dialog.getByRole('switch').waitFor(WAIT);
  return dialog;
}

const sent = (mark, key) => {
  const since = fixture.proxy.since(mark);
  return side => since[side].filter(call => call.command === key).map(call => call.args);
};

try {
  desktop = await startDesktopHosts(temp);
  fixture = await startMultiHostScreenFixture({
    localOptions: await hostOptions('a', desktop.keep), remoteOptions: [await hostOptions('b', desktop.join)],
  });
  for (const host of [fixture.local, fixture.remote]) await host.client.cmd('authLogin', { backend: 'codex' });
  const stoppedA = await seedStopped(fixture.local, 'a');
  const stoppedB = await seedStopped(fixture.remote, 'b');
  // 中断の帯は「そのホストがその後に起動した」会話を数えるので、2 台とも立て直す
  for (const host of [fixture.local, fixture.remote]) { host.client.close(); await host.server.stop(); await host.restart(); }
  const A = await seedChat(fixture.local, 'a', stoppedA);
  const B = await seedChat(fixture.remote, 'b', stoppedB);

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  page = await browser.newPage({ viewport: WIDE, locale: 'ja-JP' });
  page.setDefaultTimeout(10_000); // wait: 1 つの操作の上限
  page.on('pageerror', error => pageErrors.push(error.message));
  await desktop.attach(page);
  await page.addInitScript(multiHostInitScript(fixture));
  await page.addInitScript(() => { window.plyDesktop.onNotificationClick = listener => { window.__notify = listener; return () => {}; }; });
  await page.goto(fixture.url);
  await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
  const later = page.getByRole('button', { name: 'あとで', exact: true });
  if (await later.isVisible()) await later.click();
  await rowOf(B, B.sid).waitFor(WAIT);
  await rowOf(A, A.sid).waitFor(WAIT);

  await scenario('25 中断した会話に「再開」が出て、その会話のホストで再開する', async () => {
    await until(async () => /2 件/.test(await page.locator('#resumeStrip').innerText()), 'まとめて再開の帯が 2 台分を数える');
    for (const at of [A, B]) {
      await select(at, at.stopped, `中断 ${at.side}`);
      await page.locator('#resume').waitFor(WAIT);
      await shot(`25-${at.side}`);
    }
    const mark = fixture.proxy.mark();
    await page.locator('#resume').click();
    const of = await until(() => { const read = sent(mark, 'resume'); return read('remote').length && read; }, 'B の再開が届く');
    assert.deepEqual(of('remote').map(args => args.sessionId), [B.stopped], 'B の会話は B で再開する');
    assert.deepEqual(of('local'), [], '手元には再開を送らない');
  });

  await scenario('26 スマホの幅の頭の ⋯ に、B でも同じ項目が出る', async () => {
    const a = await headerMenu(A); await shot('26-a'); await page.keyboard.press('Escape');
    const b = await headerMenu(B); await shot('26-b');
    // 使用量は手元の PC の登録と枠なので、ほかのホストの会話には出さない
    assert.deepEqual(b, a.filter(text => text !== '使用量'));
  });

  await scenario('27 コンテキストの自動圧縮をこの会話だけ切ると、その会話のホストへ送り、失敗と出ない', async () => {
    for (const at of [A, B]) {
      const dialog = await contextDialog(at);
      const mark = fixture.proxy.mark();
      await dialog.getByRole('switch').click();
      await dialog.getByText('自動圧縮はオフ').waitFor(WAIT);
      const of = sent(mark, 'setConversationAutoCompaction');
      const [to, other] = at === A ? ['local', 'remote'] : ['remote', 'local'];
      assert.deepEqual(of(to).map(args => [args.sessionId, args.off]), [[at.sid, true]], `${at.side}: 会話のホストへ送る`);
      assert.deepEqual(of(other), [], `${at.side}: ほかへは送らない`);
      await shot(`27-${at.side}-off`);
      await dialog.getByRole('switch').click();
      await until(async () => await dialog.getByText('自動圧縮はオフ').count() === 0, `${at.side}: 戻す`);
      assert.equal(await page.getByText(/保存できませんでした|失敗しました/).count(), 0, `${at.side}: 失敗の知らせが出ない`);
      await page.keyboard.press('Escape');
    }
  });

  await scenario('27 コンテキストの自動圧縮の表示は、その会話のホストの設定を使う', async () => {
    const set = (at, enabled) => at.host.client.cmd('invoke', { op: 'settings.set', args: { key: 'compaction.auto', value: { enabled } } });
    await set(A, true); await set(B, false);
    const text = async at => {
      const value = await (await contextDialog(at)).innerText();
      await shot(`27-${at.side}`);
      await page.keyboard.press('Escape');
      return value;
    };
    try {
      assert.doesNotMatch(await text(A), /自動圧縮はオフ/, 'A（自分のホストの設定は有効）');
      assert.match(await text(B), /自動圧縮はオフ/, 'B（そのホストの設定は無効）');
    } finally { await set(B, true); }
  });

  await scenario('28 次のエージェントを変えてからモードを変えると、次の送信の設定に入る', async () => {
    const results = [];
    for (const at of [A, B]) {
      await select(at);
      const mark = fixture.proxy.mark();
      const pick = async key => page.locator(`#modelPop [data-key="${key}"]`).first().click();
      await page.locator('#modelChip').click();
      await pick('nav:agent'); await pick('backend:codex');
      await until(() => sent(mark, 'setTurnSettings')(at === A ? 'local' : 'remote').some(args => args.backend === 'codex'), `${at.side}: 次のエージェントの予約`);
      if (!await page.locator('#modelPop [data-key="nav:mode"]').isVisible()) await page.locator('#modelChip').click();
      await pick('nav:mode');
      const modes = page.locator('#modelPop [data-key^="mode:"]');
      await modes.nth(1).click();
      const of = await until(() => { const read = sent(mark, 'setTurnSettings'); return read(at === A ? 'local' : 'remote').some(args => args.mode) && read; }, `${at.side}: モードを送る`);
      assert.deepEqual(of(at === A ? 'remote' : 'local'), [], `${at.side}: ほかへは送らない`);
      const rows = await at.host.client.cmd('invoke', { op: 'sessions.list', args: {} });
      const row = await until(async () => (await at.host.client.cmd('invoke', { op: 'sessions.list', args: {} })).find(x => x.id === at.sid && x.nextSettings?.mode), `${at.side}: 予約にモードが入る`);
      results.push({ backend: row.nextSettings.backend, mode: row.nextSettings.mode, current: rows.find(x => x.id === at.sid).backend });
      await shot(`28-${at.side}`);
      await page.keyboard.press('Escape');
      await at.host.client.cmd('setTurnSettings', { sessionId: at.sid, cancel: true });
    }
    assert.deepEqual(results[1], results[0]);
  });

  await scenario('29 「!」のコマンドは、その会話のホストで実行する', async () => {
    for (const at of [A, B]) {
      await select(at);
      await page.locator('#prompt').click();
      await page.keyboard.type('!');
      await page.keyboard.type(`echo shell-${at.side}`);
      const mark = fixture.proxy.mark();
      await page.keyboard.press('Control+Enter');
      await page.locator('#thread').getByText('exit 0').first().waitFor(WAIT);
      const of = sent(mark, 'runShell');
      const [to, other] = at === A ? ['local', 'remote'] : ['remote', 'local'];
      assert.deepEqual(of(to).map(args => args.command), [`echo shell-${at.side}`], `${at.side}: 会話のホストで実行する`);
      assert.deepEqual(of(other), [], `${at.side}: ほかでは実行しない`);
      await shot(`29-${at.side}`);
    }
  });

  await scenario('30 閲覧だけの会話は、B でも入力欄が止まり、理由が出る', async () => {
    for (const at of [A, B]) {
      await select(at, `ext-${at.side}`, `外で進めた作業 ${at.side}`);
      await until(() => page.locator('#prompt').evaluate(box => box.disabled === true), `${at.side}: 入力欄が止まる`);
      await page.getByText('閲覧用 — Antigravity で作った会話は、Pleiad から続けられません。').first().waitFor(WAIT);
      await shot(`30-${at.side}`);
    }
  });

  await scenario('31 新しい会話の欄は、選んだホストの前の作業場所で始まり、最近の場所が出る', async () => {
    // #newSession は脇の絞り込みの既定のホストで欄を開く。手元の会話から欄を 1 回開き、手元で確かめた後に欄のホストを切り替える
    await select(A);
    await page.locator('#newSession').click();
    await until(async () => !(await headerTitle()).startsWith('会話 '), '新しいチャットの欄になる');
    for (const at of [A, B]) {
      if (at === B) {
        await page.locator('#cwdChip').click();
        await page.locator('#cwdPop .host-picker-summary').click();
        await page.locator(`#cwdPop .host-picker-option input[value="${B.host.hostId}"]`).check();
        await page.keyboard.press('Escape');
        if (await page.locator('#cwdPop').isVisible()) await page.locator('#cwdChip').click();
      }
      await until(async () => /\/ work\b/.test(await page.locator('#cwdChip').innerText()), `${at.side}: 作業場所は work（ホームではない）`);
      assert.equal((await page.locator('#cwdChip').innerText()).includes(B.host.name), at === B, `${at.side}: 欄のホスト`);
      await page.locator('#cwdChip').click();
      const recent = page.locator('#cwdPop [role="listbox"]').filter({ hasText: 'work' });
      if (!await recent.count()) await page.locator('#cwdPop .host-picker-back').click();
      await recent.first().waitFor(WAIT);
      const listed = (await recent.first().innerText()).split(path.win32.sep).join('/');
      assert.ok(listed.includes(`/${at === B ? B.host.name : 'local'}/work`), `${at.side}: 最近の場所はそのホストのもの（${listed}）`);
      await shot(`31-${at.side}`);
      await page.locator('#cwdChip').click(); // 閉じる
    }
  });

  await scenario('33 子の会話の欄の最近の作業場所は、その子のホストの場所', async () => {
    for (const at of [A, B]) {
      await select(at, `ext-${at.side}`, `外で進めた作業 ${at.side}`);
      await page.evaluate(([id, hostId]) => window.__notify(id, hostId ?? undefined), [at.child, at === A ? null : at.host.hostId]);
      await page.locator('#workDialog[open]').waitFor(WAIT);
      await page.locator('#workDialog').getByText(`parity child ${at.side}`).first().waitFor(WAIT);
      await page.locator('#wkCwdChip').click();
      const recent = page.locator('.clistbox [role=option]:visible');
      await recent.first().waitFor(WAIT);
      const listed = (await recent.allInnerTexts()).join(' | ').split(path.win32.sep).join('/');
      assert.ok(listed.includes(`/${at === B ? B.host.name : 'local'}/work`) && !listed.includes(`/${at === B ? 'local' : B.host.name}/work`),
        `${at.side}: 最近の場所はそのホストのもの（${listed}）`);
      await shot(`33-${at.side}`);
      await page.locator('#wkCwdChip').click();
      await page.keyboard.press('Escape');
      await page.locator('#workDialog[open]').waitFor({ state: 'detached', ...WAIT }).catch(() => {});
    }
  });

  await scenario('32 子の会話の通知は、B でも親の会話の上に重ねて開く', async () => {
    for (const at of [A, B]) {
      await select(at, `ext-${at.side}`, `外で進めた作業 ${at.side}`);
      await page.evaluate(([id, hostId]) => window.__notify(id, hostId ?? undefined), [at.child, at === A ? null : at.host.hostId]);
      await page.locator('#workDialog[open]').waitFor(WAIT);
      await page.locator('#workDialog').getByText(`parity child ${at.side}`).first().waitFor(WAIT);
      await titleIs(`会話 ${at.side}`);
      await shot(`32-${at.side}`);
      await page.keyboard.press('Escape');
      await page.locator('#workDialog[open]').waitFor({ state: 'detached', ...WAIT }).catch(() => {});
    }
  });

  assert.deepEqual(pageErrors, [], '画面のエラーが無い');
  assert.deepEqual(failures, [], '落ちた場面がある');
} finally {
  await browser?.close();
  await fixture?.close();
  await desktop?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
