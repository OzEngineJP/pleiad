// bot の会話の作り方・人格の文・触れてよいフォルダーの渡し方（S2）。SDK も DOM も import しない。
//
//   botInstructions(bot, locale)          … 人格の文。各バックエンドの指示の最後に足す。**決定的**（時刻・件数・順序の揺れを入れない）。
//                                            同じ bot・同じ言語なら毎ターン同じバイト列。人格・名前・アイコンを直したときだけ変わる
//   folderPlan(bot, modeEntry, cwd)       … フォルダーの渡し方（下）
//   botTurnSetup(...)                     … ターンの組み立てに足す { botInstructions, folders }（bots-host の turnExtras が使う）
//   createBotSessions({ host, now })      … bot の会話を作る。委譲の prepare（core/server.mjs）と同じ手順
//
// アカウント: bot の `account`（'' = ログイン中）を会話の記録の claudeAccount（名前は歴史的。どのエージェントの id も入る）に写す。
//   写すのは capabilities.accounts を持つ backend の会話だけ（Antigravity の会話には付けない）。使えなくなったアカウント（消した・資格情報が無い）
//   でも写し、ターンの始め（server の accountResolve）で止める（黙ってログイン中のアカウントで走らせない。入力欄で選んだアカウントと同じ）。
//   Codex・OpenCode（accounts: 'agent'）の送った会話は、ネイティブの会話がアカウントごとなので、claudeAccount を直に替えず次のターンの予約
//   （host.reserveAccount。入力欄でアカウントを替えたのと同じ）にする。スレッドごとの上書きは無い
//
// 互換の接続先: bot の `endpoint`（'' = 公式）を会話の記録の compatEndpoint に写す（capabilities.compatEndpoints を持つ backend の会話だけ）。
//   ターンの始め（server の prepareTurn）が compatEndpoint を引くので、会話・ルーティン・学習・委譲の子（親の接続先を継ぐ）は同じ接続先で走る。
//   選んでいる間はアカウントを使わない（接続先のキーで送る）ので、アカウントの写しは触らない。消した・確認に失敗した接続先でも写し、ターンの始めで止める
//   （黙って公式で走らせない）。モデル・エフォートは接続先の語彙で決める（モデルは形だけ・段は接続先の行）
//
// フォルダー: bot の `folders`（先頭が既定の作業場所）を、バックエンドごとに次のように渡す。
//   Claude        cwd 以外の全部を Agent SDK の additionalDirectories。ro は readOnlyRoots にして、Edit（Write・NotebookEdit を含む）の deny ルールで書き換えを断る
//                 （acceptEdits は cwd と追加フォルダーの編集を聞かずに通すため）。シェルの rm・mv・sed などは断れない（acceptEdits の自動承認の対象）
//   Codex         rw のうち cwd 以外を turn/start の sandboxPolicy.workspaceWrite.writableRoots（ro は書き込みに入れないだけ。cwd そのものは sandbox が常に書ける）
//   Antigravity   cwd 以外の全部を --add-dir（ワークスペースに見せるだけ。書き込みは範囲を限れない）
//   書き込みの範囲を限れないモード（modes() の scope が full。Claude の Bypass・Codex の Bypass・Antigravity の yolo）では、
//   フォルダーの選択は無効で「すべてのフォルダー」（all: true。・計画 §7.2-2）。Codex の full は sandbox で書き込みを
//   作業場所に限るので scope が workspace のまま、選択は有効
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { agentT } from '../i18n.mjs';
import { modePosition, scopeRank, cautiousMode, defaultMode, modeFor } from '../modes.mjs';
import { workPlace } from '../../web/work-place.mjs';
import { folderKey, BotStoreError } from './store.mjs';
import { botCandidateContext, botCandidates, botRoutingSettings, resolveBotRoutingMode } from './routing.mjs';

/** bot の会話が走る候補（切り替え先の候補、無ければ先頭の候補）に選んである自動圧縮の線。組み込みの bot・選んでいなければ null */
function botSessionContext(bot, candidate = null) {
  if (bot.plain || !bot.routing) return null;
  const settings = botRoutingSettings(bot);
  return botCandidateContext(settings, candidate ?? botCandidates(settings)[0]);
}
import { WORK_NOTES_VERSION } from '../brain/inner.mjs';
import { isThreadOrDmConversation, isChannelThreadConversation } from '../channels/types.mjs';
import { storedWorkspace } from '../../web/workspace-key.mjs';

