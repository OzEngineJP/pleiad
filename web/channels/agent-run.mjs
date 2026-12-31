// bot の会話が「いま実際に動いている」エージェント・モデルの読み方と描き方（承認済み 2026-12-01）。
// run = { backend, account, endpoint, model }。読み先は用途ごとに決まっていて、bot の定義（bot.backend など）は、まだ会話が無いときの最後の頼り:
//   - 使用量の札（スレッド・DM）と入力欄の読むだけの札 … いまの会話の行（host.state.sessions。チャットの入力欄と同じ読み方）→ 最後の返答の記録 → bot の定義
//   - 返答の頭のロゴ・モデル … その返答の記録（Post.turn の backend・model・account）→ 会話の行 → bot の定義（記録の無い古い投稿のため）
//   - 使用量の上限での切り替えの行 … 投稿の記録（Post.notice の from・to）。チャットの設定の跡（web/settings-trace.mjs）と同じ書き方
// run を決める関数・文を組む関数は DOM を触らない（tests/unit/channels-agent-run.mjs が直接呼ぶ）。DOM を触るのは paint…・noticeNodes だけ。
import { onlyAccountChanged } from './switch-labels.mjs';
import { el } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { agentLogo } from '../side.mjs';
import { resolvedModel, modelDisplayName } from '../composer-labels.mjs';
import { compatModelLabel, ONE_M_TITLE } from '../compat-models.mjs';
import { traceMark, markedParts } from '../settings-trace.mjs';

const str = (v) => (typeof v === 'string' ? v : '');

/**
 * 会話の行から、いま届く先を読む。チャットの入力欄と同じ読み方（web/composer/main-controls.mjs の composerSelection）:
 * 予約（nextSettings）があれば次のターンの先。エージェントが替わる予約のときは、前のアカウント・接続先を引き継がない。
 * @returns {{ backend: string, account: string, endpoint: string, model: string } | null}
 */
export function sessionRun(session) {
  const next = session?.nextSettings ?? {};
  const backend = str(next.backend) || str(session?.backend);
  if (!backend) return null;
  const moved = Boolean(next.backend) && next.backend !== session?.backend;
  const endpoint = str(next.endpoint) || (moved ? '' : str(session?.compatEndpoint));
  // 互換の接続先で動く会話はアカウントを使わない（サーバーは接続先を先に見る）
  const account = endpoint ? '' : next.account !== undefined ? str(next.account) : moved ? '' : str(session?.claudeAccount);
  const model = next.model !== undefined ? str(next.model) : str(session?.model);
  return { backend, account, endpoint, model };
}

/** 返答の記録（Post.turn）から。互換の接続先は記録しない（エージェントのロゴ・モデルだけ読む） */
export function turnRun(post) {
  const turn = post?.turn;
  return turn?.backend ? { backend: turn.backend, account: str(turn.account), endpoint: '', model: str(turn.model) } : null;
}

/** 会話の行の「いま動いている」設定（予約を見ない。その返答を書いたのは実際の設定のはず） */
function actualRun(row) {
  return row?.backend ? { backend: row.backend, account: str(row.compatEndpoint) ? '' : str(row.claudeAccount), endpoint: str(row.compatEndpoint), model: str(row.model) } : null;
}

/** bot の定義から（会話がまだ無いとき） */
export function botRun(bot) {
  return bot?.backend ? { backend: bot.backend, account: str(bot.endpoint) ? '' : str(bot.account), endpoint: str(bot.endpoint), model: str(bot.model) } : null;
}

/**
 * 入力欄の札・使用量の札が読む run。会話の行 → そのスレッド（DM）で最後にこの bot が書いた返答の記録 → bot の定義。
 * @param {{ bot: object|null, row?: object|null, posts?: object[] }} o row = この bot の会話の行
 */
export function liveRun({ bot, row = null, posts = [] }) {
  if (!bot) return null;
  const last = posts.findLast?.((p) => p.turn?.botId === bot.id && p.turn.backend && !p.deletedAt);
  return sessionRun(row) ?? turnRun(last) ?? botRun(bot);
}

/** 返答の頭の run: その返答の記録 → 会話の行 → bot の定義 */
export function postRun(post, { row = null, bot = null } = {}) {
  return turnRun(post) ?? actualRun(row) ?? botRun(bot);
}

/** 使用量の札（host.composerUsage の show）へ渡す形。run が無ければ空（札を隠す）。models があれば既定のモデルを引く */
export function usageArg(run, models = null) {
  return run ? { backend: run.backend, account: run.account, endpoint: run.endpoint, model: run.model, ...(models ? { models } : {}) } : {};
}

