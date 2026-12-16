// browser.*: エージェントのブラウザー（PC の Chrome）への接続（docs/specs/web.md）。
// 引き継ぐ・戻す・止める（chromeTakeOver・chromeResume・chromeStop。core/chrome/control.mjs）は会話の窓ごとの操作で、画面とリモートの端末から呼ぶ（MCP・CLI には出さない。
// human-only は つに限るので write。エージェントが自分の窓を引き継ぐ・戻す意味は無い）。
// 状態を読む操作（chromeStatus）だけが AI・CLI にも出る。つなぐ・切る・確認を前に出すは、設定 › ブラウザーの画面の操作で、
// ホストの PC の画面だけから呼べる（エージェントがつなぐ道は core の接続の案内 chromeConnection.demand が持つ）。
// 引き継ぐ（chromeTakeOver）は by: 'device' でリモートの端末から操作する（窓は PC に見せず、端末の映像の箱の大きさでページを描き、映像のセッションで入力を送る）。
// ダウンロード（listDownloads・cancelDownload。docs/specs/web.md）: 会話の Chrome のウィンドウで始まったものの一覧は、エージェントも自分の会話の分を読める
// （pleiad_browser の list_downloads もここを通る）。止めるのは人だけで、画面とリモートの端末から呼ぶ。
// 許可（chromeConsent）・オンにしてつなぐ（chromeEnable）は、会話の接続のカードのボタン。人が押すので、画面とリモートの端末から呼べる（MCP・CLI には出さない）。
import { z } from 'zod';
import { agentT } from '../i18n.mjs';
import { defineOp, OpError } from './registry.mjs';
import { PROFILE_BROWSERS } from '../../web/chrome-profile-model.mjs';
import { browserAccessOf } from '../../web/operation-access.mjs';
import { DOWNLOAD_WAIT_MAX_SECONDS } from '../chrome/downloads.mjs';

const STATES = ['off', 'setup', 'consent', 'permission', 'denied', 'connected', 'unsupported'];
const stateShape = z.object({
  state: z.enum(STATES).describe('agent:ops.browser.chromeStatus.state'),
  reason: z.string().nullable().describe('agent:ops.browser.chromeStatus.reason'),
  dialog: z.boolean().describe('agent:ops.browser.chromeStatus.dialog'),
  product: z.string().nullable().describe('agent:ops.browser.chromeStatus.product'),
  assist: z.enum(['enabling', 'enable-failed', 'allowing', 'allow-failed']).nullable().optional().describe('agent:ops.browser.chromeStatus.assist'),
  enable: z.boolean().optional().describe('agent:ops.browser.chromeStatus.enable'),
});

/** Electron の無いホスト（ctx.chrome が無い）と、OS の層が使えない OS では、状態は unsupported、操作は UNSUPPORTED で断る */
const unavailable = (ctx) => { throw new OpError('UNSUPPORTED', agentT(ctx.locale, 'ops.errors.chromeUnsupported')); };
const chromeOf = (ctx) => ctx.chrome ?? unavailable(ctx);
const mustBeSupported = (ctx) => {
  const chrome = chromeOf(ctx);
  if (chrome.status().state === 'unsupported') unavailable(ctx);
  return chrome;
};

const controlShape = z.object({
  sessionId: z.string().describe('agent:ops.browser.chromeControl.sessionId'),
  state: z.enum(['running', 'idle', 'stopped', 'paused']).describe('agent:ops.browser.chromeControl.state'),
  since: z.number().nullable().describe('agent:ops.browser.chromeControl.since'),
  error: z.string().nullable().describe('agent:ops.browser.chromeControl.error'),
  by: z.enum(['pc', 'device']).nullable().describe('agent:ops.browser.chromeControl.by'),
});
const sessionIdShape = z.string().min(1).max(200).describe('agent:ops.browser.chromeControl.sessionId');
const controlInput = z.object({ sessionId: sessionIdShape });
const windowIdShape = z.number().int().describe('agent:ops.browser.chromePinWindow.windowId');
const takeOverInput = z.object({
  sessionId: sessionIdShape,
  by: z.enum(['pc', 'device', 'screen']).optional().describe('agent:ops.browser.chromeTakeOver.by'),
  width: z.number().positive().max(10000).optional().describe('agent:ops.browser.chromeTakeOver.width'),
  height: z.number().positive().max(10000).optional().describe('agent:ops.browser.chromeTakeOver.height'),
  scale: z.number().positive().max(10).optional().describe('agent:ops.browser.chromeTakeOver.scale'),
  fromPc: z.boolean().optional().describe('agent:ops.browser.chromeTakeOver.fromPc'),
  tabId: z.string().min(1).max(200).optional().describe('agent:ops.browser.chromeTakeOver.tabId'),
});
/** 会話の窓の操作（引き継ぐ・戻す・止める）。Chrome の層が使えなければ UNSUPPORTED、引き継げる窓が無ければ NO_WINDOW */
const controlOf = (ctx) => {
  const control = ctx.chromeControl;
  if (!control || ctx.chrome?.status().state === 'unsupported') unavailable(ctx);
  return control;
};
async function controlRun(ctx, action, sessionId, options) {
  try { return await controlOf(ctx)[action](sessionId, options); }
  catch (error) {
    if (error?.code === 'NO_WINDOW') throw new OpError('NO_WINDOW', agentT(ctx.locale, 'ops.errors.chromeNoWindow'));
    if (error?.code === 'INVALID') throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.chromeDeviceSize'));
    throw error;
  }
}