/**
 * bot の名前・本人の人格・操作の要点。区切りは空行 1 つ、末尾の改行なし。
 * session … 会話の sidecar（bot）。予約（brain.wakeAdd）を作れない会話（スレッドの無い試し実行・心拍など。isThreadOrDmConversation）には予約の案内を入れない（#237）。
 *   ルーティンが立てたスレッドの会話は、人が立てたスレッドと同じに案内する。省くと案内を入れる
 * origin … 今のサーバーの住所（http://127.0.0.1:7420 など）。投稿へのリンクの案内に埋める。無ければ（取れないとき）その 1 行ごと出さない。
 *   同じサーバー（住所）の間は毎ターン同じバイト列のまま。住所が変わる（再起動でポートが替わる）ときだけ変わる
 */
export function botInstructions(bot, locale, { session, origin = null } = {}) {
  const persona = bot?.plain ? '' : String(bot?.persona ?? '').replace(/\r\n/g, '\n').trim();
  return [
    // 組み込みの bot（bot なし）は名前・人格を持たない。チャンネルのスレッドで人と直接話すエージェントとして書く
    bot?.plain ? agentT(locale, 'guide.bot.plainHeading') : agentT(locale, 'guide.bot.heading', { icon: bot?.icon ?? '', name: bot?.name ?? '' }),
    persona || null,
    // 組み込みの bot（bot なし）は記憶・予約を持たない（memory.write・brain.* を断る）。道具の文もそれを書かない
    bot?.plain ? agentT(locale, 'guide.bot.plainTools') : agentT(locale, 'guide.bot.tools'),
    // @ の無い人の投稿は、スレッドのほかの bot にも聞こえた投稿として届く。答えるかは bot が決める
    agentT(locale, 'guide.bot.heard'),
    // 黙るときの書き方: 文章なしか、印 [[no-reply]] だけ。印・括弧だけの一言は投稿しない（core/bots/silence.mjs）
    agentT(locale, 'guide.bot.silent'),
    // 自分の投稿へのリアクションは reaction の包みで届き、人のリアクションは絵文字・投稿の中身によらず起こす（返すか黙るかは bot が決める。bot・AI のものは起こさず次に渡す）
    agentT(locale, 'guide.bot.reaction'),
    // 前に届いた投稿を直した・消したことは edited / deleted の包みで、次に届けるときにまとめて伝える（それだけでは起こさない）
    agentT(locale, 'guide.bot.changed'),
    // 前の投稿を人に見てほしいときのリンク。住所（origin）は Pleiad が今のサーバーのもので埋める（AI に推測させない）。取れないとき・投稿の無い会話（心拍・学習など）では出さない
    origin && !(session != null && !isThreadOrDmConversation(session)) ? agentT(locale, 'guide.bot.msgLink', { origin }) : null,
    // 後で起きるのは会話の中のタイマーではなく Pleiad の予約（brain.wakeAdd）。会話の中のタイマーはターンが止まっている間は鳴らない
    bot?.plain || (session != null && !isThreadOrDmConversation(session)) ? null : agentT(locale, 'guide.bot.wake'),
    // 同じ bot がほかのスレッドでも同じ共有リポジトリの main を使う。作業途中のコミットは main に積まず、worktree で進める
    agentT(locale, 'guide.bot.mainWip'),
  ].filter(Boolean).join('\n\n');
}

/** 心拍の安いモデル（隠れた会話）の指示。人格は入れる（独り言の口調のもと）。投稿・道具の使い方は書かない（使わせない） */
export function pulseInstructions(bot, locale) {
  const persona = String(bot?.persona ?? '').replace(/\r\n/g, '\n').trim();
  return [agentT(locale, 'guide.pulse.heading', { icon: bot?.icon ?? '', name: bot?.name ?? '' }), persona || null, agentT(locale, 'guide.pulse.rules')].filter(Boolean).join('\n\n');
}

