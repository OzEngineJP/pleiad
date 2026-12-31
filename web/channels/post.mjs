// 投稿 1 件の描画（チャンネルの流れ）。
//   .post[data-post-id] > .post-av・.post-main（.post-head・.post-body・.post-state・.reactions・.thread-summary）・.post-tools
// 本文は host.renderAssistantMarkdown（エスケープ済みの HTML。bot の返事と同じ描き方）。@ の呼びかけだけ後から色を付ける。
// 発言者は Author（core/channels/types.mjs）。bot は bots.list の定義（アイコン・名前・バックエンド）から引く。
import { el, svgEl } from '../dom.mjs';
import { fmt, t } from '../i18n.mjs';
import { runMark } from '../arc.mjs';
import { threadWorkSessions } from '../work-status.mjs';
import { durationText } from '../chrome-control.mjs';
import { backendLogo, unreadMark } from '../side.mjs';
import { paintUserBody, showAttachmentList, attachmentImageSrc, presentOf, attachedBodyHtml } from '../user-message.mjs';
import { renderReactions, addReactionButton, threadFoot, personFace, getSelfPerson, personSrc } from '../generated/react.mjs';
import { clampPreview } from './preview-clamp.mjs';
import { fitToolsOnHover } from './post-tools-fit.mjs';
import { footTitle } from './foot-title.mjs';
import { botIcon } from './bot-icon.mjs';
import { hasText, isTurnFailure } from './reply-excerpt.mjs';
import { mentionedPerson } from './mention-keys.mjs';
import { showsRequester, viewSides, whoIs } from './channel-people.mjs';
import { highlightMentions, paintChecklist as paintMarkdownChecklist, setHostHtml } from '../md-decorations.mjs';
import { copyGlyphs, copyFromButton } from '../message-actions.mjs';
import { copyPathText } from '../file-actions.mjs';
import { REPLY_PATH } from '../icons.mjs';
import { postRun, runVocab, runModelLabel, postModelLabel, backendLabelOf, openBotRun, postNoticeParts, noticeNodes, viewRows } from './agent-run.mjs';
import { loginExpiredOf } from './login-expired.mjs';
import { wireImageZoom } from '../image-zoom.mjs';
import { hostOrOwnOrNull } from '../host-ref.mjs';
import { sameDay, whenText } from '../client-format.mjs';

/** 本文の画像を読むホスト。見ている面のホスト（手元は自分のホストの ID。web/channels/index.mjs の viewHostId。web/host-media.mjs） */
export const postMedia = (ctx) => ({ hostId: hostOrOwnOrNull(ctx.host?.viewHostId?.()) });

export function paintChecklist(body, working) {
  paintMarkdownChecklist(body, working ? () => runMark(t('channels:feed.state.working')) : undefined);
}

/** ルーティンの実行を飛ばした理由（core/routines/runner.mjs の skipped）で、文があるもの */
const SKIP_REASONS = new Set(['previousRunning', 'botMissing', 'channelArchived', 'channelMissing']);
// i18n-dynamic: channels:feed.skipReason.
export const skipReasonText = (reason) => (SKIP_REASONS.has(reason) ? t(`channels:feed.skipReason.${reason}`) : null);

// 末尾の行に続けて置ける入れ物（段落・項目・見出し・引用・畳みの残り）。コード・表・添付の枠の中には入れない
const TRAILING_BLOCK = /^(P|UL|OL|LI|BLOCKQUOTE|H[1-6])$/;
/** 本文の最後の文の後ろに node を足す（最後が段落なら同じ行、コードや表なら次の行） */
export function appendAtEnd(body, node) {
  let at = body;
  for (;;) {
    let last = at.lastChild;
    while (last && ((last.nodeType === 3 && !last.textContent.trim()) || last.matches?.('.fold-controls'))) last = last.previousSibling;
    if (!last || last.nodeType !== 1 || !(TRAILING_BLOCK.test(last.tagName) || last.classList.contains('fold-rest'))) break;
    at = last;
  }
  at.append(node);
}

export { whenText };

/** 日の区切りの文字。今日・昨日・月日（曜日） */
export function dayText(at, now = Date.now()) {
  if (sameDay(at, now)) return t('channels:feed.day.today');
  if (sameDay(at, now - 86_400_000)) return t('channels:feed.day.yesterday');
  return fmt.dateTime(at, { month: 'long', day: 'numeric', weekday: 'short' });
}

export function describeCall(calls, hostId, post, ctx) {
  const row = calls?.describe(hostId, post);
  const start = row?.call.start;
  if (start?.by) {
    const info = authorInfo({ kind: 'human', uid: start.by.uid ?? undefined }, ctx);
    row.call.start = { ...start, by: {
      uid: info.you ? null : info.uid,
      name: info.you ? info.name : start.by.name || info.name,
      avatarVersion: info.avatarVersion ?? start.by.avatarVersion,
    } };
  }
  const missed = row?.call.missed;
  if (missed && !missed.from.name) {
    row.call.missed = { ...missed, from: { ...missed.from, name: t('channels:feed.unknownPerson') } };
  }
  return row;
}

