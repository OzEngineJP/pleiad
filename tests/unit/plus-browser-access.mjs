// Plus のブラウザー版の接続が、ホストで何をしてよいか（docs/specs/remote-relay.md）。
//   - 個人のワークスペース: 端末のリモートと同じ命令（設定の読み書きを含む）。場所の制限（OS の操作・通話・ホストだけの命令）は残る
//   - 組織のクラウドホスト × その組織のオーナー・管理者: 個人と同じ。役割は Plus の券から読み、ホストは自分のクラウドの組織と照らす
//   - 組織の PC・組織のメンバー・他の組織の券: 今まで通りそのワークスペースの会話だけ
import fs from 'node:fs';
import { browserAccess, browserCommandTarget, browserHttpResource, browserTicketExtras } from '../../core/remote/browser-workspace.mjs';
import { createClientRuntime } from '../../web/client-runtime.mjs';
import { createConversationRepository } from '../../web/repository-status.mjs';
import { createSessionStore } from '../../web/session-store.mjs';

export const name = 'plus-browser-access';
export const title = 'Plus のブラウザー版: 個人と組織のクラウドホストの管理者はリモートと同じ命令、ほかは会話だけ';

const ORG = '0f2c6a3e-9b1d-4c47-8e55-2a7d1c9b3f60';
const OTHER = '5b8e1d24-7c3a-4f19-a6d2-9e0b4c7a1f38';
const scope = extra => ({ deviceKind: 'browser', origin: 'https://app.example', hostId: 'h', uid: 'u', devicePub: 'k', tenantId: ORG, ...extra });

function repository(access) {
  const calls = { worktree: 0 };
  const repo = createConversationRepository({
    sessionStore: {
      worktree: async () => { calls.worktree++; return { git: true, current: null }; },
      gitStatus: async () => ({ git: null }), rememberGitRoot: () => {},
    },
    state: { current: 's1', sessions: [{ id: 's1', cwd: '/workspace' }], cwd: '/workspace', mode: 'default', runningIds: new Set() },
    paintMoreEntry: () => {}, paintSettingsNotice: () => {}, paintWorktreeLines: () => {},
    panels: { resetGit: () => {} }, controls: { paint: () => {} },
    plusBrowser: {}, browserAccess: () => access,
  });
  return { repo, calls };
}

