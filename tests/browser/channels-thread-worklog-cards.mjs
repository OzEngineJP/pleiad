import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// スレッドの作業ログ（開くまでカードの中身を作らない。docs の「作業ログ」）の中の見え方。
// 1. 委譲カードの振り分けの行（.tc-slot / .rt-detail）は、主タブの面（.tc-pane-main）の中にある。タブの外（本体の直下）に出ない。
// 2. 閉じたカードの下の画像（.tc-preview）は、カードを開く前から出ていて、開いても二重にならない。
// 3. 委譲カードは、作業ログを開いてカードを組み立てただけで仕上がる（状態の印・経過・子の Chrome の行）。委譲カードが無い作業ログでは仕上げを呼ばない。
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const TASK = 'ply-task-01234567-89ab-cdef-0123-456789abcdef';
const invokeOf = (rig) => (op, args) => rig.client.cmd('invoke', { op, args });

async function cardLayout() {
  const rig = await startRig({ tag: 'channels-thread-worklog-cards' });
  try {
    const invoke = invokeOf(rig);
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'Cards', members: [bot.id] });
    const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿' });
    const routing = { mode: 'auto', kind: 'mechanical', difficulty: 'easy', target: { backend: 'fake', model: null }, skipped: [] };
    const steps = JSON.stringify({ steps: [
      { tool: 'Bash', input: { command: 'echo a' }, result: 'a', ms: 20 },
      { tool: 'mcp__pleiad_agents__pleiad_delegate', input: { backend: 'fake', kind: 'mechanical', title: '委譲 A', task: 'echo:x' },
        result: JSON.stringify({ taskId: TASK, routing }), ms: 20 },
      { tool: 'imageGeneration', input: {}, result: '{}', ms: 20, images: [{ url: PNG, caption: '絵' }] },
      { text: '返事です。' },
    ] });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `@Owl steps:${steps}` });
    await waitUntil(async () => {
      const page = await invoke('channels.read', { channelId: channel.id, threadId: root.id, limit: 100 });
      return page.posts.filter((p) => p.threadId === root.id).length >= 2;
    }, 'bot reply', 30_000, 100);

    const errors = [];
    rig.page.on('pageerror', (e) => errors.push(e.message));
    await rig.page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`);
    await waitUntil(() => rig.page.evaluate(() => document.querySelectorAll('#chThread details.th-worklog').length >= 1), 'worklog', 30_000, 100);
    await rig.page.evaluate(() => document.querySelector('#chThread details.th-worklog summary').click());
    await waitUntil(() => rig.page.evaluate(() => document.querySelectorAll('#chThread details.th-worklog .tc').length >= 3), 'cards', 30_000, 100);

    const state = () => rig.page.evaluate(() => {
      const log = document.querySelector('#chThread details.th-worklog');
      const del = log.querySelector('.tc[data-tool$="pleiad_delegate"]');
      const img = log.querySelector('.tc[data-tool="imageGeneration"]');
      return {
        delegate: Boolean(del),
        routeInMain: Boolean(del?.querySelector('.tc-pane-main > .tc-slot')) && Boolean(del?.querySelector('.tc-pane-main .rt-detail')),
        routeOutside: del?.querySelectorAll('.tc-details-body > .tc-slot, .tc-details-body > .rt-detail').length ?? -1,
        previews: img?.querySelectorAll('.tc-preview').length ?? -1,
        previewImgs: img?.querySelectorAll('.tc-preview img').length ?? -1,
        imageOpen: img?.querySelector('.tc-details')?.open ?? null,
        imageBody: Boolean(img?.querySelector('.tc-pane-main')),
      };
    });

    const closed = await state();
    assert(closed.delegate, `委譲カードがある ${JSON.stringify(closed)}`);
    assert(closed.routeInMain && closed.routeOutside === 0, `振り分けの行は主タブの面の中にある ${JSON.stringify(closed)}`);
    assert(closed.previews === 1 && closed.previewImgs === 1 && closed.imageOpen === false && !closed.imageBody,
      `閉じたカードの下の画像は開く前から出る（中身の面はまだ作らない） ${JSON.stringify(closed)}`);

    await rig.page.evaluate(() => document.querySelector('#chThread details.th-worklog .tc[data-tool="imageGeneration"] summary.tc-head').click());
    await waitUntil(() => rig.page.evaluate(() => Boolean(document.querySelector('#chThread details.th-worklog .tc[data-tool="imageGeneration"] .tc-pane-main'))), 'image card opened', 10_000, 100);
    const opened = await state();
    assert(opened.previews === 1 && opened.previewImgs === 1, `開いた後も画像は 1 枚 ${JSON.stringify(opened)}`);
    await rig.page.evaluate(() => { const d = document.querySelector('#chThread details.th-worklog .tc[data-tool="imageGeneration"] .tc-details'); d.open = false; d.open = true; });
    assert.equal((await state()).previews, 1, '開閉を繰り返しても画像は 1 枚');
    assert.deepEqual(errors, [], 'ページのエラーが無い');
    console.log('OK  作業ログの委譲カードの振り分けの行は主タブの面の中・閉じたカードの下の画像は開く前から出て二重にならない');
  } finally {
    await rig.close();
  }
}

async function delegateFinish() {
  const rig = await startRig({ tag: 'channels-thread-worklog-delegate-finish' });
  try {
    const invoke = invokeOf(rig);
    await invoke('settings.set', { key: 'botEnabled', value: true });
    const bot = await invoke('bots.create', { name: 'Owl', backend: 'fake' });
    const plainBot = await invoke('bots.create', { name: 'Mole', backend: 'fake' });
    const channel = await invoke('channels.create', { name: 'Finish', cwd: rig.work, members: [bot.id, plainBot.id] });
    const root = await invoke('channels.post', { channelId: channel.id, text: '根の投稿' });
    const delegateArgs = { backend: 'fake', kind: 'mechanical', title: '委譲 A', task: 'echo:child done' };
    await invoke('channels.post', { channelId: channel.id, threadId: root.id,
      text: `@Owl ply:${JSON.stringify({ name: 'pleiad_delegate', arguments: delegateArgs })}` });

    let task = null;
    await waitUntil(async () => {
      task = (await rig.client.cmd('agentTasks')).find((row) => row.title === delegateArgs.title);
      return ['completed', 'failed', 'cancelled'].includes(task?.status);
    }, 'delegated child finished', 30_000, 100);
    assert.equal(task.status, 'completed', '委譲した子は完了している');
    // 子の完了が親へ届く回（発生・完了の出来事）まで待ち、画面を開いた後にタスクの状態が変わらないようにする
    await waitUntil(async () => {
      const page = await invoke('channels.read', { channelId: channel.id, threadId: root.id, limit: 100 });
      return page.posts.some((p) => p.threadId === root.id && p.author?.kind === 'bot' && p.state === 'done' && p.turn?.retry?.kind === 'continue');
    }, 'delegation completion notice', 30_000, 100);

    const plainSteps = JSON.stringify({ steps: [
      { tool: 'Bash', input: { command: 'echo plain' }, result: 'plain', ms: 20 },
      { text: '委譲の無い返事です。' },
    ] });
    await invoke('channels.post', { channelId: channel.id, threadId: root.id, text: `@Mole steps:${plainSteps}` });
    await waitUntil(async () => {
      const page = await invoke('channels.read', { channelId: channel.id, threadId: root.id, limit: 100 });
      return page.posts.some((p) => p.threadId === root.id && p.author?.kind === 'bot' && p.state === 'done' && p.text.includes('委譲の無い返事です'));
    }, 'plain bot reply', 30_000, 100);

    // 偽のサーバーには実際の Chrome の窓が無い。browser.chromeWindows だけ、子に窓が 1 つある返事にする。
    // 一覧は右パネルが閉じている間は取りに行かない決まりなので、下で作業のダイアログを一度開いて読ませる。
    const chromeRow = { sessionId: task.sessionId, taskId: task.taskId, title: task.title, windows: 1, profile: null, profileName: null, state: 'idle', waiting: false };
    await rig.page.addInitScript(({ row }) => {
      const Orig = WebSocket;
      window.__chromeOps = [];
      window.WebSocket = class extends Orig {
        send(data) {
          try {
            const m = JSON.parse(data);
            if (m.kind === 'command' && m.command === 'invoke' && m.args?.op === 'browser.chromeWindows') {
              window.__chromeOps.push(m.args.args);
              queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', {
                data: JSON.stringify({ kind: 'response', id: m.id, ok: true, result: [row] }),
              })));
              return;
            }
          } catch { /* JSON でなければそのまま送る */ }
          return super.send(data);
        }
      };
    }, { row: chromeRow });

    const errors = [];
    rig.page.on('pageerror', (e) => errors.push(e.message));
    await rig.page.goto(`${rig.url}#pleiad/channels/channel/${encodeURIComponent(channel.id)}/${encodeURIComponent(root.id)}`);
    const worklogTools = () => rig.page.evaluate(() =>
      [...document.querySelectorAll('#chThread details.th-worklog')].map((log) => (log.toolEntries ?? []).map((entry) => entry.name)));
    let indexes = null;
    await waitUntil(async () => {
      const tools = await worklogTools();
      const delegate = tools.findIndex((names) => names.some((name) => name.endsWith('pleiad_delegate')));
      const plain = tools.findIndex((names) => names.includes('Bash') && !names.some((name) => name.endsWith('pleiad_delegate')));
      if (delegate < 0 || plain < 0) return false;
      indexes = { delegate, plain };
      return true;
    }, 'delegate and plain worklogs', 30_000, 100);

    // 子の Chrome の一覧を読ませる。まだどの作業ログも開いていないので、この描きではカードは仕上がらない。
    await rig.page.click('#thWorkEntryButton');
    await rig.page.waitForSelector('#workDialog[open]', { timeout: 10_000 });
    await waitUntil(() => rig.page.evaluate(() => window.__chromeOps.length >= 1), 'chrome windows loaded', 10_000, 100);
    await rig.page.click('#workDialog header button[data-close]');
    await rig.page.waitForFunction(() => !document.getElementById('workDialog').open, null, { timeout: 10_000 });
    // ダイアログを開いたことで始まった読み込み・描き直しを済ませる。これより後にカードが仕上がったなら、作業ログを開いたことに因る
    await rig.page.waitForTimeout(1_200);

    const openWorklog = (index) => rig.page.evaluate((i) => {
      document.querySelectorAll('#chThread details.th-worklog')[i].querySelector('summary').click();
    }, index);
    const finishState = () => rig.page.evaluate((taskId) => {
      const findCard = (id) => [...document.querySelectorAll('#chThread details.th-worklog .tc[data-tool$="pleiad_delegate"]')]
        .find((card) => card.dataset.taskId === id);
      const card = findCard(taskId);
      return {
        card: Boolean(card),
        mark: Boolean(card?.querySelector('.tc-res .state-mark')),
        markName: card?.querySelector('.tc-res .state-mark')?.getAttribute('aria-label') ?? '',
        when: card?.querySelector('.tc-when')?.textContent.trim() ?? '',
        chromeView: card?.querySelector('.tc-task-chrome .tc-task-chrome-view')?.textContent.trim() ?? '',
        chromeClose: Boolean(card?.querySelector('.tc-task-chrome .tc-task-chrome-close')),
      };
    }, task.taskId);

    await openWorklog(indexes.delegate);
    await waitUntil(() => rig.page.evaluate((id) => Boolean([...document.querySelectorAll('#chThread details.th-worklog .tc[data-tool$="pleiad_delegate"]')]
      .find((card) => card.dataset.taskId === id)), task.taskId), 'delegate card', 30_000, 100);
    // 仕上げはカードを組み立てた次の表示の枠で済む。長く待つと、ほかの出来事の描き直しを開いたことによる仕上げと取り違える
    await rig.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 200)))));
    const finished = await finishState();
    assert(finished.mark && finished.when && finished.chromeView && finished.chromeClose,
      `作業ログを開いただけで委譲カードが仕上がる ${JSON.stringify(finished)}`);
    assert(finished.markName, `状態の印に読み上げ名がある ${JSON.stringify(finished)}`);
    assert.equal(finished.chromeView, 'Chrome のウィンドウを見る', `子の Chrome を見る行がある ${JSON.stringify(finished)}`);

    // 委譲カードの無い作業ログでは仕上げを呼ばない。呼ばれると paintDelegateStates が毎回 head の aria-label を書き直すので、
    // 印を付け替えておき、委譲の無い作業ログを開いただけで戻らないことを見る。
    const probe = 'delegate-paint-probe';
    await rig.page.evaluate(([id, label]) => {
      const card = [...document.querySelectorAll('#chThread details.th-worklog .tc[data-tool$="pleiad_delegate"]')]
        .find((node) => node.dataset.taskId === id);
      card.querySelector('.tc-head').setAttribute('aria-label', label);
    }, [task.taskId, probe]);
    await openWorklog(indexes.plain);
    await waitUntil(() => rig.page.evaluate(() => document.querySelectorAll('#chThread details.th-worklog .tc[data-tool="Bash"]').length >= 1), 'plain cards', 30_000, 100);
    await rig.page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 150)))));
    const labelAfterPlain = await rig.page.evaluate((id) => [...document.querySelectorAll('#chThread details.th-worklog .tc[data-tool$="pleiad_delegate"]')]
      .find((card) => card.dataset.taskId === id)?.querySelector('.tc-head')?.getAttribute('aria-label'), task.taskId);
    assert.equal(labelAfterPlain, probe, '委譲カードの無い作業ログでは委譲カードの仕上げを呼ばない');
    assert.deepEqual(errors, [], 'ページのエラーが無い');
    console.log('OK  作業ログを開くだけで委譲カードの状態の印と子の Chrome の行が出る・委譲の無い作業ログでは仕上げない');
  } finally {
    await rig.close();
  }
}

await cardLayout();
await delegateFinish();
