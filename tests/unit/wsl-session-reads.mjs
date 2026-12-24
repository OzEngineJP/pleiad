// WSL など、ほかのホストの会話で、後から取るもの・宛先の要る問い合わせ・会話の行を、その会話のホストから引く。
//   - ツールの入力の全文（/tool-input）・圧縮の要約（/compaction-summary）・右パネルのツリー（/file-preview）は、会話のホストの口から取る
//   - 「＋ › ホストから」のファイルの一覧（listDirs）に宛先を付ける
//   - 新しい会話・予約した次の cwd の git・worktree の確かめは、選んだホストへ送る
//   - 委譲の台帳（delegation.status）は、今開いている会話のホストから読む
//   - 完了の通知・使うエージェントの判定は、手元の一覧に無い会話をそのホストの行から引く
//   - 手元の会話はこれまでどおり
import { setOwnHostSource } from '../../web/host-ref.mjs';
import { installHostMedia, fetchForSessionUrl } from '../../web/host-media.mjs';
import { fetchToolInput } from '../../web/tool-input-lazy.mjs';
import { fetchCompactionSummary } from '../../web/compaction-summary.mjs';
import { createAttachmentOperations } from '../../web/attachment-operations.mjs';
import { createRepositoryStatus } from '../../web/repository-status.mjs';
import { createConversationSupportOperations } from '../../web/ui/data/conversation-support.mjs';
import { createNotificationEvents } from '../../web/notifications.mjs';
import { createClientAgents } from '../../web/client-agents.mjs';

export const name = 'wsl-session-reads';
export const title = 'ほかのホスト（WSL）の会話の後から取るもの・問い合わせ・行を、その会話のホストから引く';

const OWN = 'ownhostownhostownhoqgp5zic';
const WSL = 'hostbzzzzzzzzzzzzzzq4kuqxt';