/**
 * 発言者の表示。bot は定義から（消えた bot は名前を持たない）。
 * @param {object} author Author
 * @param {{ bots: Map<string, object>, sessionTitle?: (id: string) => string|null }} ctx
 * @returns {{ kind: string, name: string, avatar: string, backend: string|null, you: boolean }}
 */
export function authorInfo(author, ctx) {
  switch (author?.kind) {
    case 'human': {
      // 人の投稿は author.uid の人。uid の無い投稿（今までの投稿）はホストのオーナー（channel-people.mjs の whoIs）。
      // 画面の人（オーナーの画面のオーナー・メンバーの画面のその人）なら今の自分の名前と顔で、ログインしていなければ「あなた」。
      // ほかの人（メンバーの画面のオーナーを含む）は名簿（ctx.person。無ければ「メンバー」）
      const self = getSelfPerson();
      const { uid, you } = whoIs(author.uid, viewSides(ctx?.people?.() ?? null, self.uid));
      const person = you ? null : ctx?.person?.(uid) ?? null;
      const name = you ? self.name || t('channels:feed.you') : person?.name || t('channels:feed.unknownPerson');
      return { kind: 'human', name, avatar: [...name][0] ?? '?', backend: null, you, uid, avatarVersion: person?.avatarVersion };
    }
    case 'bot': {
      const bot = ctx.bots.get(author.botId);
      return { kind: 'bot', name: bot?.name ?? t('channels:feed.unknownBot'), avatar: bot?.icon ?? '', backend: bot?.backend ?? null, you: false };
    }
    case 'agent': {
      // 別の会話の AI が書いた投稿。名前は Chats の「別の会話の AI が送った発言」と同じ言い方
      const title = ctx.sessionTitle?.(author.sessionId);
      return { kind: 'agent', name: title ? t('chat.message.sentByConversation', { title }) : t('chat.message.sentByAnother'), avatar: '◇', backend: null, you: false };
    }
    case 'routine':
      return { kind: 'routine', name: t('channels:feed.routine'), avatar: '⏱', backend: null, you: false };
    default:
      return { kind: 'system', name: t('channels:feed.system'), avatar: '·', backend: null, you: false };
  }
}

/**
 * bot のターンの投稿の頭に出す、呼んだ人（「〇〇さんの依頼」。第 2 段 A7）。出さないときは ''。
 * 人の入る組織のチャンネル（ctx.people。channel-people.mjs の showsRequester）だけ。名前は人の投稿と同じ authorInfo で引き、
 * requesterUid の無いターン（前からの投稿）はホストのオーナーとして読む（「あなたの依頼」はオーナーの画面だけ）
 */
export function requesterLabel(post, ctx) {
  if (post?.author?.kind !== 'bot' || !post.turn || post.deletedAt) return '';
  const people = ctx?.people?.() ?? null;
  if (!showsRequester(people, viewSides(people, getSelfPerson().uid).selfUid, post.turn)) return '';
  const who = authorInfo({ kind: 'human', uid: post.turn.requesterUid }, ctx);
  if (who.you) return t('channels:feed.requestedByYou');
  const name = ctx?.person?.(who.uid)?.name;
  return name ? t('channels:feed.requestedBy', { name }) : t('channels:feed.requestedByMember');
}

/** 札・一覧の「誰が」に出す名前 */
export const nameOfAuthor = (author, ctx) => authorInfo(author, ctx).name;

/**
 * 投稿の mentions の印 → 本文で色を付ける名前。'you'（ホストのオーナー）はオーナーの画面なら「あなた」、メンバーの画面ならオーナーの名前。
 * 人の印（person:<uid>。第 2 段 A4）は名簿（ctx.person）の名前、それ以外は bot の名前。名前が引けなければ undefined（塊にしない）
 */
export function mentionName(ctx, key) {
  const owner = key === 'you' ? authorInfo({ kind: 'human' }, ctx) : null;
  if (owner?.you) return t('channels:feed.you');
  const uid = owner ? owner.uid : mentionedPerson(key);
  if (uid) return ctx?.person?.(uid)?.name || undefined;
  return ctx?.bots?.get(key)?.name;
}

/**
 * 投稿の mentions のうち、人の宛先（自分あての 'you'・person:<uid>）を、本文の塊にするための形にする（承認 2026-12-14。web/md-decorations.mjs の highlightMentions）。
 * name は本文の `@名前` の名前（mentionName と同じ）、faceName は顔の 1 字に使う名前（「あなた」は自分の名前）、src は顔の画像（版があるときだけ）
 * @returns {{ uid?: string, name: string, faceName: string, src?: string }[]}
 */
export function mentionPeople(ctx, mentions) {
  const out = [];
  for (const key of mentions ?? []) {
    if (ctx?.bots?.get(key)) continue;
    const name = mentionName(ctx, key);
    if (!name) continue;
    const owner = key === 'you' ? authorInfo({ kind: 'human' }, ctx) : null;
    const uid = owner ? owner.uid : mentionedPerson(key);
    if (!owner && !uid) continue;
    const info = owner ?? authorInfo({ kind: 'human', uid }, ctx);
    out.push({ uid: uid ?? undefined, name, faceName: info.name, src: personSrc(getSelfPerson(), info.you ? undefined : info.uid ?? undefined, info.avatarVersion) });
  }
  return out;
}

