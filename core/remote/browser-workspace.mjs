import { channelPeople } from '../channels/types.mjs';
import { randomUUID } from 'node:crypto';
import { BUNDLE_PATH, staticAssetPath } from '../../web/remote/browser-wire.mjs';
import { callSignalAllowed } from '../voice/access.mjs';
import { isPersonalKind } from '../../web/workspace-key.mjs';

export const BROWSER_SCOPE_HEADER = 'x-pleiad-browser-scope';
const pending = new Map();

// The forwarder and the host HTTP server run in the same process. Pass a
// single-use handle over loopback, never a workspace supplied by the client.
export function forwardBrowserScope(scope, path = null) {
  const handle = randomUUID();
  pending.set(handle, { scope, path });
  return { handle, release: () => pending.delete(handle) };
}

export function takeBrowserScope(handle, path = null) {
  const entry = pending.get(handle);
  pending.delete(handle);
  return entry?.path === path ? entry.scope : undefined;
}

// Plus の検証ごとに作る scope オブジェクト自体が中継接続の識別子。同じ人の別タブとは共有しない。
export function createVoiceScreens() {
  const screens = new WeakMap();
  return {
    open(scope, ws) {
      const controller = new AbortController();
      const drafts = new Set();
      const screen = {
        signal: controller.signal,
        live: () => ws.readyState === ws.OPEN && screens.get(scope) === screen,
        created(id) { drafts.add(id); },
        sent(id) {
          if (drafts.delete(id)) screen.onFirstSend?.(id);
        },
        isDraft: id => drafts.has(id),
        abort: () => controller.abort(),
      };
      screens.get(scope)?.abort();
      screens.set(scope, screen);
      ws.once('close', () => {
        if (screens.get(scope) === screen) screens.delete(scope);
        controller.abort();
      });
      return screen;
    },
    get(scope) { return screens.get(scope); },
  };
}

// 組織のチャット通話だけで追加確認する。人どうしの DM には持ち主を自動で加えない。
export async function browserChatVisible(scope, meta, channels, ownerUid) {
  if (!meta || meta.deletedAt || meta.leftAt || meta.channelPost?.deletedAt) return false;
  const channelId = meta.bot?.channelId ?? meta.channelPost?.channelId;
  if (!channelId) return true;
  const channel = await channels?.get({ channelId });
  if (!channel || channel.archivedAt || channel.deletedAt ||
      await channels.workspaceOf(channelId) !== browserWorkspaceKey(scope) ||
      !channelPeople(channel, ownerUid).some(p => p.uid === scope.uid)) return false;
  const threadId = meta.bot?.threadId ?? meta.channelPost?.threadId;
  if (!threadId) return true;
  const root = await channels.getPost({ channelId, postId: threadId });
  return !!root && !root.deletedAt;
}

export function browserWorkspaceKey(scope) {
  return isPersonalKind(scope.workspaceKind) ? null : scope.tenantId;
}

// 状態のグループ（statuses.*）・一覧の行（rows.*）・保存先のデータ（items.*）は、画面の操作のうち「どのワークスペースの物か」を呼び出しごとに決める。
// ブラウザー版の接続はその窓のワークスペースで決まる（scope）。scope の無い接続（PC 同士・中継越しの端末）は、
// すでに全ワークスペースを触れる持ち主の接続なので、送り側が workspaceId（null = 個人・文字列 = 組織）をはっきり渡し、受け側はそれに従う。
// 受け側が今選んでいるワークスペースに、別の PC の操作が混ざらないようにするため。
export const CLAIMED_WORKSPACE_OPS = new Set(['statuses.list', 'statuses.renames', 'statuses.setIcon', 'statuses.create', 'statuses.rename',
  'rows.list', 'rows.changes', 'rows.read', 'rows.watch', 'items.read', 'items.write']);
export const WORKSPACE_MISMATCH = 'WORKSPACE_MISMATCH';

/** 引数の workspaceId（無ければ undefined）。null は個人。型の違う値は resolveStatusWorkspace が断る */
export function claimedWorkspace(args) {
  return args && typeof args === 'object' && Object.hasOwn(args, 'workspaceId') ? args.workspaceId : undefined;
}

