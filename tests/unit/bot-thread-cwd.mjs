import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { realDirectory, threadCwdAllowed } from '../../core/bots/sessions.mjs';
import { suggestThreadCwd } from '../../core/bots/thread-cwd.mjs';

export const name = 'bot-thread-cwd';
export const title = 'bot の作業フォルダー選択と実パスでの承認判定';

export default async function (t) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bot-thread-cwd-'));
  try {
    const registered = await fs.mkdir(path.join(tmp, 'registered'), { recursive: true });
    const outside = await fs.mkdir(path.join(tmp, 'outside'), { recursive: true });
    const link = path.join(registered, 'link');
    await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir');
    const bot = { id: 'b_first', backend: 'fake', folders: [{ path: registered, access: 'rw' }] };
    const channel = { id: 'c_project', name: 'project', purpose: 'release' };
    const threadId = 'p_root';
    const args = {
      bot, channel, threadId,
      channels: {
        read: async () => ({ posts: [{ author: { kind: 'human' }, text: 'Check the release' }] }),
        threads: { list: async () => [{ threadId: 'p_previous', sessions: { [bot.id]: 's1' } }] },
      },
      memory: { related: async ({ layer }) => [{ text: `release memory for ${layer}` }] },
      host: {
        getBackend: id => ({ id, internalTurn() {}, capabilities: { internalCall: true } }),
        store: { getAll: async () => ({ s1: { cwd: registered, lastModified: 1 } }) },
      },
    };
    let input;
    args.host.internalCall = async opts => { input = opts; return { text: link }; };
    const resolved = await suggestThreadCwd(args);
    const context = JSON.parse(input.prompt.split('\n').at(-1));
    t.ok('選択には最初の bot の接続先・投稿・目的・記憶・フォルダー候補を使う',
      input.kind === 'threadCwd' && input.backend.id === bot.backend && context.channel.purpose === channel.purpose
      && context.posts[0].text === 'Check the release' && context.memories[0] === `release memory for ${bot.id}`
      && ['registered', 'recentInChannel', 'recent'].every(key => context.folders[key][0] === registered));
    t.ok('登録先の内側のリンクでも実パスで範囲外を検出する', resolved === await fs.realpath(outside) && !await threadCwdAllowed(bot, resolved));
    t.ok('リンクで登録したフォルダーの実パスは範囲内になる', await threadCwdAllowed({ folders: [{ path: link }] }, resolved));
    t.ok('相対パスと存在しないパスは棄却する', await realDirectory('.') === null && await realDirectory(path.join(tmp, 'missing')) === null);
    args.host.internalCall = async () => ({ text: 'DEFAULT' });
    t.ok('既定の回答を受け付ける', await suggestThreadCwd(args) === null);
    args.host.internalCall = async () => { throw new Error('fake internal call failure'); };
    t.ok('内部呼び出しに失敗したら既定を使う', await suggestThreadCwd(args) === null);
    args.host.internalCall = async ({ signal }) => {
      input = { signal };
      await delay(80); // 内部呼び出しが中断に応じなくても、会話作成を待たせない。
      return { text: outside };
    };
    input = null;
    t.ok('時間切れでは中断を通知し、遅れた回答を採用しない', await suggestThreadCwd({ ...args, timeoutMs: 20 }) === null && input?.signal.aborted);
    args.host.getBackend = () => ({ capabilities: {} });
    input = null;
    t.ok('内部呼び出しに対応しない接続先では既定を使う', await suggestThreadCwd(args) === null && input === null);
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