/** 自分（ホストのオーナー）の顔。投稿の顔と同じ人の顔の部品で、チャンネルの頭のメンバー・声の仮の行が使う */
export function selfFace(className) {
  const face = personFace({ name: authorInfo({ kind: 'human' }).name, className });
  face.setAttribute('aria-hidden', 'true');
  return face;
}

// 添付つきの本文の描き方は web/user-message.mjs（引用カードと共有）。試験・呼び出し元のために、ここからも出す
export { attachedBodyHtml };

/** 添付や本文の画像を押すと大きく見る（Chats の会話と同じライトボックス。host.openImage）。log は投稿の列 */
export function wireAttachmentZoom(log, host) {
  wireImageZoom(log, (src, caption, path, origin) => host.openImage?.(src, caption, path, origin));
}

const replyIcon = () => {
  const svg = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  svg.append(svgEl('path', { d: REPLY_PATH }));
  return svg;
};
const moreIcon = () => {
  const svg = svgEl('svg', { class: 'i', viewBox: '0 0 24 24', 'aria-hidden': 'true' });
  // 縦の 3 点
  for (const cy of [5.5, 12, 18.5]) svg.append(svgEl('circle', { cx: 12, cy, r: 1.5, fill: 'currentColor', stroke: 'none' }));
  return svg;
};

const iconButton = (cls, label, child) => {
  const b = el('button', `post-tool ${cls}`);
  b.type = 'button';
  b.title = label;
  b.setAttribute('aria-label', label);
  b.append(child);
  return b;
};

// 投稿の下の操作の行（［やり直す］［ログインし直す］［取り消す］）。cls は post-retry-row か post-acts
function actionRow(cls, buttons) {
  const row = el('div', cls);
  for (const { cls: buttonCls, label, run } of buttons) {
    const button = el('button', buttonCls, label);
    button.type = 'button';
    button.onclick = () => run(button);
    row.append(button);
  }
  return row;
}

/**
 * 画面に出さない、消えた bot のターンの投稿か（黙って終えたターンが「…」の投稿を作ってから消したもの）。
 * 消すとき作業中・あなた待ちの印は落ちる（core/channels/store.mjs の delete）ので、state が無い。
 * 書き終えてから消した bot の投稿（state が残る）と、人の投稿は「削除された投稿」のまま出す
 */
export const vanishedTurnPost = (post) => Boolean(post?.deletedAt && post.turn && post.author?.kind === 'bot' && !post.state);

// 作業中の返事の経過時間。画面に残っている分だけ 1 秒ごとに進め、無くなったら止める（ターンの投稿は作業中に書き換わらないので、時計だけ別に進める）
const clocks = new Set();
let clockTimer = null;
function tickClocks() {
  const at = Date.now();
  for (const node of clocks) {
    if (!node.isConnected) { clocks.delete(node); continue; }
    node.textContent = durationText((at - Number(node.dataset.since)) / 1000);
  }
  if (!clocks.size) { clearInterval(clockTimer); clockTimer = null; }
}
function watchClock(node) {
  clocks.add(node);
  if (!clockTimer) { clockTimer = setInterval(tickClocks, 1000); clockTimer.unref?.(); }
}

/** 状態の行（bot のターンの投稿・ルーティンの実行の根）。成功を緑の ✓ で見せない（終了は文字だけ） */
function workingLine(since, writing, faces = null) {
  const row = el('div', 'post-state working');
  row.append(runMark(t('channels:feed.state.working')));
  // 顔を並べたときは顔が主語になる（「<顔> が考えている」）
  if (faces) row.append(faces, el('span', 'post-state-text', t('channels:feed.state.botsThinking')));
  else row.append(el('span', 'post-state-text', t(writing ? 'channels:feed.state.writing' : 'channels:feed.state.thinking')));
  if (Number.isFinite(since)) {
    const clock = el('span', 'post-state-clock');
    clock.dataset.since = String(since);
    clock.textContent = durationText((Date.now() - since) / 1000);
    row.append(el('span', 'post-state-dot', '·'), clock);
    watchClock(clock);
  }
  return row;
}

export function unrepresentedActivity(thread, posts) {
  const represented = new Set(posts.filter((p) => p.turn && !p.deletedAt
    && (p.state === 'working' || p.state === 'waiting')).map((p) => p.turn.botId));
  return Object.entries(thread?.live ?? {}).filter(([botId]) => !represented.has(botId))
    .map(([botId, state]) => ({ botId, state, since: thread.liveSince?.[botId] }));
}

const FACE_MAX = 3;

