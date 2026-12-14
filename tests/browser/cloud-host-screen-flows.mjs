// 組織のクラウドのホストの形を使う、残りの場面（main に入った後の CI で流す。軽い 3 場面は cloud-host-screen.mjs が PR の CI で流す）。
// 土台は tests/lib/cloud-host-screen.mjs。画面は日本の時刻帯（Asia/Tokyo）、クラウドのホストは本番と同じ TZ=UTC で動く。
//
// 各場面が守るもの（元の直し）:
//   - ほかのホスト（クラウド）のチャンネルで、人の投稿・bot の返事が開き直さずに出る（#1078）
//   - ルーティンの時刻: 画面（JST）で入れた 9:00 が、UTC のクラウドのホストでも 9:00 JST に動く（#1080・#1081）
//   - 組織のほかの人（持ち主でない人）の画面: 共有のクラウドが止まっていても、一覧と @ の候補は起こさずに出し、作るときに 1 回だけ起こす
// 組織のチャンネルの人の名簿（スレッドの人のメンション #1079・設定の人の候補 #1072 の人の側）は、このクラウドのホストでは出せない:
// 名簿の読み先（Plus の cloud-runtime/directory）とチャンネルの組織の持ち主は、中継を通した接続（ブラウザーの scope）でだけ付くが、
// 画面は手元の PC 版（ホストへ直につなぐ）で、ブラウザー版の中継は Plus 本体が要る。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { startCloudScreenFixture, cloudControl, chooseOrganization } from '../lib/cloud-host-screen.mjs';

const WAIT = { timeout: 20_000 }; // wait: 起動と、起こして起きるまで・返事が届くまでをまたぐ上限
const SETTLE = 1_000; // wait: 「起こさない」ことの確認は、画面が動き終える短い間だけ待ってから数える
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(read, label) {
  const end = Date.now() + WAIT.timeout;
  while (Date.now() < end) {
    const value = await read();
    if (value) return value;
    await sleep(150); // wait: サーバー側の反映を待つ短い間隔
  }
  throw new Error(`timeout: ${label}`);
}

