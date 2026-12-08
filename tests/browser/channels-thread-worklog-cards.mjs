import assert from 'node:assert/strict';
import { startRig, waitUntil } from '../lib/child-modal-rig.mjs';

// スレッドの作業ログ（開くまでカードの中身を作らない。docs の「作業ログ」）の中の 2 つの見え方。
// 1. 委譲カードの振り分けの行（.tc-slot / .rt-detail）は、主タブの面（.tc-pane-main）の中にある。タブの外（本体の直下）に出ない。
// 2. 閉じたカードの下の画像（.tc-preview）は、カードを開く前から出ていて、開いても二重にならない。
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const TASK = 'ply-task-01234567-89ab-cdef-0123-456789abcdef';
const rig = await startRig({ tag: 'channels-thread-worklog-cards' });
try {
  const invoke = (op, args) => rig.client.cmd('invoke', { op, args });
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