export default async function (t) {
  // ---- 券の追加の欄
  {
    t.ok('券に追加の欄が無ければ、何も足さない（今の Plus・PC の券）',
      JSON.stringify(browserTicketExtras({ workspaceKind: 'personal' })) === '{}');
    t.ok('クラウドホストの券（世代）は hostKind: cloud にする',
      JSON.stringify(browserTicketExtras({ workspaceKind: 'organization', cloudGeneration: 3, workspaceRole: 'admin' })) ===
        JSON.stringify({ hostKind: 'cloud', cloudGeneration: 3, workspaceRole: 'admin' }));
    t.ok('個人のワークスペースの券に役割があれば断る', browserTicketExtras({ workspaceKind: 'personal', workspaceRole: 'owner' }) === null);
    t.ok('知らない役割（guest など）の券は断る', browserTicketExtras({ workspaceKind: 'organization', workspaceRole: 'guest' }) === null);
    t.ok('世代が整数でない券は断る',
      browserTicketExtras({ workspaceKind: 'organization', cloudGeneration: '1' }) === null &&
      browserTicketExtras({ workspaceKind: 'organization', cloudGeneration: -1 }) === null);
  }

  // ---- 許す範囲
  {
    const cloud = { cloudTenantId: ORG };
    t.ok('個人のワークスペースは、PC でもクラウドでもリモートと同じ',
      browserAccess(scope({ workspaceKind: 'personal' })) === 'remote' &&
      browserAccess(scope({ workspaceKind: 'personal', hostKind: 'cloud', cloudGeneration: 1 }), cloud) === 'remote');
    for (const role of ['owner', 'admin']) {
      t.ok(`組織のクラウドホストの${role}は、リモートと同じ`,
        browserAccess(scope({ workspaceKind: 'organization', hostKind: 'cloud', cloudGeneration: 1, workspaceRole: role }), cloud) === 'remote');
    }
    t.ok('組織のクラウドホストのメンバーは、会話だけ',
      browserAccess(scope({ workspaceKind: 'organization', hostKind: 'cloud', cloudGeneration: 1, workspaceRole: 'member' }), cloud) === 'conversation');
    t.ok('役割の無い券（前の版の Plus）は、会話だけ',
      browserAccess(scope({ workspaceKind: 'organization', hostKind: 'cloud', cloudGeneration: 1 }), cloud) === 'conversation');
    t.ok('PC（クラウドでないホスト）に共有した組織は、オーナーでも会話だけ',
      browserAccess(scope({ workspaceKind: 'organization', hostKind: 'cloud', cloudGeneration: 1, workspaceRole: 'owner' })) === 'conversation' &&
      browserAccess(scope({ workspaceKind: 'organization', workspaceRole: 'owner' }), cloud) === 'conversation');
    t.ok('別の組織の券は、オーナーでも会話だけ（ホストは自分のクラウドの組織と照らす）',
      browserAccess(scope({ workspaceKind: 'organization', tenantId: OTHER, hostKind: 'cloud', cloudGeneration: 1, workspaceRole: 'owner' }), cloud) === 'conversation');
    t.ok('ブラウザーでない接続には範囲が無い', browserAccess(null) === null);
  }

  // ---- 命令
  {
    t.ok('会話だけの接続は、設定の読み書き（invoke）を断る', browserCommandTarget('invoke', { id: 'settings.get', args: {} }) === undefined);
    t.ok('リモートと同じ接続は、ホスト全体の命令（設定など）を通す',
      browserCommandTarget('invoke', { id: 'settings.get', args: {} }, 'remote') === null &&
      browserCommandTarget('setPref', { key: 'confirmAgentSites', value: true }, 'remote') === null);
    t.ok('リモートと同じ接続でも、会話を指す命令はその会話を確かめる（ワークスペースの仕切りは残る）',
      browserCommandTarget('invoke', { id: 'x', args: { sessionId: 's2' } }, 'remote') === 's2' &&
      browserCommandTarget('invoke', { id: 'x', args: { sourceSessionId: 's3' } }, 'remote') === 's3' &&
      browserCommandTarget('gitStatus', { sessionId: 's4' }, 'remote') === 's4' &&
      browserCommandTarget('loadSession', { sessionId: 's5' }, 'remote') === 's5');
    t.ok('会話の命令は、会話だけの接続でも今まで通り', browserCommandTarget('sendMessage', { sessionId: 's1' }) === 's1');
  }

  // ---- HTTP
  {
    t.ok('会話だけの接続は、ファイルのプレビューとスクリーンショットを断る',
      browserHttpResource('/file-preview') === null && browserHttpResource('/computer-shot/' + 'a'.repeat(32) + '.jpg') === null);
    t.ok('リモートと同じ接続は、ファイルのプレビュー（会話を確かめる）とスクリーンショットを通す',
      browserHttpResource('/file-preview', 'remote') === 'conversation' &&
      browserHttpResource('/computer-shot/' + 'a'.repeat(32) + '.jpg', 'remote') === 'application');
    // プロフィール画像（/plus-avatar/<uid>?v=<版>）: 版は query なので、道の検査には現れない
    const avatarPath = (uid) => new URL(`/plus-avatar/${uid}?v=1700000000000`, 'http://x').pathname;
    t.ok('リモートと同じ接続は、アカウントのプロフィール画像（/plus-avatar/<uid>。?v= の付いた形も）を通す',
      browserHttpResource(avatarPath('uid_1-A'), 'remote') === 'application' && browserHttpResource('/plus-avatar/' + 'a'.repeat(128), 'remote') === 'application');
    t.ok('会話だけの接続は、プロフィール画像を断る',
      browserHttpResource(avatarPath('uid_1-A')) === null && browserHttpResource(avatarPath('uid_1-A'), 'conversation') === null);
    t.ok('プロフィール画像の口は uid の形だけ（空・長すぎる・道を抜ける文字・奥の道は通さない）',
      ['/plus-avatar/', '/plus-avatar', '/plus-avatar/' + 'a'.repeat(129), '/plus-avatar/a/b', '/plus-avatar/a%2Fb', '/plus-avatar/..', '/plus-avatar/a.b', '/plus-avatar//x']
        .every(p => browserHttpResource(p, 'remote') === null));
    t.ok('どちらも、ほかの口（MCP・CLI・ページ）は通さない',
      ['/mcp/agents', '/ops', '/pages/x'].every(p => browserHttpResource(p, 'remote') === null));
  }

  // ---- ホストの配線
  {
    const server = fs.readFileSync(new URL('../../core/server.mjs', import.meta.url), 'utf8');
    t.ok('ホストは自分がクラウドホストのときだけ、起動の組織と照らす',
      /browserAccess\(scope, \{\s*cloudTenantId: BOOT_ENV\.PLEIAD_KIND === 'cloud' \? cloudRuntime\.tenantId/.test(server));
    t.ok('プロフィール画像の口は、手元の接続とリモートと同じ接続だけ（会話だけの接続には届かない）',
      /url\.pathname\.startsWith\('\/plus-avatar\/'\) && \(!browserScope \|\| browserRemote\) && await serveAvatar\(/.test(server));
    t.ok('場所の制限は残る: ブラウザーの接続は手元の接続にしない', /const local = !browserScope && isLocalRequest\(req\);/.test(server));
    t.ok('命令の仕切りに範囲を渡す', /browserCommandTarget\(msg\.command, args, browserRemote \? 'remote' : 'conversation'\)/.test(server));
    t.ok('READY で画面に範囲を伝える', /browserAccess: browserRemote \? 'remote' : 'conversation'/.test(server));
    t.ok('全体イベントはリモートと同じブラウザー接続にも流す', /else if \(!waiting && isBrowserRemote\(ws\)\)/.test(server));
    t.ok('接続時の未通知承認はリモートと同じブラウザー接続にも流す', /if \(!browserScope \|\| browserRemote\) notifyWaiting\(ws, browserScope\);/.test(server));
  }

  // ---- 画面: conversationOnly の 1 か所の判定（デスクトップ・リモート窓・ブラウザーの個人と組織）
  {
    const desktop = createClientRuntime({ isConnected: () => true });
    desktop.receiveClock({ now: Date.now() });
    t.ok('デスクトップと端末のリモートは会話だけの制限にならない', desktop.conversationOnly === false);

    desktop.receiveVoice({ voice: 1 });
    const cloudBase = createClientRuntime({ isConnected: () => true, browserScoped: true, voiceLinked: false });
    cloudBase.receiveVoice({ voice: 1 });
    t.ok('通話: ホストが対応していれば（voice: 1）出す。クラウドの土台は音声の口が無いので、voice: 1 でも出さない', desktop.voice === true && cloudBase.voice === false);

    const browser = createClientRuntime({ isConnected: () => true, browserScoped: true });
    t.ok('ブラウザー接続は READY 前は制限側で待つ', browser.conversationOnly === true);
    browser.receiveClock({ now: Date.now(), browserAccess: 'remote' });
    t.ok('ブラウザー接続で browserAccess=remote なら制限が外れる', browser.conversationOnly === false);
    browser.receiveClock({ now: Date.now(), browserAccess: 'conversation' });
    t.ok('ブラウザー接続で browserAccess=conversation なら会話だけに絞る', browser.conversationOnly === true);
    browser.receiveClock({ now: Date.now() });
    t.ok('範囲を伝えない古いホストのブラウザー接続も会話だけに絞る', browser.conversationOnly === true);

    const calls = [];
    const store = createSessionStore({
      conversationOnly: () => browser.conversationOnly,
      cmd: async (command) => { calls.push(command); return {}; },
    });
    browser.receiveClock({ now: Date.now(), browserAccess: 'remote' });
    await Promise.all([store.worktree({ sessionId: 's1' }), store.connections.claude.get('claude')]);
    t.ok('browserAccess=remote なら sessionStore は worktree とアカウント一覧を取りに行く',
      calls.includes('worktreeCheck') && calls.includes('claudeAccounts'));
    calls.length = 0;
    browser.receiveClock({ now: Date.now(), browserAccess: 'conversation' });
    await Promise.all([store.worktree({ sessionId: 's2' }), store.connections.endpoints.get('all')]);
    t.ok('browserAccess=conversation なら sessionStore は会話以外の問い合わせを止める', calls.length === 0);
  }

  // ---- 画面: worktree の確かめ
  {
    const remote = repository('remote');
    await remote.repo.refreshWorktree();
    t.ok('リモートと同じ接続の画面は、端末と同じく worktree を確かめる', remote.calls.worktree === 1);
    for (const access of ['conversation', null]) {
      const narrow = repository(access);
      await narrow.repo.refreshWorktree();
      t.ok(`会話だけの接続・範囲を伝えない古いホスト（${access}）では確かめない`, narrow.calls.worktree === 0);
    }
  }
}