let browser;
const results = [];
try {
  browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM });

  async function withScreen(options, run) {
    const fixture = await startCloudScreenFixture(options);
    let context = null;
    try {
      const invoke = (op, args) => fixture.cloud.client.cmd('invoke', { op, args });
      const bot = await invoke('bots.create', { name: 'CloudOwl', icon: '🦉', backend: 'pleiad-agent', persona: 'cloud' });
      const channel = await invoke('channels.create', { name: 'cloud-channel', purpose: 'x', members: [bot.id] });
      context = await browser.newContext({ viewport: { width: 1360, height: 860 }, timezoneId: 'Asia/Tokyo' });
      const page = await context.newPage();
      const pageErrors = [];
      page.on('pageerror', error => pageErrors.push(error.message));
      await page.addInitScript(fixture.initScript());
      const cloud = cloudControl(page, fixture.cloud.hostId);
      const channelRow = page.locator(`[data-key^="c:${fixture.cloud.hostId}"][data-key$="${channel.id}"]`);
      async function open(face = '#faceChannels') {
        await page.goto(fixture.url);
        await page.locator('html[data-agent-gate="off"]').waitFor(WAIT);
        const later = page.getByRole('button', { name: 'あとで', exact: true });
        if (await later.isVisible()) await later.click();
        await chooseOrganization(page, fixture.orgName);
        await page.locator(face).click();
      }
      await run({ fixture, invoke, bot, channel, page, cloud, channelRow, open });
      assert.deepEqual(pageErrors, []);
    } finally {
      await context?.close();
      await fixture.close();
    }
  }

  // ---------------------------------------------------------------- #1078
  await withScreen({ state: 'ready' }, async ({ invoke, channel, page, channelRow, open, cloud }) => {
    await open();
    await channelRow.waitFor(WAIT);
    await channelRow.click();
    const feed = page.locator('#chFeed');
    await feed.waitFor(WAIT);
    assert.equal(await cloud.state(), 'ready');
    // ほかの人（クラウドのホストの側）の投稿は、開き直さずに出る
    await invoke('channels.post', { channelId: channel.id, text: 'posted on the cloud host' });
    await feed.getByText('posted on the cloud host', { exact: true }).waitFor(WAIT);
    // 画面から bot に話しかけると、bot の返事が返信として出る（返信の数が増え、スレッドを開くと返事が読める）
    await page.locator('#chFeedPrompt').click();
    await page.keyboard.type('@CloudOwl');
    await page.locator('[role=listbox]').getByText('CloudOwl', { exact: true }).waitFor(WAIT);
    await page.keyboard.press('Escape');
    await page.keyboard.type(' hello bot');
    await page.locator('#chFeedSend').click();
    await feed.getByText('1 件の返信').waitFor(WAIT);
    await feed.getByText('1 件の返信').click();
    await page.getByText('応答: hello bot').first().waitFor(WAIT);
    results.push('PASS  ほかのホストのチャンネルで、人の投稿と bot の返事が開き直さずに出る（#1078）');
  });

  // ---------------------------------------------------------------- #1080・#1081
  await withScreen({ state: 'ready' }, async ({ invoke, channel, page, channelRow, open }) => {
    await open();
    await channelRow.waitFor(WAIT);
    await channelRow.click();
    await page.locator('#chFeed').waitFor(WAIT);
    await page.locator('.ch-routines').click();
    await page.locator('#routineSheet').waitFor(WAIT);
    await page.locator('#rsName').fill('朝のまとめ');
    await page.locator('#rsPrompt').fill('おはよう');
    // 毎日 9:00（既定）。画面の「次は」は、画面を見ている人の時刻（JST）で 9:00
    assert.match(await page.locator('#rsNext').textContent(), /^次は .*9:00/);
    await page.locator('#rsSave').click();
    const saved = await until(async () => (await invoke('routines.list', {})).routines.find(row => row.channelId === channel.id), 'routine saved on the cloud host');
    // 入れた時刻は画面の時刻帯（JST）で読む。UTC のホストの 9:00（=18:00 JST）では動かない
    assert.equal(saved.trigger.at, '09:00');
    assert.equal(saved.trigger.timeZone, 'Asia/Tokyo', 'トリガは入れた人の時刻帯を持つ');
    assert.equal(saved.timeZone, 'Asia/Tokyo');
    const next = new Date(saved.nextAt);
    assert.equal(next.getUTCHours() * 60 + next.getUTCMinutes(), 0, `次に動くのは 9:00 JST（=00:00 UTC）。実際は ${next.toISOString()}`);
    results.push('PASS  UTC のクラウドのホストでも、画面（JST）で入れたルーティンの時刻のとおりに動く（#1080・#1081）');
  });

  // ---------------------------------------------------------------- 持ち主でない人（組織のメンバー）の画面
  await withScreen({ state: 'stopped', mine: false }, async ({ invoke, channel, page, channelRow, open, cloud, fixture }) => {
    await invoke('channels.post', { channelId: channel.id, text: 'shared root post' });
    await open();
    await channelRow.waitFor(WAIT);
    assert.equal(await cloud.state(), 'stopped');
    await channelRow.click();
    await page.locator('#chFeed').getByText('shared root post', { exact: true }).waitFor(WAIT);
    await page.locator('#chFeedPrompt').click();
    await page.keyboard.type('@');
    await page.locator('[role=listbox]').getByText('CloudOwl', { exact: true }).waitFor(WAIT);
    await page.keyboard.press('Escape');
    await sleep(SETTLE);
    assert.equal(await cloud.wakes(), 0, '共有のクラウドは、一覧・流れ・@ の候補を読むだけでは起こさない');
    const reads = fixture.stoppedRead.calls;
    assert.ok(reads.length > 0 && reads.every(call => call.shared), `持ち主でない人は共有の経路（shared）だけで読む: ${JSON.stringify(reads)}`);
    results.push('PASS  持ち主でない人の画面: 止まった共有のクラウドを、共有の経路で起こさずに読む');
  });

  console.log(results.join('\n'));
} finally {
  await browser?.close();
}
