// スレッドの入力欄に出す文脈メーターと自動圧縮の状態（承認済み 2026-12-05）。
// 複数 bot 時の対象の選び方・状態統合・表示用ビュー・読み取り専用の配線と DOM を検証する。
import { readFileSync } from 'node:fs';
import { t as tr } from '../../web/i18n.mjs';
import {
  pickThreadContextTarget,
  createThreadContextStore,
  buildThreadContextView,
} from '../../web/channels/thread-context.mjs';

export const name = 'channels-thread-context';
export const title = 'スレッドの文脈メーター: bot の選び方・状態の統合・読み取り専用ビュー・配線';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const compactNumber = (v) => `${Math.round(v / 1000)}k`;
const compactTime = (at) => `T${at}`;

export default function (t) {
  const owl = { id: 'b_owl', name: 'Owl' };
  const lynx = { id: 'b_lynx', name: 'Lynx' };
  const bots = new Map([[owl.id, owl], [lynx.id, lynx]]);

  // ---- 対象の選び方
  t.ok('bot の会話がまだ無いスレッドは null', pickThreadContextTarget({ thread: { sessions: {} }, posts: [], bots }) === null);

  const singleThread = { sessions: { b_owl: 's_owl' } };
  const singlePosts = [
    { id: 'p0', author: { kind: 'human' }, text: '@Owl 見て' },
    { id: 'p1', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's_owl' }, state: 'done' },
  ];
  const single = pickThreadContextTarget({ thread: singleThread, posts: singlePosts, bots });
  t.ok('1 体のスレッド: その bot の会話を選び multiBot は false',
    single?.sessionId === 's_owl' && single?.botId === 'b_owl' && single?.multiBot === false, JSON.stringify(single));

  const sessionOnly = pickThreadContextTarget({ thread: singleThread, posts: [{ id: 'p0', author: { kind: 'human' } }], bots });
  t.ok('返答の投稿が無くても thread.sessions から拾える',
    sessionOnly?.sessionId === 's_owl' && sessionOnly?.multiBot === false, JSON.stringify(sessionOnly));

  const multiThread = { sessions: { b_owl: 's_owl', b_lynx: 's_lynx' } };
  const multiPosts = [
    { id: 'p0', author: { kind: 'human' }, text: '@Owl 見て' },
    { id: 'p1', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's_owl' }, state: 'done' },
    { id: 'p2', author: { kind: 'bot', botId: 'b_lynx' }, turn: { botId: 'b_lynx', sessionId: 's_lynx' }, state: 'done' },
  ];
  const recent = pickThreadContextTarget({ thread: multiThread, posts: multiPosts, bots });
  t.ok('複数の bot（待機中）: いちばん最近返事をした bot を選び multiBot は true',
    recent?.sessionId === 's_lynx' && recent?.bot?.name === 'Lynx' && recent?.multiBot === true, JSON.stringify(recent));

  const workingPosts = [
    ...multiPosts,
    { id: 'p3', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's_owl' }, state: 'working' },
  ];
  const working = pickThreadContextTarget({ thread: multiThread, posts: workingPosts, bots });
  t.ok('複数の bot: いま動いている（working）bot を優先する',
    working?.sessionId === 's_owl' && working?.bot?.name === 'Owl' && working?.multiBot === true, JSON.stringify(working));

  const earlierWorkingPosts = [
    { id: 'p1', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's_owl' }, state: 'waiting' },
    { id: 'p2', author: { kind: 'bot', botId: 'b_lynx' }, turn: { botId: 'b_lynx', sessionId: 's_lynx' }, state: 'done' },
  ];
  const waitingPick = pickThreadContextTarget({ thread: multiThread, posts: earlierWorkingPosts, bots });
  t.ok('複数の bot: 後ろに完了した投稿があっても、いま動いている（waiting）bot を優先する',
    waitingPick?.sessionId === 's_owl' && waitingPick?.multiBot === true, JSON.stringify(waitingPick));

  const deletedTailPosts = [
    ...multiPosts,
    { id: 'p3', author: { kind: 'bot', botId: 'b_owl' }, turn: { botId: 'b_owl', sessionId: 's_owl' }, state: 'working', deletedAt: 100 },
  ];
  const afterDelete = pickThreadContextTarget({ thread: multiThread, posts: deletedTailPosts, bots });
  t.ok('削除された投稿は無視する',
    afterDelete?.sessionId === 's_lynx' && afterDelete?.multiBot === true, JSON.stringify(afterDelete));

  // ---- 状態の統合（sessions.list + リアルタイムイベント）
  const store = createThreadContextStore();
  let sessions = [
    { id: 's_owl', contextWindow: { usedTokens: 84_000, windowTokens: 200_000 }, compactionAt: null },
    { id: 's_lynx', contextWindow: { usedTokens: 150_000, windowTokens: 200_000 }, compactionAt: 1700 },
  ];
  const initialOwl = store.read('s_owl', sessions);
  t.ok('sessions.list の行から contextWindow を読める',
    initialOwl.usage?.usedTokens === 84_000 && initialOwl.usage?.windowTokens === 200_000 && initialOwl.compactionAt === null);

  t.ok('contextWindow イベントで即座に更新される',
    store.onEvent({ type: 'contextWindow', sessionId: 's_owl', usedTokens: 120_000, windowTokens: 200_000 }, sessions)
    && store.read('s_owl', sessions).usage?.usedTokens === 120_000);

  t.ok('compactionSchedule イベントで予約時刻を反映し、null で解除できる',
    store.onEvent({ type: 'compactionSchedule', sessionId: 's_owl', at: 1800 }, sessions)
    && store.read('s_owl', sessions).compactionAt === 1800
    && store.onEvent({ type: 'compactionSchedule', sessionId: 's_owl', at: null }, sessions)
    && store.read('s_owl', sessions).compactionAt === null);

  store.onEvent({ type: 'compaction', sessionId: 's_owl', phase: 'start', trigger: 'manual' }, sessions);
  t.ok('compaction start で圧縮中の状態を保持する', store.read('s_owl', sessions).compactionPhase?.phase === 'start');

  store.onEvent({ type: 'compaction', sessionId: 's_owl', phase: 'failed', reason: 'タイムアウト' }, sessions);
  t.ok('compaction failed で失敗と理由を保持する',
    store.read('s_owl', sessions).compactionPhase?.phase === 'failed' && store.read('s_owl', sessions).compactionPhase?.reason === 'タイムアウト');

  store.onEvent({ type: 'compaction', sessionId: 's_owl', phase: 'complete', afterTokens: 24_000 }, sessions);
  const afterCompact = store.read('s_owl', sessions);
  t.ok('compaction complete で状態を消し、afterTokens で使用量を即時更新する',
    afterCompact.compactionPhase === null && afterCompact.usage?.usedTokens === 24_000 && afterCompact.usage?.windowTokens === 200_000);

  store.onEvent({ type: 'contextRebuild', sessionId: 's_owl', phase: 'start' }, sessions);
  t.ok('contextRebuild start で組み立て直し中を保持する', store.read('s_owl', sessions).rebuildPhase?.phase === 'start');

  store.onEvent({ type: 'contextRebuild', sessionId: 's_owl', phase: 'complete', afterTokens: 16_000 }, sessions);
  const afterRebuild = store.read('s_owl', sessions);
  t.ok('contextRebuild complete で状態を消し、afterTokens を反映する',
    afterRebuild.rebuildPhase === null && afterRebuild.usage?.usedTokens === 16_000);

  sessions = [
    { id: 's_owl', contextWindow: { usedTokens: 30_000, windowTokens: 200_000 }, compactionAt: 1900 },
    sessions[1],
  ];
  store.onSessionsRefreshed(sessions);
  const refreshed = store.read('s_owl', sessions);
  t.ok('sessionsRefreshed の後はサーバー正本の値（contextWindow・compactionAt）を使う',
    refreshed.usage?.usedTokens === 30_000 && refreshed.compactionAt === 1900, JSON.stringify(refreshed));

  // ---- 表示用ビュー（読み取り専用）
  t.ok('値が何も無ければ show: false',
    buildThreadContextView({ target: single, context: { usage: null, compactionAt: null, compactionPhase: null, rebuildPhase: null }, narrow: false, t: tr, compactNumber, compactTime }).show === false);

  const singleView = buildThreadContextView({
    target: single,
    context: { usage: { usedTokens: 84_000, windowTokens: 200_000 }, compactionAt: null, compactionPhase: null, rebuildPhase: null },
    narrow: false, t: tr, compactNumber, compactTime,
  });
  t.ok('1 体: subject は空、率と数値が揃い、読み上げ名に「操作を開く」を含まない',
    singleView.show && singleView.showMeter && singleView.subject === ''
    && singleView.amounts.rate === 42 && singleView.amounts.used === '84k' && singleView.amounts.window === '200k'
    && singleView.meterLabel.includes('42%') && !singleView.meterLabel.includes(tr('compaction.openActions'))
    && singleView.status.cancel === undefined && singleView.status.retry === undefined,
    JSON.stringify(singleView));

  const multiView = buildThreadContextView({
    target: recent,
    context: { usage: { usedTokens: 150_000, windowTokens: 200_000 }, compactionAt: 1700, compactionPhase: null, rebuildPhase: null },
    narrow: false, t: tr, compactNumber, compactTime,
  });
  t.ok('複数体 + 予約あり: subject に bot 名、meterLabel の先頭に bot 名と予約時刻、cancel ボタンは渡さない',
    multiView.show && multiView.showMeter && multiView.subject === 'Lynx'
    && multiView.phase === 'scheduled' && multiView.scheduled === true
    && multiView.meterLabel.startsWith('Lynx · ') && multiView.meterLabel.includes('75%') && multiView.meterLabel.includes('T1700')
    && multiView.status.phase === 'scheduled' && multiView.status.cancel === undefined,
    JSON.stringify(multiView));

  const narrowRunning = buildThreadContextView({
    target: recent,
    context: { usage: { usedTokens: 150_000, windowTokens: 200_000 }, compactionAt: null, compactionPhase: { phase: 'start' }, rebuildPhase: null },
    narrow: true, t: tr, compactNumber, compactTime,
  });
  t.ok('狭い画面の圧縮中: チャットと同じくメーターは隠れて状態チップに切り替わる',
    narrowRunning.show && narrowRunning.showMeter === false && narrowRunning.phase === 'running' && narrowRunning.status.narrow === true);

  const narrowScheduledOnly = buildThreadContextView({
    target: single,
    context: { usage: null, compactionAt: 1700, compactionPhase: null, rebuildPhase: null },
    narrow: true, t: tr, compactNumber, compactTime,
  });
  t.ok('狭い画面で予約だけあるときもメーター位置に時計を出す',
    narrowScheduledOnly.show && narrowScheduledOnly.showMeter === true && narrowScheduledOnly.scheduled === true && narrowScheduledOnly.amounts === null);

  // ---- 配線と読み取り専用の保証
  const composerSrc = read('web/ui/channels/ChannelComposer.tsx');
  const threadSrc = read('web/channels/thread.mjs');
  const usageTsx = read('web/ui/history/ContextUsage.tsx');
  const css = read('web/style.css');
  const compactionCss = read('web/compaction.css');
  const serverSrc = read('core/server.mjs');
  t.ok('thread-composer の UNUSED から contextMeterWrap と contextStripStatus を外し、読むだけの要素にしている',
    !/const UNUSED = \[[^\]]*contextMeterWrap/.test(composerSrc)
    && !/const UNUSED = \[[^\]]*contextStripStatus/.test(composerSrc)
    && composerSrc.includes('createRoot(els.contextMeterWrap)')
    && /<ContextStripMeter[^>]*\sreadOnly\s/.test(composerSrc)
    && usageTsx.includes('className="context-meter readonly"'));
  t.ok('thread.mjs が contextWindow・compaction・compactionSchedule・contextRebuild・sessionsRefreshed を購読している',
    ['contextWindow:', 'compaction:', 'compactionSchedule:', 'contextRebuild:', 'sessionsRefreshed()'].every((k) => threadSrc.includes(k)));
  t.ok('ContextStripMeter の readOnly と subject はオプショナル（チャット側の呼び出しを変えない）',
    /readOnly = false/.test(usageTsx) && /subject\?: string/.test(usageTsx));
  t.ok('CSS で #thContextStrip の順・tight・readonly・subject を定義し、700px 以下はチャット・スレッド・流れの 3 つとも帯を出さない（⋮ の中で見る）',
    css.includes(':is(#thContextStrip,#chFeedContextStrip) > .context-meter-wrap{order:2;flex:none}')
    && css.includes(':is(#contextStrip,#thContextStrip,#chFeedContextStrip) > :is(.context-meter-wrap,.context-strip-status),:is(#thContextStrip,#chFeedContextStrip) > .usage-chip{display:none}')
    && compactionCss.includes('.context-meter.readonly')
    && compactionCss.includes('.context-meter-subject'));
  t.ok('作業ボタンの面はボタン自身（.bg-chip）だけが持つ。チャットとスレッドで同じ紙の面の pill にし、帯・.work-entry には背景を付けない',
    css.includes('.bg-chip{background:var(--surface-paper)}')
    && !/#composer[^{]*\.bg-chip[^{]*\{/.test(css)
    && !/background/.test(css.split('\n').filter((line) => /^(:is\(#contextStrip|#contextStrip|#thContextStrip|#chFeedContextStrip|\.work-entry)/.test(line)).join('\n'))
    && !/background/.test(compactionCss.split('\n').find((line) => line.startsWith('.context-strip {')) ?? 'background'));
  t.ok('スレッドの送信予約の行は host.schedules()（schedules の出来事の全件）から読み、取り消す・今すぐ送る・編集が使える',
    read('web/channels/thread.mjs').includes("(host.schedules?.() ?? []).filter((r) => r.kind === 'post'")
    && read('web/channels/index.mjs').includes('host.schedules = () => scheduleEntries')
    && read('web/channels/index.mjs').includes('scheduleEntries = entries')
    && read('web/outbox.mjs').includes('ports.channelsUi.schedulesChanged(entries)'));
  t.ok('server.mjs は文脈の出来事をスレッドの枠だけへ足す（WATCH_EXEMPT は turnEnd のまま。ほかの画面へ全部は流さない）',
    /const WATCH_EXEMPT = new Set\(\["turnEnd"\]\)/.test(serverSrc)
    && /const THREAD_SLOT_EVENTS = new Set\(\[[^\]]*"compaction"[^\]]*"contextRebuild"/.test(serverSrc)
    && serverSrc.includes('!THREAD_SLOT_EVENTS.has(event.type)'));
}