/** 動いている bot の顔を少し重ねて並べる（3 つまで、残りは「+N」）。顔ごとに名前を読み上げとホバーに出す */
function botFaces(bots) {
  const stack = el('span', 'post-state-faces');
  for (const bot of bots.slice(0, FACE_MAX)) {
    const face = botIcon(bot, 'post-state-face', 16);
    face.setAttribute('role', 'img');
    face.setAttribute('aria-label', bot.name);
    face.title = bot.name;
    stack.append(face);
  }
  const rest = bots.slice(FACE_MAX);
  if (rest.length) {
    const more = el('span', 'post-state-more', `+${rest.length}`);
    const names = t('channels:feed.state.moreBots', { names: fmt.list(rest.map((bot) => bot.name)) });
    more.setAttribute('role', 'img');
    more.setAttribute('aria-label', names);
    more.title = names;
    stack.append(more);
  }
  return stack;
}

/**
 * 投稿の無い bot の動き（返事を書き出す前）。考えている bot は 1 行にまとめ「<顔> が考えている · 12 秒」（時間は一番早く始めた bot から）。
 * 一覧に無い bot（消した bot など）は顔を出せないので、その分は顔の無い行にする
 */
export function paintActivity(slot, thread, posts, ctx) {
  const activity = unrepresentedActivity(thread, posts).map((entry) => ({ ...entry, bot: ctx.bots.get(entry.botId) }));
  const thinking = activity.filter(({ state, bot }) => state === 'working' && bot?.name);
  const rows = [];
  let groupShown = false;
  for (const { bot, state, since } of activity) {
    const name = bot?.name;
    if (state === 'working') {
      if (!name) rows.push(workingLine(since, false));
      else if (!groupShown) {
        const starts = thinking.map((a) => a.since).filter(Number.isFinite);
        rows.push(workingLine(Math.min(...starts), false, botFaces(thinking.map((a) => a.bot))));
        groupShown = true;
      }
    } else {
      const row = stateLine({ state });
      if (row) {
        if (name) row.append(el('span', 'post-state-dot', '·'), el('span', null, name));
        rows.push(row);
      }
    }
  }
  slot.replaceChildren(...rows);
  return activity.length > 0;
}

function stateRow(css, mark, text) {
  const row = el('div', `post-state ${css}`);
  if (mark) row.append(mark);
  row.append(el('span', 'post-state-text', text));
  return row;
}

const waitingMark = () => el('span', 'post-state-mark', '◆');

function stateLine(post, ctx) {
  const state = post.state;
  if (!state) return null;
  if (state === 'done' && !post.routine) return null;
  // bot の返事を待つ間: 返事の場所の 1 行「考えている · 12 秒」（文章を書き出したら「書いている」）。止めるのは入力欄の ■
  if (state === 'working' && post.turn) {
    return workingLine(ctx?.liveSince?.(post) ?? post.at, hasText(post) || ctx?.streaming?.(post));
  }
  // 止めた返事: 文章が残っていれば止めた記録はスレッドの「■ 中断しました · 時刻」の行が持つ。何も書けずに止めたときだけ、返事の場所に 1 行
  if (state === 'stopped' && post.turn) {
    if (hasText(post)) return null;
    return stateRow('stopped', el('span', 'post-state-sq'), t('channels:feed.state.stopped'));
  }
  // ログイン切れで止まった返事: 送り直し中は「考えている」、それ以外は理由に切れた接続先の名前を出す（英語の生の文・終了コードは出さない）
  const loginExpired = loginExpiredOf(post);
  const loginUi = loginExpired && ctx?.loginExpired ? ctx.loginExpired : null;
  if (loginUi && loginUi.phase(post.id) === 'resending') return workingLine(undefined, false);
  const softFailure = state === 'failed' && post.turn && post.failedWithBody;
  let mark;
  if (state === 'working') mark = runMark(t('channels:feed.state.working'));
  else if (state === 'waiting') mark = waitingMark();
  else if (state === 'failed' && !softFailure) mark = el('span', 'post-state-mark', '✕');
  // i18n-dynamic: channels:feed.state.
  const label = t(`channels:feed.state.${softFailure ? 'failedWithBody' : state}`);
  const reason = post.routine?.missed ? t('channels:feed.state.missed') : skipReasonText(post.routine?.reason);
  const row = stateRow(loginUi ? 'failed fix' : softFailure ? 'failed-body' : state, mark,
    reason && (state === 'skipped' || post.routine?.missed) ? `${label} · ${reason}` : label);
  // 返事のない失敗: 理由を同じ行に 1 行で添える（長ければ省く。全文は title）。ログイン切れは接続先の名前か、直した後の案内
  const whyText = loginUi
    ? loginExpired.verification ? t('channels:feed.loginExpired.verification', { name: loginExpired.name || t('channels:agentRun.loginAccount') })
    : (loginUi.phase(post.id) === 'waiting' || loginUi.expired(loginExpired)
      ? t('channels:feed.loginExpired.reason', { name: loginExpired.name || t('channels:agentRun.loginAccount') })
      : t('channels:feed.loginExpired.stopped'))
    : isTurnFailure(post) && post.failure ? post.failure : null;
  if (whyText) {
    const why = el('span', 'post-state-reason', whyText);
    why.title = whyText;
    row.append(why);
  }
  return row;
}

