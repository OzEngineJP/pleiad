// node tests/browser/preview-comments-thread-child.mjs (PW_CORE / PW_CHROMIUM follow child-modal-rig.mjs)
// スレッド・子の会話の可視化をプレビューで開いたとき、書き込み・倍率に加えてコメントも使え、コメントはその会話の束へ入る
// （メインの会話の束には入らない。束の scope はスレッドが thread:<channelId>/<threadId>、子の会話が子の会話の ID）:
//   スレッド: 「右パネルで開く」→ 右パネル（bot の会話のタブ）の共通のプレビューでコメントでき、スレッドの入力欄の上の束に出る。
//             束の行を押すと、同じ bot の会話の右パネルで開き直す（メインの会話の右パネルへ開かない）。
//             「ページで開く」（窓の無いブラウザー版）→ プレビューのモーダルでコメントでき、同じ束に出る。
//   子の会話: 「右パネルで開く」→ ダイアログの右の欄の共通のプレビューでコメントでき、子の入力欄の上の束に出る。
// SHOTS=<フォルダー> を渡すと、スレッド・子の会話の右パネルを撮る（PR の説明に貼る写し。リポジトリには入れない）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

const SHOTS = process.env.SHOTS;
const VIEWPORT = { width: Number(process.env.SHOT_WIDTH) || 1280, height: Number(process.env.SHOT_HEIGHT) || 800 };
const DARK = process.env.SHOT_THEME === 'dark';
const NARROW = VIEWPORT.width < 700;
/** 面の動き（右パネル・ダイアログの欄の開き）が落ち着くまで */
const SETTLE_MS = 600;
if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });

const bars = (color, values) => `<div style="display:flex;align-items:flex-end;gap:10px;height:220px;margin:12px 0">${values.map(v => `<div style="flex:1;height:${v}%;background:${color}"></div>`).join('')}</div>`;
const section = (title, color, values) => `<section style="padding:28px 32px;border-top:1px solid #e3e5ee"><h2 style="margin:0 0 8px;font-size:20px">${title}</h2>${bars(color, values)}<p style="color:#555;margin:8px 0 0">数字は試しのものです。</p></section>`;
const REPORT = `<!doctype html><html lang="ja"><head><meta charset="utf-8"><title>四半期の売上</title></head>
<body style="margin:0;font-family:system-ui,sans-serif;background:#fff;color:#1c1d22">
<header style="padding:28px 32px"><h1 style="margin:0;font-size:28px">四半期の売上</h1></header>
${section('1. 概要', '#3f4aa0', [22, 34, 48, 58, 70, 84, 100, 22, 34, 48])}
${section('2. 地域別', '#2f8f5b', [20, 34, 46, 58, 70, 86, 4, 20, 34, 46])}
${section('3. 来期', '#c0682a', [30, 40, 52, 60, 66, 72, 80, 88, 92, 96])}
</body></html>`;

