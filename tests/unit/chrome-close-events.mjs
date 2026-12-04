import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startFakeChrome } from '../lib/fake-chrome.mjs';
import { fakeChromeOs } from '../lib/fake-chrome-os.mjs';
import { createChromeConnection } from '../../core/chrome/connection.mjs';
import { createChromeRelay } from '../../core/chrome/relay.mjs';

export const name = 'chrome-close-events';
export const title = '会話の窓を閉じるとき、時間の見込みでなく Chrome の「破棄した」知らせを待つ（遅れた知らせ・複数の窓の同時の閉じ・知らせが来ない時の期限）';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 3000) { const end = Date.now() + ms; while (!check()) { if (Date.now() > end) return false; await sleep(10); } return true; }

async function rig(options = {}) {
  const chrome = await startFakeChrome();
  const desktop = fakeChromeOs({ chrome });
  const connection = createChromeConnection({ locate: { browser: 'chrome', userDataDir: chrome.userDataDir }, os: desktop, pollMs: 20 });
  const relay = createChromeRelay({ connection, os: desktop, locate: { browser: 'chrome', userDataDir: chrome.userDataDir, custom: true }, ...options });
  return { chrome, desktop, relay,
    async stop() { relay.close(); await connection.close(); await chrome.stop(); } };
}

const osCloses = r => r.desktop.calls('closeAgent').length;
const closeTargets = r => r.chrome.calls.filter(c => c.method === 'Target.closeTarget').length;

export default async function (t) {
  {
    const r = await rig();
    try {
      await r.relay.endpoint('one');
      await r.relay.openForConversation('one', 'https://example.test/');
      r.chrome.browser.holdDestroyed();
      let settled = null;
      const closing = r.relay.closeConversationWindows('one').then(result => { settled = result; return result; });
      await until(() => closeTargets(r) >= 1);
      await sleep(900);   // 以前の固定の待ち（500ms）より長く、破棄の知らせが遅れる
      t.ok('破棄の知らせが遅れている間は、OS の層で同じ窓を閉じにいかず、閉じ終えたとも言わない', osCloses(r) === 0 && settled === null, JSON.stringify({ osCloses: osCloses(r), settled }));
      r.chrome.browser.releaseDestroyed();
      const result = await closing;
      t.ok('知らせが届いたらすぐ閉じ終える（OS の層は呼ばない）', result.closed === true && osCloses(r) === 0, JSON.stringify({ result, osCloses: osCloses(r) }));
    } finally { await r.stop(); }
  }

  {
    const r = await rig();
    try {
      for (const id of ['a', 'b', 'c']) { await r.relay.endpoint(id); await r.relay.openForConversation(id, `https://${id}.test/`); }
      r.chrome.browser.holdDestroyed();
      const before = closeTargets(r);
      let done = false;
      const closing = r.relay.closeAllWindows().then(() => { done = true; });
      const together = await until(() => closeTargets(r) - before >= 3, 1000);
      t.ok('終了のときの全部の窓の閉じは、窓を 1 つずつ待たずに、全部へ同時に閉じるよう頼む', together && !done, JSON.stringify({ sent: closeTargets(r) - before, done }));
      r.chrome.browser.releaseDestroyed();
      await closing;
      t.ok('全部の知らせが届けば全部の会話の窓が閉じ、OS の層は呼ばない', ['a', 'b', 'c'].every(id => !r.relay.view.tabs(id).length) && osCloses(r) === 0);
    } finally { await r.stop(); }
  }

  {
    const r = await rig({ tabDestroyedWaitMs: 150 });
    try {
      await r.relay.endpoint('stuck');
      await r.relay.openForConversation('stuck', 'https://stuck.test/');
      r.chrome.browser.holdDestroyed();   // 知らせが来ない Chrome
      await r.relay.closeConversationWindows('stuck');   // 知らせが来なくても、締め切りで返る（止まらない）
      t.ok('知らせが来ない Chrome でも、締め切りの後は OS の層で閉じて止まらない', osCloses(r) === 1, JSON.stringify({ osCloses: osCloses(r) }));
    } finally { await r.stop(); }
  }
}