/** スレッドの要約の行。「💬 3 件の返信 · 🦉 Owl 作業中」。返信が無ければ null */
/**
 * スレッドで実際に動いている bot。あなた待ちはターンの外（ToDo の返事待ち）にも付くので、まず会話の集合（runningIds・waitingIds）から引き、
 * 引けないとき（ほかのホスト・一覧を読む前）は ThreadState.live に戻す。state はスレッド全体の集計で、待ちの種類では迷子になるので kind をもらう。
 * @returns {string[]} botId の並び（重複なし）
 */
export function liveBotIds(th, state = {}, kind = th?.state === 'waiting' ? 'waiting' : 'working') {
  const ids = kind === 'waiting' ? state?.waitingIds : state?.runningIds;
  const fromSessions = Object.entries(threadWorkSessions(th)).filter(([, sessionId]) => ids?.has(sessionId)).map(([botId]) => botId);
  if (fromSessions.length) return [...new Set(fromSessions)];
  return Object.entries(th?.live ?? {}).filter(([, live]) => live === kind).map(([botId]) => botId);
}

/** 動いている bot の名前の並び: 1 体は名前、2 体は「A・B」、3 体以上は「A ほか n」 */
export function liveNamesText(names) {
  if (names.length <= 1) return names[0] ?? '';
  if (names.length === 2) return t('channels:feed.liveJoin', { a: names[0], b: names[1] });
  return t('channels:feed.liveMore', { first: names[0], count: names.length - 1 });
}

/**
 * 根の投稿の足元（web/ui/channels/ThreadFoot.tsx）: 返信の要約（題・未読の点・状態の字・添付の数）と状態の札。
 * 題は channels.threads の行で、1 行目から作る題と違うときだけ（web/channels/foot-title.mjs）。
 * 要約は返信のあるときだけ、札はスレッドに状態（状態なし・アーカイブ以外）があるときだけ。どちらも無ければ null
 */
export function renderSummary(post, ctx) {
  if (post.threadId) return null;
  const s = ctx.summaryOf?.(post.id);
  const th = ctx.threadOf?.(post.id);
  const row = ctx.rowOf?.(post.id) ?? null;
  const place = ctx.hostNameOf?.(post) ?? null;
  if (post.away) return threadFoot({ count: s?.count ?? 0, title: row?.title || t('session.untitled'), unread: row?.unread ? unreadMark() : null,
    status: { kind: s?.count ? 'last' : 'at', when: whenText(s?.lastAt ?? post.at), marks: [] }, chip: null, place, showEmpty: true, onOpen: () => ctx.actions.openThread(post), onChip: () => {} });
  const chip = ctx.chipOf?.(post.id) ?? null;
  const count = s?.count ?? 0;
  // 印は脇のスレッドの行と同じ状態と部品（呼ぶ側の marksOf。web/sidebar-rows.mjs の threadMarkState・web/side.mjs の threadMarkNodes）。
  // 走っている・待っているは会話の集合から読む（ThreadState.state は少し遅れることがある）
  const { state: mark, nodes: marks } = ctx.marksOf?.(post.id) ?? { state: null, nodes: [] };
  const running = mark ? mark.running : th?.state === 'working';
  const waiting = mark ? mark.waiting : th?.state === 'waiting';
  // 動いている bot は会話の集合から選ぶ（返信した最後の bot や最初の会話の bot ではない。いま動いているのは別の bot のことがある）
  const live = liveBotIds(th, ctx.host?.activityForHost?.() ?? ctx.host?.state ?? {}, waiting ? 'waiting' : 'working')
    .map((id) => ctx.bots.get(id) ?? (th?.deletedBot?.id === id ? { id, name: th.deletedBot.name, icon: '' } : null)).filter(Boolean);
  const names = liveNamesText(live.map((b) => b.name));
  const fallbackName = th?.deletedBot?.name || t('channels:feed.unknownBot');
  let status = null;
  if (waiting) {
    status = { kind: 'waiting', name: names || fallbackName, marks };
  } else if (running) {
    status = { kind: 'working', faces: live.slice(0, 2).map((bot) => botIcon(bot, 'ts-bot-icon')),
      names: live.length ? names : (th?.deletedBot?.name || ''), marks: mark ? marks : [runMark(t('channels:feed.state.working'))] };
  } else if (mark ? mark.activityKind === 'stopped' && mark.stopped?.failed : th?.state === 'failed') {
    // ログイン切れで止まったスレッドは、足元の札を「ログイン切れ」にする（形と色は「失敗」と同じ）
    status = { kind: 'failed', marks, ...(th?.failedLoginExpired ? { text: t('channels:feed.loginExpired.tag') } : {}) };
  } else if (s?.lastAt) {
    status = { kind: 'last', when: whenText(s.lastAt), marks };
  }
  return threadFoot({
    count, title: footTitle(row), last: lastReply(s?.last, ctx), unread: row?.unread ? unreadMark() : null, status, chip, place,
    onOpen: () => ctx.actions.openThread(post),
    onChip: (button) => ctx.actions.chip?.(post, button),
  });
}

