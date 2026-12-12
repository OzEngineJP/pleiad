// Plus のブラウザー版を、モバイル版・PC のリモートと同じ動きにそろえる（オーナーの指摘: ブラウザー版で動かない機能がある）。
//   - 会話の指定が無いまま会話の一覧を開いたとき、毎回「新しい会話（未送信）」を作らず、ホストの最後に動いた会話を開く（モバイル版の殻と同じ）
//   - ホストは会話だけを許したブラウザーの接続に git・worktree の確かめを返さない（core/remote/browser-workspace.mjs）。
//     確かめに行って毎回「ほかの会話がここに書いているか確かめられませんでした」を出さない（埋め込みの画面と同じく確かめない）。
//     リモートと同じ接続（個人のワークスペースなど）は確かめる（tests/unit/plus-browser-access.mjs）
import fs from 'node:fs';
import { restoreConversationAtStartup } from '../../web/conversation-startup.mjs';
import { createConversationRepository } from '../../web/repository-status.mjs';

export const name = 'plus-browser-parity';
export const title = 'Plus のブラウザー版: 起動で新しい会話を作らず最後の会話を開く・確かめられない worktree の警告を出さない';

async function boot({ openNewest, rows, initialAddress = null, current = null, hostId = 'local', listed = false, channels = false, deleted = null }) {
  const calls = { select: [], startNew: 0 };
  await restoreConversationAtStartup({
    wanted: null, initialRoute: initialAddress ? { area: 'chats' } : null, initialAddress,
    currentId: () => current, currentHostId: () => hostId, sessions: () => rows, listReady: () => listed,
    openGate: { checkpoint: () => ({ stale: () => false }) },
    isDelegated: async () => false, onFirstList: () => {}, refreshList: async () => { rows = rows.filter(row => row.id !== deleted); }, loadThreadIndex: () => {},
    mobile: () => openNewest, chatsVisible: () => !channels,
    newest: (listed = rows) => listed[0] ?? null,
    select: async (id, options) => { calls.select.push(id); calls.options = options; current = id; },
    startNew: async () => { calls.startNew++; current = 'new'; },
    openNotification: async () => {}, historyFailed: () => current === deleted, disconnected: () => 'disconnected', startFrame: () => {},
  });
  return calls;
}

function repository({ plusBrowser }) {
  const calls = { worktree: 0 };
  const repo = createConversationRepository({
    sessionStore: {
      worktree: async () => { calls.worktree++; throw new Error('Session not found.'); },
      gitStatus: async () => { throw new Error('Session not found.'); },
      rememberGitRoot: () => {},
    },
    state: { current: 's1', sessions: [{ id: 's1', cwd: '/workspace' }], cwd: '/workspace', mode: 'default', runningIds: new Set() },
    paintMoreEntry: () => {}, paintSettingsNotice: () => {}, paintWorktreeLines: () => {},
    panels: { resetGit: () => {} }, controls: { paint: () => {} },
    plusBrowser,
  });
  return { repo, calls };
}

export default async function (t) {
  // ---- 起動で開く会話
  {
    const rows = [{ id: 'recent' }, { id: 'older' }];
    const initialAddress = { sessionId: 'older' };
    const first = await boot({ openNewest: true, rows, initialAddress });
    t.ok('初回は指定した会話を優先する', first.select.join() === 'older');
    for (const [label, changes] of [
      ['一覧が届く前', { listed: false }],
      ['起動時の会話を削除した後', { rows: rows.slice(0, 1) }],
      ['Channels を見ている間の Chats', { channels: true }],
      ['ほかの PC', { hostId: 'other' }],
      ['クラウド', { hostId: 'cloud' }],
    ]) {
      const result = await boot({ openNewest: true, rows, initialAddress, current: 'reading', listed: true, ...changes });
      t.ok(`${label}でも再接続は今の会話だけを読み直す`,
        result.select.join() === 'reading' && result.options.reload && result.options.hostId === (changes.hostId ?? 'local') && !result.startNew);
    }
    const removed = await boot({ openNewest: true, rows, current: 'older', listed: true, deleted: 'older' });
    t.ok('切断中に今の会話が削除され、履歴が読めず新しい一覧にも無ければ最近の会話を開く',
      removed.select.join() === 'older,recent' && !removed.startNew);
    for (const openNewest of [true, false]) {
      for (const address of [null, initialAddress]) {
        const draft = await boot({ openNewest, rows, initialAddress: address, listed: true });
        t.ok(`${openNewest ? 'Plus・スマホ' : 'PC'}で起動時の指定が${address ? 'ある' : 'ない'}ときも新しい欄を保つ`,
          !draft.select.length && !draft.startNew);
      }
    }
    const plus = await boot({ openNewest: true, rows });
    t.ok('最後の会話を開く側（モバイル版の殻・Plus のブラウザー）は、新しい会話を作らず最後に動いた会話を開く',
      plus.startNew === 0 && plus.select.includes('recent'));
    const empty = await boot({ openNewest: true, rows: [] });
    t.ok('会話が 1 つも無いホストでは、新しい会話を作る', empty.startNew === 1);
    const desktop = await boot({ openNewest: false, rows });
    t.ok('PC の窓（前の会話を覚えていない）は今まで通り新しい会話から始める', desktop.startNew === 1 && desktop.select.length === 0);
    const client = fs.readFileSync(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    t.ok('client.mjs は Plus のブラウザー（土台・PC の窓）でも最後の会話を開く側に入れる',
      /mobile: \(\) => Boolean\(app\.plusBrowser\) \|\| browserEmbedded \|\| app\.inMobileShell\(\)/.test(client));
    t.ok('client.mjs は Plus のブラウザー（土台・PC の窓）で空の未送信の会話を自動で増やさない',
      /lazyNew: async \(\) => Boolean\(app\.plusBrowser\) \|\| browserEmbedded/.test(client));
  }

  // ---- worktree の確かめ
  {
    const plus = repository({ plusBrowser: {} });
    await plus.repo.refreshWorktree();
    t.ok('Plus のブラウザーは worktree の確かめをホストに頼まない', plus.calls.worktree === 0);
    t.ok('Plus のブラウザーは「確かめられませんでした」の状態にしない', plus.repo.worktreeCheckState() !== 'failed');

    const pc = repository({ plusBrowser: null });
    await pc.repo.refreshWorktree();
    t.ok('PC・リモートの窓は今まで通り確かめ、断られたら「確かめられませんでした」にする',
      pc.calls.worktree === 1 && pc.repo.worktreeCheckState() === 'failed');
    const wire = fs.readFileSync(new URL('../../web/client-wire/conversation.mjs', import.meta.url), 'utf8');
    t.ok('会話の配線は会話だけの接続かの判定を渡す', /createConversationRepository\(\{[\s\S]*?conversationOnly: \(\) => app\.runtime\.conversationOnly,[\s\S]*?\}\);/.test(wire));
  }
}
