// 組織のクラウドのホストの形（止まっている → 起きている途中 → つながった）を実際の画面で通す、軽い 5 場面（PR の CI で流す）。
// 土台は tests/lib/cloud-host-screen.mjs（PC 版の画面 1 つ・手元のサーバー・本番と同じ構成のクラウドのホスト）。
// 画面を開き直すたびにクラウドは止まった状態から始まる。止まっている間の読み取りは偽の Plus の stopped-read がクラウドのホストの今のデータから答え、
// 起こす・起きたは画面の橋（cloudControl）で動かす。残りの場面（別ホストの bot の返事・人の @・ルーティンの時刻・ブラウザー版）は cloud-host-screen-flows.mjs（main に入った後の CI）。
//
// 各場面が守るもの（元の直し）:
//   - 止まったクラウドに、チャンネルと bot を作る（#1070）: 入口を開くだけでは起こさず、名前を決めて確定したときに 1 回だけ起こして作る
//   - チャンネルの設定と @ の候補（#1072）: 止まっていても @ に bot が出る。設定は起こして開き、起きたらメンバーが出る
//   - 下書き → 開き直し → 送る（#1073）: 開き直しても下書きは捨てず、クラウドの会話へ送る（手元へは何も届かない）
//   - エージェントの欄を開くだけでは起こさず、起動を押したときだけ起こす
//   - 止まっている間の下書き: 保存の失敗を出さず起こさない。端末に残し、起きたら保存する。送った後は戻らない
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startCloudScreenFixture, cloudControl, chooseOrganization } from '../lib/cloud-host-screen.mjs';

