// 許可前の PC のスレッド・チャンネルをブラウザー（Plus）で直接開く（偽の Plus・クラウド・PC。本物の許可は使わない）。
// 失敗の表示と同じ位置に許可の案内とボタンが出て、押したときだけ PC へ 1 回頼み、許可されたら読み込まれること。
// SHOTS=<フォルダー> を付けると、明暗の写真を書き出す。
import '../lib/source-read-guard.cjs';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { test } from 'node:test';
import { startPlusBrowser } from '../lib/plus-browser-fixture.mjs';

const WAIT = { timeout: 20_000 }; // wait: ホストと中継をまたぐ上限
const NEEDS = 'PC「Fixture PC」で、このブラウザーの許可が要ります';

/** PC にチャンネルと bot の返信があるスレッドを作り、許可していないブラウザーを開く */
async function setup(t, options) {
  const fixture = await startPlusBrowser(t, { locale: 'ja', ...options });
  const { browser, cloud, pc, until } = fixture;
  const invoke = (host, op, args) => host.client.cmd('invoke', { op, args });
  for (const host of [cloud, pc].filter(Boolean)) await invoke(host, 'settings.set', { key: 'botEnabled', value: true });
  const bot = await invoke(pc, 'bots.create', { name: 'PcOwl', icon: '🦉', backend: 'fake', persona: 'approval fixture' });
  const channel = await invoke(pc, 'channels.create', { name: 'pc-room', purpose: 'approval fixture', members: [bot.id] });
  const root = await invoke(pc, 'channels.post', { channelId: channel.id, text: '@PcOwl echo:ROOT ON THE PC' });
  const threadRef = { channelId: channel.id, threadId: root.id };
  await until(async () => (await invoke(pc, 'channels.read', threadRef)).posts.some(p => p.state === 'done'), 'the PC bot reply', 60_000);

  const context = await browser.newContext({ locale: 'ja-JP', viewport: { width: 1280, height: 800 }, colorScheme: 'light' });
  await context.addInitScript(() => {
    localStorage.setItem('pleiad-lang', 'ja');
    localStorage.setItem('pleiad-lang-source', 'explicit');
  });
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const shot = async name => {
    if (!process.env.SHOTS) return;
    await mkdir(process.env.SHOTS, { recursive: true });
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.screenshot({ path: path.join(process.env.SHOTS, `${name}-${scheme}.png`), animations: 'disabled' });
    }
    await page.emulateMedia({ colorScheme: 'light' });
  };
  const requests = async () => (await pc.client.cmd('remoteStatus')).pairing.requests;
  const failed = page.locator('.ch-failed:visible');
  const askButton = failed.getByRole('button', { name: 'PC に許可を頼む' });

  // 開いて案内が出るまで。開いただけでは PC へ頼まない
  const open = async hash => {
    await page.goto(`${fixture.app}/?workspace=${fixture.tenant.id}${hash}`);
    await failed.getByText(NEEDS).waitFor(WAIT);
    await askButton.waitFor(WAIT);
    await delay(1000); // wait: 開いた後に勝手な申請が来ないことを確かめる間
    assert.equal((await requests()).length, 0, 'opening does not ask the PC');
  };
  // 押すと 1 回だけ頼み、確認コードを出して待つ
  const askOnce = async () => {
    await askButton.click(WAIT);
    const request = await until(async () => (await requests())[0], 'the approval request on the PC');
    await failed.getByText(request.code).waitFor(WAIT);
    await failed.getByText('同じコードを確かめて許可してください').waitFor(WAIT);
    assert.equal(await failed.getByRole('button').count(), 0, 'no button while waiting');
    assert.equal((await requests()).length, 1, 'one request per press');
    return request;
  };
  // 許可したら、押し直さずに読み込まれる
  const allow = async request => {
    await pc.client.cmd('remotePairingApprove', { id: request.id });
    await page.getByText('ROOT ON THE PC').first().waitFor(WAIT);
    await failed.waitFor({ state: 'detached', timeout: 20_000 }); // wait: 読み直しで案内が消える上限
    assert.deepEqual(errors, []);
  };
  const channelHash = `#pleiad/channels/host/${pc.id}/channel/${channel.id}`;
  return { ...fixture, page, shot, requests, failed, askButton, open, askOnce, allow, channelHash, threadHash: `${channelHash}/${root.id}` };
}

test('a thread of a PC that has not allowed this browser asks for permission and shows a refusal', { timeout: 180_000 }, async t => {
  const { pc, shot, requests, failed, askButton, open, askOnce, threadHash } = await setup(t);
  await open(threadHash);
  await shot('1-need');
  const first = await askOnce();
  await shot('2-waiting');

  // 断られたら、その旨ともう一度頼むボタン
  await pc.client.cmd('remotePairingDeny', { id: first.id });
  await failed.getByText('Fixture PC で許可されませんでした').waitFor(WAIT);
  await failed.getByText('1 時間は、頼み直しても').waitFor(WAIT);
  await askButton.waitFor(WAIT);
  assert.equal((await requests()).length, 0, 'a refusal does not ask again by itself');
  await shot('3-declined');

  // PC は断った直後の申し込みを窓を出さずに断る。押し直しても案内とボタンが残り、行き止まりの読み込み中にならない
  await askButton.click(WAIT);
  await delay(3000); // wait: つなぎ直して断られるまで
  await failed.getByText('Fixture PC で許可されませんでした').waitFor(WAIT);
  await askButton.waitFor(WAIT);
  assert.equal((await requests()).length, 0);
});

test('a channel of a PC that has not allowed this browser asks for permission (workspace without a cloud host)', { timeout: 180_000 }, async t => {
  const { page, shot, open, askOnce, allow, channelHash } = await setup(t, { cloudHost: false });
  await open(channelHash);
  await shot('5-channel-need');
  const request = await askOnce();
  await shot('6-channel-waiting');
  await allow(request);
  await shot('7-channel-allowed');
});