/** モデルの表示名。'' は「まだ分からない」（一覧を取っている間）。'' のモデルは実際に当たるモデルの名前（既定）にする */
export function runModelLabel(run, models, backendLabel = '') {
  if (!run) return '';
  if (run.endpoint) return compatModelLabel(run.model).text || backendLabel;
  if (run.model) return modelDisplayName(models ?? {}, run.model);
  return models ? resolvedModel(models, '').label : '';
}

/** 返答の頭に添えるモデル: 既定と違うときだけ（チャットの返答の頭と同じ決まり。web/history/message-rows.mjs の whoLine）。一覧が分からない間は、書いてあるモデルを出す */
export function postModelLabel(run, models) {
  if (!run?.model || run.endpoint) return '';
  if (models && run.model === models['']?.resolvesTo) return '';
  return modelDisplayName(models ?? {}, run.model);
}

// ---------------------------------------------------------------- モデルの一覧（実際に動いているエージェント・アカウントごと）
const vocabs = new WeakMap();

/**
 * 実際に動いている run のモデルの一覧を、host.loadModels で 1 度だけ取って覚える（チャットの語彙の鍵と同じく エージェント・アカウント）。
 * 互換の接続先の会話は一覧を持たない。取れたら onChange の人へ知らせる（札・返答の頭・知らせの文を描き直す）。取れなかったら 15 秒は取り直さない
 */
export function runVocab(host) {
  let v = vocabs.get(host);
  if (v) return v;
  const cache = new Map(), pending = new Set(), failedAt = new Map(), listeners = new Set();
  const keyOf = (run) => (run && !run.endpoint ? JSON.stringify([run.backend, run.account ?? '']) : null);
  v = {
    /** 覚えている一覧（無ければ null） */
    models: (run) => { const k = keyOf(run); return k ? cache.get(k) ?? null : null; },
    /** 一覧を取りに行く（覚えていれば何もしない） */
    want(run) {
      const k = keyOf(run);
      if (!k || cache.has(k) || pending.has(k) || !host.loadModels) return;
      if (Date.now() - (failedAt.get(k) ?? 0) < 15_000) return;
      pending.add(k);
      Promise.resolve(host.loadModels({ backend: run.backend, ...(run.account ? { account: run.account } : {}) }))
        .then((models) => {
          if (models && Object.keys(models).length) { cache.set(k, models); for (const f of listeners) f(); }
          else failedAt.set(k, Date.now());
        })
        .catch(() => failedAt.set(k, Date.now()))
        .finally(() => pending.delete(k));
    },
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
  };
  vocabs.set(host, v);
  return v;
}

/**
 * 今見ている面（スレッド・流れ）の会話の行。ほかのホストの面の会話は手元の一覧に無いので、そのホストの行（web/rows/other-rows.mjs の hostRows）から読む
 * （手元の一覧へ倒すと、同じ番号の別の会話を引く）
 */
export function viewRows(host) {
  const at = host.viewHostId?.();
  return at ? host.hostRows?.rows(at) ?? [] : host.state?.sessions ?? [];
}

/** エージェントの名前（host の backends の一覧から。無ければ id） */
export const backendLabelOf = (host, id) => host.state?.backends?.find((b) => b.id === id)?.label ?? id ?? '';

// ---------------------------------------------------------------- 入力欄の読むだけの札
/**
 * 「ロゴ + モデル」の札を描く。チャットのモデルのチップ（web/composer-controls.mjs の paintWhoChip）と同じ見た目から ▾ を外したもの。
 * モデルの一覧を取っている間は名前の場所に … を置く。run が無ければ札ごと隠す
 */
export function paintRunChip(chip, { bot, run, models, backendLabel }) {
  chip.hidden = !run || !bot;
  if (chip.hidden) { chip.replaceChildren(); return; }
  const icon = run.endpoint ? el('span', 'row-be compat-mark', '◇') : agentLogo(run.backend);
  icon.setAttribute('aria-hidden', 'true');
  const label = runModelLabel(run, models, backendLabel);
  const name = el('span', 'v split');
  name.append(el('span', 'mn', label || '…'));
  // 互換の接続先の 1M のモデルは名前の横に札（チャットのチップと同じ）
  if (run.endpoint && compatModelLabel(run.model).oneM) {
    const badge = el('span', 'cbadge', '1M');
    badge.title = ONE_M_TITLE;
    name.append(badge);
  }
  chip.replaceChildren(icon, name);
  const text = label
    ? t('channels:agentRun.chip', { name: bot.name, backend: backendLabel, model: label })
    : t('channels:agentRun.chipLoading', { name: bot.name, backend: backendLabel });
  chip.title = text;
  chip.setAttribute('aria-label', text);
  chip.removeAttribute('aria-controls');
  chip.classList.toggle('checking', !label);
  if (label) chip.removeAttribute('aria-busy'); else chip.setAttribute('aria-busy', 'true');
}