/**
 * 状態の操作が読み書くワークスペースを決める。
 *   scope    ブラウザー版の接続の scope（無ければ null）。あれば scope で決め、引数の workspaceId が違えば断る
 *   claimed  送り側が渡した workspaceId（claimedWorkspace の値）
 *   local    ホストの PC の画面の接続か
 * scope が無く claimed も無いとき: 画面（local）は今選んでいるワークスペース（返り値の workspaceId が undefined）。
 * 画面以外の接続（workspaceId を渡さない古い版の端末）は個人として扱い、受け側の選択には従わせない。
 * 返り値 { ok: true, workspaceId } は null = 個人・文字列 = 組織・undefined = 受け側が選んでいる所。{ ok: false, code } は断る。
 */
export function resolveStatusWorkspace({ scope = null, claimed, local = false }) {
  if (scope) {
    const key = browserWorkspaceKey(scope);
    return claimed !== undefined && claimed !== key ? { ok: false, code: WORKSPACE_MISMATCH } : { ok: true, workspaceId: key };
  }
  if (claimed === undefined) return { ok: true, workspaceId: local ? undefined : null };
  if (claimed === null || (typeof claimed === 'string' && claimed)) return { ok: true, workspaceId: claimed };
  return { ok: false, code: WORKSPACE_MISMATCH };
}

export function browserPartition(scope) {
  return scope ? JSON.stringify([scope.uid, scope.tenantId]) : null;
}

const WORKSPACE_COMMANDS = new Set(['listSessions', 'newSession', 'backends', 'modes', 'models', 'efforts']);
const CONVERSATION_COMMANDS = new Set([
  'loadSession', 'watchSession', 'presence', 'sendMessage', 'listMessages', 'saveDraft',
  'setTurnSettings', 'applyTurnSettingsNow', 'abort', 'resume', 'messageAction', 'attachFile', 'attachStart',
]);

// The operations (`invoke`) a 'conversation' connection may call (docs/specs/remote-relay.md, stage 2 B1-5): the
// channels, the person's own notifications and the call signals. Each op still narrows to that workspace and, for a
// member, to the channels the person is in (core/ops/workspace-scope.mjs). Left out: changing existing channels,
// a bot's raw prompts (deliveries), moving threads between channels, and anything outside these groups.
export const CONVERSATION_INVOKE_OPS = new Set([
  'channels.list', 'channels.direct', 'channels.get', 'channels.read', 'channels.threads', 'channels.search',
  'channels.pending', 'channels.withdrawPending', 'channels.post', 'channels.edit', 'channels.delete', 'channels.react',
  'channels.markRead', 'channels.stopThread', 'channels.setThreadStatus', 'channels.setThreadTitle',
  'channels.nextActions', 'channels.wakePreview',
  'notifications.list', 'notifications.count', 'notifications.markRead',
  'rows.list', 'rows.changes', 'rows.read', 'rows.watch',
]);

// The optional claims of a browser admission ticket that may widen the access. Plus names the host a cloud host
// (cloudGeneration) and, for an organization's cloud host, the member's role in it (workspaceRole).
// null: the ticket is malformed and must be refused.
export function browserTicketExtras(claims) {
  const { workspaceKind, workspaceRole, cloudGeneration } = claims ?? {};
  if (workspaceRole !== undefined &&
      (workspaceKind !== 'organization' || !['owner', 'admin', 'member'].includes(workspaceRole))) return null;
  if (cloudGeneration !== undefined && !(Number.isInteger(cloudGeneration) && cloudGeneration >= 0)) return null;
  return {
    ...(cloudGeneration !== undefined ? { hostKind: 'cloud', cloudGeneration } : {}),
    ...(workspaceRole !== undefined ? { workspaceRole } : {}),
  };
}

// What a browser connection may do on this host (docs/specs/remote-relay.md).
// 'remote': the same commands as a paired phone or PC, settings included. A personal workspace is always
// its owner's own host. An organization's cloud host serves only that organization, so its owner or admin
// gets the same. The role comes from the Plus ticket, and the host checks its own cloud identity, so a
// ticket for another organization or for a PC never widens anything.
// 'conversation': only the conversations of that workspace (an organization on a PC, or a member).
// Place limits stay for both: browser connections are never local (OS actions, voice, host-only commands).
export function browserAccess(scope, { cloudTenantId = null } = {}) {
  if (!scope) return null;
  // A member of a shared host (owner:false, core/remote/shared-host.mjs) is never the host's owner: only that workspace's conversations.
  if (scope.owner === false) return 'conversation';
  if (isPersonalKind(scope.workspaceKind)) return 'remote';
  const ownCloud = typeof cloudTenantId === 'string' && cloudTenantId &&
    scope.hostKind === 'cloud' && scope.tenantId === cloudTenantId.toLowerCase();
  if (ownCloud && (scope.workspaceRole === 'owner' || scope.workspaceRole === 'admin')) return 'remote';
  return 'conversation';
}