/** そのモードが書き込みの範囲を限れないか（フォルダーを「すべて」と見せるモード）。modes() の 1 エントリで見る */
export const unrestrictedMode = (modeEntry) => scopeRank(modePosition(modeEntry).scope) >= scopeRank('full');

export async function realDirectory(cwd) {
  if (typeof cwd !== 'string' || /[\r\n\0]/.test(cwd) || !path.isAbsolute(cwd) || (process.platform === 'win32' && path.parse(cwd).root.length < 3)) return null;
  try {
    const real = await fs.realpath(cwd);
    return (await fs.stat(real)).isDirectory() ? real : null;
  } catch { return null; }
}

export async function threadCwdAllowed(bot, cwd, modeEntry) {
  const folders = await Promise.all((bot.folders ?? []).map(async f => ({ ...f, path: await realDirectory(f.path) })));
  return workPlace({ folders, channelCwd: cwd, unrestricted: unrestrictedMode(modeEntry) }).uses === 'channel';
}

/**
 * フォルダーの渡し方。cwd はこのターンの作業場所（無ければ先頭のフォルダー）。
 * 返り: { all, additionalDirectories, writableRoots, readOnlyRoots }。all のときも additionalDirectories は返す（Antigravity が使う）。
 * writableRoots は all でないときの rw（cwd 以外）。Codex の sandbox が使う。readOnlyRoots は all でないときの ro（cwd 自身を含む）。Claude が編集を断るのに使う
 */
export function folderPlan(bot, modeEntry, cwd = null) {
  const folders = bot?.folders ?? [];
  const base = cwd ?? folders[0]?.path ?? null;
  const baseKey = base ? folderKey(base) : null;
  const others = folders.filter((f) => folderKey(f.path) !== baseKey);
  const all = unrestrictedMode(modeEntry);
  return {
    all,
    additionalDirectories: others.map((f) => f.path),
    writableRoots: all ? [] : others.filter((f) => f.access === 'rw').map((f) => f.path),
    readOnlyRoots: all ? [] : folders.filter((f) => f.access === 'ro').map((f) => f.path),
  };
}

/**
 * 作業場所を決める: チャンネルの cwd が bot のフォルダーの中ならそれ（すべてのモードでは bot のフォルダーに限らない）、無ければ先頭のフォルダー、それも無ければホーム。
 * 判定は web/work-place.mjs の workPlace 1 つ（チャンネルの設定の「各 bot の動く場所」・スレッドの返信先の推定も同じものを使う）
 */
export function pickCwd(bot, channel, modeEntry) {
  return workPlace({ folders: bot?.folders, channelCwd: channel?.cwd, unrestricted: unrestrictedMode(modeEntry), home: os.homedir() }).cwd;
}

// 承認モードの決め方（cautiousMode・defaultMode・modeFor）は core/modes.mjs の 1 つ（経路ごとに違う結果にならないように）
export { cautiousMode, defaultMode, modeFor };

const clip = (s, n) => { const a = [...String(s ?? '').replace(/\s+/g, ' ').trim()]; return a.length > n ? `${a.slice(0, n).join('')}…` : a.join(''); };

/** その backend の会話に bot のアカウントを写すか（アカウントを選べる backend だけ。capabilities.accounts は 'token' | 'agent' | false） */
const takesAccount = (backend) => Boolean(backend?.capabilities?.accounts);
/** その backend の会話に bot の互換の接続先を写すか（接続先を選べる backend だけ。capabilities.compatEndpoints） */
const takesEndpoint = (backend) => Boolean(backend?.capabilities?.compatEndpoints);

/** 会話の題。通知・承認カードに出る名前: 「🦉 Owl · #checkout-perf › <根の投稿の頭>」（DM は「🦉 Owl」、DM のスレッドは「🦉 Owl › <根の投稿の頭>」） */
export function sessionTitle(bot, channel, rootText) {
  const who = bot.icon ? `${bot.icon} ${bot.name}` : bot.name;
  if (!channel) return who;
  const head = clip(rootText, 40);
  if (channel.kind === 'dm') return head ? `${who} › ${head}` : who;   // DM の会話は題が bot の名前だけ。DM のスレッドの会話は根の投稿の頭を付けて見分ける
  return `${who} · #${channel.name}${head ? ` › ${head}` : ''}`;
}

