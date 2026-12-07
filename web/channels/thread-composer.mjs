// スレッドの入力欄（docs/design-system.md「入力欄と上端」「スレッドの空間モデル」）。Chats の会話の入力欄と同じ部品
// （web/composer/composer.mjs。骨組みは Chats の欄の写しで、id の頭は th: thPrompt・thSend…）に、スレッドの持ち物を足す:
//   - 「@」の補完と宛先の塊（mention-complete.mjs・mention-blocks.mjs）・誰も @ していない文への提案・@here / @everyone の人数の確認
//   - 書きかけはスレッドごとに端末へ（流れの入力欄と同じ入れ物。ch-composer.mjs の draftStore）
// 宛先のチップと、スレッドごとの設定のチップ（作業フォルダー・モデル・承認モード）は持たない。宛先は本文の @ だけで決まり、
// @ が無ければ前に答えた bot が受ける。設定は bot のページでだけ変える。行は添付と送信だけ。
// 例外が 1 つ: 行にある「ロゴ + モデル」の札は、いま実際に動いているエージェント・モデルを読むだけの札（▾ なし・面は開かない）。
// 押すと bot のページの「動かし方」へ移る＝設定を変える場所は今までどおり bot のページだけ（承認済み 2026-12-01。web/channels/agent-run.mjs）。
// 上段はサブエージェントのボタン・文脈のメーター（読むだけ）・自動圧縮の状態（読むだけ）・使用量の札を使う。再開は隠す（文脈のメーターは承認済み 2026-12-05）。
// 口は流れの入力欄（createChComposer）と同じ形にしてある（thread.mjs がそのまま使う）。
import { mountContextStripMeter, mountContextStripStatus, mountResendBand } from '../generated/react.mjs';
import { buildComposer, composerEls, createComposer } from '../composer/composer.mjs';
import { compactNumber, compactTime } from '../context-strip.mjs';
import { buildThreadContextView } from './thread-context.mjs';
import { setupMentionComplete } from './mention-complete.mjs';
import { setupMentionBlocks } from './mention-blocks.mjs';
import { draftStore, persistDrafts } from './ch-composer.mjs';
import { channelAttachmentHost } from './ch-attachments.mjs';
import { runMark } from '../arc.mjs';
import { el } from '../dom.mjs';
import { t } from '../i18n.mjs';
import { announce } from '../message-actions.mjs';
import { createNextActions } from './next-actions.mjs';
import { compactCommand, firstMentioned, parsePlan, scanSkills } from './feed-skills.mjs';

const PREFIX = 'th';
const SAVE_WAIT_MS = 400;
/** スレッドではまだ使わない部品（段ごとに開ける） */
const UNUSED = ['armedChip', 'draftSaved', 'resume', 'nextSettings',
  'resumeNote', 'armedNote', 'draftFail', 'connNote', 'cwdChip'];