// The session a browser command touches. null: none (host-wide). undefined: refused.
// 'conversation' connections have no generic operation or host-management surface.
export function browserCommandTarget(command, args, access = 'conversation', scope = null) {
  if (command === 'invoke' && ['channels.create', 'bots.create', 'bots.enabled'].includes(args?.op)) {
    const claimed = claimedWorkspace(args?.args);
    if (scope && claimed !== undefined && claimed !== browserWorkspaceKey(scope)) return undefined;
    if (access !== 'remote' && (scope?.workspaceKind !== 'organization' || !scope.tenantId)) return undefined;
    if (access !== 'remote') return args?.args?.sessionId ?? null;
  }
  if (WORKSPACE_COMMANDS.has(command)) return args?.sourceSessionId ?? args?.sessionId ?? null;
  // watchSession の windows の枠（PC 版のプレビューの窓のタブの会話の一覧）は、つなぎ先の画面を開いた持ち主の端末から届く。
  // 範囲が remote の接続はホストの PC の画面と同じ判断を受けるので、命令そのものは対象を持たない（null）として通し、
  // 一覧の会話 1 つずつは受け側（core/server.mjs）が main の枠と同じ確かめに掛ける。会話の範囲に絞られた接続からは今までどおり断る
  if (command === 'watchSession' && args?.slot === 'windows') return access === 'remote' ? null : undefined;
  if (access === 'remote') {
    const inner = command === 'invoke' ? args?.args : args;
    const id = inner?.sessionId ?? inner?.sourceSessionId;
    return typeof id === 'string' && id ? id : null;
  }
  if (command === 'invoke') {
    const op = args?.op;
    if (!CONVERSATION_INVOKE_OPS.has(op) && !callSignalAllowed({ browserLevel: 'conversation', op })) return undefined;
    const id = args?.args?.sessionId;
    return typeof id === 'string' && id ? id : null;
  }
  if (!CONVERSATION_COMMANDS.has(command)) return undefined;
  if (command === 'watchSession' && ![undefined, 'main', 'modal'].includes(args?.slot)) return undefined;
  if (['watchSession', 'loadSession', 'presence'].includes(command) && !args?.sessionId) return null;
  return typeof args?.sessionId === 'string' && args.sessionId ? args.sessionId : undefined;
}

export function browserHttpResource(pathname, access = 'conversation') {
  if (['/present-body', '/tool-input', '/compaction-summary', '/local-file'].includes(pathname)) return 'conversation';
  if (pathname === '/' || pathname === '/index.html' || pathname === '/auth-check' ||
      pathname === BUNDLE_PATH || /^\/bulk\/[a-f0-9]{32}$/.test(pathname)) return 'application';
  if (staticAssetPath(pathname)) return 'application';
  // The account's profile image (core/plus/avatar.mjs serveAvatar; the version `?v=` is in the query, not the path).
  // The owner's remote window sees any face it already knows. A conversation window gets 'avatar': the host serves
  // only a uid on that workspace's organization roster (the same organization's people), never another org's face.
  if (avatarUid(pathname)) return access === 'remote' ? 'application' : 'avatar';
  if (access === 'remote') {
    if (pathname === '/file-preview') return 'conversation';
    if (/^\/computer-shot\/[0-9a-f]{32}\.jpg$/.test(pathname)) return 'application';
  }
  return null;
}

/** The uid of a profile image path (/plus-avatar/<uid>), or null. */
export function avatarUid(pathname) {
  return /^\/plus-avatar\/([A-Za-z0-9_-]{1,128})$/.exec(pathname)?.[1] ?? null;
}

/**
 * Whether a conversation window may see the face of `uid` (docs/specs/remote-relay.md). Only a person of the window's
 * own organization: the roster (core/plus/org-roles.mjs roleOf) of that workspace. A personal workspace has no roster.
 * An unreadable roster refuses (roleOf returns null).
 * @param {object} scope the browser scope
 * @param {string} uid
 * @param {(tenantId: string, uid: string) => Promise<string|null>} roleOf
 */
export async function avatarVisible(scope, uid, roleOf) {
  const tenant = scope ? browserWorkspaceKey(scope) : null;
  if (typeof tenant !== 'string' || !tenant || typeof uid !== 'string' || !uid) return false;
  try { return (await roleOf(tenant, uid)) != null; } catch { return false; }
}