/** 要約に出す最後の返事（書いた人か bot の顔と 1 行目）。何を最後の返事に数えるかはサーバーが決める（core/channels/service.mjs の summariesOf）。前の版のホストからは届かない */
function lastReply(last, ctx) {
  if (!last?.author) return null;
  const info = authorInfo(last.author, ctx);
  const face = info.kind === 'bot' ? botIcon(ctx.bots.get(last.author.botId), 'ts-bot-icon')
    : info.kind === 'human' ? personFace({ uid: info.uid ?? undefined, name: info.name, avatarVersion: info.avatarVersion, className: 'ts-bot-icon you' })
      : info.avatar;
  return { face, name: info.name, text: last.text ?? '', kind: last.kind ?? null };
}

/** bot の返事を書いた先（実際に動いたエージェント・モデル）。その返答の記録 → 会話の行 → bot の定義 */
function botPostRun(post, ctx) {
  const row = post.turn?.sessionId ? viewRows(ctx.host).find((s) => s.id === post.turn.sessionId) ?? null : null;
  return postRun(post, { row, bot: ctx.bots.get(post.author?.botId) });
}

function moreButton(post, ctx) {
  const more = iconButton('more', t('channels:feed.more'), moreIcon());
  more.setAttribute('aria-haspopup', 'menu');
  more.onclick = (e) => { e.stopPropagation(); const r = more.getBoundingClientRect(); ctx.actions.menu(post, r.right, r.bottom + 4, more); };
  return more;
}

/**
 * React が用意した行に投稿の中身を（再）描画する。
 * @param {HTMLElement} root
 * @param {object} post Post
 * @param {object} ctx { bots, summaryOf, threadOf, sessionTitle, host, actions: { react, openThread, menu, quick } }
 * @param {{ main: HTMLElement, box: HTMLElement } | null} [keep] 描き直しても動かさない提示の枠（thread.mjs の keptPresents）。root の今の .post-main の中にある
 */
