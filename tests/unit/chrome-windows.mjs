import { WebSocket } from 'ws';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { startFakeChrome } from '../lib/fake-chrome.mjs';
import { fakeChromeOs } from '../lib/fake-chrome-os.mjs';
import { createChromeConnection } from '../../core/chrome/connection.mjs';
import * as relayModule from '../../core/chrome/relay.mjs';
import * as windowsModule from '../../core/chrome/windows.mjs';
import { createChromeWindows, nonceUrl, WINDOW_DIP, PROFILE_LAUNCH_FAILED } from '../../core/chrome/windows.mjs';
import { readLastUsedProfile, chromeHomes } from '../../core/chrome/locate.mjs';
import { createSecretFill, probeExpression } from '../../core/secret-fill.mjs';
import { agentT } from '../../core/i18n.mjs';

const { createChromeRelay } = relayModule;
/** fill_secret に渡すログイン情報の置き場（値を読んだ回数を数える） */
const fillSecrets = {
  reads: 0,
  known: () => ({ kind: 'login', label: 'Bank', sites: ['https://bank.example'] }),
  async loginFor() { fillSecrets.reads++; return { site: 'https://bank.example', username: 'user', password: 'pass' }; },
  async recordUse() {},
};
/** fill_secret がタブのページを読みに行った回数（中継自身のセッションの Runtime.evaluate のうち、入力欄を調べる式） */
const probes = r => r.chrome.calls.filter(c => c.method === 'Runtime.evaluate' && c.params?.expression === probeExpression(null)).length;
// 使ってよいプロフィールの範囲の外の窓・開ける Chrome のプロフィールが範囲に無いときの断りの文（名前で引く。無ければ undefined で試験が落ちる）
const { OUTSIDE_PROFILE_MESSAGE } = relayModule;
const { NO_ALLOWED_PROFILE } = windowsModule;

export const name = 'chrome-windows';
export const title = '会話ごとの専用の Chrome の窓: chrome.exe の最初の窓・2 枚目からの窓・題の nonce で隠す・前面を返す・窓だけ閉じられた／Chrome が閉じた・popup の窓・bringToFront の握りつぶし・focus emulation（ターンの間だけ）（偽の OS の層と偽の Chrome）';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(check, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) return false;
    await sleep(10);
  }
  return true;
}

/** エージェントの側（agent-browser の代わり）。受けた生の文字列も全部残す */
function agent(url) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    const events = [], raw = [], waiting = new Map();
    let next = 0;
    ws.on('message', data => {
      const text = data.toString();
      raw.push(text);
      const msg = JSON.parse(text);
      if (msg.id !== undefined) { waiting.get(msg.id)?.(msg); waiting.delete(msg.id); }
      else events.push(msg);
    });
    ws.once('open', () => resolve({
      ws, events, raw,
      cmd(method, params = {}, sessionId) {
        const id = ++next;
        return new Promise(done => { waiting.set(id, done); ws.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) })); });
      },
      closed: new Promise(done => ws.once('close', (code, reason) => done({ code, reason: reason.toString() }))),
      close() { ws.close(); },
    }));
    ws.once('error', reject);
  });
}

const TIMING = { hwndWaitMs: 200, hwndPollMs: 10, targetWaitMs: 500, targetPollMs: 10, popupWaitMs: 200, boundsWaitMs: 100 };

async function rig({ custom = true, localState, profileFor, profileAllowed } = {}) {
  const chrome = await startFakeChrome({ permission: 'auto' });
  if (localState !== undefined) await writeFile(path.join(chrome.userDataDir, 'Local State'), localState);
  const os_ = fakeChromeOs({ chrome });
  const conn = createChromeConnection({ locate: { browser: 'chrome', userDataDir: chrome.userDataDir }, os: os_, pollMs: 20 });
  const logs = [];
  const locate = { browser: 'chrome', userDataDir: chrome.userDataDir, ...(custom ? { custom: true } : {}) };
  const scope = createChromeWindows({ os: os_, locate, log: line => logs.push(line), timing: TIMING, ...(profileFor ? { profileFor } : {}), ...(profileAllowed ? { profileAllowed } : {}) });
  const relay = createChromeRelay({ connection: conn, os: os_, locate, scope, log: line => logs.push(line), ...(profileAllowed ? { profileAllowed } : {}) });
  const live = [];
  return {
    chrome, conn, relay, logs, os: os_, scope, fake: chrome.browser,
    /** 会話の端点につないだエージェント */
    async agent(sessionId, options = {}) {
      const a = await agent(await relay.endpoint(sessionId, options));
      live.push(a);
      return a;
    },
    async stop() { for (const a of live) { try { a.close(); } catch { /* 閉じていてもよい */ } } relay.close(); await conn.close(); await chrome.stop(); },
  };
}

const hwndOf = (r, windowId) => r.os.hwnds().find(h => h.windowId === windowId);
const tabInfo = (r, targetId) => r.fake.targets().find(x => x.targetId === targetId);
const concealedOk = h => h?.concealed === true && h.alpha === 0 && h.ex.toolwindow && h.ex.layered && h.ex.transparent && !h.ex.appwindow;