/** ブラウザーの操作が「使用しない」（設定 › ブラウザー。docs/specs/host.md）なら、エージェントのブラウザーの操作を断る（人の画面の操作は通す） */
async function refuseWhenOff(ctx) {
  if (ctx.principal.by !== 'agent') return;
  if (browserAccessOf((await ctx.prefs?.()) ?? {}) === 'off') throw new OpError('BROWSER_OFF', agentT(ctx.locale, 'browserBridge.off'));
}

const PROFILE_BUSY = ['operating', 'waiting', 'human'];
const profileRefShape = z.object({ browser: z.string(), dir: z.string() });
const profileListShape = z.object({
  profiles: z.array(z.object({ browser: z.string(), dir: z.string(), name: z.string(), note: z.string(), allowed: z.boolean().optional() })).describe('agent:ops.browser.listProfiles.profiles'),
  current: profileRefShape.nullable().describe('agent:ops.browser.listProfiles.current'),
  busy: z.enum(PROFILE_BUSY).nullable().describe('agent:ops.browser.listProfiles.busy'),
});
/** プロフィールの本体（Chrome の層が無いホストは UNSUPPORTED） */
const profilesOf = (ctx) => (ctx.chromeProfiles && ctx.chrome?.status().state !== 'unsupported' ? ctx.chromeProfiles : unavailable(ctx));
/** 対象の会話。エージェントは省けば自分の会話で、ほかの会話は指せない。画面は省けない（一覧だけは会話なしで読める） */
function profileSession(ctx, given, { optional = false } = {}) {
  const own = ctx.actor?.sessionId ?? null;
  if (ctx.principal.by === 'agent') {
    if (given && given !== own) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.chromeProfileOwnSession'));
    if (!own && !optional) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
    return own;
  }
  if (!given && !optional) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  return given ?? null;
}
function profileError(ctx, error) {
  // i18n-dynamic: agent:ops.errors.chromeProfileBusy.
  if (error?.code === 'BUSY') return new OpError('BUSY', agentT(ctx.locale, `ops.errors.chromeProfileBusy.${error.detail?.reason}`), { reason: error.detail?.reason });
  if (error?.code === 'NOT_FOUND') return new OpError('PROFILE_NOT_FOUND', agentT(ctx.locale, 'ops.errors.chromeProfileNotFound', { profile: error.detail?.profile ?? '' }));
  if (error?.code === 'AMBIGUOUS') return new OpError('INVALID', agentT(ctx.locale, 'ops.errors.chromeProfileAmbiguous', { profile: error.detail?.profile ?? '' }));
  if (error?.code === 'NOT_ALLOWED') return new OpError('PROFILE_NOT_ALLOWED', agentT(ctx.locale, 'ops.errors.chromeProfileNotAllowed', { profile: error.detail?.profile ?? '' }));
  return error;
}

const DOWNLOAD_STATES = ['downloading', 'completed', 'canceled', 'failed', 'unknown'];
const downloadListShape = z.object({
  downloads: z.array(z.object({
    id: z.string(), state: z.enum(DOWNLOAD_STATES), name: z.string(), receivedBytes: z.number(), totalBytes: z.number(),
    path: z.string().optional(), pageUrl: z.string(), startedAt: z.string(),
  })).describe('agent:ops.browser.listDownloads.downloads'),
});
/** ダウンロードの記録（中継のあるホストだけ。無ければ UNSUPPORTED） */
const downloadsOf = (ctx) => (ctx.chrome?.downloads && ctx.chrome.status().state !== 'unsupported' ? ctx.chrome.downloads : unavailable(ctx));
/** 対象の会話。エージェントは自分の会話だけ（省けば自分の会話）。画面は会話を指定する */
function downloadSession(ctx, given) {
  const own = ctx.actor?.sessionId ?? null;
  if (ctx.principal.by === 'agent' && given && given !== own) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.chromeDownloadOwnSession'));
  const id = ctx.principal.by === 'agent' ? own : given;
  if (!id) throw new OpError('INVALID', agentT(ctx.locale, 'ops.errors.sessionRequired'));
  return id;
}