export function fillPost(root, post, ctx, keep = null) {
  const main = el('div', 'post-main');
  root.dataset.postId = post.id;
  // 止まっているホストのスレッドは顔と題の位置を保ち、名前と本文を出さない。
  if (post.away) {
    root.className = 'post away';
    delete root.dataset.author;
    const av = ctx.people?.()?.enabled ? postFace() : selfFace('post-av you');
    main.append(renderSummary(post, ctx));
    return mountPost(root, post, ctx, av, main);
  }
  const info = authorInfo(post.author, ctx);
  // 使用量の上限の知らせ（Post.notice）: 値（エージェント・モデル）をロゴつきの太字にする。記録の無い・読めない知らせは今までの本文
  const notice = info.kind === 'system' && !post.deletedAt ? postNoticeParts(post, ctx) : null;
  // システム側の投稿（Pleiad の知らせ）は、Chats のシステム側の行と同じく小さく中立に出す（道具・リアクションは無い）。
  // 切り替えた知らせ（trace）はチャットの設定の跡と同じ小さい行で、時刻は右端
  root.className = `post${post.deletedAt ? ' deleted' : ''}${info.you ? ' mine' : ''}${info.kind === 'system' ? ' sys' : ''}${notice?.kind === 'limitSwitched' ? ' trace' : ''}`;
  root.dataset.author = info.kind;
  // 顔: bot は定義のアイコン、人は人の顔の部品（画像があれば画像、無ければ名前の 1 字。見た目は今の .post-av.you）。
  // 人の顔は前に描いた器を渡して同じ根で描き直す（読んだ画像を捨てない）
  const av = info.kind === 'bot' ? botIcon(ctx.bots.get(post.author.botId), 'post-av')
    : info.kind === 'human' ? personFace({ uid: info.uid ?? undefined, name: info.name, avatarVersion: info.avatarVersion, className: 'post-av you' }, root.firstElementChild)
      : postFace(info.avatar);

  const head = el('div', 'post-head');
  head.append(el('b', 'post-name', info.name));
  // bot の返事の頭: ロゴ・モデルはその返答の記録（Post.turn）から。記録の無い古い投稿は会話の行 → bot の定義（web/channels/agent-run.mjs）
  const run = info.kind === 'bot' ? botPostRun(post, ctx) : null;
  const backend = run?.backend ?? info.backend;
  if (backend) {
    const label = backendLabelOf(ctx.host, backend);
    let title = label;
    let modelText = '';
    if (run) {
      const vocab = runVocab(ctx.host);
      if (run.model) vocab.want(run);
      const models = vocab.models(run);
      const full = runModelLabel(run, models, label);
      if (full) title = t('channels:agentRun.post', { backend: label, model: full });
      modelText = postModelLabel(run, models);
    }
    head.append(backendLogo(backend, title));
    if (modelText) head.append(el('span', 'post-model', `· ${modelText}`));
  }
  // 弱い字の札: ルーティン・呼んだ人（人の入る組織のチャンネルの bot のターンだけ。第 2 段 A7）・
  // 分けたスレッドの根（channels.branchThread。元のスレッドと同じ本文が並ぶので、枝だと分かる札）
  const kinds = [post.routine && t('channels:feed.routine'), requesterLabel(post, ctx),
    !post.threadId && post.branchOf && t('channels:feed.branch'),
    !post.threadId && post.carriedBy && t('channels:feed.carried')];
  for (const kind of kinds) if (kind) head.append(el('span', 'post-kind', kind));
  const when = el('time', 'post-when', whenText(post.at));
  when.dateTime = new Date(post.at).toISOString();
  when.title = fmt.dateTime(post.at);
  head.append(when);
  main.append(head);

  const body = el('div', 'post-body');
  // チャンネルの流れの根は先見せ（約 3 行。続きはスレッドで読む）。DM・スレッドの中・システムの知らせは全文
  const preview = !post.threadId && !post.deletedAt && info.kind !== 'system' && Boolean(ctx.preview?.());
  if (post.deletedAt) {
    body.append(el('span', 'post-deleted', t('channels:feed.deleted')));
  } else if (isTurnFailure(post) || (post.turn && !hasText(post))) {
    // 本文は出さない（失敗は「✕ 失敗 · 理由」、待つ間は「考えている」の行が返事の場所を占める。「…」は待ちの印で、読ませない）
    body.hidden = true;
  } else if (info.kind === 'system' && post.notice?.kind === 'noCandidate') {
    const { botId } = post.notice;
    body.append(stateRow('waiting fix', waitingMark(), post.text));
    if (ctx.bots.has(botId)) body.append(actionRow('post-acts', [
      { cls: 'btn', label: t('channels:bot.hosts.choose'), run: () => openBotRun(ctx.host, botId) },
    ]));
  } else if (notice) {
    if (notice.kind === 'limitSwitched') {
      // 設定の跡と同じ行: 文の右端に時刻（頭は隠す。web/channels-feed.css の .post.sys.trace）
      const text = el('span', 'sys-trace-text');
      text.append(...noticeNodes(notice.parts));
      const at = el('time', 'sys-trace-when', whenText(post.at));
      at.dateTime = new Date(post.at).toISOString();
      at.title = fmt.dateTime(post.at);
      body.append(text, at);
    } else body.append(...noticeNodes(notice.parts));
  } else if (info.kind === 'human') {
    // あなたの投稿は Chats の自分の発言と同じ描き方（添付をその位置に・長ければ畳む。原文は dataset.raw。web/user-message.mjs）
    body.classList.add('body');
    // 流れの先見せ（3 行で切る）では、吹き出しの「続きを読む」の畳みを使わない
    // ほかのホストの面の添付の画像は、そのホストの口から読む（web/host-media.mjs。手元はこれまでどおり）
    paintUserBody(body, post.text ?? '', (post.attachments ?? []).map(presentOf), { fold: !preview, media: postMedia(ctx) });
    highlightMentions(body, (post.mentions ?? []).map((m) => mentionName(ctx, m)), (post.mentions ?? []).map((m) => ctx.bots.get(m)), mentionPeople(ctx, post.mentions));
  } else {
    // 通常の会話の Markdown（style.css の .body）に揃える（承認済み 2026-11-27）。システム行（.post.sys）は小さい字のまま
    if (info.kind !== 'system') body.classList.add('body');
    // 発言へのリンクは行き先の名前と引用カード（web/ui/history/MessageRefs.tsx）。添付で分かれた本文でも、数え方は投稿 1 件で 1 つ
    const refs = info.kind !== 'system' ? new Set() : false;
    const media = postMedia(ctx);
    const render = text => ctx.host.renderAssistantMarkdown(text, undefined, refs, media.hostId);
    setHostHtml(body, post.attachments?.length
      ? attachedBodyHtml(post.text ?? '', post.attachments, render)
      : render(post.text ?? ''), media);
    const names = (post.mentions ?? []).map((m) => mentionName(ctx, m));
    if (post.mentions?.includes('you')) names.push('you');
    highlightMentions(body, names, (post.mentions ?? []).map((m) => ctx.bots.get(m)), mentionPeople(ctx, post.mentions));
    if (post.turn) paintChecklist(body, post.state === 'working');
  }
  // 編集済みの印は本文の末尾（どこが直ったかを本文の近くで読む）。title は直した時刻
  if (post.editedAt && !post.deletedAt && !body.hidden) {
    const mark = el('span', 'post-edited', t('channels:feed.edited'));
    mark.title = t('channels:feed.editedAt', { time: whenText(post.editedAt) });
    appendAtEnd(body, mark);
  }
  main.append(body);
  if (preview && !body.hidden) clampPreview(body, () => ctx.actions.openThread(post));
  if (!post.deletedAt && info.kind === 'human' && post.attachments?.length) {
    const presents = post.attachments.map(presentOf);
    const actions = {
      openItem: (item, present) => {
        const src = present && attachmentImageSrc(present);
        if (src) ctx.host.openImage?.(src, item.name, item.path, body);
        else if (item.path) ctx.host.filePreview?.open({ path: item.path, line: null }, null);
      },
      copyPath: (path) => copyPathText(path),
    };
    ctx.host.projectTool.attachmentControl(main, body, {
      attachments: presents,
      openList: (anchor, items) => showAttachmentList(anchor, presents, items, { ...actions, media: postMedia(ctx) }),
    }, false);
  }

  if (!post.deletedAt) {
    const state = stateLine(post, ctx);
    if (state) main.append(state);
    const loginExpired = loginExpiredOf(post);
    const loginUi = loginExpired && ctx.loginExpired ? ctx.loginExpired : null;
    const retryRun = (button) => { button.disabled = true; ctx.actions.retry(post).finally(() => { button.disabled = false; }); };
    if (loginUi) {
      const phase = loginUi.phase(post.id);
      if (phase === 'waiting') {
        // ログイン中: 回る印と案内、ログインの画面を開き直す入口、取り消す（チャットの同じ行と同じ流れ）
        const row = actionRow('post-acts', [
          { cls: 'btn', label: t('channels:feed.loginExpired.signInAgain'), run: () => loginUi.start(post) },
          { cls: 'btn', label: t('channels:feed.loginExpired.cancel'), run: () => loginUi.cancel(post) },
        ]);
        row.prepend(runMark(), t('channels:feed.loginExpired.waiting'));
        main.append(row);
      } else if (phase !== 'resending' && loginUi.expired(loginExpired)) {
        // ログインが切れている間は、［やり直す］の代わりに［ログインし直す］（最後の投稿のときだけ）
        if (ctx.actions.canRetry?.(post)) {
          main.append(actionRow('post-acts', [{ cls: 'btn btn-primary', label: t('channels:feed.loginExpired.signInAgain'), run: () => loginUi.start(post) }]));
        }
      } else if (phase !== 'resending' && ctx.actions.canRetry?.(post)) {
        // ほかの場所でログインし直した後は、今までどおり［やり直す］
        main.append(actionRow('post-retry-row', [{ cls: 'btn post-retry', label: t('channels:feed.retryTurn'), run: retryRun }]));
      }
    } else if (isTurnFailure(post) && ctx.actions.canRetry?.(post)) {
      // 返事のない失敗: 返事の場所に［やり直す］（最後の投稿のときだけ。ctx.actions.retry が持ち主）
      main.append(actionRow('post-retry-row', [{ cls: 'btn post-retry', label: t('channels:feed.retryTurn'), run: retryRun }]));
    }
    const nameOf = (a) => nameOfAuthor(a, ctx);
    const row = renderReactions(post, { nameOf, onToggle: (emoji, on, had) => ctx.actions.react(post, emoji, on, had) });
    main.append(row);
    const summary = renderSummary(post, ctx);
    if (summary) main.append(summary);
  }

  return mountPost(root, post, ctx, av, main, keep, body);
}