/**
 * bot の会話を作る。host は createBotHost の道具（store・createConversation・getBackend・resolveModel・resolveEffort・currentLocale）。
 *   create({ bot, channel, threadId, kind, routineId?, rootText? }) → { sessionId, backend, model, effort, cwd, mode }
 *     kind: 'thread' | 'dm' | 'routine' | 'learner'。channel は Channel（DM・スレッド。learner は null でよい）
 *     作るのは会話と sidecar（`bot`）だけ。ThreadState.sessions[botId]・Bot.dmSessionId への登録は呼び出し側（dispatch・bots service）
 *   sync(sessionId, bot) … bot の変更（承認モード・モデル・エフォート・アカウント）を既存の会話へ反映する（承認モードは人が bots.setMode で、
 *                          アカウントは bots.setAccount で決めたものに揃える。アカウントは DM・スレッド・ルーティン・心拍のどの会話も揃える）
 */
export function createBotSessions({ host, now = Date.now } = {}) {
  const lang = () => host.currentLocale?.() ?? 'ja';

  async function resolve(bot, channel, cwdHint, backendHint = null) {
    // backendHint: 会話を作るときに選んだ backend（組み込みの bot だけ）
    const base = host.getBackend((bot.plain && backendHint) || bot.backend);
    if (!base) throw new Error(agentT(lang(), 'delegation.backendDisabled'));
    // 互換の接続先を選んでいれば、モデル・エフォートは接続先の語彙で決める（アカウントの一覧は引かない）
    const endpoint = !bot.plain && takesEndpoint(base) ? bot.endpoint ?? '' : '';
    const row = endpoint && typeof host.endpointRow === 'function' ? await host.endpointRow(endpoint) : null;
    // bot のアカウントの一覧で、モデル・エフォートを決める。アカウントを引けない（消した等）ときは、ログイン中の一覧へ落とさず、
    // host.accountBackend が使えないバックエンドを返す（下の resolveModel が引けなかった理由で断る。会話は作らない）
    const backend = !bot.plain && !endpoint && takesAccount(base) && bot.account && typeof host.accountBackend === 'function'
      ? await host.accountBackend(base, bot.account)
      : base;
    const modes = backend.modes();
    const mode = modeFor(modes, bot.mode);
    const cwd = cwdHint ?? pickCwd(bot, channel, modes[mode]);
    const model = await host.resolveModel(null, bot.model || undefined, backend, cwd, endpoint);
    const effort = await host.resolveEffort(null, bot.effort || undefined, backend, model, cwd, row);
    return { backend, mode, cwd, model, effort, endpoint };
  }

  return {
    async create({ bot, channel = null, threadId = null, kind, routineId, rootText = '', cwd: cwdHint = null, backend: backendHint = null, selection }) {
      // 控え（bots.workspaces.json）が読めず、この bot がどのワークスペースのものか分からないときは会話を作らない。
      // 作ると workspaceId の無い会話になり、組織の bot の会話が個人のワークスペースの払いになる。plain は起きた部屋の持ち主を写すので対象外
      if (bot.plain !== true && bot.workspaceUnavailable === true) {
        throw new BotStoreError('BOT_WORKSPACE_UNAVAILABLE', `the workspace of this bot is unavailable, so no conversation is created: ${bot.id}`, { id: bot.id });
      }
      const target = selection?.target;
      const { backend, mode, cwd, model, effort, endpoint } = target
        ? { ...target, cwd: cwdHint ?? pickCwd(bot, channel, target.backend.modes()[target.mode]) }
        : await resolve(bot, channel, cwdHint, backendHint);
      // bot の会話は bot のワークスペースに属する（個人の bot は付けない）。組み込みの plain は「どのワークスペースにも居る」ので、
      // 起きた部屋の持ち主を写す（ルーティンの所の決め方 core/routines/workspace.mjs と同じ。部屋が無ければ個人）
      const workspaceId = storedWorkspace(bot.plain === true ? channel?.workspaceId : bot.workspaceId);
      const info = { title: sessionTitle(bot, channel, rootText), cwd, createdAt: now(), lastModified: now(),
        ...(workspaceId ? { workspaceId } : {}) };
      const sessionId = await host.createConversation(backend, info);
      const sidecar = {
        botId: bot.id, kind, channelId: channel?.id ?? null, threadId: threadId ?? null,
        ...(routineId ? { routineId } : {}), ...(selection?.candidate ? { routingCandidate: selection.candidate } : {}),
        memRev: 0, snapshotDue: true, delivered: [], postCursor: null, workNotesVersion: WORK_NOTES_VERSION,
      };
      try {
        const { store } = host;
        await store.setMeta(sessionId, { ...info, backend: backend.id, unsent: true });
        await store.setMode(sessionId, mode); await store.setModel(sessionId, model);
        await store.setSessionData(sessionId, 'effort', effort);
        const limit = botSessionContext(bot, selection?.candidate);
        if (limit) await store.setSessionData(sessionId, 'contextLimit', limit, { durable: true });
        await store.setSessionData(sessionId, 'agentLocale', lang());
        const account = target ? target.account : bot.account;
        if (takesAccount(backend) && account) await store.setSessionData(sessionId, 'claudeAccount', account);
        if (endpoint) await store.setSessionData(sessionId, 'compatEndpoint', endpoint);
        await store.setSessionData(sessionId, 'bot', sidecar, { durable: true });
      } catch (e) {
        // 作りかけの会話を残さない（委譲の prepare と同じ片付け）
        const dropUnsent = host.deleteUnsent ?? (await import('../conversations.mjs')).deleteUnsentConversation;
        await dropUnsent(sessionId).catch(() => {});
        await host.store.removeSession(sessionId).catch(() => {});
        throw e;
      }
      return { sessionId, backend: backend.id, model, effort, cwd, mode };
    },

    async retarget(sessionId, { candidate, target, bot = null }) {
      const meta = await host.store.get(sessionId);
      await host.store.setMode(sessionId, target.mode);
      await host.store.setModel(sessionId, target.model);
      await host.store.setSessionData(sessionId, 'effort', target.effort);
      if (bot) {
        const limit = botSessionContext(bot, candidate);
        if ((meta.contextLimit ?? null) !== limit) await host.store.setSessionData(sessionId, 'contextLimit', limit, { durable: true });
      }
      await host.store.setSessionData(sessionId, 'bot', { ...meta.bot, routingCandidate: candidate }, { durable: true });
    },

    async sync(sessionId, bot) {
      if (bot.plain) return false;   // 組み込みの bot の会話の設定は、スレッドごとに人が選んだもの（bot の既定を持たない）
      const base = host.getBackend(bot.backend);
      const meta = await host.store.get(sessionId);
      // 候補ごとの自動圧縮の線は、切り替え先の候補の会話にも揃える（次のターンから効く）
      const limit = botSessionContext(bot, meta.bot?.routingCandidate);
      if ((meta.contextLimit ?? null) !== limit) await host.store.setSessionData(sessionId, 'contextLimit', limit, { durable: true });
      if (botCandidates(botRoutingSettings(bot)).slice(1).includes(meta.bot?.routingCandidate)) {
        const mode = resolveBotRoutingMode(bot.mode, base, host.getBackend(meta.backend));
        if (mode && meta.mode !== mode) await host.store.setMode(sessionId, mode);
        return Boolean(mode);
      }
      if (!base || meta.backend !== base.id) return false;   // backend を変えた bot の古い会話は、次の新しい会話から（そのままにする）
      // 互換の接続先を選んでいれば、モデル・エフォートは接続先の語彙で決める（アカウントの一覧は引かない）
      const endpoint = takesEndpoint(base) ? bot.endpoint ?? '' : '';
      const row = endpoint && typeof host.endpointRow === 'function' ? await host.endpointRow(endpoint) : null;
      // アカウントを引けないとき（消した等）は、別の一覧でモデルを書き換えない（下の resolveModel が断り、syncSessions が記録する。承認モードは先に揃う）
      const backend = !endpoint && takesAccount(base) && bot.account && typeof host.accountBackend === 'function'
        ? await host.accountBackend(base, bot.account)
        : base;
      const modes = backend.modes();
      // ルーティンの会話の承認モードはルーティンの mode（core/routines/runner.mjs）。人が bot のモードを変えても、実行中・過去の実行の強さは変えない
      // 心拍の会話は読み取りのモードで作る。人が bot のモードを変えても替えない
      // スレッドごとの上書き（以前の sidecar の overrides）は読まない。どのスレッドの会話も bot の設定に揃える
      const botMode = modeFor(modes, bot.mode);
      if (botMode && meta.mode !== botMode && meta.bot?.kind !== 'routine' && meta.bot?.kind !== 'pulse') await host.store.setMode(sessionId, botMode);
      const cwd = meta.cwd ?? bot.folders?.[0]?.path ?? os.homedir();
      const model = await host.resolveModel(null, bot.model || undefined, backend, cwd, endpoint);
      if (meta.model !== model) await host.store.setModel(sessionId, model);
      const effort = await host.resolveEffort(null, bot.effort || undefined, backend, model, cwd, row);
      if (meta.effort !== effort) await host.store.setSessionData(sessionId, 'effort', effort);
      // 互換の接続先は次のターンから効く（ターンの始めに server の prepareTurn が compatEndpoint を引く。接続先を替えても会話の記録は替えない）。
      // 先に書く（公式に戻すとき、下のアカウントの予約が前の接続先のままで組まれないように）
      if (takesEndpoint(base) && (meta.compatEndpoint ?? '') !== endpoint) await host.store.setSessionData(sessionId, 'compatEndpoint', endpoint);
      // アカウントは次のターンから効く（ターンの始めに server の accountResolve が引く）。スレッドごとの上書きは無いので、どの会話も bot に揃える。
      // 互換の接続先を選んでいる間は使わない（接続先のキーで送る）ので触らない。公式へ戻したとき、bot のアカウントに揃える
      if (!endpoint && takesAccount(backend)) {
        const account = bot.account ?? '';
        const reserve = backend.capabilities.accounts === 'agent' && !meta.unsent && typeof host.reserveAccount === 'function';
        if (reserve && (meta.nextSettings?.account ?? meta.claudeAccount ?? '') !== account) await host.reserveAccount(sessionId, account);
        else if (!reserve && (meta.claudeAccount ?? '') !== account) await host.store.setSessionData(sessionId, 'claudeAccount', account);
      }
      return true;
    },
  };
}