const rig = await startRig({ tag: 'preview-comments-thread-child', viewport: VIEWPORT, env: { PLEIAD_WORKTREES: 'off' } });
try {
  const { page } = rig;
  page.setDefaultTimeout(20_000);
  if (DARK) await page.emulateMedia({ colorScheme: 'dark' });
  const report = path.join(rig.work, 'report.html');
  fs.writeFileSync(report, REPORT);
  const reportPath = report.replaceAll('\\', '/');
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
  const shoot = async name => { if (SHOTS) { await page.waitForTimeout(SETTLE_MS); await page.screenshot({ path: path.join(SHOTS, `${name}-${VIEWPORT.width}-${DARK ? 'dark' : 'light'}.png`) }); } };
  /** 右パネル・ダイアログの欄の、ファイルの読み取りページの枠（会話の ID で探す） */
  const filePage = async sessionId => waitUntil(() => page.frames().find(f => f.url().includes(`/_pleiad/s/${encodeURIComponent(sessionId)}/file`) && f.url().includes('report.html')), `file page of ${sessionId}`);
  // 道具の列のコメントの道具（狭い帯では「ツールと色」の中に畳まれて見えないが、押せるかどうかは同じ）
  const commentTool = frame => frame.locator('.pv-tools button[aria-label="コメント"]');
  /** コメントの道具（キーの C。束が無い会話では効かない）で紙の上の 1 点を押す（点のコメントが 1 件できる） */
  const addComment = async frame => {
    await waitUntil(async () => !(await commentTool(frame).isDisabled()), 'comment tool enabled');
    const stage = frame.locator('.pv-stage');
    await stage.evaluate(node => node.focus());
    await page.keyboard.press('c');
    await waitUntil(async () => await commentTool(frame).getAttribute('aria-pressed') === 'true', 'comment tool chosen');
    const box = await stage.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 160);
  };

  // WebSocket を包み、サーバーから届く形の出来事（スレッドの投稿の提示）を流せるようにする（tests/browser/thread-deck.cjs と同じ）
  await page.addInitScript(() => {
    window.__sockets = [];
    const Orig = WebSocket;
    window.WebSocket = class extends Orig { constructor(...a) { super(...a); window.__sockets.push(this); } };
    window.__deliver = event => window.__sockets.at(-1).dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ kind: 'event', event }) }));
  });

  // ---- 準備: bot とチャンネルとスレッド（本物の操作で）。bot の返事に、元の HTML のパスを持つ可視化を載せる
  await invoke('settings.set', { key: 'botEnabled', value: true });
  const owl = await invoke('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake', persona: '図が得意' });
  const channel = await invoke('channels.create', { name: 'sales', purpose: '売上', members: [owl.id] });
  const root = await invoke('channels.post', { channelId: channel.id, text: `@Owl steps:${JSON.stringify({ steps: [{ text: '四半期の売上をまとめました。' }] })}` });
  const turnOf = async () => (await invoke('channels.read', { channelId: channel.id, threadId: root.id })).posts.find(p => p.turn && p.state === 'done');
  const turn = await waitUntil(turnOf, 'bot turn done');
  await invoke('channels.setThreadTitle', { channelId: channel.id, threadId: root.id, title: '四半期の売上をまとめて' });
  const botSession = turn.turn.sessionId;

  await page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`);
  await page.evaluate(() => document.getElementById('onboardingDialog')?.close());
  await page.waitForFunction(() => window.__sockets?.at(-1)?.readyState === 1);
  await page.locator(`#chThread [data-post-id="${turn.id}"]`).waitFor();
  await page.evaluate(event => window.__deliver(event), { type: 'channelPost', channelId: channel.id, op: 'edit',
    post: { ...turn, presents: [{ kind: 'visualization', caption: '四半期の売上', path: reportPath, content: REPORT }], editedAt: Date.now() } });
  const card = page.locator('#chThread .post-presents .present-visualization');
  await card.waitFor();

  // ---- スレッド: 右パネルで開く → bot の会話のタブのプレビュー。コメントはスレッドの束へ
  await card.hover();
  await card.locator('.visualize-panel').click();
  const threadPage = await filePage(botSession);
  await threadPage.locator('.pv-head').waitFor();
  await addComment(threadPage);
  const threadTray = page.locator('#thCommentTray');
  await threadTray.locator('.pv-c-row').first().waitFor();
  assert.match(await threadTray.textContent(), /report\.html/, 'スレッドの束にコメントが出る');
  assert.equal(await page.locator('#commentTray .pv-c-row').count(), 0, 'メインの会話の束には入らない');
  const scopes = await threadPage.evaluate(() => [...document.querySelectorAll('.pv-clist-btn .n')].map(n => n.textContent));
  assert.deepEqual(scopes, ['1'], '右パネルのプレビューのコメントの数は 1');
  await shoot('thread-panel');
  console.log('PASS: スレッドの右パネルのプレビューでコメントでき、スレッドの束に入る');

  // 狭い幅（撮影だけ）: 右パネルが全面で束を覆うので、束の行・モーダルの確かめは広い幅に任せる
  if (!NARROW) {
    // 束の行を押すと、bot の会話の右パネルで開き直す（メインの会話の右パネルへ移らない）
    const mainSession = await page.evaluate(() => document.querySelector('#groups .row[aria-current="true"]')?.dataset.session ?? null);
    await threadTray.locator('.pv-c-row').first().click();
    await page.waitForTimeout(SETTLE_MS);
    const opened = page.frames().filter(f => /\/_pleiad\/s\/[^/]+\/file/.test(f.url()) && f.url().includes('report.html')).map(f => decodeURIComponent(/\/_pleiad\/s\/([^/]+)\//.exec(f.url())[1]));
    assert.ok(opened.length >= 1 && opened.every(id => id === botSession && id !== mainSession), `束の行は bot の会話の右パネルで開く: ${JSON.stringify(opened)}`);
    console.log('PASS: スレッドの束の行は、同じ bot の会話の右パネルで開き直す');

    // ページで開く（窓の無いブラウザー版）→ プレビューのモーダル。コメントは同じスレッドの束へ
    await card.hover();
    await card.locator('.visualize-open').click();
    const modal = page.locator('.pv-modal');
    await modal.waitFor();
    await addComment(page.mainFrame());
    await waitUntil(async () => await threadTray.locator('.pv-c-row').count() === 2, 'two comments in the thread tray');
    assert.equal(await page.locator('#commentTray .pv-c-row').count(), 0, 'モーダルのコメントもメインの会話の束には入らない');
    // Esc は書きかけのコメント・道具の順に下ろしてから閉じる（モーダルの Esc の決まり）
    for (let i = 0; i < 4 && await modal.count(); i++) { await page.keyboard.press('Escape'); await page.waitForTimeout(200); }
    assert.equal(await modal.count(), 0, 'モーダルを閉じる');
    console.log('PASS: スレッドの「ページで開く」のモーダルでコメントでき、スレッドの束に入る');
  }

  // ---- 子の会話: 委譲した子の返事に可視化を載せ、ダイアログの右の欄のプレビューでコメントする
  const first = await rig.client.runTurn({ backend: 'fake', cwd: rig.work, prompt: 'echo:売上を図にまとめて' });
  const parent = first.sessionId;
  const reference = `visualize${JSON.stringify({ path: reportPath, title: '四半期の売上' })}`;
  const from = rig.client.mark();
  await rig.client.cmd('runTurn', { sessionId: parent, prompt: 'ply:' + JSON.stringify({ name: 'pleiad_delegate', arguments: {
    backend: 'fake', kind: 'mechanical', title: '売上の図', task: `echo:四半期の売上をまとめました。\n${reference}` } }) });
  const childEnd = await rig.client.waitFor(e => e.type === 'turnEnd' && e.sessionId !== parent, { from, ms: 30_000 });
  const child = childEnd.sessionId;
  // 子の返事の印に当たる提示（present の記録）を、子の会話の提示の置き場へ書く（fake は提示を出せないため）
  const presents = path.join(rig.base, 'data', 'presents');
  fs.mkdirSync(presents, { recursive: true });
  fs.appendFileSync(path.join(presents, `${child}.jsonl`), JSON.stringify({ at: new Date().toISOString(), kind: 'visualization', caption: '四半期の売上',
    path: reportPath, id: 'report', reference, by: 'agent', content: REPORT }) + '\n');
  await rig.client.waitFor(e => e.type === 'turnEnd' && e.sessionId === parent, { from, ms: 30_000 }).catch(() => {});

  await page.evaluate(id => { location.hash = `#pleiad/chats/${id}`; }, parent);
  await page.locator('.tc[data-tool$="pleiad_delegate"][data-task-id] .tc-go').first().click();
  await page.locator('#workDialog[open]').waitFor();
  const childCard = page.locator('#workBody .mw .present-visualization').first();
  await childCard.waitFor();
  await childCard.hover();
  await childCard.locator('.visualize-panel').click();
  const childPage = await filePage(child);
  await childPage.locator('.pv-head').waitFor();
  await addComment(childPage);
  const childTray = page.locator('#workDialog .pv-c-tray');
  await childTray.locator('.pv-c-row').first().waitFor();
  assert.match(await childTray.textContent(), /report\.html/, '子の会話の束にコメントが出る');
  assert.equal(await page.locator('#commentTray .pv-c-row').count(), 0, 'メインの会話の束には入らない');
  await shoot('child-panel');
  console.log('PASS: 子の会話のダイアログの右の欄のプレビューでコメントでき、子の束に入る');

  assert.deepEqual(rig.pageErrors, []);
  console.log('preview-comments-thread-child: ok');
} finally { await rig.close(); }