function postFace(text) {
  return el('span', 'post-av', text);
}

function mountPost(root, post, ctx, av, main, keep, body) {
  av.setAttribute('aria-hidden', 'true');
  if (keep?.main.parentNode === root) {
    // 提示（iframe の可視化）を含む枠は動かさない。DOM の中で動かすと iframe が読み直され、枠の中のスクロールと［広げる］が失われる。
    // 古い .post-main の提示以外を捨て、新しい中身を提示の前後に差し込む（本文までを前、状態・リアクションなどを後ろ）
    const { main: oldMain, box } = keep;
    const oldAvatar = root.firstElementChild;
    for (const child of [...root.children]) if (child !== oldMain && child !== oldAvatar) child.remove();
    for (const child of [...oldMain.children]) if (child !== box) child.remove();
    const fresh = [...main.children];
    const split = fresh.indexOf(body) + 1;
    box.before(...fresh.slice(0, split));
    box.after(...fresh.slice(split));
    oldAvatar.replaceWith(av);
  } else root.replaceChildren(av, main);
  if (post.away || !post.deletedAt) {
    const tools = el('div', 'post-tools');
    tools.setAttribute('role', 'toolbar');
    tools.setAttribute('aria-label', t('channels:feed.tools'));
    if (!post.away) {
      const quick = iconButton('quick', t('channels:feed.quick', { emoji: '👍' }), document.createTextNode('👍'));
      quick.onclick = () => ctx.actions.quick(post, '👍');
      const add = addReactionButton(post, (emoji, on, had) => ctx.actions.react(post, emoji, on, had), 'post-tool add');
      // 吹き出し: 流れでは「スレッドで返信」（スレッドを開く）、スレッドの中では「この投稿に返信」（返信先を選ぶ）。字は持ち主（ctx.actions.replyLabel）が決める
      const reply = iconButton('reply', ctx.actions.replyLabel?.() ?? t('channels:feed.reply'), replyIcon());
      reply.onclick = () => ctx.actions.openThread(post, reply);
      // コピー（Chats の発言のコピーと同じ ✓ と「コピーしました」）。bot の返事は投稿の本文だけ（作業ログ・進捗の一覧は入れない）
      const copy = iconButton('copy', post.author?.kind === 'human' ? t('chat.message.copy') : t('chat.message.copyReply'), document.createDocumentFragment());
      copy.append(...copyGlyphs());
      copy.onclick = () => copyFromButton(post.text ?? '', copy);
      tools.append(quick, add, copy, reply);
    }
    tools.append(moreButton(post, ctx));
    root.append(tools);
    fitToolsOnHover(root, tools);
  }
  return root;
}