/**
 * ターンの組み立てに足すもの。bot の会話でなければ null。
 *   turn … server.mjs の Turn（info.sessionId・info.cwd・agentLocale）
 * 人格はセッションの言語（会話を作った時の agentLocale）で作る。言語は会話の間変わらないので、バイト列も変わらない
 */
export async function botTurnSetup({ host, bots, turn }) {
  const sessionId = turn?.info?.sessionId ?? null;
  if (!sessionId) return null;
  const meta = await host.store.get(sessionId);
  const botId = meta?.bot?.botId;
  if (!botId) return null;
  const bot = await bots.get({ botId });
  if (!bot) return null;
  const backend = host.getBackend(meta.backend ?? bot.backend);
  const modeEntry = backend?.modes?.()[meta.mode ?? bot.mode];
  const locale = turn.agentLocale ?? meta.agentLocale ?? host.currentLocale?.() ?? 'ja';
  if (meta.bot.kind === 'pulse') return { botInstructions: pulseInstructions(bot, locale), folders: null };
  // 今のサーバーの住所（host.origin。server.mjs の localOrigin）。取れなければ null（リンクの案内を出さない）
  const origin = (() => { try { return host.origin?.() || null; } catch { return null; } })();
  // 組み込みの bot（bot なし）: 人格を入れず、投稿の決まりだけ。作業場所は会話の cwd 1 つ（フォルダーを持たない）
  if (bot.plain) return { botInstructions: botInstructions(bot, locale, { origin }), folders: null };
  const folders = folderPlan(bot, modeEntry, turn.info?.cwd ?? meta.cwd ?? null);
  if (isChannelThreadConversation(meta.bot) && folders.readOnlyRoots.length) {
    const realRoots = await Promise.all(folders.readOnlyRoots.map(realDirectory));
    folders.readOnlyRoots = [...new Set([...folders.readOnlyRoots, ...realRoots.filter(Boolean)])];
  }
  return { botInstructions: botInstructions(bot, locale, { session: meta.bot, origin }), folders };
}
