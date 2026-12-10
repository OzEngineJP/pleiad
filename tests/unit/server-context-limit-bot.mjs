// bot に選んだ自動圧縮の線（コンテキスト）は、CLI へ渡る窓（CLAUDE_CODE_AUTO_COMPACT_WINDOW = 線 + 33,000）に「選んだ線そのもの」として届く。
// 組み立て直しの線（線 − 5 万・下限 7 万）を安全網の式に通すと、7 万の床のせいで 15 万未満の線が 15.3 万の窓になってしまう（選んだより遅く圧縮する）。
// 選んでいない bot は、今までの値（minTokens + 5 万 = 20 万 → 窓 233,000）のまま。実サーバー + fake バックエンド（LLM は呼ばない）。
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from '../lib/server.mjs';
import { open, sleep } from '../lib/ws-client.mjs';
import { cleanupTestHolder } from '../lib/cleanup-test-holder.mjs';

export const name = 'server-context-limit-bot';
export const title = 'bot の自動圧縮の線: 70k・100k・150k・200k は選んだ線 + 33,000 の窓で届く・選んでいなければ今までの 233,000';

const VARIABLE = 'CLAUDE_CODE_AUTO_COMPACT_WINDOW';

export default async function (t) {
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'ply-bot-context-'));
  const dataDir = path.join(scratch, 'data');
  await fs.mkdir(dataDir);
  // モデルの長さは一覧から（既定の行は smart に当たる）。途中で書き換えて、モデルを変えた後の長さを真似る
  const modelsFile = path.join(scratch, 'models.json');
  const setModelTokens = (n) => fs.writeFile(modelsFile, JSON.stringify({ models: { smart: { label: 'Smart', efforts: [], contextTokens: n } } }));
  await setModelTokens(1_000_000);
  const server = await startServer({ env: { PLEIAD_BACKENDS: 'fake', PLEIAD_FAKE_MODELS: modelsFile, [VARIABLE]: '' }, dataDir });
  const c = await open({ port: server.port, token: server.token, autoAllow: true });
  const call = (op, args) => c.cmd('invoke', { op, args });
  const wait = async (check, ms = 30_000) => {
    const end = Date.now() + ms; let last;
    while (Date.now() < end) { last = await check(); if (last) return last; await sleep(50); }
    throw new Error('timed out: ' + JSON.stringify(last ?? null)?.slice(0, 500));
  };
  try {
    await call('settings.set', { key: 'botEnabled', value: true });
    const owl = await call('bots.create', { name: 'Owl', icon: '🦉', backend: 'fake' });
    await call('bots.update', { botId: owl.id, pulse: { on: false } });
    const candidate = 'fake:';
    const saveLine = async (line) => {
      const view = await call('bots.routing', { botId: owl.id });
      const settings = { levels: [{ id: 'level_1', name: '' }], tiers: { level_1: [candidate] }, efforts: { level_1: {} },
        ...(line ? { contexts: { level_1: { [candidate]: line } } } : {}) };
      await call('bots.setRouting', { botId: owl.id, settings, version: view.version });
    };
    // DM に compact-window を送り、返った窓（compactWindow:…）を読む
    let seen = 0;
    const windowOf = async () => {
      await call('channels.post', { channelId: owl.dmChannelId, text: 'compact-window' });
      const post = await wait(async () => {
        const posts = (await call('channels.read', { channelId: owl.dmChannelId })).posts.filter((p) => p.author?.kind === 'bot' && p.state === 'done' && /compactWindow:/.test(p.text ?? ''));
        return posts.length > seen ? (seen = posts.length, posts.at(-1)) : null;
      });
      return /compactWindow:(\w+)/.exec(post.text)[1];
    };

    t.ok('線を選んでいない bot は今までの値（minTokens 15 万 + 5 万 = 20 万 → 窓 233000）', await windowOf() === '233000');
    for (const [line, expected] of [[70_000, '103000'], [100_000, '133000'], [150_000, '183000'], [200_000, '233000'], [123_457, '156457']]) {
      await saveLine(line);
      const got = await windowOf();
      t.ok(`bot の線 ${line} は窓 ${expected}（= 線 + 33,000。CLI の閾値は選んだ線そのもの）`, got === expected, got);
    }
    // モデルを替えて、保存してある線が新しいモデルの長さ以上になったとき: 走らせる値はモデルの長さ（CLI の既定で足りるので窓は渡さない）。長いモデルへ戻せば、また効く
    await saveLine(300_000);
    t.ok('線 300000（モデルは 100 万）は窓 333000', await windowOf() === '333000');
    await setModelTokens(250_000);
    t.ok('モデルが 25 万に替わったら、保存した線 300000 はモデルの長さに丸まり、窓は渡さない', await windowOf() === 'none');
    await setModelTokens(1_000_000);
    t.ok('長いモデルへ戻せば、保存した線がまた効く', await windowOf() === '333000');
    await saveLine(null);
    t.ok('線を外せば、また今までの値に戻る', await windowOf() === '233000');
  } finally {
    c.close(); await server.stop(); await cleanupTestHolder(dataDir); await fs.rm(scratch, { recursive: true, force: true });
  }
}