export default async function (t) {
  setOwnHostSource(() => OWN);
  const localFetches = [];
  const savedFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    localFetches.push(String(url));
    return { ok: true, status: 200, json: async () => ({ from: 'local' }), text: async () => 'local' };
  };
  const remote = [];
  installHostMedia({
    currentHostId: OWN, currentSessionId: null,
    knownHostOfSession: id => ({ 's-wsl': WSL, 's-local': OWN })[id] ?? null,
    async fetchForHost(hostId, path) {
      remote.push({ hostId, path });
      return { ok: true, status: 200, json: async () => ({ from: hostId }), text: async () => `summary from ${hostId}` };
    },
  });
  try {
    // ---- 後から取るもの
    const input = await fetchToolInput({ sessionId: 's-wsl', id: 'call-1', sig: 7 });
    t.ok('WSL の会話のツールの入力の全文は WSL から取る', input.from === WSL && remote.some(r => r.path.startsWith('/tool-input?')));
    const summary = await fetchCompactionSummary('s-wsl', 'c1');
    t.ok('WSL の会話の圧縮の要約は WSL から取る', summary === `summary from ${WSL}`);
    await fetchForSessionUrl('/file-preview?sessionId=s-wsl&path=%2Fhome%2Fa');
    t.ok('WSL の会話の右パネルのツリーは WSL から取る', remote.some(r => r.path.startsWith('/file-preview?') && r.hostId === WSL));
    const before = remote.length;
    const local = await fetchToolInput({ sessionId: 's-local', id: 'call-2', sig: 1 });
    t.ok('手元の会話はこれまでどおり手元から取る', local.from === 'local' && remote.length === before && localFetches.some(u => u.startsWith('/tool-input?')));
    await fetchForSessionUrl('/file-preview?sessionId=s-unknown&path=x');
    t.ok('ホストの分からない会話は手元から取る', localFetches.some(u => u.includes('s-unknown')));

    // ---- 覚えはホストごと
    let owner = WSL;
    installHostMedia({
      currentHostId: OWN, currentSessionId: null, knownHostOfSession: () => owner,
      async fetchForHost(hostId) { return { ok: true, status: 200, json: async () => ({ from: hostId }), text: async () => hostId }; },
    });
    const OTHER = 'hostczzzzzzzzzzzzzzq4kuqxt';
    const firstSummary = await fetchCompactionSummary('s-same', 'c1');
    const firstInput = await fetchToolInput({ sessionId: 's-same', id: 'call-1', sig: 7 });
    owner = OTHER;
    t.ok('会話と区切りの id が同じでも、ホストが違えば要約を取り直す', firstSummary === WSL && await fetchCompactionSummary('s-same', 'c1') === OTHER);
    t.ok('会話と呼び出しの id が同じでも、ホストが違えば入力を取り直す', firstInput.from === WSL && (await fetchToolInput({ sessionId: 's-same', id: 'call-1', sig: 7 })).from === OTHER);

    // ---- 添付の「ホストから」のファイルの一覧
    const sent = [];
    const ops = createAttachmentOperations(async (command, args) => { sent.push({ command, args }); return {}; });
    await ops.listFiles('/home/a', { hostId: WSL });
    await ops.listFiles('C:/Users');
    t.ok('ファイルの一覧に宛先のホストを付ける', sent[0].args.hostId === WSL && sent[0].args.files === true);
    t.ok('宛先が無ければ今までどおり（手元）', !('hostId' in sent[1].args) && !('sessionId' in sent[1].args));

    // ---- git・worktree の確かめ
    const store = { calls: [],
      gitStatus(args) { this.calls.push(['git', args]); return Promise.resolve({ git: null }); },
      worktree(args) { this.calls.push(['worktree', args]); return Promise.resolve({ git: null }); },
      rememberGitRoot() {} };
    let sel = { sessionId: null, cwd: '/home/a/repo', session: undefined, hostId: WSL, backend: 'claude', mode: 'default' };
    const repo = createRepositoryStatus({ sessionStore: store, selection: () => sel, embedded: false, gitChanged() {}, worktreeChanged() {} });
    await repo.refreshGit();
    await repo.refreshWorktree();
    t.ok('新しい会話の git の確かめは選んだホストへ', store.calls[0][1].hostId === WSL && store.calls[0][1].cwd === '/home/a/repo');
    t.ok('新しい会話の worktree の確かめは選んだホストへ', store.calls[1][1].hostId === WSL);
    sel = { ...sel, sessionId: 's-wsl', session: { id: 's-wsl', cwd: '/home/a/repo' }, cwd: '/home/a/other' };
    await repo.refreshGit();
    t.ok('予約した次の cwd の git の確かめもそのホストへ', store.calls[2][1].hostId === WSL && store.calls[2][1].cwd === '/home/a/other');
    sel = { ...sel, cwd: '/home/a/repo' };
    await repo.refreshGit();
    t.ok('会話の cwd のままなら会話から決める（sessionId だけ）', store.calls[3][1].sessionId === 's-wsl' && !('hostId' in store.calls[3][1]));
    sel = { sessionId: null, cwd: 'C:/work', session: undefined, hostId: null, backend: 'claude', mode: 'default' };
    await repo.refreshGit();
    t.ok('手元のホストなら宛先を付けない', !('hostId' in store.calls[4][1]));

    // ---- 委譲の台帳
    const asked = [];
    const support = createConversationSupportOperations(async (command, args) => { asked.push({ command, args }); return {}; },
      { knownHostOf: () => null, currentHostId: () => WSL });
    await support.taskStatus('task-1');
    t.ok('委譲の台帳は今開いている会話のホストから読む', asked[0].args.op === 'delegation.status' && asked[0].args.hostId === WSL);

    // ---- 完了の通知の会話の行
    const completed = [];
    const events = createNotificationEvents({
      state: { sessions: [] },
      completionNotifications: { completed: (_ev, session) => completed.push(session), waiting() {} },
      inbox: () => ({}), mobile: () => ({ completed() {} }), settings: () => ({}), applyTodoWaits() {},
      ensureListRows: async () => false,
      sessionRow: id => (id === 's-wsl' ? { id, title: 'WSL の会話', hostId: WSL } : null),
    });
    events.completion({ type: 'completionReady', sessionId: 's-wsl' }, false);
    t.ok('WSL の会話の完了の通知に、その会話の行（題）を渡す', completed[0]?.title === 'WSL の会話');

    // ---- 使うエージェントの判定
    const agents = createClientAgents({
      sessions: () => [], currentId: () => 's-wsl', getDefaultBackend: () => 'codex',
      fetchBackends: async () => [], beforeBrands() {}, onBackends() {}, getComposerBackend: () => null, syncTopbar: async () => {},
      sessionStore: { vocab: {}, efforts: {} },
      sessionRow: id => (id === 's-wsl' ? { id, backend: 'claude', viewOnly: false } : null),
    });
    t.ok('WSL の会話のエージェントは、その会話の行から（Windows の既定に倒さない）', agents.activeBackendId() === 'claude');
  } finally {
    globalThis.fetch = savedFetch;
    installHostMedia(null);
  }
}
