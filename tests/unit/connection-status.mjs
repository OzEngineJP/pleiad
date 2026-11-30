// 接続の状態（web/connection-status.mjs、docs/design-system.md「接続の状態」）と、サイドバーを開くボタンの印（web/open-sidebar-mark.mjs）。
//   - 切れて 1.5 秒続いたら、脇の下と入力欄の上に同じ一行。読み上げは role=status 1 か所で、切れたとき・戻ったときに 1 回ずつ
//   - 続けて 2 回開けなかったら HTTP で 1 回確かめ、401 なら再接続をやめて案内に替える（送信は押せない）
//   - 案内の「再確認」: 「確認しています…」→ 確かめた時刻と結果。通れば開き直し、戻ったら時刻を出す
//   - サーバーの /auth-check: トークンが合えば 204、合わなければ 401（本物のサーバーを起動する）
//   - リモートの窓で線が止まった（取り消し・外された・止められた ほか）: 回る印も「再接続しています」も出さず、何が起きたかと次の一手。
//     Plus が止まっている（paused）: 待っていることを出す。どちらも開き直さず、線が戻ったら開き直す
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { N } from '../lib/dom-stub.mjs';
import { startServer } from '../lib/server.mjs';
import { createConnectionStatus } from '../../web/connection-status.mjs';
import { attentionCounts, paintOpenSidebar } from '../../web/open-sidebar-mark.mjs';

export const name = 'connection-status';
export const title = '接続の状態（切れた一行・読み上げ・古いトークンの案内）とサイドバーを開くボタンの印';

const tick = () => new Promise((r) => setTimeout(r, 0));

function setup({ answers = [], leave } = {}) {
  let view = { kind: 'hidden' };
  let timers = [];
  let clock = 1000;
  const setTimer = (fn, ms) => { const h = { fn, ms }; timers.push(h); return h; };
  const clearTimer = (h) => { timers = timers.filter((x) => x !== h); };
  const flush = () => { const run = timers; timers = []; for (const h of run) h.fn(); };
  const checks = [];
  let reconnects = 0, changes = 0;
  const said = [];
  const c = createConnectionStatus({ present: next => { view = next; }, announce: text => said.push(text),
    t: (k, o) => (o ? `[${k}|${Object.values(o).join(',')}]` : `[${k}]`), time: (ms) => `T${ms}`,
    check: async () => { checks.push(clock); return answers.shift() ?? 'unreachable'; },
    reconnect: () => { reconnects++; }, onChange: () => { changes++; }, leave, setTimer, clearTimer, now: () => clock });
  return { c, get view() { return view; }, said, flush, timers: () => timers, checks, reconnects: () => reconnects, changes: () => changes, advance: (ms) => { clock += ms; } };
}