/**
 * @param {object} o
 * @param {object} o.host setupChannels の host
 * @param {() => string|null} o.bucket 添付の置き場の分け先（チャンネルの id）
 * @param {() => object[]} o.candidates @ の候補
 * @param {() => { id: string, name: string, color?: number }[]} [o.blockBots] 本文の `@名前` を「顔＋名前」の塊に見せる bot（mention-blocks.mjs）
 * @param {() => object|null} [o.suggest] 誰も @ していないときに勧める bot
 * @param {(backend: string) => string} [o.backendLabel]
 * @param {(text: string) => Promise<{required: boolean, botIds: string[]}>} [o.wakePreview]
 * @param {() => string|null} [o.replyTo] 今選んでいる返信先
 * @param {(post: { text: string, attachments: object[], answerTo?: string, confirmedWake?: string[] }) => Promise<void>} o.onSend
 * @param {() => object|null} [o.receiver] @ の無い文を受ける bot（前に答えた bot。DM ならその bot）。いなければ null（誰も起きない）
 * @param {() => ({ sessionId: string|null, cwd: string }|null)} [o.session] 受ける bot の、このスレッドの会話（「/」の候補・`!`・/compact が使う）
 * @param {(bot: object) => ({ sessionId: string|null, cwd: string, backend?: string }|null)} [o.sessionOf] 本文で @ した bot の、このスレッドの会話（無ければ作業場所だけ）。/compact の宛先になる
 * @param {object} [o.skills] 「/」の候補の引き先（createFeedSkills。本文の @ の bot の分を合わせる）。無ければ session の cwd・backend だけで引く
 * @param {() => object[]} [o.schedules] このスレッドへの返信の予定（schedule.json の kind post。時刻順）
 * @param {(sessionId: string) => Promise<void>} [o.compact] 宛先の bot の会話を圧縮する（/compact）
 * @param {() => { id: string, text: string }[]} [o.pending] bot へ届く前のあなたの投稿（送信待ちの行。投稿の順）
 * @param {(postId: string) => Promise<void>} [o.withdrawPending] 送信待ちの投稿を取り下げる（［取り消し］・［編集］）
 * @param {(mark?: object) => void} [o.onStop] 送信の横の ■（作業中の返事を止める。通常の会話の中断と同じ形。出し入れは setStop）。mark = 確かめを開いた時の stopMark()（確かめを通らない呼び出しは無し）
 * @param {() => object} [o.stopMark] 確かめを開いた時に走っていた応答の印（botId → 開始時刻 ms）。止める時に onStop へ渡し、応答が替わったら確かめを閉じる
 * @param {() => Promise<object>|null} [o.readStopMark] 確かめを開いた時に、走っている応答の印をその場で読み直す（ほかのホストのスレッドは画面の状態が古くなるため）。読み直さない（手元のスレッド）なら null を返す。resolve した印で止め、reject したら印なしで今の応答を止める（今までの動き）。stopMark() が読み直した印を返すようになってから resolve する
 * @param {() => number} [o.liveChildren] 「中断」の確かめに出す、一緒に止まる動いている委譲の子の数（開いている間は描くたびに呼ぶ）
 * @param {(changed: () => void) => () => void} [o.watchChildren] 確かめを開いている間の子の増減の合図（戻り値で見張りを止める）
 */
