// 同じ窓を開いたまま、人だけを替える。認証は place-server と同じ模擬 Plus。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright-core';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { oldHome } from '../lib/old-home.mjs';
import { open as connect } from '../lib/ws-client.mjs';
import { hostOn } from './place-server.mjs';

export const name = 'person-browser';
export const title = 'ログインする人を替えると前の人の画面が閉じ、戻ると下書きが残っている';

export default async function(t) {
  if (process.env.B1_BROWSER_TEST !== '1') return t.note('B1_BROWSER_TEST=1 でブラウザーを使って確かめる');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'person-browser-'));
  const dataDir = path.join(root, 'home'), plus = await startFakePlus();
  const host = hostOn({ dataDir, plus, capture: path.join(root, 'opened.log') });
  let browser;
  try {
    await oldHome(dataDir);
    await host.start();
    await host.signIn('ana');
    await host.cmd('authLogin', { backend: 'fake' });
    await host.cmd('completeSetup', { backend: 'fake' });
    browser = await chromium.launch({ headless: true, executablePath: process.env.B1_CHROME });
    const context = await browser.newContext();
    const page = await context.newPage();
    // 実際に読み出した物を記録する。画面に出る前にいったん読んだ場合も見逃さない。
    await context.addInitScript(() => {
      window.oldReads = [];
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function(key) {
        const value = read.call(this, key);
        if (value?.includes('ana-')) window.oldReads.push(key);
        return value;
      };
    });
    const open = async tab => {
      await tab.goto(`http://127.0.0.1:${host.port}/?token=${host.token}`);
      await tab.waitForSelector('#prompt[contenteditable=true]', { state: 'attached', timeout: 15000 });
    };
    await open(page);
    await page.evaluate(() => {
      document.querySelector('#prompt').focus();
      document.execCommand('insertText', false, 'ana-draft');
      localStorage.setItem('pleiad-side', JSON.stringify({ filter: { dir: 'ana-folder' } }));
      localStorage.setItem('pleiad-side-recent', '["ana-search"]');
      localStorage.setItem('pleiad-nav-history-v1', JSON.stringify([{ hash: '#/chats', title: 'ana-location' }]));
      localStorage.setItem('pleiad-channel-drafts', JSON.stringify([['th:c:p', { text: 'ana-thread' }]]));
      localStorage.setItem('pleiad-current-title', JSON.stringify({ id: 'old', title: 'ana-title' }));
    });
    await page.waitForFunction(() => localStorage.getItem('pleiad-drafts-v1')?.includes('ana-draft'));
    const key = 'draft-test';
    await host.invoke('drafts.save', { key, text: 'ana-server' });
    const second = await context.newPage();
    // 遠隔用の束と同じく印の無い HTML でも、接続先が持ち主を返すまで待つ。
    await second.addInitScript(() => {
      const observer = new MutationObserver(() => {
        const stamp = document.querySelector('meta[name="pleiad-person"]');
        if (stamp) { stamp.remove(); observer.disconnect(); }
      });
      observer.observe(document, { childList: true, subtree: true });
    });
    await open(second);
    t.ok('配布時に印が無くても接続で元の人を確かめる', await second.evaluate(() =>
      !document.querySelector('meta[name="pleiad-person"]') && document.documentElement.dataset.person === ''));
    const tabs = [page, second];
    for (const tab of tabs) await tab.locator('#q').fill('ana-search', { force: true });
    await host.signOut();
    await host.signIn('ana');
    for (const tab of tabs) t.ok('同じ人が戻ると検索中の窓を保つ', await tab.locator('#q').inputValue() === 'ana-search');
    async function change(uid) {
      const loaded = tabs.map(tab => tab.waitForEvent('load', { timeout: 8000 }).then(() => true, () => false));
      await host.signOut();
      await host.signIn(uid);
      return (await Promise.all(loaded)).every(Boolean);
    }
    t.ok('別の人になると両方の窓が開き直される', await change('bea'));
    const other = await connect({ port: host.port, token: host.token });
    try {
      const late = await host.invoke('drafts.save', { key, text: 'ana-late' });
      const draft = await other.cmd('invoke', { op: 'drafts.load', args: { key } });
      t.ok('前の窓の遅れた保存を断り、別の人には写しを返さない', !late.saved && draft === null);
    } finally { other.close(); }
    for (const tab of tabs) {
      await tab.waitForSelector('#prompt[contenteditable=true]', { state: 'attached' });
      const reads = await tab.evaluate(() => window.oldReads);
      t.ok('前の人の保存内容を起動中にも読み出さない', !reads.length, reads.join(','));
      t.ok('前の人の題・場所・検索結果を表示しない', await tab.evaluate(() =>
        !document.title.includes('ana-') && !document.body.innerText.includes('ana-')));
      t.ok('前の人の検索語・下書きは出ない', await tab.evaluate(() =>
        !document.querySelector('#q').value && !document.querySelector('#prompt').textContent.includes('ana-draft')));
    }
    t.ok('元の人に戻ると両方の窓が開き直される', await change('ana'));
    t.ok('元の人のサーバーの下書きも残る', (await host.invoke('drafts.load', { key }))?.text === 'ana-server');
    t.ok('入力欄に元の人の下書きが戻る', await page.waitForFunction(() =>
      document.querySelector('#prompt').textContent.includes('ana-draft'), null, { timeout: 5000 }).then(() => true, () => false));
  } finally {
    await browser?.close();
    await host.stop();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