export default async function (t) {
  // ---- 切れた・戻った
  {
    const s = setup();
    s.c.opened(); s.c.ready();
    t.ok('平常は何も出さず、何も読まない', s.view.kind === 'hidden' && !s.view.side && s.said.length === 0);
    s.c.closed();
    t.ok('切れてすぐは出さない（1.5 秒の遅延と、1.5 秒後の開き直し）', s.view.kind === 'hidden' && !s.view.side && s.timers().length === 2 && s.timers().every((h) => h.ms === 1500));
    s.c.opened(); s.c.ready();
    s.flush();
    t.ok('1.5 秒以内に戻った瞬断では出さず、読まない', s.view.kind === 'hidden' && !s.view.side && s.said.length === 0 && s.reconnects() === 0);
    s.c.closed();
    s.flush();
    t.ok('1.5 秒続いたら、脇の下と入力欄の上に同じ一行（入力欄の上は弧つき）', s.view.kind !== 'hidden' && Boolean(s.view.side) && s.view.kind === 'lost'
      && s.view.text === '[app.connLost]' && s.view.side === '[app.connLost]');
    t.ok('読み上げは 1 回（切れた）', s.said.join() === '[app.connLost]');
    t.ok('1.5 秒ごとに開き直す', s.reconnects() === 1);
    s.c.closed();   // 開き直しが 1 回失敗（まだ確かめない）
    t.ok('開けなかったのが 1 回なら確かめない', s.checks.length === 0);
    s.c.setRemoteState('offline');
    t.ok('リモートの窓で中継につながらない間は、同じ理由の語で書く', s.view.text === '[app.connLostRelay]' && s.view.side === '[app.connLostRelay]');
    s.c.setRemoteState('host-offline');
    t.ok('ホストがオフラインの間も、同じ理由の語で書く', s.view.text === '[app.connLostHost]' && s.view.side === '[app.connLostHost]');
    s.c.setRemoteState('connected');
    s.c.opened(); s.c.ready();
    t.ok('戻れば消え、「再接続しました」を 1 回読む', s.view.kind === 'hidden' && !s.view.side && s.said.join() === '[app.connLost],[app.reconnected]');
    t.ok('送信は止めない（自動で戻る見込みがある）', !s.c.blocksSend());
  }
  // ---- 続けて開けない → HTTP で確かめる
  {
    const s = setup({ answers: ['unreachable', 'denied'] });
    s.c.opened(); s.c.ready();
    s.c.closed(); s.flush();
    s.c.closed();           // 1 回目の失敗
    s.c.closed();           // 2 回目の失敗 → 確かめる
    await tick();
    t.ok('続けて 2 回開けなかったら 1 回だけ確かめる', s.checks.length === 1);
    t.ok('届かない（サーバーが止まっている）なら再接続を続ける', s.c.phase === 'down' && s.timers().some((h) => h.ms === 1500));
    s.c.closed(); s.c.closed();
    await tick();
    t.ok('次に続けて 2 回開けなかったらもう一度確かめる', s.checks.length === 2);
    t.ok('401 なら案内に替える', s.c.phase === 'stale' && s.view.kind === 'stale' && s.view.kind !== 'hidden'
      && s.view.title === '[app.authStale.title]' && s.view.text.includes('[app.authStale.body]'));
    t.ok('再接続をやめる（切れた一行を消し、次の開き直しを置かない）', s.timers().length === 0 && !s.view.text.includes('[app.connLost]'));
    t.ok('脇の下は同じ意味の短い文を強い字で', s.view.side === '[app.authStale.title]' && s.view.kind === 'stale' && Boolean(s.view.side));
    t.ok('送信は押せない', s.c.blocksSend() && s.changes() > 0);
    t.ok('案内を 1 回読む（見出しと次の一手）', s.said.at(-1) === '[app.authStale.title] [app.authStale.body]');
    s.c.closed();
    t.ok('案内の間は閉じても開き直さない', s.timers().length === 0);
  }
  // ---- 再確認
  {
    const s = setup({ answers: ['denied', 'denied', 'ok'] });
    s.c.opened(); s.c.ready();
    s.c.closed(); s.flush(); s.c.closed(); s.c.closed();
    await tick();
    t.ok('案内に「再確認」', s.view.actionLabel === '[app.authStale.recheck]');
    const pending = s.c.recheck();
    t.ok('押したらその場で「確認しています…」', s.view.result === '[app.authStale.checking]' && s.view.checking);
    await tick();
    t.ok('一瞬で終わっても「確認しています…」をしばらく残す', s.view.result === '[app.authStale.checking]' && s.timers().length === 1);
    s.advance(60_000);
    s.flush();
    await pending;
    t.ok('まだ合わなければ、確かめた時刻と「まだ開き直しが必要」', s.view.result === '[app.authStale.stillStale|T61000]' && s.c.phase === 'stale'
      && !s.view.checking);
    t.ok('結果を 1 回読む', s.said.at(-1) === '[app.authStale.stillStale|T61000]');
    const again = s.c.recheck();
    await tick(); s.flush(); await again;
    t.ok('通れば案内をたたみ、切れた一行のまま開き直す', s.c.phase === 'down' && s.reconnects() === 2 && s.view.kind === 'lost' && !s.c.blocksSend());
    s.c.opened(); s.c.ready();
    t.ok('戻ったら「再接続しました」を時刻付きでその場に出し、読む', s.view.text === '[app.reconnectedAt|T61000]' && s.view.kind !== 'hidden'
      && s.view.kind === 'done' && s.said.at(-1) === '[app.reconnected]');
    s.flush();
    t.ok('しばらくして消える', s.view.kind === 'hidden');
  }
  // ---- リモートの窓で線が止まった: 何が起きたかと次の一手。回る印・「再接続しています」・開き直しは出さない
  for (const state of ['revoked', 'reapprove', 'removed', 'blocked', 'limit', 'update', 'signed-out']) {
    const s = setup();
    s.c.opened(); s.c.ready();
    s.c.closed(); s.flush();          // 切れた一行が出て、1 回開き直した
    const before = s.reconnects();
    s.c.setRemoteState(state);
    const title = `[app.remoteStop.${state}.title]`, body = `[app.remoteStop.${state}.body]`;
    t.ok(`${state}: 入力欄の上に見出しと次の一手（回る印も「再接続しています」も出さない）`, s.view.kind !== 'hidden' && s.view.kind === 'stop'
      && s.view.title === title && s.view.text === body, s.view.text);
    t.ok(`${state}: 脇の下は見出しを強い字で`, Boolean(s.view.side) && s.view.side === title && s.view.kind === 'stop', s.view.side);
    t.ok(`${state}: 次の開き直しを置かない・送信は押せない`, s.timers().length === 0 && s.c.blocksSend());
    t.ok(`${state}: 見出しと次の一手を 1 回読む`, s.said.at(-1) === `${title} ${body}`);
    s.c.closed(); s.c.closed(); s.c.closed();
    await tick();
    t.ok(`${state}: 閉じても開き直さず、トークンも確かめない`, s.reconnects() === before && s.timers().length === 0 && s.checks.length === 0 && s.view.kind === 'stop');
  }
  // つながっている間に止まった知らせが先に届いても、その場で出す
  {
    const s = setup();
    s.c.opened(); s.c.ready();
    s.c.setRemoteState('revoked');
    t.ok('つながっている間に取り消しが届いたら、その場で案内', s.view.kind === 'stop' && s.view.kind !== 'hidden' && s.c.blocksSend());
    t.ok('ホストの一覧へ戻る口が無い窓（デスクトップ）ではボタンを出さない', !s.view.actionLabel);
  }
  // モバイルの殻: 「ホストの一覧へ」で戻る
  {
    let left = 0;
    const s = setup({ leave: () => { left++; } });
    s.c.opened(); s.c.ready(); s.c.closed(); s.flush();
    s.c.setRemoteState('removed');
    t.ok('止まった案内に「ホストの一覧へ」', s.view.actionLabel === '[app.remoteStop.back]');
    s.c.leave();
    t.ok('押すとホストの一覧へ', left === 1);
  }
  // Plus が止まっている（paused）: 待っていることを出す。線が戻ったら開き直す
  {
    const s = setup();
    s.c.opened(); s.c.ready();
    s.c.closed(); s.flush();
    const before = s.reconnects();
    s.c.setRemoteState('paused');
    t.ok('paused: 入力欄の上と脇の下に「Plus が止まっている（再開を待っている）」、回る印は出さない', s.view.kind !== 'hidden' && s.view.kind === 'paused'
      && s.view.title === '[app.remotePaused]' && s.view.side === '[app.remotePaused]' && s.view.kind === 'paused', s.view.text);
    t.ok('paused: 開き直さない・送信は押せない・1 回読む', s.timers().length === 0 && s.c.blocksSend() && s.said.at(-1) === '[app.remotePaused]');
    s.c.closed(); s.c.closed();
    await tick();
    t.ok('paused: 閉じても開き直さない', s.reconnects() === before && s.timers().length === 0 && s.checks.length === 0);
    s.c.setRemoteState('connected');
    t.ok('線が戻ったら、すぐ開き直す（切れた一行に戻る）', s.reconnects() === before + 1 && s.view.kind === 'lost' && !s.c.blocksSend());
    s.c.opened(); s.c.ready();
    t.ok('ページの接続が戻れば消え、「再接続しました」を読む', s.view.kind === 'hidden' && !s.view.side && s.said.at(-1) === '[app.reconnected]');
  }
  {
    const connection = await fs.readFile(new URL('../../web/connection-status.mjs', import.meta.url), 'utf8');
    const client = await fs.readFile(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    t.ok('リモートの窓は、線の状態をそのまま接続の状態へ渡す（中継・ホストの 2 つだけにしない）', /setRemoteState\(s\?\.state/.test(connection) && /watchRemoteReason\(window\.plyRemote, connStatus\.setRemoteState\)/.test(client));
  }
  // ---- サイドバーを開くボタンの印
  {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'cur' }];
    const counts = attentionCounts(rows, { currentId: 'cur', waitingIds: new Set(['a', 'cur']), unreadIds: new Set(['b', 'c', 'd', 'cur']), busyIds: new Set(['d']) });
    t.ok('今の会話は数えない。走っている会話の未確認は数えない（行では弧が勝つ）', counts.waiting === 1 && counts.unread === 2, JSON.stringify(counts));
    const button = new N('button');
    const tr = (k, o) => (o ? `${k}(${Object.values(o).join(',')})` : k);
    paintOpenSidebar(button, { waiting: 0, unread: 2 }, tr);
    const mark = button.querySelector('.side-mark');
    t.ok('未確認だけなら青い丸（数は出さない）', mark && mark.getAttribute('data-kind') === 'unread' && mark.textContent === '' && mark.getAttribute('aria-hidden') === 'true');
    t.ok('件数はアクセシブルな名前に', button.getAttribute('aria-label') === 'app.openSidebarWith(sidebar.unreadCount(2))', button.getAttribute('aria-label'));
    paintOpenSidebar(button, { waiting: 2, unread: 1 }, tr);
    t.ok('承認待ちがあれば ◆ を優先し、2 件以上なら数', mark.getAttribute('data-kind') === 'wait' && mark.textContent === '2'
      && button.getAttribute('aria-label') === 'app.openSidebarWith(sidebar.waitingCount(2) · sidebar.unreadCount(1))', button.getAttribute('aria-label'));
    paintOpenSidebar(button, { waiting: 0, unread: 0 }, tr);
    t.ok('何も無ければ印を外し、名前を戻す', !button.querySelector('.side-mark') && button.getAttribute('aria-label') === 'app.openSidebar');
    // 名前は件数を入れて書くので、HTML の訳し直し（applyDom）の対象にしない。初めの名前は起動時に paintOpenSidebar で
    const html = await fs.readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
    const client = await fs.readFile(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    const tag = /<button[^>]*id="openSidebar"[^>]*>/.exec(html)?.[0] ?? '';
    t.ok('「サイドバーを開く」に data-i18n-aria-label を置かない（訳し直すと件数の無い名前に戻っていた）', tag && !/data-i18n-aria-label/.test(tag) && /data-i18n-title="app\.openSidebarTitle"/.test(tag));
    const chTag = /<button[^>]*id="chOpenSidebar"[^>]*>/.exec(html)?.[0] ?? '';
    t.ok('Channels の ≡ も同じ（data-i18n-aria-label を置かない・共通の .side-opener）', chTag && !/data-i18n-aria-label/.test(chTag) && /\bside-opener\b/.test(chTag));
    // 全部の ≡（.side-opener。会話・Channels・スレッド）に同じ名前を書く（web/open-sidebar-mark.mjs の paintOpenSidebars）
    // 件数なしの名前は web/sidebar-drawer.mjs の initializeSidebarButtons が書き、client.mjs が applyDom の直後に呼ぶ
    const drawerSource = await fs.readFile(new URL('../../web/sidebar-drawer.mjs', import.meta.url), 'utf8');
    t.ok('起動時に件数なしの名前を書く（applyDom の直後）', /applyDom\(document\);[\s\S]{0,300}initializeSidebarButtons\(\);/.test(client)
      && /export function initializeSidebarButtons\(\)\s*\{\s*paintOpenSidebars\(\{\}, t\);/.test(drawerSource));
  }
  // ---- 共通画面枠に残る通知と操作。画面上の配置・フォーカスは sidebar-rail で確認する。
  {
    const html = await fs.readFile(new URL('../../web/index.html', import.meta.url), 'utf8');
    const css = await fs.readFile(new URL('../../web/style.css', import.meta.url), 'utf8');
    const client = await fs.readFile(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    const side = await fs.readFile(new URL('../../web/side.mjs', import.meta.url), 'utf8');
    const chSide = await fs.readFile(new URL('../../web/channels/sidebar.mjs', import.meta.url), 'utf8');
    const chIndex = await fs.readFile(new URL('../../web/channels/index.mjs', import.meta.url), 'utf8');
    const appFrame = await fs.readFile(new URL('../../web/ui/frame/AppFrame.tsx', import.meta.url), 'utf8');
    const bridge = await fs.readFile(new URL('../../web/frame-bridge.mjs', import.meta.url), 'utf8');
    const pm = /<Button[^>]*id="sideMark"[^>]*>/.exec(appFrame)?.[0] ?? '';
    t.ok('P のボタンは一覧を指し、畳んだときは件数を名前に加える',
      pm && /aria-label="Pleiad"/.test(pm) && /aria-controls="sidebar"/.test(pm)
        && /paintOpenSidebar\(mark, counts, t\)/.test(bridge));
    t.ok('アカウントの入口はレールの丸の 1 つだけ（下端の行 .side-foot・#sidePlus は無い）。丸は AccountMenu が描く',
      !/side-foot|id="sidePlus/.test(html) && /<AccountMenu\b/.test(appFrame)
        && /id="sideAvatar"/.test(await fs.readFile(new URL('../../web/ui/frame/AccountMenu.tsx', import.meta.url), 'utf8')));
    t.ok('閉じるボタンは通知の右（#notifBell の次が #closeSidebar）。引き出しは ✕（ic-x）',
      /id="notifBell"[\s\S]{0,600}id="closeSidebar"/.test(appFrame) && /ic-side/.test(appFrame) && /<CloseIcon/.test(appFrame)
        && /#closeSidebar \.ic-x\{display:none\}/.test(css) && /#closeSidebar \.ic-x\{display:block\}/.test(css));
    // 脇の開閉・Plus の丸・ログインの点は web/sidebar-drawer.mjs に切り出してある（client.mjs には呼び出しだけ残る）
    const drawer = await fs.readFile(new URL('../../web/sidebar-drawer.mjs', import.meta.url), 'utf8');
    t.ok('レールの検索は脇を開いて検索欄へ、ルーティンは脇を開いてルーティンの見出しを開いて指す',
      /\$\("railSearch"\)\.addEventListener\("click"[\s\S]{0,120}side\.focusSearch\(\)/.test(drawer)
        && /\$\("railRoutines"\)\.addEventListener\("click"[\s\S]{0,160}focusKey\("c:routines"\)/.test(drawer));
    t.ok('ルーティンの見出しを外から開ける（openRoutines → setRoutinesOpen）。木の項目を指す focusKey',
      /openRoutines\(\)\s*\{\s*setRoutinesOpen\(true\)\s*;?\s*\}/.test(chSide)
        && /openRoutines\(\)\s*\{\s*each\('openRoutines'\)\s*;?\s*\}/.test(chIndex)
        && /focusKey\(key\)/.test(side) && /'c:routines'/.test(chSide));
    t.ok('Plus の状態は接続状態から枠（丸とメニュー）へ渡す（paintSideFoot → frame.plus）',
      /function paintSideFoot\(\)\s*\{\s*frame\.plus\(getPlusStatus\(\)\);?\s*\}/.test(drawer)
        && /paintSideFoot\(\);/.test(client) && !/sidePlus/.test(drawer));
    t.ok('「ログインが要る」ときは設定に点を付ける',
      /dependencies\.syncAuthDot\(\);/.test(await fs.readFile(new URL('../../web/agent-connections.mjs', import.meta.url), 'utf8'))   // 印を直す呼びは認証の描き直し（agent-connections.mjs）にある
        && /\$\("settingsAuthDot"\)\.hidden = !need/.test(drawer) && /id="settingsAuthDot"/.test(appFrame));
    const ja = JSON.parse(await fs.readFile(new URL('../../web/locales/ja/ui.json', import.meta.url), 'utf8'));
    const en = JSON.parse(await fs.readFile(new URL('../../web/locales/en/ui.json', import.meta.url), 'utf8'));
    t.ok('レールの検索の title の鍵（app.searchTitle）は日英にある',
      ja.app.searchTitle && en.app.searchTitle && ja.app.searchTitle.includes('{{key}}'));
  }
  // ---- サーバーの /auth-check
  {
    const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'agent-host-auth-check-'));
    const server = await startServer({ dataDir, env: { AGENT_HOST_BACKENDS: 'fake' } });
    try {
      const origin = `http://127.0.0.1:${server.port}`;
      const ok = await fetch(`${origin}/auth-check?token=${server.token}`, { method: 'HEAD' });
      const bad = await fetch(`${origin}/auth-check?token=stale-token`, { method: 'HEAD' });
      const viaCookie = await fetch(`${origin}/auth-check?token=stale-token`, { method: 'HEAD', headers: { cookie: `agent_host_token=${server.token}` } });
      t.ok('/auth-check: トークンが合えば 204（本文なし・保存しない）', ok.status === 204 && ok.headers.get('cache-control') === 'no-store');
      t.ok('/auth-check: 合わなければ 401', bad.status === 401);
      t.ok('/auth-check: Cookie が合えば通る（画面は Cookie を送らずに聞く）', viaCookie.status === 204);
    } finally {
      await server.stop();
      await fs.rm(dataDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}