const WAIT = { timeout: 20_000 }; // wait: 3 台分の起動と、起こして起きるまでをまたぐ上限
const SETTLE = 1_000; // wait: 「起こさない」ことの確認は、画面が動き終える短い間だけ待ってから数える
const CHAT = 'cloud-only-chat';
const OTHER = 'cloud-other-chat';
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label) {
  const end = Date.now() + WAIT.timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(150); // wait: 起こした後のサーバー側の反映を待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

const fixture = await startCloudScreenFixture({ conversations: [
  { id: CHAT, title: 'Cloud only chat', text: 'CLOUD ONLY HISTORY' },
  { id: OTHER, title: 'Cloud other chat', text: 'OTHER CLOUD HISTORY' },
] });
let browser;
try {
  const invoke = (op, args) => fixture.cloud.client.cmd('invoke', { op, args });
  // クラウドのホストにだけある bot とチャンネル（止まっている間は stopped-read がこれを答える）
  const bot = await invoke('bots.create', { name: 'CloudOwl', icon: '🦉', backend: 'pleiad-agent', persona: 'cloud' });
  const channel = await invoke('channels.create', { name: 'cloud-channel', purpose: 'x', members: [bot.id] });
  await invoke('channels.post', { channelId: channel.id, text: 'cloud root post' });

  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });
  const page = await browser.newPage({ viewport: { width: 1360, height: 860 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.addInitScript(fixture.initScript());
  const cloud = cloudControl(page, fixture.cloud.hostId);

  // 画面を（開き直して）組織を選ぶ。クラウドは止まった状態から始まる
  async function open(face) {
    await page.goto(fixture.url);
    await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
    const later = page.getByRole('button', { name: 'あとで', exact: true });
    if (await later.isVisible()) await later.click();
    await chooseOrganization(page, fixture.orgName);
    await page.locator(face).click();
  }
  const channelRow = page.locator(`[data-key^="c:${fixture.cloud.hostId}"][data-key$="${channel.id}"]`);
  const results = [];

  // ---------------------------------------------------------------- #1070
  {
    await open('#faceChannels');
    await channelRow.waitFor(WAIT);
    assert.equal(await cloud.state(), 'stopped');
    const mark = fixture.proxy.mark();

    // bot を作る入口: 開いても起こさない。ホストはクラウドが選ばれている
    await page.getByText('bot を追加').click();
    await page.getByText('bot を作る', { exact: true }).waitFor(WAIT);
    await page.locator('#channelsBody').getByText('Acme Cloud', { exact: true }).waitFor(WAIT);
    await sleep(SETTLE);
    assert.equal(await cloud.wakes(), 0, 'bot を作る入口を開いただけでは起こさない');
    // Plus は一覧 1 回ごとに読み取り用のコンテナを立てる。画面を開いて入口を触る間の読みは 1 回
    assert.equal(fixture.stoppedRead.calls.filter(call => call.kind === 'lists').length, 1, JSON.stringify(fixture.stoppedRead.calls));

    // チャンネルを作る入口: 名前の欄が開くだけでは起こさず、確定した 1 回で起こして作る
    await page.getByText('チャンネルを追加').click();
    const input = page.locator('.cs-sec[data-sec="channels"] input');
    await input.waitFor(WAIT);
    await sleep(SETTLE);
    assert.equal(await cloud.wakes(), 0, 'チャンネルの名前の欄を開いただけでは起こさない');
    await input.fill('new-from-screen');
    await input.press('Enter');
    await until(async () => (await cloud.wakes()) === 1, 'wake once on create');
    await cloud.ready();
    await until(async () => (await invoke('channels.list', {})).channels.some(row => row.name === 'new-from-screen'), 'channel created on the cloud host');
    assert.equal(await cloud.wakes(), 1, '作るために起こすのは 1 回');
    assert.deepEqual(fixture.proxy.localTouches(mark, { needles: ['new-from-screen'] }), [], '作るのは手元へ届かない');
    results.push('PASS  止まったクラウドにチャンネルを作る・bot の入口は起こさない（#1070）');
  }

  // ---------------------------------------------------------------- #1072
  {
    await open('#faceChannels');
    await channelRow.waitFor(WAIT);
    await channelRow.click();
    await page.locator('#chFeed').getByText('cloud root post', { exact: true }).waitFor(WAIT);
    // @ の候補: 止まっていても、クラウドの bot が出る（起こさない）
    const composer = page.locator('#chFeedPrompt');
    await composer.click();
    await page.keyboard.type('@');
    await page.locator('[role=listbox]').getByText('CloudOwl', { exact: true }).waitFor(WAIT);
    assert.equal(await cloud.wakes(), 0, '@ の候補を出すだけでは起こさない');
    await page.keyboard.press('Escape');

    // 設定: 押した人の操作で起こし、開いたまま起きるのを待ち、起きたらメンバーが出る
    await channelRow.hover();
    await channelRow.locator('.row-more').first().click();
    await page.getByText('チャンネルの設定', { exact: true }).click();
    const settings = page.locator('.ch-settings[open]');
    await settings.waitFor(WAIT);
    await until(async () => (await cloud.wakes()) === 1, 'wake once on settings');
    await cloud.ready();
    await settings.getByText('メンバーは一覧に載る bot です', { exact: false }).waitFor(WAIT);
    await until(async () => (await settings.innerText()).includes('CloudOwl'), 'settings lists the member bot');
    assert.equal(await cloud.wakes(), 1, '設定を開いて起こすのは 1 回');
    results.push('PASS  チャンネルの設定と @ の候補（#1072）');
  }

  // ---------------------------------------------------------------- #1073
  {
    await open('#faceChats');
    const row = page.locator(`[data-remote-session="${CHAT}"][data-host="${fixture.cloud.hostId}"]`);
    await row.waitFor(WAIT);
    await row.click();
    await page.locator('#thread').getByText('CLOUD ONLY HISTORY').first().waitFor(WAIT);
    assert.equal(await cloud.wakes(), 0, '止まったクラウドの履歴は起こさずに読める');
    await page.locator('#prompt').fill('my draft text');
    const savedWithHost = () => page.evaluate(id => {
      const draft = new Map(JSON.parse(localStorage.getItem('pleiad-drafts-v1') ?? '[]')).get(id);
      return draft?.text === 'my draft text' ? draft.hostId ?? null : null;
    }, CHAT);
    assert.equal(await until(savedWithHost, 'draft kept on this device'), fixture.cloud.hostId, '下書きは会話のホストを持つ');
    assert.equal(await cloud.wakes(), 0, '下書きを書くだけでは起こさない');

    // 開き直す: 手元の画面はクラウドの会話のホストを忘れる。下書きは捨てず、手元へ送らない
    const mark = fixture.proxy.mark();
    await open('#faceChats');
    await row.waitFor(WAIT);
    await sleep(SETTLE);
    assert.equal(await savedWithHost(), fixture.cloud.hostId, '開き直しても下書きは残る');
    await row.click();
    await page.locator('#thread').getByText('CLOUD ONLY HISTORY').first().waitFor(WAIT);
    await until(async () => (await page.locator('#prompt').innerText()).trim() === 'my draft text', 'draft restored in the composer');
    assert.equal(await cloud.wakes(), 0, '開き直しても起こさない');

    // 送る: 起こして、クラウドの会話へ届く
    await page.locator('#send').click();
    await until(async () => (await cloud.wakes()) === 1, 'wake once on send');
    await cloud.ready();
    await until(async () => JSON.stringify((await fixture.cloud.client.cmd('loadSession', { sessionId: CHAT })).messages).includes('my draft text'), 'message reached the cloud host');
    // 手元は stopped-read の中継（plusCloudStoppedRead）と、直っていない口（agentTasks。multi-host-screen の C20）だけ受ける。書く・会話の確かめは受けない
    const touched = fixture.proxy.localTouches(mark, { needles: [CHAT, 'my draft text'], writes: ['send', 'runTurn', 'saveDraft'] })
      .filter(call => !['plusCloudStoppedRead', 'agentTasks'].includes(call.command));
    assert.deepEqual(touched, [], '送る・下書きの保存・会話があるかの確かめは手元へ届かない');
    results.push('PASS  下書き → 開き直し → 送る（#1073）');
  }

  // ---------------------------------------------------------------- 止まっている間の下書き
  {
    const rowOf = id => page.locator(`[data-remote-session="${id}"][data-host="${fixture.cloud.hostId}"]`);
    const show = async (id) => {
      await rowOf(id).click();
      await page.locator('#thread').getByText(id === CHAT ? 'CLOUD ONLY HISTORY' : 'OTHER CLOUD HISTORY').first().waitFor(WAIT);
    };
    // 開き直す（クラウドは止まった状態から）。保存の失敗の知らせは一瞬でも出たら数える
    const reopen = async () => {
      await open('#faceChats');
      await rowOf(CHAT).waitFor(WAIT);
      await show(CHAT);
      await page.evaluate(() => {
        const note = document.getElementById('draftSaved');
        window.__draftFailures = 0;
        new MutationObserver(() => { if (note.dataset.state === 'failed') window.__draftFailures++; })
          .observe(note, { attributes: true });
      });
    };
    const composer = async () => (await page.locator('#prompt').innerText()).trim();
    const composerIs = (text, label) => until(async () => (await composer()) === text, label);
    const cloudChat = id => fixture.cloud.client.cmd('loadSession', { sessionId: id });
    const cloudDraft = async id => (await cloudChat(id)).draft?.text ?? '';
    const quiet = async (label) => {
      await sleep(SETTLE);
      assert.equal(await page.evaluate(() => window.__draftFailures), 0, `${label}: 保存の失敗を出さない`);
      assert.equal(await cloud.wakes(), 0, `${label}: 起こさない`);
    };
    const wakeBySending = async (id, text) => {
      await show(id);
      await page.locator('#prompt').fill(text);
      await page.locator('#send').click();
      await until(async () => (await cloud.wakes()) === 1, `wake once on send: ${text}`);
      await cloud.ready();
      await until(async () => JSON.stringify((await cloudChat(id)).messages).includes(text), `message reached: ${text}`);
    };

    await reopen();
    const chip = page.locator('#modelChip');
    const start = page.locator('#modelPop [data-key="start-cloud"]');
    await chip.click();
    await quiet('エージェントの欄を開く');
    await start.click(WAIT);
    await until(async () => (await cloud.wakes()) === 1, 'wake once without sending');
    await chip.click();
    await page.locator('#modelPop').waitFor(WAIT);
    assert.equal(await start.count(), 0, '起動中は押し直せない');
    await cloud.ready();
    await page.locator('#modelPop [data-key="nav:model"]').waitFor(WAIT);
    assert.equal(await start.count(), 0, '起動後は起動操作を出さない');
    assert.equal(await cloud.wakes(), 1);
    results.push('PASS  エージェントの欄から発言を送らずにクラウドを一度だけ起動する');

    await reopen();
    await page.locator('#prompt').fill('held draft');
    await quiet('止まっているクラウドに書く');
    await show(OTHER);
    await show(CHAT);
    await composerIs('held draft', 'kept after switching conversations');
    await quiet('別の会話へ移って戻る');
    await reopen();
    await composerIs('held draft', 'kept after reopening the app');
    await quiet('開き直す');
    await wakeBySending(OTHER, 'wake for held draft');
    await until(async () => (await cloudDraft(CHAT)) === 'held draft', 'held draft saved after the cloud woke');

    // クラウドに保存済みの下書きは、止まっている間に開き直しても消えない。書き直した新しい方が、起きた後も残る
    await reopen();
    await composerIs('held draft', 'saved draft still shown while stopped');
    await quiet('保存済みの下書きを開く');
    assert.equal(await composer(), 'held draft', '止まったクラウドの読み取りは、手元の下書きを空にしない');
    await page.locator('#prompt').fill('newer draft');
    await quiet('保存済みの下書きを書き直す');
    await wakeBySending(OTHER, 'wake for newer draft');
    await until(async () => (await cloudDraft(CHAT)) === 'newer draft', 'newer draft saved after the cloud woke');
    // ほかのホストの会話も履歴に残るので、「戻る」で下書きのある会話が直接開く。
    await page.evaluate(() => history.back());
    await page.waitForURL(url => url.hash === `#pleiad/chats/${fixture.cloud.hostId}/${CHAT}`, WAIT);
    await page.locator('#thread').getByText('CLOUD ONLY HISTORY').first().waitFor(WAIT);
    await composerIs('newer draft', 'newer draft is not replaced by the older one');

    // 送った後に下書きが戻らない
    await reopen();
    await composerIs('newer draft', 'draft shown before sending');
    await wakeBySending(CHAT, 'newer draft');
    await composerIs('', 'composer cleared after sending');
    await until(async () => (await cloudDraft(CHAT)) === '', 'sent draft cleared on the cloud');
    await reopen();
    await sleep(SETTLE);
    assert.equal(await composer(), '', '送った下書きは開き直しても戻らない');
    await show(OTHER);
    await show(CHAT);
    await sleep(SETTLE);
    assert.equal(await composer(), '', '送った下書きは会話を移って戻っても戻らない');
    results.push('PASS  止まっている間の下書き（失敗を出さない・起こさない・起きたら保存・送った後は戻らない）');
  }

  assert.deepEqual(pageErrors, []);
  console.log(results.join('\n'));
} finally {
  await browser?.close();
  await fixture.close();
}