/** bot のページの「動かし方」を開く（bot のページ側が host.botFocus を 1 度だけ読む。web/ui/channels/BotPage.tsx） */
export function openBotRun(host, botId) {
  host.botFocus = { botId, section: 'run' };
  (host.navigateHere ?? host.navigate)({ kind: 'bot', id: botId });   // ほかのホストのスレッドからは、そのホストの bot へ
}

// ---------------------------------------------------------------- 使用量の上限の知らせ（Post.notice）
/**
 * 知らせの文を、地の文（文字列）と値（{ logo, value }）に分ける。値はモデルの名前（モデルが無ければエージェントの名前）で、
 * 「止めた側」だけは常にエージェントの名前（サーバーの平文と同じ。core/bots/dispatch.mjs の runLabel）。
 * @param {{ kind: string, from: object, to: object }} notice Post.notice
 * @param {{ botName: string, modelsOf?: (run: object) => object|null, backendLabel: (id: string) => string }} o
 * @returns {{ kind: string, parts: (string | { logo: string, value: string })[] } | null}
 */
export function noticeParts(notice, { botName = '', modelsOf = () => null, backendLabel, accountLabel = () => null }) {
  if (!notice?.from?.backend || !notice?.to?.backend) return null;
  // ログイン切れで切り替えた知らせは、理由と切れた接続先の名前が分かる文型にする（記録の reason・loginExpired を読む）
  const auth = notice.reason === 'login_expired';
  const expired = auth ? (typeof notice.loginExpired?.name === 'string' && notice.loginExpired.name ? notice.loginExpired.name : t('channels:agentRun.loginAccount')) : '';
  // ログイン切れの切り替えも、同じモデルのままアカウントだけが替わったときは、どちらのアカウントかを添える（Claude Code（private） から Claude Code（仕事））
  const showAccounts = notice.kind === 'limitSwitched' && onlyAccountChanged(notice.from, notice.to);
  const verify = auth && notice.loginExpired?.verification === true;
  const value = (run, agent = false) => {
    const name = !agent && run.model ? modelDisplayName(modelsOf(run) ?? {}, run.model) : backendLabel(run.backend);
    if (!showAccounts) return traceMark(name, run.backend);
    const account = run.account ? run.accountLabel || accountLabel(run) || t('channels:agentRun.unknownAccount') : t('channels:agentRun.defaultAccount');
    return traceMark(t('channels:agentRun.withAccount', { name, account }), run.backend);
  };
  const template = verify
    ? (notice.kind === 'limitStopped'
      ? t('channels:agentRun.limitStoppedVerification', { bot: botName, from: value(notice.from, true), to: value(notice.to), name: expired })
      : t('channels:agentRun.limitSwitchedVerification', { from: value(notice.from), to: value(notice.to), name: expired }))
    : notice.kind === 'limitStopped'
    ? (auth ? t('channels:agentRun.limitStoppedAuth', { bot: botName, from: value(notice.from, true), to: value(notice.to), name: expired })
      : t('channels:agentRun.limitStopped', { bot: botName, from: value(notice.from, true), to: value(notice.to) }))
    : (auth ? t('channels:agentRun.limitSwitchedAuth', { from: value(notice.from), to: value(notice.to), name: expired })
      : t('channels:agentRun.limitSwitched', { from: value(notice.from), to: value(notice.to) }));
  return { kind: notice.kind, parts: markedParts(template) };
}

/** 知らせの文を素の文字列に（読み上げ・試験用） */
export const noticeText = (parts) => parts.map((p) => (typeof p === 'string' ? p : p.value)).join('');

/** 知らせの文を要素に（地の文はテキスト、値は太字のロゴつき。チャットの設定の跡の richNodes と同じ形） */
export function noticeNodes(parts) {
  return parts.map((part) => {
    if (typeof part === 'string') return document.createTextNode(part);
    const b = el('b', 'st-v');
    if (part.logo) b.append(agentLogo(part.logo));
    b.append(document.createTextNode(part.value));
    return b;
  });
}

/** fillPost 用: 投稿の知らせを描く入れ物の中身にする。知らせの記録が無い・読めない投稿は null（今までの本文を出す） */
export function postNoticeParts(post, ctx) {
  if (!post?.notice) return null;
  const vocab = runVocab(ctx.host);
  for (const run of [post.notice.from, post.notice.to]) if (run?.model) vocab.want({ ...run, endpoint: '' });
  return noticeParts(post.notice, {
    accountLabel: run => ctx.host.conn?.accounts(run.backend, run.account)?.find(a => a.value === run.account && !a.gone)?.label,
    botName: ctx.bots?.get(post.notice.botId)?.name ?? '',
    modelsOf: (run) => vocab.models({ ...run, endpoint: '' }),
    backendLabel: (id) => backendLabelOf(ctx.host, id),
  });
}
