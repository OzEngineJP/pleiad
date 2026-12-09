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

async function boot({ openNewest, rows, initialAddress = null, current: start = null, draft = false }) {
  const calls = { select: [], startNew: 0 };
  let current = start;
  await restoreConversationAtStartup({
    wanted: null, initialRoute: initialAddress ? { area: 'chats', path: [initialAddress.sessionId] } : null, initialAddress,
    currentId: () => current, hasDraft: () => draft, sessions: () => rows, listReady: () => true,
    openGate: { checkpoint: () => ({ stale: () => false }) },
    isDelegated: async () => false, onFirstList: () => {}, refreshList: async () => {}, loadThreadIndex: () => {},
    mobile: () => openNewest, chatsVisible: () => true,
    newest: (listed = rows) => listed[0] ?? null,
    select: async id => { calls.select.push(id); current = id; },
    startNew: async () => { calls.startNew++; current = 'new'; },
    openNotification: async () => {}, historyFailed: () => false, disconnected: () => 'disconnected', startFrame: () => {},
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
    const plus = await boot({ openNewest: true, rows });
    t.ok('最後の会話を開く側（モバイル版の殻・Plus のブラウザー）は、新しい会話を作らず最後に動いた会話を開く',
      plus.startNew === 0 && plus.select.includes('recent'));
    const empty = await boot({ openNewest: true, rows: [] });
    t.ok('会話が 1 つも無いホストでは、新しい会話を作る', empty.startNew === 1);
    const desktop = await boot({ openNewest: false, rows });
    t.ok('PC の窓（前の会話を覚えていない）は今まで通り新しい会話から始める', desktop.startNew === 1 && desktop.select.length === 0);
    const reconnect = await boot({ openNewest: true, rows: [{ id: 'recent' }, { id: 'a' }, { id: 'b' }], current: 'b' });
    t.ok('再接続（起動の行き先はもう渡らない）では今見ている会話を開き直し、起動時の会話や最新の会話へ移さない',
      reconnect.select.length === 1 && reconnect.select[0] === 'b' && reconnect.startNew === 0);
    const firstBoot = await boot({ openNewest: true, rows: [{ id: 'recent' }, { id: 'a' }], initialAddress: { sessionId: 'a' } });
    t.ok('最初の起動では保存した会話を開く', firstBoot.select[0] === 'a' && !firstBoot.select.includes('recent'));
    const drafting = await boot({ openNewest: true, rows, draft: true });
    t.ok('新しい会話の欄（未送信）を開いたまま再接続しても、最新の会話へ移さず新しい会話も作らない', drafting.select.length === 0 && drafting.startNew === 0);
    const client = fs.readFileSync(new URL('../../web/client.mjs', import.meta.url), 'utf8');
    t.ok('client.mjs は Plus のブラウザー（土台・PC の窓）でも最後の会話を開く側に入れる',
      /mobile: \(\) => Boolean\(app\.plusBrowser\) \|\| browserEmbedded \|\| app\.inMobileShell\(\)/.test(client));
    t.ok('client.mjs は Plus のブラウザー（土台・PC の窓）で空の未送信の会話を自動で増やさない',
      /lazyNew: \(\) => Boolean\(app\.plusBrowser\) \|\| browserEmbedded/.test(client));
    t.ok('client.mjs は起動の行き先を 1 度だけ取り出して渡す',
      /restoreConversationAtStartup\(\{[\s\S]*?\.\.\.app\.takeInitialNative\(\),/.test(client));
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
