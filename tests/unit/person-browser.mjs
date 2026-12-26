// 同じ窓を開いたまま、人だけを替える。認証は place-server と同じ模擬 Plus。
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { chromium } from 'playwright-core';
import { startFakePlus } from '../lib/fake-plus.mjs';
import { installPlusPlace } from '../lib/plus-place.mjs';
import { installFakePlusWorkspace } from '../lib/fake-plus-workspace.mjs';
import { PLUS_ACCOUNT } from '../lib/plus-host.mjs';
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
  let stall, release;
  const cloud = installPlusPlace(plus, root);
  cloud.hooks.beforeRead = (uid, query) => {
    if (uid === 'ana' && query.kinds?.join() === 'closed') return stall?.();
  };
  const pages = installFakePlusWorkspace(plus, { dir: path.join(root, 'pages') });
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
      // 持ち主の通知だけが遅れた場合も、ログイン通知を受けた最初の描画から調べる。
      window.WebSocket = class extends WebSocket {
        get onmessage() { return super.onmessage; }
        set onmessage(receive) {
          if (!receive) { super.onmessage = null; return; }
          const delayed = [];
          let checking = false;
          super.onmessage = message => {
            const event = JSON.parse(message.data).event;
            if (checking && event?.screenOwner != null) {
              delayed.push(message);
              return;
            }
            receive.call(this, message);
            if (!window.watchScreen || checking || event?.type !== 'plusStatus' || event.status.uid !== 'bea' || !event.status.signedIn) return;
            checking = true;
            window.watchScreen = false;
            let frames = 0;
            function sample() {
              const visible = window.visibleParts();
              if (document.querySelector('.person-loading .rm-skel')?.checkVisibility({ visibilityProperty: true })) sessionStorage.loading = 'yes';
              if (document.title.includes('ana-')) visible.push('tab');
              if (visible.length) sessionStorage.leaked = visible.join(',');
              sessionStorage.frames = ++frames;
              requestAnimationFrame(sample);
            }
            const release = () => {
              if (frames < window.waitFrames) return requestAnimationFrame(release);
              checking = false;
              for (const item of delayed) receive.call(this, item);
            };
            requestAnimationFrame(sample);
            requestAnimationFrame(release);
          };
        }
      };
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
    async function watch(tab, frames = 4) {
      await tab.evaluate(count => {
        window.waitFrames = count;
        delete sessionStorage.loading;
        // 本文や題の差し替えがあっても、描画ごとに現在の要素を調べる。
        const title = document.createElement('span');
        title.textContent = 'ana-title';
        document.title = 'ana-tab';
        document.querySelector('#conversationTitle').replaceChildren(title);
        document.querySelector('#thread').textContent = 'ana-body';
        window.visibleParts = () => Array.from(document.querySelectorAll('#conversationTitle > *, #thread, #prompt'))
          .filter(part => part.checkVisibility({ visibilityProperty: true })).map(part => part.id || 'title');
        window.watchScreen = true;
        delete sessionStorage.leaked;
        delete sessionStorage.frames;
      }, frames);
    }
    async function safe(tab, label) {
      const result = await tab.evaluate(() => [Number(sessionStorage.frames), sessionStorage.leaked]);
      t.ok(label + 'から別の人に替わる間、題・本文・下書きを一度も見せない', result[0] >= 4 && !result[1], JSON.stringify(result));
    }
    for (const tab of tabs) await tab.locator('#q').fill('ana-search', { force: true });
    await host.signOut();
    t.ok('この PC ではログアウトしても会話を覆わない', await page.locator('#prompt').isVisible());
    await host.signIn('ana');
    for (const tab of tabs) t.ok('同じ人が戻ると検索中の窓を保つ', await tab.locator('#q').inputValue() === 'ana-search');
    async function change(uid) {
      const loaded = tabs.map(tab => tab.waitForEvent('load', { timeout: 8000 }).then(() => true, () => false));
      await host.signOut();
      await host.signIn(uid);
      return (await Promise.all(loaded)).every(Boolean);
    }
    for (const tab of tabs) await watch(tab);
    t.ok('別の人になると両方の窓が開き直される', await change('bea'));
    const other = await connect({ port: host.port, token: host.token });
    try {
      const late = await host.invoke('drafts.save', { key, text: 'ana-late' });
      const draft = await other.cmd('invoke', { op: 'drafts.load', args: { key } });
      t.ok('前の窓の遅れた保存を断り、別の人には写しを返さない', !late.saved && draft === null);
    } finally { other.close(); }
    for (const tab of tabs) {
      await safe(tab, 'この PC ');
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
    await second.close();
    await host.signOut();
    plus.state.accounts.ana = { ...PLUS_ACCOUNT, uid: 'ana' };
    await host.signIn('ana');
    const move = await host.move({ kind: 'move', from: 'current', to: 'plus' });
    t.ok('Plus に移した', move?.status === 'done', JSON.stringify(move));
    await page.evaluate(() => {
      document.querySelector('#q').value = 'ana-search';
      document.title = 'ana-tab';
    });
    const entrance = page.locator('.plus-entrance');
    await host.signOut();
    await entrance.waitFor({ timeout: 5000 });
    t.ok('入口の後ろは非表示で操作もできない', await page.evaluate(() =>
      document.title === 'Pleiad' && !document.querySelector('#prompt').checkVisibility({ visibilityProperty: true })
      && !!document.querySelector('#prompt').closest('[inert]')));
    const blocked = new Promise(resolve => { release = resolve; });
    let reading = false;
    stall = () => { reading = true; return blocked; };
    await host.signIn('ana');
    await entrance.waitFor({ state: 'hidden' });
    await page.locator('#prompt').waitFor({ state: 'visible', timeout: 5000 });
    t.ok('同じ人なら検索と書きかけが残る', await page.evaluate(() =>
      !document.querySelector('#prompt').closest('[inert]') && document.querySelector('#q').value === 'ana-search'
      && document.querySelector('#prompt').textContent.includes('ana-draft')));
    async function switchFrom(tab, label, checkLoading = false) {
      const loaded = tab.waitForEvent('load', { timeout: 8000 });
      await host.signIn('bea');
      await loaded;
      await safe(tab, label);
      if (checkLoading) t.ok('確認が長引いた時は入口の読み込み表示が出る', await tab.evaluate(() => sessionStorage.loading === 'yes'));
      await tab.close();
    }
    for (let i = 0; i < 100 && !reading; i++) await new Promise(resolve => setTimeout(resolve, 50));
    t.ok('元の人の Plus が応答待ちになった', reading);
    await watch(page);
    const start = Date.now();
    const loaded = page.waitForEvent('load', { timeout: 10000 });
    await host.signIn('bea');
    await loaded;
    const elapsed = Date.now() - start;
    t.ok('前の人の Plus が応答しなくても次の人を開く', elapsed < 8000, elapsed + ' ms');
    await safe(page, '応答のない Plus ');
    stall = null;
    release();
    await host.signOut();
    await host.signIn('ana');
    await page.waitForFunction(() => document.documentElement.dataset.person === '' && document.querySelector('#prompt'));
    await watch(page);
    await host.signOut();
    await entrance.waitFor();
    await switchFrom(page, 'Plus の入口');
    await host.signOut();
    await host.signIn('ana');
    plus.state.refreshError = 'TOKEN_EXPIRED';
    await host.stop();
    await host.start();
    for (let i = 0; i < 100 && (await host.cmd('plusStatus')).error?.code !== 'relogin'; i++) await new Promise(resolve => setTimeout(resolve, 50));
    t.ok('期限切れになった', (await host.cmd('plusStatus')).error?.code === 'relogin');
    plus.state.refreshError = null;
    const expired = await context.newPage();
    await open(expired);
    await watch(expired, 40);
    t.ok('期限切れの間は読める', await expired.evaluate(() => window.visibleParts().length === 3));
    await switchFrom(expired, '期限切れ', true);
  } finally {
    release?.();
    await browser?.close();
    await host.stop();
    pages.close();
    cloud.close();
    await plus.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}