export function createThreadComposer({ host, bucket = () => null, candidates, blockBots = () => [], suggest = () => null, backendLabel, wakePreview, replyTo = () => null, onSend, receiver = () => null, session = () => null, sessionOf = null, skills = null, onStop = () => {},
  stopMark = () => ({}), readStopMark = () => null, liveChildren = () => 0, watchChildren,
  schedules = () => [], compact = async () => {}, pending = () => [], withdrawPending = async () => {}, sendPending = async () => {}, edit: editHost = {}, nextActionScope, botOf }) {
  const form = buildComposer(PREFIX);
  form.classList.add('th-composer');
  form.noValidate = true;
  const els = composerEls(PREFIX, form);
  for (const part of UNUSED) if (els[part]) els[part].hidden = true;
  // 文脈メーターは読むだけ: ポップアップは使わず、表示時に React の readOnly な ContextStripMeter を contextMeterWrap に描く
  const meterId = els.contextMeter?.id;
  if (els.contextMeterPop) els.contextMeterPop.hidden = true;
  if (els.contextMeterWrap) els.contextMeterWrap.hidden = true;
  els.workEntry.hidden = false;
  // 読むだけの札: bot が決まるまでは隠しておく（thread.mjs の syncRunChip が描く）
  els.modelChip.hidden = true;
  els.abort.hidden = true;
  // 「中断」は押してすぐ止めず、確かめてから止める（押し間違いで止めない）。チャットの入力欄と同じ部品
  const abortConfirm = host.createAbortConfirmation();
  // 確かめを開いた時に走っていた応答の印。確かめている間に応答が替わったら閉じ、押したときはこの印で止める（新しい応答を止めない）
  // null = 印が取れなかった（読み直しが失敗した）。確かめは閉じず、止めるときは印なしで今の応答を止める（黙って何もしないよりよい）
  let askedMark = {};
  let askTicket = 0;                           // 前の確かめの読み直しの結果が、今の確かめの印を書き換えないように
  const markReplaced = () => {
    if (!askedMark) return false;
    const asked = Object.entries(askedMark);
    const now = stopMark();
    return asked.length ? !asked.some(([botId, at]) => now[botId] === at) : Object.keys(now).length > 0;
  };
  els.abort.onclick = () => {
    const ticket = ++askTicket;
    askedMark = stopMark();
    const reading = readStopMark();
    const fresh = reading
      ? reading.then(
        (mark) => { if (ticket === askTicket) askedMark = mark; },
        () => { if (ticket === askTicket) askedMark = null; },
      )
      : null;
    abortConfirm.ask({
      opener: els.abort,
      children: liveChildren,
      watch: watchChildren,
      // 読み直しの途中で押されたら、その結果（新しい印・取れなければ印なし）を待ってから止める
      confirm: () => {
        const stop = () => onStop(askedMark ?? undefined);
        if (fresh) void fresh.then(stop); else stop();   // 読み直さない（手元のスレッド）なら、今までどおりすぐ止める
      },
    });
  };

  // ---- スレッドの持ち物（提案・集団宛ての確認・@ の候補）。入力の箱の上に置く
  const notices = host.createComposerNotices(t, {
    cancelWake: () => dismissWake(),
    confirmWake: () => {
      if (pendingWake && !busy() && !disabled) void sendBody(pendingWake.body, pendingWake.botIds);
    },
  });
  const { wakeCard, wakeText, wakeButton } = notices;
  const list = el('ul', 'mention-list');
  list.id = `${PREFIX}Mentions`;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', t('channels:feed.mention.label'));
  list.hidden = true;
  els.cbox.before(notices.container, list);
  const input = els.prompt;
  input.setAttribute('aria-controls', list.id);

  let disabled = false, noteTimer = null, draftKey = null, saveTimer = null, pendingWake = null, pendingEdit = null;
  let nextActions;
  // 送っている持ち主（スレッド）。送信中はそのスレッドだけのもの: 別のスレッドへ移れば、そこではすぐ書いて送れる
  const sending = new Set();
  // 持ち主を離れている間に届いた失敗。戻ったときに入力欄の下へ出す
  const failures = new Map();
  const busy = () => sending.has(draftKey ?? '');
  const dismissWake = () => { pendingWake = null; wakeCard.hidden = true; };
  const say = (text, sticky = false) => {
    clearTimeout(noteTimer);
    els.settingsError.textContent = text ?? '';
    if (text && !sticky) noteTimer = setTimeout(() => { els.settingsError.textContent = ''; }, 6000);
  };

  // ---- 書きかけ
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!draftKey) return;
    // 「編集中」も下書きと一緒に残す。スレッドを開き直した直後（投稿を読むまで）は、読み込んだままの状態を持ち越す
    const snap = edit.snapshot() ?? pendingEdit;
    const d = { text: input.value ?? '', attached: c.attach.items, editing: input.editor.snapshotEditing(), at: Date.now(), ...(snap ? { edit: snap } : {}) };
    if (!d.text.trim() && !d.attached.length && !snap) draftStore().delete(draftKey); else draftStore().set(draftKey, d);
    persistDrafts();
    saveServerDraft();
  }
  // 下書きのサーバーの写し（drafts.*）。端末の写しが先で、ここは 1.5 秒まとめて追いかける。端末に無いスレッドを開いたら読む
  let serverTimer = 0;
  const saveServerDraft = () => {
    clearTimeout(serverTimer);
    const key = draftKey;
    // 編集中の字は、まだ送っていない書きかけではない（ほかの端末の下書きにしない。戻したあとの保存が上書きする）
    if (!key || edit.active || pendingEdit) return;
    const text = input.value, editing = input.editor.snapshotEditing();
    serverTimer = setTimeout(() => { host.invoke('drafts.save', { key, text, editing, at: Date.now() }).catch(() => {}); }, 1500);
  };
  async function loadServerDraft(key) {
    if (!key || input.value.trim()) return;
    const got = await host.invoke('drafts.load', { key }).catch(() => null);
    if (draftKey !== key || input.value.trim() || !got?.text) return;
    input.editor.restoreDraft(got.text, got.editing);
    blocks.decorate();
    c.fit();
  }

  const saveDraftSoon = () => { if (saveTimer === null) saveTimer = setTimeout(saveDraft, SAVE_WAIT_MS); };
  function adopt(owner, item) {
    const d = draftStore().get(owner) ?? { text: '', attached: [], at: 0 };
    draftStore().set(owner, { ...d, attached: [...d.attached, item], at: Date.now() });
    persistDrafts();
  }

  const c = createComposer({
    canSubmit: () => !disabled,
    els, prefix: PREFIX, t,
    attach: {
      host: channelAttachmentHost(host), bucket, owner: () => draftKey ?? '', accepts: () => !disabled, say, adopt,
      onChange: () => { dismissWake(); saveDraft(); paintHint(); },
    },
    wait: { runMark, onChange: () => syncSend() },
    keys: [(e) => mention.keydown(e), (e) => blocks.keydown(e), (e) => c.slash?.keydown(e), (e) => nextActions?.keydown(e)],
    onSubmit: () => submit(),
    onSchedule: () => c.sendMenu?.open(),
  });
  const att = c.attach;
  const mention = setupMentionComplete({ input, list, candidates, idPrefix: `${PREFIX}-mention`, backendLabel, onChange: () => paintHint() });
  // 本文の `@名前` を、顔＋名前の 1 つの塊に見せる（文書は `@名前` のまま）
  const blocks = setupMentionBlocks({ input, bots: blockBots });
  // 送信の日時（▾・送信の円の右クリックと長押し・Ctrl+Shift+Enter）。時刻が来たら人の投稿として 1 回だけ投稿する（channels.schedulePost）
  c.useSchedule({
    context: () => ({ available: Boolean(input.value.trim() || att.items.length) && !disabled }),
    environment: async () => (await host.scheduleEnvironment?.().catch(() => null)) ?? { persistent: true, hostZone: null },
    onSchedule: (at) => submit({ at }),
    onSendNow: () => submit({ at: null }),
  });
  // 発言の ⋯ › 「編集して再送信」「再送信」: いつもの入力欄を「編集中」にする（web/composer/edit-mode.mjs）。
  // 何を送るか・元の投稿の見せ方は thread.mjs（options.edit）。投稿を読み込むまでは、保存した状態を持っておく（syncEdit）
  const edit = c.useEdit({
    mountBand: mountResendBand,
    kind: 'reply', texts: { running: t('channels:thread.resend.running') }, announce: (text) => announce(text),
    host: {
      read: () => ({ text: input.value, attached: att.ordered(), editing: input.editor.snapshotEditing() }),
      write: ({ text, attached, editing }) => { c.shell?.reset?.(); att.restore(attached); input.editor.restoreDraft(text, editing); att.placeTail(); blocks.decorate(); c.fit(); paintHint(); },
      send: (ctx) => editHost.send(ctx), branch: (ctx) => editHost.branch(ctx),
      decorate: (id, on, tail) => editHost.decorate?.(id, on, tail), locate: (id) => editHost.locate?.(id),
      change: () => saveDraftSoon(),
    },
  });
  // 欄の「/」のスキル候補と /compact。宛先は本文の @ が先（先頭の 1 体）。@ が無ければ受ける bot（前に答えた bot）
  const destSession = () => {
    const bot = sessionOf ? firstMentioned(input.value ?? '', blockBots()) : null;
    return (bot ? sessionOf(bot) : null) ?? session();
  };
  // 「/」の候補は、本文で @ した bot それぞれの動く場所の分を合わせる（流れの欄と同じ web/channels/feed-skills.mjs）。@ が無ければ受ける bot のもの
  c.useSlash(skills ? {
    cwd: () => skills.key(input.value ?? ''),
    // 引く bot が 1 体もいないとき（受ける bot もいない）は、既定の場所の候補を出す
    load: (key) => (parsePlan(key).groups.length ? skills.load(key) : scanSkills(host, '')),
    headLabel: skills.headLabel, badge: skills.badge,
    canCompact: () => Boolean(destSession()?.sessionId),
    off: () => c.editor.inCode(),
  } : {
    cwd: () => destSession()?.cwd ?? '',
    backend: () => destSession()?.backend ?? '',
    canCompact: () => Boolean(destSession()?.sessionId),
    load: host.loadSkills,
    off: () => c.editor.inCode(),
  });
  // 欄の `!`: 受ける bot の、このスレッドの会話の作業場所で走らせる（結果は次の配達に付く。コマンド内の @ では宛先を替えない）
  c.useShell({
    availability: () => (session()?.sessionId ? { ok: true } : { ok: false, text: t('channels:thread.shellNoSession') }),
    where: () => ({ cwd: session()?.cwd ?? '' }),
    touch: () => matchMedia('(pointer:coarse)').matches,
    onAsText: () => submit(),
    onChange: () => c.fit(),
  });
  async function runShell() {
    const command = input.value;
    const s = session();
    if (!command.trim() || !s?.sessionId) return;
    input.value = '';
    c.shell.exit();
    saveDraft();
    try { await host.runShell({ sessionId: s.sessionId, runId: `th-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, command, ...(s.cwd ? { cwd: s.cwd } : {}) }); say(''); }
    catch (err) { c.shell.enter(); input.value = command; say(t('chat.shell.runFailed', { error: err?.message ?? String(err) }), true); }
  }
  // このスレッドへの返信の予定の行（送信待ちの行と同じ部品。今すぐ送る・編集・取り消す）
  const restoreOutboxText = text => {
    if (input.value.trim()) input.setRangeText(text + '\n\n', 0, 0);
    else input.value = text;
    input.focus();
    saveDraft();
  };
  const scheduleActions = {
    now: async (entry) => { await host.invoke('sessions.sendScheduledNow', { id: entry.id }); },
    cancel: async (entry) => { await host.invoke('sessions.cancelSchedule', { id: entry.id }); },
    // 本文を欄へ戻す（取り出した予定は時刻が来ても動かない）
    edit: async (entry) => {
      const taken = await host.invoke('sessions.cancelSchedule', { id: entry.id });
      const text = taken?.entry?.args?.prompt ?? entry.args?.prompt ?? '';
      restoreOutboxText(text);
    },
  };
  // 送信待ち（bot へ届く前のあなたの投稿）は、その投稿の下の 1 行（web/channels/thread.mjs の decorate）。
  // ［編集］は取り下げて本文を入力欄へ戻す、［取り消す］は取り下げる
  const pendingAction = async (postId, name) => {
    // ［いま送る］は取り下げずに、宛先を起こして送り直す（web/channels/thread.mjs の sendPending）
    if (name === 'send') { await sendPending(postId); return; }
    const row = pending().find((p) => p.id === postId);
    await withdrawPending(postId);
    if (name === 'edit' && row) restoreOutboxText(row.text);
  };
  /** 入力欄の上は送信予定だけ */
  function paintSchedules() {
    host.renderOutbox?.(els.outbox, schedules(), scheduleActions);
  }

  // クリップ: この端末のファイルを選ぶ（出どころの面はチャンネルには無い）
  els.attach.addEventListener('pointerdown', att.rememberAt, true);
  els.attach.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') att.rememberAt(); }, true);
  els.attach.addEventListener('click', () => { if (!disabled) els.fileIn.click(); });
  els.fileIn.onchange = () => { att.attachFiles([...els.fileIn.files]); els.fileIn.value = ''; };

  function syncSend() { els.send.disabled = busy() || disabled || Boolean(att.blockReason()); }

  // ---- 提案（誰も @ していない文に）。@ が無くても受ける bot がいる（前に答えた bot・DM の bot）ときは出さない
  function paintHint() {
    nextActions?.refresh();
    const text = input.value.trim();
    const bot = text && !disabled && !receiver() ? suggest() : null;
    notices.showHint(bot && !/@/.test(text) ? bot.name : '', () => {
      input.setRangeText(`@${bot.name} `, 0, 0, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
  }

  // ---- 送る
  // 送り直し（応答が届かなかった）でも二重に投稿しないよう、同じ中身には同じ clientId を使う（サーバーが同じ id の投稿を作らない）
  // 送り直しの id はスレッドごと（並べて送ったほかのスレッドの応答で消さない）
  const attempts = new Map();
  const clientIdOf = (owner, body, at) => {
    const key = JSON.stringify([body, at ?? null]);
    if (attempts.get(owner)?.key !== key) attempts.set(owner, { key, id: `th-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` });
    return attempts.get(owner).id;
  };
  // 送った版（押した時の字と添付）。応答が届いたとき、片付けてよいのはこの版のままの下書きだけ
  const versionOf = (text, items) => JSON.stringify([text ?? '', items ?? []]);
  function clearSent(owner, version) {
    if ((draftKey ?? '') === owner) {
      if (versionOf(input.value, c.attach.items) !== version) return;   // 送っている間に書き足した: 残す
      input.value = '';
      att.clear();
      dismissWake();
      saveDraft();
      paintHint();
      c.fit();
      return;
    }
    const d = draftStore().get(owner);
    if (!d || versionOf(d.text, d.attached) !== version) return;
    if (d.edit) draftStore().set(owner, { text: '', attached: [], at: Date.now(), edit: d.edit }); else draftStore().delete(owner);
    persistDrafts();
    if (owner) host.invoke('drafts.save', { key: owner, text: '', at: Date.now() }).catch(() => {});
  }
  async function sendBody(body, confirmedWake, at = null) {
    // 送り先（持ち主）と版は押した時に決める。応答を待つ間に別のスレッドへ移っても、片付けと失敗の知らせはこのスレッドへ
    const owner = draftKey ?? '';
    const version = versionOf(input.value, c.attach.items);
    const clientId = clientIdOf(owner, body, at);
    sending.add(owner);
    failures.delete(owner);
    syncSend();
    wakeButton.disabled = true;
    say('');
    try {
      if (host.botEnablement && !await host.botEnablement.request(input)) return;
      if ((draftKey ?? '') !== owner) return;
      await onSend({ ...body, ...(confirmedWake ? { confirmedWake } : {}), clientId, ...(at ? { at } : {}) });
      attempts.delete(owner);
      const target = replyTo();
      if ((draftKey ?? '') !== owner || !target || target === body.answerTo) clearSent(owner, version);
    } catch (err) {
      const message = t('channels:feed.composer.failed', { error: err?.message ?? String(err) });
      if ((draftKey ?? '') === owner) { dismissWake(); say(message, true); } else failures.set(owner, message);
    } finally {
      sending.delete(owner);
      syncSend();
      wakeButton.disabled = false;
    }
  }
  function composePost() {
    const body = att.compose(input.value);
    const answerTo = replyTo();
    return answerTo ? { ...body, answerTo } : body;
  }
  async function submit({ at = null } = {}) {
    if (edit.active) return edit.send();
    if (busy() || disabled || pendingWake) return;
    if (c.shell?.active) return runShell();
    if (c.shell?.blocked) return c.shell.flash?.();
    c.slash?.close();
    const body = composePost();
    if (!body.text.trim() && !body.attachments.length) return;
    const block = att.blockReason();
    if (block) { say(block); att.flash(); return; }
    // /compact: 宛先の bot の、このスレッドの会話を圧縮する（投稿にはしない）
    if (!body.attachments.length && compactCommand(body.text, blockBots())) {
      const s = destSession();
      if (!s?.sessionId) { say(t('channels:thread.compactNoSession')); return; }
      const owner = draftKey ?? '';
      const sent = input.value;
      sending.add(owner); syncSend();
      try { await compact(s.sessionId); if (owner === (draftKey ?? '') && input.value === sent) { input.value = ''; saveDraft(); paintHint(); c.fit(); } }
      catch (err) { if (owner === (draftKey ?? '')) say(t('channels:feed.composer.failed', { error: err?.message ?? String(err) }), true); }
      finally { sending.delete(owner); syncSend(); }
      return;
    }
    if (at) { await sendBody(body, null, at); return; }
    if (wakePreview && /[@＠](?:here|everyone)(?![\p{L}\p{N}_-])/iu.test(body.text)) {
      const owner = draftKey ?? '';
      sending.add(owner);
      syncSend();
      try {
        const preview = await wakePreview(body.text);
        if (owner !== (draftKey ?? '') || JSON.stringify(composePost()) !== JSON.stringify(body)) return;
        if (preview.required) {
          pendingWake = { body, botIds: preview.botIds };
          wakeText.textContent = t('channels:feed.wakeConfirm.count', { count: preview.botIds.length });
          wakeCard.hidden = false;
          wakeButton.focus();
          return;
        }
      } catch (err) { if (owner === (draftKey ?? '')) say(t('channels:feed.composer.failed', { error: err?.message ?? String(err) }), true); return; }
      finally { sending.delete(owner); syncSend(); }
    }
    await sendBody(body);
  }
  input.addEventListener('input', () => { dismissWake(); if (els.settingsError.textContent && !busy()) say(''); paintHint(); saveDraftSoon(); });
  input.addEventListener('blur', saveDraft);
  const onHidden = () => { if (document.visibilityState === 'hidden') saveDraft(); };
  document.addEventListener('visibilitychange', onHidden);
  addEventListener('pagehide', saveDraft);
  // 箱のどこを押しても字の欄へ（Chats の入力欄と同じ）
  els.cbox.addEventListener('pointerdown', (e) => {
    // 候補の一覧（「/」「@」。.clist）は除く: pointerdown を止めると、タッチでは mousedown が来ず、候補を選べない
    if (e.target.closest('button, .md-b, [contenteditable], input, .clist')) return;
    e.preventDefault();
    input.focus();
  });

  if (nextActionScope) nextActions = createNextActions({
    host, input, box: els.cbox, scope: nextActionScope, botOf,
    blocked: () => disabled || busy() || edit.active || pendingEdit || c.shell?.active || c.shell?.blocked || att.items.length > 0,
  });

  // ---- 入力欄の上の帯: 文脈のメーター（読むだけ）・自動圧縮の状態（読むだけ）。帯は列の幅で縮める（チャットの fitContextStrip と同じ）
  let contextData = null;
  let contextShown = false;
  let paintContextMeter = null, paintContextStatus = null;
  const stripPhone = matchMedia('(max-width:480px)');
  let stripLevel = 0;
  const stripNeed = [];
  const stripIsNarrow = () => stripPhone.matches || stripLevel > 0;
  function syncStripVisible() {
    if (!els.contextStrip) return;
    const prev = els.contextStrip.hidden;
    els.contextStrip.hidden = els.workEntry.hidden && els.usageChip.hidden && !contextShown;
    els.contextStrip.classList.toggle('compact', stripIsNarrow());
    if (prev && !els.contextStrip.hidden) fitStrip();
  }
  function fitStrip() {
    const strip = els.contextStrip;
    if (!strip) return;
    const width = strip.getBoundingClientRect().width;
    strip.classList.toggle('compact', stripIsNarrow());
    if (strip.hidden || !width) return;
    const set = (next) => {
      stripLevel = next;
      strip.classList.toggle('compact', stripIsNarrow());
      strip.classList.toggle('tight', stripLevel > 1);
    };
    const need = () => {
      const left = strip.getBoundingClientRect().left;
      let right = 0;
      for (const node of strip.children) if (node.offsetParent) right = Math.max(right, node.getBoundingClientRect().right - left);
      return right;
    };
    const before = stripLevel;
    while (stripLevel > 0 && width >= stripNeed[stripLevel - 1]) set(stripLevel - 1);
    if (stripLevel !== before) paintContextNow();
    while (stripLevel < 2 && need() > width + 0.5) {
      stripNeed[stripLevel] = need();
      set(stripLevel + 1);
      paintContextNow();
    }
  }
  function paintContextNow() {
    const view = contextData
      ? buildThreadContextView({ target: contextData.target, context: contextData.context, narrow: stripIsNarrow(), t, compactNumber, compactTime })
      : { show: false };
    contextShown = Boolean(view.show);
    if (els.contextStripStatus) paintContextStatus ??= mountContextStripStatus(els.contextStripStatus);
    if (!view.show) {
      if (els.contextMeterWrap) els.contextMeterWrap.hidden = true;
      paintContextStatus?.({});
      els.contextStrip?.removeAttribute('data-phase');
      syncStripVisible();
      return;
    }
    if (els.contextStrip) els.contextStrip.dataset.phase = view.phase ?? '';
    if (els.contextMeterWrap) els.contextMeterWrap.hidden = !view.showMeter;
    if (view.showMeter && els.contextMeterWrap) {
      paintContextMeter ??= mountContextStripMeter(els.contextMeterWrap);
      paintContextMeter({
        id: meterId,
        label: view.meterLabel,
        amounts: view.amounts,
        narrow: stripIsNarrow(),
        scheduled: view.scheduled,
        time: view.time,
        readOnly: true,
        subject: view.subject || undefined,
      });
    }
    paintContextStatus?.(view.status);
    syncStripVisible();
  }
  function setContext(next) {
    contextData = next ?? null;
    paintContextNow();
    fitStrip();
  }
  const stripWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitStrip()) : null;
  if (stripWatch) {
    for (const node of [els.contextStrip, els.contextMeterWrap, els.usageChip, els.contextStripStatus, els.workEntry]) {
      if (node) stripWatch.observe(node);
    }
  }
  const onStripPhoneChange = () => { paintContextNow(); fitStrip(); };
  stripPhone.addEventListener('change', onStripPhoneChange);

  return {
    dismissWake,
    showReplyTarget: notices.showReplyTarget,
    hasOpenSuggestions: () => !list.hidden || Boolean(els.skillList && !els.skillList.hidden),
    el: form,
    nextActions,
    work: { strip: els.contextStrip, entry: els.workEntryButton, wrap: els.workEntry, usageChip: els.usageChip, runChip: els.modelChip },
    setContext,
    syncStripVisible,
    hasContext: () => contextShown,
    input,
    editor: c.editor,
    attach: att,
    composer: c,
    focus: () => input.focus({ preventScroll: true }),
    setPlaceholder(text) { input.placeholder = text; },
    setDisabled(on, reason = '') {
      disabled = Boolean(on);
      input.disabled = disabled;
      form.classList.toggle('disabled', disabled);
      syncSend();
      say(on ? reason : '', true);
      paintHint();
    },
    refresh() { blocks.decorate(); paintHint(); paintSchedules(); c.fit(); },
    /** 送信の横の ■ を出し入れする。disabled は止めている最中 */
    setStop({ show = false, disabled = false } = {}) {
      // 応答が自然に終わった・次の応答に替わったら確かめも閉じる（止めるものが無い・開いた時と別の応答なのに「中断する」を押せる状態を残さない）
      if (!show || (abortConfirm.open && markReplaced())) abortConfirm.close();
      els.abort.hidden = !show;
      els.abort.disabled = disabled;
      c.fit();
    },
    /** 予定が動いた */
    paintSchedules,
    /** 送信待ちの投稿の下の［編集］［取り消す］ */
    pendingAction,
    say,
    clear() { dismissWake(); input.value = ''; att.clear(); say(''); saveDraft(); paintHint(); },
    mention,
    setDraftKey(key) {
      if (key === draftKey) return;
      abortConfirm.close();
      dismissWake();
      saveDraft();
      edit.reset();
      pendingEdit = null;
      draftKey = key;
      const d = key ? draftStore().get(key) : null;
      att.restore(d?.attached);
      input.editor.restoreDraft(d?.text ?? '', d?.editing);
      att.placeTail();
      blocks.decorate();
      // 編集中だったスレッドは、投稿を読み込んだあと（syncEdit）に「編集中」へ戻す
      if (d?.edit) pendingEdit = d.edit;
      if (!d) void loadServerDraft(key);   // この端末に写しが無い: サーバーの写しを読む（ほかの端末で書いた続き）
      say(failures.get(key ?? '') ?? '', true);
      failures.delete(key ?? '');
      syncSend();
      paintHint();
    },
    saveDraft,
    /** 「編集して再送信」の状態（begin・cancel など） */
    edit,
    /** 投稿を読み込んだ・増減した: 保存した編集中を戻す。元の投稿が無くなっていたら編集をやめ、消えるものの見立てが変わっていたら帯を直す */
    syncEdit() {
      if (edit.sending) return;
      if (pendingEdit) {
        const saved = pendingEdit;
        pendingEdit = null;
        edit.restore(saved, (id) => editHost.target?.(id) ?? null);
        return;
      }
      if (!edit.active) return;
      const found = editHost.target?.(edit.id);
      if (!found) edit.targetLost(); else edit.setTail(found.tail);
    },
    bindDropZone: (zone) => att.bindDropZone(zone),
    /** 通話モードの差し込み口の composer（web/voice/index.mjs）。マイクとスピーカーは送信の左のスロット */
    voiceSlot: () => c.voiceSlot(),
    destroy() {
      saveDraft();
      abortConfirm.dispose();
      stripWatch?.disconnect();
      stripPhone.removeEventListener('change', onStripPhoneChange);
      document.removeEventListener('visibilitychange', onHidden);
      removeEventListener('pagehide', saveDraft);
      notices.destroy();
      c.destroy();
    },
  };
}
