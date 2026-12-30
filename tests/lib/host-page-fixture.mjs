// 手元のホストとほかのホストに、同じ形の会話（HTML・画像・提示カード・可視化・子の会話）を 1 つずつ作る。
// 「A と B で同じ操作をして同じ結果になる」試験（tests/browser/host-parity-window.mjs・tests/desktop/host-page-window.mjs）が使う。
import fs from 'node:fs/promises';
import path from 'node:path';
import { VISUALIZE_START, VISUALIZE_END } from '../../web/visualize-reference.mjs';
import { delegateChild, waitChildDone } from './child-modal-rig.mjs';

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

/**
 * @param {{ client: any, server: any, cwd: string, dataDir: string }} host
 * @param {string} label 中身に入れる印（どちらのホストのファイルが出たかを見分ける）
 */
export async function seedPageHost(host, label) {
  const { client, cwd } = host;
  const file = name => path.posix.join(cwd.replaceAll('\\', '/'), `${label}-${name}`);
  const html = file('report.html'), image = file('photo.png'), viz = file('chart.html'), card = file('card.html');
  await fs.writeFile(html, `<!doctype html><title>${label}</title><h1>REPORT ${label}</h1>`);
  await fs.writeFile(card, `<!doctype html><h1>CARD ${label}</h1>`);
  await fs.writeFile(viz, `<!doctype html><h1>CHART ${label}</h1><img src="${label}-photo.png" alt="">`);
  await fs.writeFile(image, Buffer.from(PNG, 'base64'));
  const body = `[資料 ${label}](${html})\n\n![写真](${image})`;
  const chart = `\n${VISUALIZE_START}${JSON.stringify({ path: viz, title: `図 ${label}` })}${VISUALIZE_END}`;
  const { sessionId } = await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:' + body });
  await client.runTurn({ sessionId, prompt: 'echo:' + chart });
  await client.cmd('setTitle', { sessionId, title: `資料 ${label}` });
  await fs.mkdir(path.join(host.dataDir, 'presents'), { recursive: true });
  await fs.appendFile(path.join(host.dataDir, 'presents', `${sessionId}.jsonl`),
    JSON.stringify({ at: new Date().toISOString(), kind: 'html', path: card, caption: `提示 ${label}`, content: `<h2>CARD ${label}</h2>` }) + '\n');
  // 子の会話（作業のダイアログ）は別の会話から頼む。完了の知らせのリンクを、上の会話の資料と取り違えないように
  const parentId = (await client.runTurn({ backend: 'fake', cwd, prompt: 'echo:親' })).sessionId;
  await client.cmd('setTitle', { sessionId: parentId, title: `親 ${label}` });
  const { taskId } = await delegateChild(host, parentId, { title: `子 ${label}`, task: `echo:[子の資料 ${label}](${html})` });
  await waitChildDone(host, taskId);
  return { label, sessionId, parentId, taskId, html, image, viz, card };
}