export const browserOps = [
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeNavigate',
    summary: 'agent:ops.browser.chromeNavigate.summary',
    risk: 'write',
    riskReason: 'Navigation from the conversation address bar is a human action; it is unavailable on agent surfaces',
    input: z.object({
      sessionId: sessionIdShape,
      targetId: z.string().min(1).max(200).optional().describe('agent:ops.browser.chromePinWindow.tabId'),
      action: z.enum(['navigate', 'new', 'back', 'forward', 'reload', 'close', 'view', 'tree']).default('navigate').describe('agent:ops.browser.chromeNavigate.action'),
      input: z.string().max(8192).optional().describe('agent:ops.browser.chromeNavigate.input'),
      view: z.enum(['preview', 'source']).optional().describe('agent:ops.browser.chromeNavigate.view'),
    }),
    output: z.object({ targetId:z.string().nullable().optional() }),
    surfaces: { ui:true, mcp:false, cli:false },
    legacyCommand: 'chromeNavigate',
    handler: (ctx, args) => {
      if (ctx.principal.by !== 'human') throw new OpError('NEEDS_UI', agentT(ctx.locale, 'ops.errors.NEEDS_UI', { id: ctx.op?.id ?? 'browser' }));
      if (!ctx.chromeNavigate) unavailable(ctx);
      return ctx.chromeNavigate(args);
    },
  }),
  defineOp({
    whenStopped: 'background',
    id: 'browser.chromeStatus',
    summary: 'agent:ops.browser.chromeStatus.summary',
    risk: 'read',
    input: z.object({}),
    output: stateShape,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['browser', 'status'] } },
    legacyCommand: 'chromeStatus',
    handler: (ctx) => ctx.chrome?.status() ?? { state: 'unsupported', reason: 'no-desktop', dialog: false, product: null },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeConnect',
    summary: 'agent:ops.browser.chromeConnect.summary',
    risk: 'write',
    riskReason: 'Starts the connection to the Chrome on this PC; Chrome itself asks the user to allow it, and only the host PC\'s settings screen can call it (not on MCP or CLI)',
    input: z.object({}),
    output: stateShape,
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    legacyCommand: 'chromeConnect',
    handler: async (ctx) => mustBeSupported(ctx).connect(),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeDisconnect',
    summary: 'agent:ops.browser.chromeDisconnect.summary',
    risk: 'write',
    riskReason: 'Closes the connection to Chrome (or stops waiting for it) and closes the permission prompt it opened; it never grants anything. Only the host PC\'s settings screen can call it',
    input: z.object({}),
    output: stateShape,
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    legacyCommand: 'chromeDisconnect',
    handler: (ctx) => mustBeSupported(ctx).disconnect(),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeRaiseDialog',
    summary: 'agent:ops.browser.chromeRaiseDialog.summary',
    risk: 'write',
    riskReason: 'Brings Chrome\'s permission prompt to the front so the user can see it; it does not answer it. Only the host PC\'s settings screen can call it',
    input: z.object({}),
    output: z.object({ raised: z.boolean(), method: z.string() }),
    surfaces: { ui: true, mcp: false, cli: false },
    hostScreenOnly: true,
    legacyCommand: 'chromeRaiseDialog',
    handler: (ctx) => mustBeSupported(ctx).raiseDialog(),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeConsent',
    summary: 'agent:ops.browser.chromeConsent.summary',
    risk: 'write',
    riskReason: 'The human allows the agent to connect to the Chrome on this PC from the connection card; Pleiad then answers Chrome\'s own prompt for that connection only. Screen and remote devices only (not on MCP or CLI)',
    input: z.object({}),
    output: stateShape,
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeConsent',
    handler: (ctx) => { const chrome = mustBeSupported(ctx); chrome.consent(); return chrome.status(); },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeEnable',
    summary: 'agent:ops.browser.chromeEnable.summary',
    risk: 'write',
    riskReason: 'The human asks Pleiad to turn on remote debugging in the Chrome on this PC (chrome://inspect) and connect; Chrome still keeps its own switch, and Pleiad never turns it on without this press, in any approval mode. Screen and remote devices only (not on MCP or CLI)',
    input: z.object({}),
    output: z.object({ ok: z.boolean(), reason: z.string().nullable() }),
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeEnable',
    handler: async (ctx) => { const result = await mustBeSupported(ctx).enable(); return { ok: result?.ok === true, reason: result?.ok === true ? null : String(result?.reason ?? 'failed') }; },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeTakeOver',
    summary: 'agent:ops.browser.chromeTakeOver.summary',
    risk: 'write',
    riskReason: 'With by: pc, shows the Chrome window of the conversation to the user and pauses the browser commands of the agent until it is handed back; with by: device or screen, keeps the window hidden and makes only one tab the person operates, without pausing the agent on its other tabs. It never grants anything or touches the user own windows. Screen and remote devices only (not on MCP or CLI)',
    input: takeOverInput,
    output: controlShape,
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeTakeOver',
    handler: (ctx, { sessionId, by, width, height, scale, fromPc, tabId }) => controlRun(ctx, 'takeOver', sessionId, by === 'device' ? { by, width, height, scale, ...(fromPc === true ? { fromPc: true } : {}) } : by === 'screen' ? { by, width, height, scale, tabId } : { by: 'pc' }),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeResume',
    summary: 'agent:ops.browser.chromeResume.summary',
    risk: 'write',
    riskReason: 'Hides the Chrome window of the conversation again and lets the browser commands of the agent through; it only ends a pause the user started. Screen and remote devices only (not on MCP or CLI)',
    input: controlInput,
    output: controlShape,
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeResume',
    handler: (ctx, { sessionId }) => controlRun(ctx, 'resume', sessionId),
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'browser.chromeStop',
    summary: 'agent:ops.browser.chromeStop.summary',
    risk: 'write',
    riskReason: 'Closes the connection of the agent to its Chrome window and refuses reconnecting until the next message from the user; stopping is always safe. Screen and remote devices only (not on MCP or CLI)',
    input: controlInput,
    output: controlShape,
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeStop',
    handler: (ctx, { sessionId }) => controlRun(ctx, 'stop', sessionId),
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromeCloseWindow',
    summary: 'agent:ops.browser.chromeCloseWindow.summary',
    risk: 'write',
    riskReason: 'Closes only the dedicated Chrome windows of this conversation (one of them when windowId is given) and records the last image of the last one. Screen and remote devices only (not on MCP or CLI)',
    input: z.object({ sessionId: sessionIdShape, windowId: windowIdShape.optional().describe('agent:ops.browser.chromeCloseWindow.windowId') }),
    output: z.object({ closed: z.boolean(), failed: z.boolean().optional() }),
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromeCloseWindow',
    handler: async (ctx, { sessionId, windowId }) => {
      const chrome = mustBeSupported(ctx);
      if (!chrome.closeWindow) unavailable(ctx);
      return chrome.closeWindow(sessionId, windowId ?? null);
    },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.chromePinWindow',
    summary: 'agent:ops.browser.chromePinWindow.summary',
    risk: 'write',
    riskReason: 'Chooses which of the Chrome windows or tabs of the conversation the video in the right panel shows (null follows the tab the agent used last); it only changes what the person sees and never touches the agent or the windows. Screen and remote devices only (not on MCP or CLI)',
    input: z.object({ sessionId: sessionIdShape, windowId: windowIdShape.nullable().describe('agent:ops.browser.chromePinWindow.windowId'),
      tabId: z.string().min(1).max(200).nullable().optional().describe('agent:ops.browser.chromePinWindow.tabId') }),
    output: z.object({ pinnedWindowId: z.number().nullable(), pinnedTabId: z.string().nullable().optional(),
      state: z.object({ sequence:z.number().int().positive(), tabId:z.string().nullable() }).passthrough().optional() }),
    surfaces: { ui: true, mcp: false, cli: false },
    legacyCommand: 'chromePinWindow',
    handler: async (ctx, { sessionId, windowId, tabId }) => {
      const chrome = mustBeSupported(ctx);
      if (!chrome.pinWindow) unavailable(ctx);
      try { return await chrome.pinWindow(sessionId, windowId, tabId ?? null); }
      catch (error) {
        const code = String(error?.message ?? '');
        if (code === 'not-watching' || code === 'no-window' || code === 'no-tab' || code === 'operating') throw new OpError('INVALID', agentT(ctx.locale, `ops.errors.chromePin.${code === 'not-watching' ? 'notWatching' : code === 'operating' ? 'operating' : 'noWindow'}`));
        throw error;
      }
    },
  }),
  defineOp({
    whenStopped: 'unavailable',
    paging: { fixed: 'Current desktop window picker snapshot' },
    id: 'browser.chromeWindows',
    summary: 'agent:ops.browser.chromeWindows.summary',
    risk: 'read',
    input: controlInput,
    output: z.array(z.object({ sessionId: z.string(), taskId: z.string().nullable(), title: z.string().nullable(), windows: z.number(), profile: profileRefShape.nullable(), profileName: z.string().nullable(), state: z.string(), waiting: z.boolean().optional() })),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: (ctx, { sessionId }) => mustBeSupported(ctx).windows(sessionId),
  }),
  // Chrome のプロフィール（第 10 段。docs/specs/web.md）。本体は core/chrome/profile-choice.mjs（pleiad_browser の list_browser_profiles・use_browser_profile もここを通る）。
  // 画面・端末は会話を指定して、エージェントは自分の会話だけ。名前は で残した browser.listProfiles・browser.useProfile
  defineOp({
    whenStopped: 'unavailable',
    id: 'browser.listProfiles',
    summary: 'agent:ops.browser.listProfiles.summary',
    risk: 'read',
    input: z.object({ sessionId: sessionIdShape.optional(), all: z.boolean().optional().describe('agent:ops.browser.listProfiles.all') }),
    output: profileListShape,
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['browser', 'profiles'] } },
    handler: async (ctx, { sessionId, all }) => {
      const choice = profilesOf(ctx);
      await refuseWhenOff(ctx);
      return choice.list({ sessionId: profileSession(ctx, sessionId, { optional: true }), by: ctx.principal.by, all: all === true });
    },
  }),
  defineOp({
    whenStopped: 'wake',
    id: 'browser.useProfile',
    summary: 'agent:ops.browser.useProfile.summary',
    risk: 'write',
    riskReason: 'Picks which existing Chrome profile the next windows of this conversation open in; open windows stay, site permissions are kept per profile, and nothing is copied between profiles. Allowed from read-only conversations too',
    modeGate: false,
    input: z.object({
      sessionId: sessionIdShape.optional(),
      browser: z.enum(PROFILE_BROWSERS).optional().describe('agent:ops.browser.useProfile.browser'),
      profile: z.string().min(1).max(200).describe('agent:ops.browser.useProfile.profile'),
    }),
    output: z.object({ browser: z.string(), dir: z.string(), name: z.string(), changed: z.boolean() }),
    surfaces: { ui: true, mcp: 'catalog', cli: { path: ['browser', 'use-profile'], positional: ['profile'] } },
    handler: async (ctx, { sessionId, browser, profile }) => {
      const choice = profilesOf(ctx);
      await refuseWhenOff(ctx);
      const id = profileSession(ctx, sessionId);
      try { return await choice.use({ sessionId: id, browser: browser ?? null, profile, by: ctx.principal.by }); }
      catch (error) { throw profileError(ctx, error); }
    },
  }),
  // 会話の Chrome のウィンドウで始まったダウンロード（docs/specs/web.md）。本体は core/chrome/downloads.mjs
  defineOp({
    whenStopped: 'background',
    id: 'browser.listDownloads',
    summary: 'agent:ops.browser.listDownloads.summary',
    risk: 'read',
    input: z.object({
      sessionId: sessionIdShape.optional(),
      wait: z.number().min(0).max(DOWNLOAD_WAIT_MAX_SECONDS).optional().describe('agent:ops.browser.listDownloads.wait'),
    }),
    output: downloadListShape,
    surfaces: { ui: true, mcp: 'catalog', cli: false },
    handler: async (ctx, { sessionId, wait }) => {
      const downloads = downloadsOf(ctx);
      await refuseWhenOff(ctx);
      const id = downloadSession(ctx, sessionId);
      // ctx.signal: pleiad_browser の list_downloads が渡す、ターンの中断の合図（人の「止める」で待ちを外す）
      if (wait) await downloads.wait(id, wait, ctx.signal ?? null);
      return { downloads: downloads.list(id) };
    },
  }),
  defineOp({
    whenStopped: 'unavailable',
    id: 'browser.cancelDownload',
    summary: 'agent:ops.browser.cancelDownload.summary',
    risk: 'write',
    riskReason: 'Stops one download in progress that started in the Chrome window of this conversation; Chrome discards the partial file, and nothing already saved is touched. The person presses it in the downloads list. Screen and remote devices only (not on MCP or CLI)',
    input: z.object({ sessionId: sessionIdShape, id: z.string().min(1).max(200).describe('agent:ops.browser.cancelDownload.id') }),
    output: z.object({ stopped: z.boolean() }),
    surfaces: { ui: true, mcp: false, cli: false },
    handler: async (ctx, { sessionId, id }) => ({ stopped: (await downloadsOf(ctx).stop(sessionId, id))?.stopped === true }),
  }),
];