export default async function (t) {
  // ===== 1. 最初の窓: chrome.exe（--user-data-dir・プロフィール・画面の外の位置と大きさ）→ 題の nonce で見つけて隠す =====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      const before = r.os.getForeground();
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tabId = created.result?.targetId;
      const launches = r.os.calls('launchWindow');
      t.ok('会話の最初の窓は chrome.exe で開く（launchWindow 1 回。Chrome へ createTarget の新しい窓は頼まない）', !!tabId && launches.length === 1 && !r.chrome.calls.some(c => c.method === 'Target.createTarget'), JSON.stringify(created));
      const args = launches[0]?.args ?? {};
      t.ok('PLEIAD_CHROME_USER_DATA があるとき（locate.custom）は --user-data-dir にその User Data を渡す', args.userDataDir === r.chrome.userDataDir, JSON.stringify(args));
      t.ok('プロフィールは Local State が無ければ Default', args.profileDir === 'Default');
      t.ok('--window-position・--window-size は付けない（起動中の Chrome に渡す新しい窓では無視されることを実機で確かめた）', args.position == null && args.size == null, JSON.stringify(args));
      t.ok('URL は題に nonce を持つ data: のページで、nonce が渡される', args.url === nonceUrl(args.nonce) && /^[a-f0-9]{16}$/.test(args.nonce), String(args.url));
      const tab = tabInfo(r, tabId);
      t.ok('窓は最小化せず、決めた大きさ（Browser.setWindowBounds。画面の外へは conceal が動かす）', r.fake.windows().find(w => w.windowId === tab?.windowId)?.state === 'normal' && r.fake.windowBounds(tab.windowId).width === WINDOW_DIP.width && r.fake.windowBounds(tab.windowId).height === WINDOW_DIP.height);
      const hw = hwndOf(r, tab?.windowId);
      t.ok('題の nonce で窓を見つけて隠す（画面の外・タスクバーと Alt+Tab から外す・透明度 0・マウスの素通し）', concealedOk(hw) && hw.agent, JSON.stringify(hw));
      t.ok('層に窓のプロフィールを渡す（AUMID と対応づけ、人がプロフィールを開こうとしたときに見える窓を開ける）', r.os.calls('conceal').length > 0 && r.os.calls('conceal').every(c => c.profile === 'Default'), JSON.stringify(r.os.calls('conceal')));
      t.ok('最初のタブは nonce のページでなく、頼まれた URL（about:blank）', tab?.url === 'about:blank' && !a.raw.some(text => text.includes('PLY-')) && !r.logs.some(line => line.includes(args.nonce)));
      t.ok('エージェントには自分のタブだけが見える', JSON.stringify((await a.cmd('Target.getTargets')).result.targetInfos.map(x => x.targetId)) === JSON.stringify([tabId]));
      t.ok('前面は取られていない（最初から前に戻す対象が無いか、取られても返す）', r.os.getForeground() === before);
      t.ok('窓を 1 つだけ開く', r.fake.windows().filter(w => w.windowId !== r.fake.userWindow).length === 1);

      // 2 枚目のタブ: 新しい窓（createTarget に画面の外の位置・大きさ。題の nonce で見つけて隠す）
      const second = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const secondTab = tabInfo(r, second.result?.targetId);
      const newWindowCalls = r.chrome.calls.filter(c => c.method === 'Target.createTarget');
      t.ok('2 枚目のタブは新しい窓（createTarget の newWindow・background。画面の外の位置と大きさ）。chrome.exe は起こさない', !!secondTab && secondTab.windowId !== tab.windowId
        && newWindowCalls.length === 1 && newWindowCalls[0].params.newWindow === true && newWindowCalls[0].params.background === true && newWindowCalls[0].params.left === 6000 && newWindowCalls[0].params.width === WINDOW_DIP.width
        && r.os.calls('launchWindow').length === 1, JSON.stringify(newWindowCalls));
      t.ok('その窓も隠す', concealedOk(hwndOf(r, secondTab?.windowId)));
      t.ok('createTarget には nonce の data: のページで頼み、頼まれた URL へ移してから返す', newWindowCalls[0].params.url.startsWith('data:text/html,<title>PLY-') && secondTab.url === 'about:blank');
      t.ok('どの窓も最小化・復元の windowState を上りへ送っていない', !r.chrome.calls.some(c => c.method === 'Browser.setWindowBounds' && c.params.bounds?.windowState));

      // 別の会話は別の窓
      const b = await r.agent('two');
      const other = await b.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('別の会話は別の最初の窓（chrome.exe をもう 1 回）', !!other.result?.targetId && r.os.calls('launchWindow').length === 2 && tabInfo(r, other.result.targetId).windowId !== tab.windowId);
      t.ok('会話の窓は会話ごとに分かれる（窓の記録）', r.scope.windows('one').length === 2 && r.scope.windows('two').length === 1 && r.scope.windows('one').every(w => w.ref?.id));
    } finally { await r.stop(); }
  }

  // ===== 2. 既定の User Data のときは --user-data-dir を付けない。Local State は profile.last_used だけ読む =====
  {
    const secret = 'alice-secret@example.com';
    const state = JSON.stringify({ profile: { last_used: 'Profile 2', info_cache: { 'Profile 2': { name: 'Work', user_name: secret, gaia_name: 'Alice Secret' } } }, os_crypt: { encrypted_key: 'SECRET-KEY' } });
    const r = await rig({ custom: false, localState: state });
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      const args = r.os.calls('launchWindow')[0]?.args ?? {};
      t.ok('既定の User Data（custom でない）のときは --user-data-dir を付けない', args.userDataDir == null && !JSON.stringify(args).includes('user-data-dir') && !JSON.stringify(args).includes(r.chrome.userDataDir), JSON.stringify(args));
      t.ok('プロフィールは Local State の profile.last_used', args.profileDir === 'Profile 2');
      t.ok('隠すときも窓のプロフィールを層に渡す（プロフィール名はログに出さない）', r.os.calls('conceal').length > 0 && r.os.calls('conceal').every(c => c.profile === 'Profile 2') && !r.logs.join('\n').includes('Profile 2'));
      t.ok('プロフィール名・アカウント・鍵は、ログにも OS の層にも出ない', ![secret, 'Alice Secret', 'SECRET-KEY', 'Work'].some(s => JSON.stringify(r.os.log).includes(s) || r.logs.join('\n').includes(s)));
    } finally { await r.stop(); }
    const dir = (await startFakeChrome({ permission: 'auto' }));
    try {
      const read = async text => { await writeFile(path.join(dir.userDataDir, 'Local State'), text); return readLastUsedProfile(dir.userDataDir); };
      t.ok('壊れた JSON・last_used が無い・形が違う値は Default', await read('{broken') === 'Default' && await read('{}') === 'Default' && await read('{"profile":{"last_used":42}}') === 'Default'
        && await read('{"profile":{"last_used":"..\\\\x"}}') === 'Default' && await read('{"profile":{"last_used":"--evil"}}') === 'Default');
      t.ok('Profile 1 のような名前はそのまま', await read('{"profile":{"last_used":"Profile 1"}}') === 'Profile 1');
      t.ok('Local State が無い User Data も Default', await readLastUsedProfile(path.join(dir.userDataDir, 'nothing')) === 'Default');
    } finally { await dir.stop(); }
    t.ok('chromeHomes は環境変数で差し替えたときだけ custom', chromeHomes({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L', PLEIAD_CHROME_USER_DATA: 'D:\\t' } })[0].custom === true && chromeHomes({ platform: 'win32', env: { LOCALAPPDATA: 'C:\\L' } })[0].custom === undefined);
  }

  // ===== 3. 窓が見つからない・隠せない・chrome.exe が使えない =====
  {
    const r = await rig();
    try {
      r.os.opts.hideNonce = true;
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tab = tabInfo(r, created.result?.targetId);
      t.ok('題で見つからなくても、窓の外形（Browser.getWindowForTarget の bounds）で見つけて隠す', !!tab && concealedOk(hwndOf(r, tab.windowId)) && r.os.calls('findWindowByBounds').length >= 1);
      r.os.opts.hideBounds = true;
      const second = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const secondTab = tabInfo(r, second.result?.targetId);
      t.ok('題でも外形でも見つからなければ、隠せなかったとログに出して続ける（エージェントの操作は止めない・窓は隠れない）', !!secondTab && hwndOf(r, secondTab.windowId)?.concealed === false
        && r.logs.some(line => line.includes('window not found, so it was not hidden')), r.logs.join(' | '));
      t.ok('隠せなかった窓もエージェントの範囲に入る', (await a.cmd('Target.getTargets')).result.targetInfos.length === 2);
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      r.os.opts.concealFails = true;
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('conceal が失敗しても続ける（ログに残す）', !!created.result?.targetId && r.logs.some(line => line.includes('conceal failed')));
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      r.os.opts.launchFails = true;
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tab = tabInfo(r, created.result?.targetId);
      t.ok('chrome.exe を起こせなければ、探し直して 1 回だけやり直し、それでも駄目なら createTarget の新しい窓に落とす（隠す・ログに理由を残す）', !!tab && r.os.calls('launchWindow').length === 2
        && r.os.calls('locateBrowser').length === 2
        && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 1 && concealedOk(hwndOf(r, tab.windowId)) && r.logs.filter(line => line === 'chrome-windows: launching chrome.exe failed (spawn)').length === 2, JSON.stringify(r.logs));
    } finally { await r.stop(); }
  }
  {
    // 1 回だけ起こせなかった: 探し直したやり直しで chrome.exe の窓が開く（createTarget に落とさない）
    const r = await rig();
    try {
      r.os.opts.launchFailures = 1;
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tab = tabInfo(r, created.result?.targetId);
      t.ok('chrome.exe を 1 回起こせなくても、探し直したやり直しで chrome.exe の窓を開く', !!tab && r.os.calls('launchWindow').length === 2 && r.os.calls('locateBrowser').length === 2
        && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 0 && concealedOk(hwndOf(r, tab.windowId)), JSON.stringify(r.logs));
    } finally { await r.stop(); }
  }
  {
    // main が入れ替わった（層の世代が上がった）: 前の main の browser の id は新しい層が知らない。探し直してから起こす（2026-10-18 の v0.20.0 への更新）
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      r.os.setPending(true);
      r.os.setPending(false);
      const b = await r.agent('two');
      const created = await b.cmd('Target.createTarget', { url: 'about:blank' });
      const launches = r.os.calls('launchWindow');
      t.ok('層の世代が替われば browser を探し直し、新しい層の id で chrome.exe を起こす（前の id で断られない）', !created.error && launches.length === 2
        && launches[0].args.browser === 'fake-browser' && launches[1].args.browser === 'fake-browser-g1' && r.os.calls('locateBrowser').length === 2
        && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 0 && !r.logs.some(line => line.includes('launching chrome.exe failed')), JSON.stringify({ launches, logs: r.logs }));
    } finally { await r.stop(); }
  }
  {
    // 世代は同じなのに層が id を知らない（層の表から追い出された・世代を数えない口）: unknown-browser を受けたら探し直して 1 回だけやり直す
    const r = await rig();
    try {
      const original = r.os.locateBrowser;
      let first = true;
      r.os.locateBrowser = async args => { const found = await original(args); if (first) { first = false; return { ...found, id: 'stale-browser' }; } return found; };
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const launches = r.os.calls('launchWindow');
      t.ok('unknown-browser なら探し直して、同じ題（nonce）でもう 1 回だけ起こす', !created.error && launches.length === 2 && launches[0].args.browser === 'stale-browser' && launches[1].args.browser === 'fake-browser'
        && launches[0].args.nonce === launches[1].args.nonce && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 0
        && r.logs.includes('chrome-windows: launching chrome.exe failed (unknown-browser)'), JSON.stringify({ launches, logs: r.logs }));
    } finally { await r.stop(); }
  }
  {
    // 返事を聞けなかった（時間切れ。reason が無い）: chrome.exe が窓を開いたかもしれないので、起こし直さない
    const r = await rig();
    try {
      r.os.launchWindow = async () => ({ ok: false });
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('返事の無い失敗では chrome.exe を起こし直さず、createTarget の窓に落とす', !created.error && r.os.calls('locateBrowser').length === 1
        && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 1 && r.logs.includes('chrome-windows: launching chrome.exe failed (no answer)'), JSON.stringify(r.logs));
    } finally { await r.stop(); }
  }
  {
    // 選んだプロフィールの窓を開けない: ほかのプロフィール（createTarget）に落とさず、エージェントに次の手を書いた失敗を返す
    const r = await rig({ profileFor: () => ({ browser: 'chrome', dir: 'Profile 1' }) });
    try {
      r.os.opts.launchFails = true;
      const a = await r.agent('one');
      const pages = r.fake.targets().length;
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('選んだプロフィールで開けなければ、探し直して 1 回だけやり直し、次の手（やり直す・人に確かめる・use_browser_profile）を書いたエラーで返す', created.error?.message === PROFILE_LAUNCH_FAILED
        && /use_browser_profile/.test(created.error.message) && r.os.calls('launchWindow').length === 2 && r.os.calls('launchWindow').every(c => c.args.profileDir === 'Profile 1')
        && r.chrome.calls.filter(c => c.method === 'Target.createTarget').length === 0 && r.fake.targets().length === pages, JSON.stringify({ created, targets: r.fake.targets() }));
    } finally { await r.stop(); }
  }

  // ===== 3b. 使ってよいプロフィールの範囲（設定）: 範囲の外の窓は閉じずに、エージェントのコマンドを断る。範囲に Chrome のプロフィールが無ければ開かない =====
  const outsideRefused = reply => typeof OUTSIDE_PROFILE_MESSAGE === 'string' && reply?.error?.message === OUTSIDE_PROFILE_MESSAGE;
  const noProfileRefused = reply => typeof NO_ALLOWED_PROFILE === 'string' && reply?.error?.message === NO_ALLOWED_PROFILE;
  {
    // 開いた後で範囲を絞った（Default の窓が開いたまま、範囲は Profile 1 だけ）
    let allowed = null;
    const r = await rig({ profileAllowed: key => allowed === null || allowed.has(key), profileFor: () => (allowed ? { browser: 'chrome', dir: 'Profile 1' } : null) });
    try {
      const a = await r.agent('one');
      const oldTab = (await a.cmd('Target.createTarget', { url: 'about:blank' })).result?.targetId;
      const sid = (await a.cmd('Target.attachToTarget', { targetId: oldTab, flatten: true })).result?.sessionId;
      const before = await a.cmd('Runtime.evaluate', { expression: '1' }, sid);
      t.ok('絞る前は Default の窓のタブを使える', before.result?.result?.value === 1 && r.scope.windows('one')[0]?.profile === 'Default', JSON.stringify(before));
      allowed = new Set(['chrome:Profile 1']);
      t.ok('絞った後は、つないだままのセッションでも範囲の外の窓のタブへのコマンドを断る（設定の知らせを待たない）', outsideRefused(await a.cmd('Runtime.evaluate', { expression: '1' }, sid)));
      r.relay.profilesChanged?.();
      const closed = await Promise.race([a.closed, sleep(1000).then(() => null)]);
      t.ok('設定が変わったと受けたら、その会話のエージェントの接続を切る（つなぎ直させて、範囲の中のタブだけを見せる）', closed?.code === 1008, JSON.stringify(closed));
      const b = await r.agent('one');
      const listed = (await b.cmd('Target.getTargets')).result?.targetInfos ?? [];
      t.ok('つなぎ直すと、範囲の外の窓のタブは見えない', !listed.some(x => x.targetId === oldTab), JSON.stringify(listed));
      const tries = [
        await b.cmd('Target.attachToTarget', { targetId: oldTab, flatten: true }),
        await b.cmd('Target.getTargetInfo', { targetId: oldTab }),
        await b.cmd('Target.activateTarget', { targetId: oldTab }),
        await b.cmd('Target.closeTarget', { targetId: oldTab }),
      ];
      t.ok('範囲の外の窓のタブには、つなぐ・調べる・前に出す・閉じるのどれも断る', tries.every(outsideRefused), JSON.stringify(tries));
      t.ok('範囲の外の窓は閉じない（人が使っているページかもしれない）', !!tabInfo(r, oldTab) && r.scope.windows('one').some(w => w.profile === 'Default'));
      // fill_secret（ログイン情報の入力）も、範囲の外の窓のタブ（今の AI のタブ）には付かずに断る。ログイン情報は読まない
      const fill = createSecretFill({ relay: () => r.relay, secrets: fillSecrets });
      const probesBefore = probes(r);
      const refusedFill = await fill('one', { item: 'bank', field: 'password' }, 'ja');
      t.ok('fill_secret は、範囲の外の窓のタブに付かず、入れずに断る（ログイン情報も読まない）', r.relay.view.shown('one') === oldTab && refusedFill.ok === false
        && refusedFill.text === agentT('ja', 'browserBridge.fillSecret.outside') && probes(r) === probesBefore && fillSecrets.reads === 0, JSON.stringify({ refusedFill, probes: probes(r) - probesBefore, reads: fillSecrets.reads }));
      const launchesBefore = r.os.calls('launchWindow').length;
      const fresh = await b.cmd('Target.createTarget', { url: 'about:blank' });
      const launches = r.os.calls('launchWindow').slice(launchesBefore);
      const after = (await b.cmd('Target.getTargets')).result?.targetInfos ?? [];
      t.ok('新しいタブは範囲の中のプロフィール（Profile 1）の窓に開き、エージェントに見える', !fresh.error && launches.length === 1 && launches[0].args.profileDir === 'Profile 1'
        && after.some(x => x.targetId === fresh.result.targetId) && !after.some(x => x.targetId === oldTab), JSON.stringify({ fresh, launches, after }));
      allowed = null;
      r.relay.profilesChanged?.();
      const back = (await b.cmd('Target.getTargets')).result?.targetInfos ?? [];
      const info = await b.cmd('Target.getTargetInfo', { targetId: oldTab });
      t.ok('範囲を広げ直せば、残っていた窓のタブをまた使える（接続は切らない）', back.some(x => x.targetId === oldTab) && info.result?.targetInfo?.targetId === oldTab, JSON.stringify({ back, info }));
      // AI のタブを前の窓のタブに戻す（エージェントがそのタブで評価する）
      const backSid = (await b.cmd('Target.attachToTarget', { targetId: oldTab, flatten: true })).result?.sessionId;
      await b.cmd('Runtime.evaluate', { expression: '1' }, backSid);
      const probesWide = probes(r);
      const wideFill = await fill('one', { item: 'bank', field: 'password' }, 'ja');
      t.ok('広げ直せば、fill_secret もそのタブのページを読みに行く（断りは範囲によるもの）', r.relay.view.shown('one') === oldTab && probes(r) === probesWide + 1
        && wideFill.text !== agentT('ja', 'browserBridge.fillSecret.outside'), JSON.stringify({ wideFill, shown: r.relay.view.shown('one'), oldTab }));
    } finally { await r.stop(); }
  }
  {
    // 範囲が Edge のプロフィールだけ（Edge への接続はまだ無い）: Chrome の窓をどのプロフィールにも開かない
    const r = await rig({ profileAllowed: key => key === 'edge:Default', profileFor: () => ({ browser: 'edge', dir: 'Default' }) });
    try {
      const a = await r.agent('one');
      const windowsBefore = r.fake.windows().length;
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('範囲に Chrome のプロフィールが無ければ、窓を開かずに次の手（use_browser_profile・人に頼む）を書いたエラーで返す', noProfileRefused(created) && /use_browser_profile/.test(created.error.message)
        && r.os.calls('launchWindow').length === 0 && !r.chrome.calls.some(c => c.method === 'Target.createTarget') && r.fake.windows().length === windowsBefore, JSON.stringify(created));
    } finally { await r.stop(); }
  }
  {
    // 会話のプロフィールを選んでいない: 最後に使ったプロフィール（Local State の profile.last_used）が範囲の外なら開かない。中ならそのプロフィールにだけ開く
    const state = JSON.stringify({ profile: { last_used: 'Profile 2' } });
    let allowed = new Set(['chrome:Profile 1']);
    const r = await rig({ localState: state, profileAllowed: key => allowed.has(key) });
    try {
      const a = await r.agent('one');
      const refused = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('最後に使ったプロフィールが範囲の外なら、窓を開かない（プロフィールの分からない createTarget の窓にも落とさない）', noProfileRefused(refused)
        && r.os.calls('launchWindow').length === 0 && !r.chrome.calls.some(c => c.method === 'Target.createTarget'), JSON.stringify(refused));
      allowed = new Set(['chrome:Profile 2']);
      const one = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const two = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const launches = r.os.calls('launchWindow');
      t.ok('範囲の中なら、そのプロフィールの窓を開き、2 枚目の窓も同じプロフィール', !one.error && !two.error && launches.length >= 1 && launches.every(c => c.args.profileDir === 'Profile 2')
        && r.scope.windows('one').length === 2 && r.scope.windows('one').every(w => w.profile === 'Profile 2'), JSON.stringify({ one, two, launches, windows: r.scope.windows('one') }));
    } finally { await r.stop(); }
  }

  {
    const r = await rig();
    try {
      r.os.opts.chromeMissing = true;
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tab = tabInfo(r, created.result?.targetId);
      t.ok('chrome.exe が見つからなければ chrome.exe は起こさず createTarget の新しい窓（隠す）', !!tab && r.os.calls('launchWindow').length === 0 && r.os.calls('locateBrowser').length === 1 && concealedOk(hwndOf(r, tab.windowId))
        && r.logs.some(line => line.includes('chrome.exe not found')));
    } finally { await r.stop(); }
  }
  {
    // 窓が開かない（nonce のタブが現れない）ときは失敗を返す
    const r = await rig();
    try {
      const a = await r.agent('one');
      r.os.opts.launchFails = true;
      const original = r.os.launchWindow;
      r.os.launchWindow = async args => { await original(args); return { ok: true }; };   // 起こせたと言うが、窓は出ない（launchFails で偽の Chrome に窓ができない）
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('窓が現れなければ createTarget はエラーで返す（エージェントを黙って待たせない）', !!created.error && /did not open/.test(created.error.message), JSON.stringify(created));
    } finally { await r.stop(); }
  }

  // ===== 4. 前面を取られたら返す =====
  {
    const r = await rig();
    try {
      r.os.windowsStealForeground(true);
      r.os.setForeground('app-notes');
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('最初の窓が前面を取っても、直前の前面（開く前に前面だった窓）へ返す', r.os.getForeground() === 'app-notes' && r.os.calls('yieldForeground').length >= 1, `${r.os.getForeground()} ${JSON.stringify(r.os.calls('yieldForeground'))}`);
      const yielded = r.os.calls('yieldForeground').at(-1);
      t.ok('返す先は開く前の前面（foreground() で受けた ref）', yielded.to === 'app-notes', JSON.stringify(yielded));
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('2 枚目の窓も同じ', r.os.getForeground() === 'app-notes');
      t.ok('前面を返すとき、窓を前に出す raise は一度も呼ばない', r.os.calls('raise').length === 0);
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      r.os.setForeground('app-notes');
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('前面を取られていなければ、前面はそのまま', r.os.getForeground() === 'app-notes');
    } finally { await r.stop(); }
  }

  // ===== 5. 同じ会話の同時の createTarget は最初の窓を 1 つだけ開く。会話の id の付け替え =====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      const [x, y] = await Promise.all([a.cmd('Target.createTarget', { url: 'about:blank' }), a.cmd('Target.createTarget', { url: 'about:blank' })]);
      t.ok('同時に頼まれても最初の窓（chrome.exe）は 1 回だけ、窓は 2 つ', !x.error && !y.error && r.os.calls('launchWindow').length === 1 && r.scope.windows('one').length === 2, JSON.stringify([x, y]));
      r.relay.rebind('one', 'real-id');
      t.ok('会話の id が決まっても窓の記録は付いてくる', r.scope.windows('one').length === 0 && r.scope.windows('real-id').length === 2);
      r.relay.forget('real-id');
      t.ok('会話を消したら記録を捨てる（窓を閉じるのは第 8 段）', r.scope.windows('real-id').length === 0 && r.fake.windows().filter(w => w.windowId !== r.fake.userWindow).length === 2);
    } finally { await r.stop(); }
  }

  // ===== 6. 専用の窓だけが閉じられた → 次に使うときに黙って開き直す。Chrome が閉じた → 窓の記録を捨てる =====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      const first = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const firstWindow = tabInfo(r, first.result.targetId).windowId;
      await a.cmd('Target.setDiscoverTargets', { discover: true });
      r.fake.closeWindow(firstWindow);
      t.ok('窓を閉じると、その窓の記録を捨てて ref を手放す（release）', await until(() => r.scope.windows('one').length === 0 && r.os.calls('release').length === 1));
      t.ok('範囲からも消え、エージェントに targetDestroyed が届く', await until(() => a.events.some(e => e.method === 'Target.targetDestroyed' && e.params.targetId === first.result.targetId)) && (await a.cmd('Target.getTargets')).result.targetInfos.length === 0);
      t.ok('窓が閉じても、中継の接続は生きている（エージェントの接続は切れない・接続の状態は connected のまま）', r.conn.state().state === 'connected' && a.ws.readyState === 1);
      const again = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('次に使うときに黙って開き直す（chrome.exe をもう 1 回・新しい窓も隠す）', !again.error && r.os.calls('launchWindow').length === 2 && concealedOk(hwndOf(r, tabInfo(r, again.result.targetId)?.windowId)), JSON.stringify(again));
      // 別の窓が残っていれば、最初の窓が閉じられても新しいタブはその会話の窓として足される（chrome.exe は起こさない）
      const extra = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const mainWindow = r.scope.windows('one').find(w => w.role === 'main')?.windowId;
      r.fake.closeWindow(mainWindow);
      await until(() => r.scope.windows('one').length === 1);
      const third = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('別の窓が残っている間は、最初の窓が閉じられても chrome.exe は起こさない', !extra.error && !third.error && r.os.calls('launchWindow').length === 2);
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      for (const h of r.os.hwnds()) r.os.killWindow(h.id);   // Chrome が落ちた（窓ごと無くなる）
      await r.chrome.restart();   // Chrome を閉じて開き直した（ポートと経路が変わる。接続が切れる）
      const closed = await a.closed;
      t.ok('Chrome が閉じたら、エージェントの接続を閉じる（1011）', closed.code === 1011);
      t.ok('接続は off（chrome-closed）になる', await until(() => r.conn.state().state === 'off' && r.conn.state().reason === 'chrome-closed'), JSON.stringify(r.conn.state()));
      t.ok('窓の記録を全部捨てる（Chrome が落ちて窓はもう無い。窓が無ければ閉じる依頼は出さず、記録を手放すだけ）', r.scope.windows('one').length === 0 && r.os.hwnds().length === 2 && r.os.hwnds().every(h => h.released && !h.closed), JSON.stringify(r.os.hwnds()));
      const b = await r.agent('one');
      const created = await b.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('つなぎ直せば最初の窓から開き直す（chrome.exe をもう 1 回）', !created.error && r.os.calls('launchWindow').length === 2, JSON.stringify(created));
    } finally { await r.stop(); }
  }

  // ===== 7. window.open: タブは同じ窓。popup の別窓は範囲に足し、同じ置き方を当てる =====
  {
    const r = await rig();
    try {
      r.fake.setPage('https://open.example/', { title: 'Opener', elements: [
        { role: 'link', name: 'tab', open: { url: 'https://open.example/tab' } },
        { role: 'link', name: 'popup', open: { url: 'https://open.example/popup', popup: true } },
      ] });
      r.os.windowsStealForeground(true);
      r.os.setForeground('app-notes');
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'https://open.example/' });
      const tabId = created.result.targetId;
      const sid = (await a.cmd('Target.attachToTarget', { targetId: tabId, flatten: true })).result.sessionId;
      await a.cmd('Target.setDiscoverTargets', { discover: true });
      const hwndsBefore = r.os.hwnds().length;
      await a.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 40, button: 'left' }, sid);   // 1 つ目（同じ窓のタブ）
      t.ok('window.open のタブは同じ窓に入る（範囲に入り、窓も HWND も増えない）', await until(() => a.events.some(e => e.method === 'Target.targetCreated' && e.params.targetInfo.openerId === tabId)) && r.os.hwnds().length === hwndsBefore && r.os.calls('findWindowByBounds').length === 0);
      await a.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 70, button: 'left' }, sid);   // 2 つ目（popup の別窓）
      const popupTab = await until(() => r.fake.targets().some(x => x.url === 'https://open.example/popup'));
      const popup = r.fake.targets().find(x => x.url === 'https://open.example/popup');
      t.ok('popup の別窓ができる（偽の Chrome の既定で左上・324×298）', popupTab && JSON.stringify(r.fake.windowBounds(popup.windowId)).includes('"width":324'));
      t.ok('popup の窓を、外形（Browser.getWindowBounds）で見つけて隠す', await until(() => concealedOk(hwndOf(r, popup?.windowId))), JSON.stringify(hwndOf(r, popup?.windowId)));
      t.ok('popup の窓も会話の範囲に入る（窓の大きさを見られる）', !(await a.cmd('Browser.getWindowBounds', { windowId: popup.windowId })).error && r.scope.windows('one').some(w => w.windowId === popup.windowId && w.role === 'popup'));
      t.ok('窓が前面を取っても（popup は前面を取る）、見張りの層に任せて core は raise しない', r.os.calls('raise').length === 0);

      // popup の窓が見つからない・窓が閉じられた
      r.os.opts.hideBounds = true;
      await a.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 70, button: 'left' }, sid);
      t.ok('popup の窓が見つからなければ、ログに出して続ける（投げない）', await until(() => r.logs.some(line => line.includes('popup window not found'))));
    } finally { await r.stop(); }
  }

  // ===== 8. Page.bringToFront・Target.activateTarget は Chrome へ送らずに成功で返す =====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tabId = created.result.targetId;
      const sid = (await a.cmd('Target.attachToTarget', { targetId: tabId, flatten: true })).result.sessionId;
      const userTab = r.fake.targets().find(x => x.windowId === r.fake.userWindow).targetId;
      const callsBefore = r.chrome.calls.length;
      const bring = await a.cmd('Page.bringToFront', {}, sid);
      const activate = await a.cmd('Target.activateTarget', { targetId: tabId });
      const foreign = await a.cmd('Target.activateTarget', { targetId: userTab });
      const missing = await a.cmd('Target.activateTarget', {});
      t.ok('bringToFront は {} で成功を返す', !bring.error && JSON.stringify(bring.result) === '{}');
      t.ok('範囲のタブへの activateTarget は {} で成功を返す', !activate.error && JSON.stringify(activate.result) === '{}');
      t.ok('範囲の外（利用者のタブ）・targetId が無い activateTarget は今までどおり断る', !!foreign.error && !!missing.error);
      t.ok('どれも Chrome（上り）へ送らない', !r.chrome.calls.slice(callsBefore).some(c => c.method === 'Page.bringToFront' || c.method === 'Target.activateTarget'));
      t.ok('窓の状態（最小化・戻す）も変わらない', r.fake.windows().find(w => w.windowId === tabInfo(r, tabId).windowId)?.state === 'normal' && concealedOk(hwndOf(r, tabInfo(r, tabId).windowId)));
      const b = await r.agent('two');
      const otherSid = (await b.cmd('Target.attachToTarget', { targetId: tabId, flatten: true }));
      t.ok('ほかの会話のタブ・セッションには効かない（今までどおり断る）', !!otherSid.error && !!(await b.cmd('Page.bringToFront', {}, sid)).error);
    } finally { await r.stop(); }
  }

  // ===== 9. focus emulation: ターンの間だけ、窓のタブすべてに、中継自身のセッションで保つ =====
  {
    const r = await rig();
    try {
      const feSessions = () => r.fake.sessions().filter(s => s.fe);
      const a = await r.agent('one');   // endpoint() がターンの始まり
      const first = (await a.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
      t.ok('ターンの間に作ったタブには、中継のセッションで Emulation.setFocusEmulationEnabled(true) が付く', await until(() => r.fake.focusEmulated(first)));
      const second = (await a.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
      t.ok('タブが増えたら足す', await until(() => r.fake.focusEmulated(second)) && r.fake.focusEmulated(first));
      const agentSession = (await a.cmd('Target.attachToTarget', { targetId: first, flatten: true })).result.sessionId;
      t.ok('FE はエージェントのセッションではなく、中継自身のセッション（エージェントの sessionId とは別）', feSessions().length === 2 && !feSessions().some(s => s.id === agentSession));
      await a.cmd('Target.detachFromTarget', { sessionId: agentSession });
      t.ok('エージェントのセッションを外しても FE は切れない', r.fake.focusEmulated(first) && feSessions().length === 2);
      const again = (await a.cmd('Target.attachToTarget', { targetId: first, flatten: true })).result.sessionId;
      t.ok('付け直しても FE はそのまま（セッションを増やさない・2 本）', !!again && feSessions().length === 2 && r.fake.focusEmulated(first));
      a.close();
      await sleep(50);
      t.ok('エージェントの接続が閉じても、ターンの間は FE を保つ', r.fake.focusEmulated(first) && r.fake.focusEmulated(second));

      r.relay.endTurn('one');
      // タブの情報（core/chrome/tab-info.mjs）の読み取りのセッションはタブごとに 1 本残る（FE も映像も付けない）
      const rest = () => r.fake.sessions();
      t.ok('ターンが終わったら FE を外し、FE の中継のセッションも外す（残るのはタブの情報の読み取りの分だけ）', await until(() => !r.fake.focusEmulated(first) && !r.fake.focusEmulated(second) && feSessions().length === 0
        && rest().every(s => !s.fe && !s.screencast && [first, second].includes(s.targetId)) && new Set(rest().map(s => s.targetId)).size === rest().length), JSON.stringify(r.fake.sessions()));
      t.ok('FE を外すとき Emulation.setFocusEmulationEnabled(false) も送る', r.chrome.calls.some(c => c.method === 'Emulation.setFocusEmulationEnabled' && c.params.enabled === false));

      await r.relay.endpoint('one');   // 次のターンの始まり
      t.ok('次のターンの始まりで、前からある窓のタブに FE を付け直す', await until(() => r.fake.focusEmulated(first) && r.fake.focusEmulated(second)));
      r.relay.stop('one');
      t.ok('止める（stop）と FE を外す', await until(() => !r.fake.focusEmulated(first) && !r.fake.focusEmulated(second) && feSessions().length === 0));
      await r.relay.endpoint('one');
      t.ok('止めている間は、端点を取っても FE は付かない（次の人の送信で開けるまで）', !r.fake.focusEmulated(first));
      await r.relay.endpoint('one', { unlock: true });
      t.ok('人の送信で開け直すと、また付く', await until(() => r.fake.focusEmulated(first)));

      // Chrome の側が FE のセッションを外したら、ターンの間は付け直す
      const [victim] = feSessions().filter(s => s.targetId === first);
      r.fake.detachSession(victim.id);
      t.ok('Chrome の側で FE のセッションが外されたら、ターンの間は付け直す', await until(() => r.fake.focusEmulated(first) && feSessions().filter(s => s.targetId === first).length === 1 && feSessions().find(s => s.targetId === first).id !== victim.id));

      // タブが閉じられたら消える（残骸・エラーにならない）
      const b = await r.agent('one');
      await b.cmd('Target.closeTarget', { targetId: second });
      t.ok('タブを閉じても、ほかのタブの FE は残り、閉じたタブの分は消える', await until(() => feSessions().length === 1) && r.fake.focusEmulated(first));
      t.ok('FE の失敗はログに出ない（正常な道）', !r.logs.some(line => line.includes('focus emulation failed')), r.logs.join(' | '));
    } finally { await r.stop(); }
  }
  {
    // ターンの外で作った窓には付けない。popup のタブにも、ターンの間は付ける。会話ごとに別
    const r = await rig();
    try {
      r.fake.setPage('https://fe.example/', { title: 'FE', elements: [{ role: 'link', name: 'pop', open: { url: 'https://fe.example/pop', popup: true } }] });
      const url = await r.relay.endpoint('one');      // ターンの始まり
      const a = await agent(url);
      const one = (await a.cmd('Target.createTarget', { url: 'https://fe.example/' })).result.targetId;
      const sid = (await a.cmd('Target.attachToTarget', { targetId: one, flatten: true })).result.sessionId;
      await a.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 40, button: 'left' }, sid);
      const pop = await until(() => r.fake.targets().find(x => x.url === 'https://fe.example/pop'));
      const popId = r.fake.targets().find(x => x.url === 'https://fe.example/pop')?.targetId;
      t.ok('ターンの間に開いた popup のタブにも FE を付ける', pop && await until(() => r.fake.focusEmulated(popId)));
      const b = await r.agent('two', {});
      const other = (await b.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
      r.relay.endTurn('two');
      await until(() => !r.fake.focusEmulated(other));
      t.ok('会話ごとに別（two のターンが終わっても one の FE は残る）', r.fake.focusEmulated(one) && !r.fake.focusEmulated(other));
      const c = await agent(await r.relay.endpoint('three'));
      r.relay.endTurn('three');
      const late = (await c.cmd('Target.createTarget', { url: 'about:blank' })).result.targetId;
      await sleep(80);
      t.ok('ターンが終わった会話が後からタブを作っても FE は付かない（ターンの外）', !r.fake.focusEmulated(late));
      a.close(); b.close(); c.close();
    } finally { await r.stop(); }
  }

  // ===== 9. 窓を外形で探すとき、利用者の窓・別のプロセスの窓を取り違えない（つないだ Chrome の窓・開く前の写しに無い窓・一意な位置に置いてから探す） =====
  const POPUP_RECT = { left: 0, top: 0, width: 324, height: 298 };
  async function popupRig({ prepare, afterOpen } = {}) {
    const r = await rig();
    r.fake.setPage('https://open.example/', { title: 'Opener', elements: [
      { role: 'link', name: 'tab', open: { url: 'https://open.example/tab' } },
      { role: 'link', name: 'popup', open: { url: 'https://open.example/popup', popup: true } },
    ] });
    prepare?.(r);
    const a = await r.agent('one');
    const created = await a.cmd('Target.createTarget', { url: 'https://open.example/' });
    const sid = (await a.cmd('Target.attachToTarget', { targetId: created.result.targetId, flatten: true })).result.sessionId;
    await a.cmd('Target.setDiscoverTargets', { discover: true });
    afterOpen?.(r);
    await a.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: 20, y: 70, button: 'left' }, sid);
    await until(() => r.fake.targets().some(x => x.url === 'https://open.example/popup'));
    const popup = r.fake.targets().find(x => x.url === 'https://open.example/popup');
    return { r, a, popup, hw: id => r.os.hwnds().find(h => h.id === id) };
  }
  const OTHER_PID = 777;
  {
    let other;
    const { r, popup, hw } = await popupRig({ prepare: r => r.fake.refuseWindowMoves(true), afterOpen: r => { other = r.os.addWindow({ pid: OTHER_PID, rect: POPUP_RECT }); } });
    try {
      t.ok('別のプロセス（Edge・別の Chrome）の窓が同じ外形で居ても、つないだ Chrome の窓だけを隠す（別の窓は触らない）',
        await until(() => concealedOk(hwndOf(r, popup?.windowId))) && hw(other.id).concealed === false && hw(other.id).agent === false && hw(other.id).alpha === 255, JSON.stringify(r.os.hwnds()));
      t.ok('外形で探すときは、つないだ Chrome のポートを渡す', r.os.calls('findWindowByBounds').every(c => Number.isInteger(c.port) && c.port > 0));
    } finally { await r.stop(); }
  }
  {
    let user;
    const { r, popup, hw } = await popupRig({ prepare: r => { r.fake.refuseWindowMoves(true); user = r.os.addWindow({ pid: 4242, rect: POPUP_RECT }); } });
    try {
      t.ok('同じ Chrome の利用者の窓が同じ外形で居ても、窓を開く前から居た窓（写しにある）は選ばない',
        await until(() => concealedOk(hwndOf(r, popup?.windowId))) && hw(user.id).concealed === false && hw(user.id).agent === false, JSON.stringify(r.os.hwnds()));
      t.ok('探すときに、開く前の窓の写し（since）を渡す', r.os.calls('findWindowByBounds').some(c => Array.isArray(c.since) && c.since.includes(user.id)));
    } finally { await r.stop(); }
  }
  {
    let user;
    const { r, popup, hw } = await popupRig({ prepare: r => r.fake.refuseWindowMoves(true), afterOpen: r => { user = r.os.addWindow({ pid: 4242, rect: POPUP_RECT }); } });
    try {
      t.ok('写しに無い同じ Chrome の窓が同じ外形で居れば曖昧なので、どちらも隠さない（利用者の窓を隠さない）',
        await until(() => r.logs.some(line => line.includes('popup window not found'))) && hw(user.id).concealed === false && hw(user.id).agent === false && hwndOf(r, popup.windowId)?.concealed === false, JSON.stringify(r.os.hwnds()));
    } finally { await r.stop(); }
  }
  {
    const { r, popup } = await popupRig({ prepare: r => { r.os.opts.noListener = true; } });
    try {
      t.ok('つないだ Chrome のプロセスが分からなければ（listenerPid が null）、窓を採用しない・隠さない',
        await until(() => r.logs.some(line => line.includes('popup window not found'))) && hwndOf(r, popup.windowId)?.concealed === false && hwndOf(r, popup.windowId)?.agent === false, JSON.stringify(r.os.hwnds()));
    } finally { await r.stop(); }
  }
  {
    let user;
    const { r, popup, hw } = await popupRig({ afterOpen: r => { user = r.os.addWindow({ pid: 4242, rect: POPUP_RECT }); } });
    try {
      t.ok('探す前に CDP で窓を一意な位置（画面の外）へ置く（Browser.setWindowBounds）。同じ外形の窓が居ても、その窓だけを見つけて隠す',
        await until(() => concealedOk(hwndOf(r, popup?.windowId))) && hw(user.id).concealed === false && hw(user.id).agent === false
        && r.chrome.calls.some(c => c.method === 'Browser.setWindowBounds' && c.params.windowId === popup.windowId && c.params.bounds.left >= 6000 && c.params.bounds.width === 324 && c.params.bounds.height === 298), JSON.stringify(r.chrome.calls.filter(c => c.method === 'Browser.setWindowBounds')));
      const first = r.os.calls('findWindowByBounds')[0];
      t.ok('最初は狭い許容（一意に置いた外形）で探す', first?.tolerance === 2 && first.bounds.left >= 6000, JSON.stringify(first));
    } finally { await r.stop(); }
  }
  {
    // 最初の窓を題で見つけられず外形で探す: 別のプロセスの窓・開く前から居る同じ Chrome の窓が近い外形で居ても、選ばない（位置を受けない Chrome）
    let theirs, mine;
    const r = await rig();
    try {
      r.os.opts.hideNonce = true;
      r.fake.refuseWindowMoves(true);
      theirs = r.os.addWindow({ pid: OTHER_PID, rect: { left: 0, top: 0, width: 1103, height: 725 } });
      mine = r.os.addWindow({ pid: 4242, rect: { left: 0, top: 0, width: 1103, height: 725 } });
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tab = tabInfo(r, created.result?.targetId);
      const hw = id => r.os.hwnds().find(h => h.id === id);
      t.ok('最初の窓を外形で探すときも、別のプロセスの窓・開く前から居た窓は選ばず、開いた窓だけを隠す', !!tab && concealedOk(hwndOf(r, tab.windowId)) && !hw(theirs.id).concealed && !hw(mine.id).concealed && !hw(theirs.id).agent && !hw(mine.id).agent, JSON.stringify(r.os.hwnds()));
    } finally { await r.stop(); }
  }

  // ===== 10. 終了・切断・失敗で、隠した窓（画面の外・透明・マウス素通し）を誰にも戻せないまま残さない =====
  const agentWindows = r => r.os.hwnds().filter(h => h.agent);
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      const before = agentWindows(r);
      t.ok('前提: 隠した専用の窓が 2 つ', before.length === 2 && before.every(concealedOk));
      r.conn.disconnect();   // 利用者が切った（Chrome は生きている）
      t.ok('接続が切れたら（Chrome は生きている）、隠した専用の窓を閉じる（記録を捨てるだけにしない）', await until(() => agentWindows(r).every(h => h.closed)), JSON.stringify(r.os.hwnds()));
      t.ok('閉じる窓は 2 つとも・会話の窓の記録も空', r.os.calls('closeAgent').length === 2 && r.scope.windows('one').length === 0 && r.os.calls('release').length === 0);
      t.ok('偽の Chrome の窓も閉じた（利用者の窓だけが残る）', r.fake.windows().length === 1 && r.fake.windows()[0].windowId === r.fake.userWindow, JSON.stringify(r.fake.windows()));
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      r.os.opts.closeFails = true;
      r.conn.disconnect();
      t.ok('閉じられなければ、見える形へ戻して記録を手放す（見えない窓を残さない）', await until(() => agentWindows(r).every(h => h.released && !h.closed && h.concealed === false && h.alpha === 255 && h.ex.appwindow)), JSON.stringify(r.os.hwnds()));
    } finally { await r.stop(); }
  }
  // ===== 10. main が居ない間に開いて隠せなかった popup: 層が戻ったら探して隠す（cdp が無ければ lost で返して閉じさせる） =====
  {
    const { r, popup } = await popupRig({ prepare: r => r.fake.refuseWindowMoves(true), afterOpen: r => { r.os.opts.noListener = true; } });
    try {
      await until(() => r.logs.some(line => line.includes('popup window not found')));
      t.ok('前提: 隠せなかった popup は窓の ID だけを記録に持つ（token なし）', hwndOf(r, popup.windowId)?.concealed === false && r.scope.snapshot().some(e => e.windows.some(w => w.windowId === popup.windowId && w.token === null)), JSON.stringify(r.scope.snapshot()));
      r.os.opts.noListener = false;
      const adopted = await r.scope.readopt({ cdp: await r.conn.demand() });
      t.ok('層が戻ったら、隠せなかった popup を探して隠す（lost に出さない）', adopted.length === 0 && await until(() => concealedOk(hwndOf(r, popup.windowId))), JSON.stringify({ adopted, hw: hwndOf(r, popup.windowId) }));
      t.ok('隠した popup の印（token）も記録に載る', r.scope.snapshot().some(e => e.windows.some(w => w.windowId === popup.windowId && /^fake:/.test(w.token))));
    } finally { await r.stop(); }
  }
  {
    const { r, popup } = await popupRig({ prepare: r => r.fake.refuseWindowMoves(true), afterOpen: r => { r.os.opts.noListener = true; } });
    try {
      await until(() => r.logs.some(line => line.includes('popup window not found')));
      const lost = await r.scope.readopt();
      t.ok('cdp が無くて探せない popup は、lost で返す（relay が CDP で閉じる。見える窓を残さない）', lost.length === 1 && lost[0].windowId === popup.windowId && lost[0].revealed === false && r.scope.windows('one').length === 1, JSON.stringify(lost));
    } finally { await r.stop(); }
  }
  // 人が操作している（revealed）popup は、記録のまま触らない
  {
    const { r, popup } = await popupRig({ prepare: r => r.fake.refuseWindowMoves(true), afterOpen: r => { r.os.opts.noListener = true; } });
    try {
      await until(() => r.logs.some(line => line.includes('popup window not found')));
      r.scope.restore([{ id: 'one', revealed: true, windows: [{ windowId: popup.windowId, role: 'popup', token: null }] }]);
      const lost = await r.scope.readopt();
      t.ok('人が操作している popup は lost に出さない（閉じさせない）', lost.length === 0, JSON.stringify(lost));
    } finally { await r.stop(); }
  }

  // ===== 11. 引き継ぎの途中で層が入れ替わった・切れた: 聞けなかっただけなので、窓の記録を残して途中でやめる（引き継げなかった窓にしない）=====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tokenBefore = r.scope.snapshot()[0].windows[0].token;
      const original = r.os.adoptAgent;
      r.os.adoptAgent = async (...args) => { r.os.setPending(true); return original(...args); };   // 呼び出しの途中で main が入れ替わる（呼び出しは null で返る）
      const cut = await r.scope.readopt();
      t.ok('引き継ぎの途中で層が入れ替わったら、その窓は lost に出さず（閉じさせない）、記録も残して interrupted で返す', cut.length === 0 && cut.interrupted === true && r.scope.windows('one').length === 1 && r.scope.snapshot()[0].windows[0].token === tokenBefore, JSON.stringify({ cut, snapshot: r.scope.snapshot() }));
      r.os.adoptAgent = original;
      r.os.setPending(false);
      const again = await r.scope.readopt();
      t.ok('層が戻ってからの引き継ぎでは、残した記録から窓を引き継げる（interrupted ではない）', again.length === 0 && !again.interrupted && r.scope.windows('one').length === 1 && agentWindows(r).filter(h => !h.closed).length === 1, JSON.stringify({ again, hwnds: r.os.hwnds() }));
      t.ok('引き継ぎ直すときも窓のプロフィールを層に渡す（AUMID の対応を失わない）', r.os.calls('adoptAgent').at(-1)?.profile === 'Default', JSON.stringify(r.os.calls('adoptAgent').at(-1)));
      // 層が入れ替わっていないのに窓が見つからなければ、これまで通り lost（引き継げなかった窓）
      r.os.opts.adoptFails = true;
      const gone = await r.scope.readopt();
      t.ok('層はそのままなのに引き継げない窓は、これまで通り lost で返す', gone.length === 1 && !gone.interrupted && r.scope.windows('one').length === 0, JSON.stringify(gone));
    } finally { await r.stop(); }
  }

  // ===== 11b. 引き継ぎの結果は、落ちた窓が 0 のときも毎回残す（更新を越えて落ちた窓の数を後から数えられる）=====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      r.logs.length = 0;
      await r.scope.readopt();
      t.ok('引き継ぎが全部成功しても、記録の数・引き継げた数・落ちた数（0）を 1 行で残す', r.logs.includes('chrome-windows: readopt records=1 adopted=1 lost=0'), JSON.stringify(r.logs));
      r.os.opts.adoptFails = true;
      r.logs.length = 0;
      await r.scope.readopt();
      t.ok('引き継げない窓があれば、落ちた数（1）も同じ行に残る', r.logs.includes('chrome-windows: readopt records=1 adopted=0 lost=1'), JSON.stringify(r.logs));
      r.logs.length = 0;
      await r.scope.readopt();
      t.ok('記録が無い起動では行を足さない（記録が 0 件のたびに騒がない）', !r.logs.some(line => line.includes('readopt records=')), JSON.stringify(r.logs));
    } finally { await r.stop(); }
  }

  // ===== 11c. 記録の無い隠した窓の取り込み（sweepUntracked）: 隠した姿の窓だけを数えて取り込む。利用者の見える窓は数えない =====
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      const tracked = agentWindows(r).length;
      const orphan = r.os.addWindow({ rect: { left: 6000, top: 0, width: 800, height: 600 }, hiddenForm: true });
      const visible = r.os.addWindow({ rect: { left: 100, top: 100, width: 800, height: 600 }, title: 'user window' });
      r.logs.length = 0;
      const swept = await r.scope.sweepUntracked();
      const hws = r.os.hwnds();
      t.ok('記録の無い隠した窓を 1 つ数えて取り込む（記録のある窓は数えない）', swept?.found === 1 && swept.adopted === 1 && swept.closing === false && tracked === 1, JSON.stringify(swept));
      t.ok('取り込んだ窓は層の記録に入る（隠したまま・閉じない）', hws.find(h => h.id === orphan.id)?.agent === true && hws.find(h => h.id === orphan.id)?.closed === false);
      t.ok('利用者の見える窓には何もしない（取り込まない・閉じない・隠さない）', hws.find(h => h.id === visible.id)?.agent === false && hws.find(h => h.id === visible.id)?.closed === false && hws.find(h => h.id === visible.id)?.alpha === 255);
      t.ok('結果をサーバーのログに 1 行で残す', r.logs.includes('chrome-windows: sweep untracked hidden windows found=1 adopted=1 action=keep'), JSON.stringify(r.logs));
      r.os.opts.cleanOrphans = true;
      r.os.addWindow({ rect: { left: 6000, top: 0, width: 800, height: 600 }, hiddenForm: true });
      r.logs.length = 0;
      const closing = await r.scope.sweepUntracked();
      t.ok('層が閉じてよい設定なら、取り込んだ窓を閉じにかかる（action=close）', closing?.found === 1 && closing.closing === true && r.logs.includes('chrome-windows: sweep untracked hidden windows found=1 adopted=1 action=close'), JSON.stringify({ closing, logs: r.logs }));
      t.ok('それでも利用者の見える窓は閉じない', r.os.hwnds().find(h => h.id === visible.id)?.closed === false);
      r.os.opts.noSweep = true;
      t.ok('この操作を持たない層（古い main）では null（何もしない）', await r.scope.sweepUntracked() === null);
    } finally { await r.stop(); }
  }
  {
    const r = await rig();
    try {
      r.os.setPending(true);
      t.ok('層が使えない間は何もせず null', await r.scope.sweepUntracked() === null && r.os.calls('sweepUntracked').length === 0);
    } finally { await r.stop(); }
  }

  // 窓を開いている最中に層が入れ替わって、窓を隠せなかった: 見える窓を残さず、閉じて「更新中」で失敗する
  {
    const r = await rig();
    try {
      const a = await r.agent('one');
      await a.cmd('Target.createTarget', { url: 'about:blank' });
      const pages = () => r.fake.targets().filter(x => x.type === 'page').length;
      const before = pages();
      const original = r.os.findWindowByNonce;
      r.os.findWindowByNonce = async () => { r.os.setPending(true); return null; };   // 探している間に main が入れ替わる
      const byBounds = r.os.findWindowByBounds;
      r.os.findWindowByBounds = async () => null;
      const failed = await a.cmd('Target.createTarget', { url: 'about:blank', newWindow: true });
      r.os.findWindowByNonce = original;
      r.os.findWindowByBounds = byBounds;
      r.os.setPending(false);
      t.ok('窓を隠せないまま層が入れ替わったら、「更新中」で失敗する', /updating/i.test(failed.error?.message ?? ''), JSON.stringify(failed));
      t.ok('開いた窓は閉じる（隠せていない窓・題のページを残さない）。記録も増えない', pages() === before && r.scope.windows('one').length === 1 && !r.fake.targets().some(x => String(x.url).includes('PLY-')), JSON.stringify({ before, now: pages(), targets: r.fake.targets().map(x => x.url) }));
    } finally { await r.stop(); }
  }

  {
    // 隠した後に失敗したら、隠した窓の記録だけを残さない
    const r = await rig();
    try {
      const cdp = await r.conn.demand();
      const broken = { port: cdp.port, send: (method, ...rest) => (method === 'Browser.getWindowForTarget' ? Promise.reject(new Error('boom')) : cdp.send(method, ...rest)) };
      const failed = await r.scope.openTab({ cdp: broken, entryId: 'x' }).then(() => null, error => error);
      t.ok('窓を隠した後の Browser.getWindowForTarget が失敗すれば、openTab は失敗を返す', failed?.message === 'boom', String(failed?.message));
      t.ok('隠した窓は閉じる（見えない窓の記録だけが残らない）。会話の窓の記録も残さない', agentWindows(r).length === 1 && agentWindows(r)[0].closed === true && r.scope.windows('x').length === 0, JSON.stringify(r.os.hwnds()));
    } finally { await r.stop(); }
  }

  // ===== 12. 題のページ（PLY-<nonce>）の窓を残さない: 開きかけの失敗のあと、開いた窓を閉じて記録を消す =====
  {
    // 頼まれた URL への移動（navigate）が失敗したら: 隠して記録した窓を閉じ、記録を残さない
    const r = await rig();
    try {
      const cdp = await r.conn.demand();
      const broken = { port: cdp.port, send: (method, ...rest) => (method === 'Page.navigate' ? Promise.reject(new Error('navigate boom')) : cdp.send(method, ...rest)) };
      const failed = await r.scope.openTab({ cdp: broken, entryId: 'x' }).then(() => null, error => error);
      t.ok('頼まれたページへ移せなければ openTab はその失敗を返す', failed?.message === 'navigate boom', String(failed?.message));
      t.ok('移せなかった窓は閉じる（題のページを残さない）。会話の窓の記録も残さない', agentWindows(r).length === 1 && agentWindows(r)[0].closed === true && r.scope.windows('x').length === 0, JSON.stringify(r.os.hwnds()));
      t.ok('偽の Chrome の窓も閉じた（利用者の窓だけが残る）', r.fake.windows().length === 1 && r.fake.windows()[0].windowId === r.fake.userWindow, JSON.stringify(r.fake.windows()));
      t.ok('どこで失敗して閉じたかがログに出る', r.logs.includes('chrome-windows: could not navigate the new window, so it was closed'), r.logs.join(' | '));
    } finally { await r.stop(); }
  }
  {
    // 同じ失敗で、窓が隠せていなければ（ref が無い）: 層ではなく CDP の closeTarget で閉じる
    const r = await rig();
    try {
      r.os.opts.hideNonce = true; r.os.opts.hideBounds = true;
      const cdp = await r.conn.demand();
      const broken = { port: cdp.port, send: (method, ...rest) => (method === 'Page.navigate' ? Promise.reject(new Error('navigate boom')) : cdp.send(method, ...rest)) };
      const failed = await r.scope.openTab({ cdp: broken, entryId: 'x' }).then(() => null, error => error);
      t.ok('隠せていない窓（ref が無い）も CDP の closeTarget で閉じる', failed?.message === 'navigate boom'
        && r.chrome.calls.filter(c => c.method === 'Target.closeTarget').length === 1 && !r.fake.targets().some(x => String(x.url).includes('PLY-'))
        && r.fake.windows().length === 1 && r.scope.windows('x').length === 0, JSON.stringify({ targets: r.fake.targets().map(x => x.url) }));
    } finally { await r.stop(); }
  }
  {
    // launchWindow は ok と答えたが、窓のタブが targetWaitMs 内に CDP に出ない: 遅れて出た題の窓をもう一度探して閉じる
    const r = await rig();
    try {
      const nonce = () => r.os.calls('launchWindow').at(-1)?.args?.nonce;
      r.os.launchWindow = async args => {
        r.os.log.push({ op: 'launchWindow', args: JSON.parse(JSON.stringify({ ...args, browser: args.browser?.id ?? null })) });
        setTimeout(() => r.fake.launchWindow({ url: args.url, profileDir: args.profileDir }), TIMING.targetWaitMs + 300);   // 窓（題のタブ）は遅れて出る
        return { ok: true };
      };
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('窓のタブが時間内に CDP に出なければ失敗を返す（エージェントを黙って待たせない）', !!created.error && /did not open/.test(created.error.message), JSON.stringify(created));
      t.ok('遅れて出た題の窓を探して閉じる（残さない）', await until(() => r.chrome.calls.some(c => c.method === 'Target.closeTarget'))
        && !r.fake.targets().some(x => String(x.url).includes(nonce() ?? 'PLY-')) && r.fake.windows().length === 1, JSON.stringify(r.fake.targets().map(x => x.url)));
      t.ok('窓の記録は残らない', r.scope.windows('one').length === 0);
      t.ok('遅れて出た窓を閉じたことがログに出る', r.logs.includes('chrome-windows: closed a marker window that appeared late (the new window was not found)'), r.logs.join(' | '));
    } finally { await r.stop(); }
  }
  {
    // 層が reason 付きで失敗を返したが窓は開いていた: 2 回目の試行の前と、あきらめる前に題の窓を閉じる
    const r = await rig();
    try {
      r.os.launchWindow = async args => {
        r.os.log.push({ op: 'launchWindow', args: JSON.parse(JSON.stringify({ ...args, browser: args.browser?.id ?? null })) });
        r.fake.launchWindow({ url: args.url, profileDir: args.profileDir });   // 起こせたが失敗と答えた
        return { ok: false, reason: 'flaky' };
      };
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('窓を開いたかもしれない失敗では、開いた題の窓を閉じてから createTarget の窓に落とす', !created.error
        && r.chrome.calls.filter(c => c.method === 'Target.closeTarget').length === 2 && !r.fake.targets().some(x => String(x.url).includes('PLY-'))
        && r.fake.windows().length === 2 && r.scope.windows('one').length === 1, JSON.stringify({ targets: r.fake.targets().map(x => x.url), windows: r.fake.windows() }));
      t.ok('残った窓を閉じたことがログに出る（試行ごと）', r.logs.filter(line => line === 'chrome-windows: closed a leftover window (launch may have opened it)').length === 2, r.logs.join(' | '));
    } finally { await r.stop(); }
  }
  {
    // 返事が無い（時間切れ・層が切れた）が窓は開いていた: あきらめる前に題の窓を閉じる
    const r = await rig();
    try {
      r.os.launchWindow = async args => {
        r.os.log.push({ op: 'launchWindow', args: JSON.parse(JSON.stringify({ ...args, browser: args.browser?.id ?? null })) });
        r.fake.launchWindow({ url: args.url, profileDir: args.profileDir });
        return { ok: false };
      };
      const a = await r.agent('one');
      const created = await a.cmd('Target.createTarget', { url: 'about:blank' });
      t.ok('返事が無くても、開いていた題の窓は閉じてから createTarget に落とす（起こし直さない）', !created.error
        && r.os.calls('launchWindow').length === 1 && r.chrome.calls.filter(c => c.method === 'Target.closeTarget').length === 1
        && !r.fake.targets().some(x => String(x.url).includes('PLY-')) && r.fake.windows().length === 2 && r.scope.windows('one').length === 1, JSON.stringify(r.fake.targets().map(x => x.url)));
      t.ok('残った窓を閉じたことがログに出る', r.logs.includes('chrome-windows: closed a leftover window (its answer was lost)'), r.logs.join(' | '));
    } finally { await r.stop(); }
  }

  // ===== 14. 隠す層の無い OS（macOS: conceal=false）でも、更新（snapshot → restore → readopt）で窓が落ちず、終了時に closeAllWindows で閉じられる =====
  {
    const chrome = await startFakeChrome({ permission: 'auto' });
    const makeOs = () => fakeChromeOs({ chrome, features: { dialog: true, raise: true, launch: true, conceal: false, watch: false, bounds: true } });
    const os1 = makeOs();
    const conn = createChromeConnection({ locate: { browser: 'chrome', userDataDir: chrome.userDataDir }, os: os1, pollMs: 20 });
    const locate = { browser: 'chrome', userDataDir: chrome.userDataDir, custom: true };
    const scope1 = createChromeWindows({ os: os1, locate, timing: TIMING });
    const relay1 = createChromeRelay({ connection: conn, os: os1, locate, scope: scope1 });
    let relay2 = null;
    try {
      const first = await relay1.openForConversation('mac-keep', 'https://mac-keep.test/');
      relay1.endTurn('mac-keep');
      const second = await relay1.openForConversation('mac-gone', 'https://mac-gone.test/');
      relay1.endTurn('mac-gone');
      const carry = relay1.snapshot();
      t.ok('conceal=false でも開いた窓の ID と unconcealed 印が snapshot に載る',
        carry.windows.length === 2 && carry.windows.every(item => item.windows[0]?.unconcealed === true && item.windows[0]?.token === null), JSON.stringify(carry.windows));
      relay1.releaseForRestart();

      // サーバーが入れ替わる間に mac-gone の窓だけ人が閉じた想定
      const goneWinId = carry.windows.find(item => item.id === 'mac-gone').windows[0].windowId;
      chrome.browser.closeWindow(goneWinId);

      const os2 = makeOs();
      const scope2 = createChromeWindows({ os: os2, locate, timing: TIMING });
      relay2 = createChromeRelay({ connection: conn, os: os2, locate, scope: scope2 });
      await relay2.restore(carry);
      await relay2.rejoin();
      await relay2.readopt();

      t.ok('更新の後も生きている macOS の窓は会話の範囲に残り、閉じた窓の記録は掃除される',
        relay2.view.tabs('mac-keep').some(tab => tab.targetId === first.targetId)
        && scope2.windows('mac-keep').length === 1 && scope2.windows('mac-gone').length === 0
        && !chrome.browser.targets().some(tab => tab.targetId === second.targetId));

      const held = await relay2.openForConversation('mac-held', 'https://mac-held.test/');
      relay2.endTurn('mac-held');
      await relay2.closeAllWindows({ skipSession: id => id === 'mac-held' });
      t.ok('アプリ終了の closeAllWindows は、操作中でない窓（更新を越えた窓も含む）を CDP で閉じ、操作中の窓は残す',
        !chrome.browser.targets().some(tab => tab.targetId === first.targetId)
        && chrome.browser.targets().some(tab => tab.targetId === held.targetId));
    } finally {
      relay1.close();
      relay2?.close();
      await conn.close();
      await chrome.stop();
    }
  }

  // ===== 15. 隠す層の無い OS（macOS）: 新しく開いた窓が前面を取ったら、開く前の前面へ返す（設定の chromeWindowBackground。切ると返さない） =====
  {
    const chrome = await startFakeChrome({ permission: 'auto' });
    const os_ = fakeChromeOs({ chrome, features: { dialog: true, raise: true, launch: true, conceal: false, watch: false, bounds: true } });
    const conn = createChromeConnection({ locate: { browser: 'chrome', userDataDir: chrome.userDataDir }, os: os_, pollMs: 20 });
    const locate = { browser: 'chrome', userDataDir: chrome.userDataDir, custom: true };
    let background = true;
    const scope = createChromeWindows({ os: os_, locate, timing: TIMING, background: () => background });
    const relay = createChromeRelay({ connection: conn, os: os_, locate, scope });
    try {
      await relay.openForConversation('mac-bg-on', 'https://mac-bg-on.test/');
      const yielded = os_.calls('yieldForeground');
      t.ok('裏で開く（既定）: 開いた窓から、開く前の前面（app-notes）へ返しにいく', yielded.length >= 1 && yielded.every(call => call.to === 'app-notes' && call.ref), JSON.stringify(yielded));
      background = false;
      const before = os_.calls('yieldForeground').length;
      await relay.openForConversation('mac-bg-off', 'https://mac-bg-off.test/');
      t.ok('裏で開くを切ると、前面を返しにいかない', os_.calls('yieldForeground').length === before, JSON.stringify(os_.calls('yieldForeground')));
    } finally {
      relay.close();
      await conn.close();
      await chrome.stop();
    }
  }

  // ===== 16. 窓の引き継ぎ（handOver）: 窓の記録が次の会話へ移る。人が引き継いでいる・プロフィールが合わないときは引き継げない =====
  {
    const r = await rig({ profileFor: id => (id === 'to-other' ? { browser: 'chrome', dir: 'Profile 9' } : null) });
    try {
      await r.relay.openForConversation('from', 'https://handover.test/');
      r.relay.endTurn('from');
      t.ok('窓のある会話から、プロフィールの指定の無い会話へは引き継げる。窓の無い会話からは引き継げない',
        r.scope.canHandOver('from', 'to') === true && r.scope.canHandOver('none', 'to') === false);
      t.ok('次の会話が別のプロフィールを使うなら引き継げない', r.scope.canHandOver('from', 'to-other') === false);
      r.scope.handOver('from', 'to');
      t.ok('引き継ぐと窓の記録が次の会話へ移り、前の会話には残らない', r.scope.windows('to').length === 1 && r.scope.windows('from').length === 0, JSON.stringify(r.scope.windows('to')));
    } finally { await r.stop(); }
  }
}
