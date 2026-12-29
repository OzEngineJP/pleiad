// 子の会話のモーダルの入力欄。メインの会話の入力欄と同じ部品
// （web/composer/composer.mjs。骨組みは Chats の欄の写しで、id の頭は wk: wkPrompt・wkSend…）を、モーダルの会話の面の下に置く。
//   - 送る先は「いま詳細に出している子」。下書き・添付・送信中・送信待ちは子ごとに持ち、メインの下書きとも混ざらない
//   - 送る核はメインと同じ（web/composer/sender.mjs）。受け取り（receipts）は会話の id で引くので、メインと共用できる
//   - 出す部品: 字の欄・＋（メインと同じ「この端末から / ホストから」のメニュー）・モデル / effort / 作業場所 / 承認モードのチップ・/ のスキル・
//     送信と ▾（日時の指定）・送信予定の行（今すぐ送る・編集・取り消す）・文脈の帯（メーター・圧縮）・使用量の札・中断・再開
//   - 出さない部品: 通話・バックグラウンドの入口・編集して再送信・↑ の呼び出し（recall）・`!`（シェルの行）・予定の編集中の札・下書きの保存の札
//     （差は 「主との違い」）
// 入力欄は #workBody の外に置く。詳細の読み直し（refreshDetail）は #workBody の中身だけを作り直すので、打っている途中の文字・
// カーソル・IME の変換・添付は、子が流れている間も消えない。
import { buildComposer, composerEls, createComposer } from './composer.mjs';
import { createSender, sendAttachments } from './sender.mjs';
import { commentMessage, parseCommentBlock } from '../comment-text.mjs';
import { annotatePictures, attachmentPlans, keepUnattachedInk } from '../chat-annotations.mjs';
import { sendAttachment } from '../attach-upload.mjs';
import { inkEntries, sentInks } from '../preview-ink.mjs';
import { mountContextStripMeter, mountContextStripStatus, renderOutbox } from '../generated/react.mjs';
import { runMark } from '../arc.mjs';
import { t } from '../i18n.mjs';
import { setupAttachMenu } from '../attach-menu.mjs';
import { show, hide } from '../motion.mjs';
import { setShownOnChange } from '../ui/shown-state.mjs';

const PREFIX = 'wk';
const SAVE_WAIT_MS = 400;
/** モーダルでは使わない部品（メインでだけ出る）。中断は setStop、帯の文脈は setContext で出し入れする */
const UNUSED = ['armedChip', 'draftSaved', 'armedNote', 'draftFail', 'connNote', 'workEntry'];

/**
 * @param {object} h 呼び出し側（web/client.mjs）が渡す持ち分
 * @param {HTMLElement} h.slot 入力欄を置く場所（#workComposerSlot）
 * @param {(cwd: string, backend?: string, options?: { current: () => boolean, hostId?: string }) => AsyncIterable<object>|Promise<any>} h.slashSkills 「/」の候補（読めたものから順に届くイテレーター。web/slash-skills.mjs）
 * @param {(sessionId: string, messageId: string) => Promise<any>} h.editQueued
 * @param {{ get: (id: string) => object|undefined, set: (id: string, value: object) => Promise<void> }} h.drafts 会話ごとの下書き（メインと同じ入れ物）
 * @param {object} h.attachHost 添付が使うホスト（operations・whenOnline・openImage・filePreview）
 * @param {(owner: string, item: object) => Promise<void>} h.adopt 送っている間に別の子へ移った添付を、持ち主の下書きへ積む
 * @param {(text: string) => void} h.notify
 * @param {(childId: string) => string} h.agentLang 添付の印を書く言語
 * @param {{ attachedKey: (p: string) => string, attachmentLine: (lang: string, p: string) => string }} h.format
 * @param {object} h.send メインと同じ送る核の道具（accept・limitOp・randomId・receipts・saveReceipts・refreshOutbox）と、
 *   送りかけの吹き出しの持ち分（sending: 応答を待つ messageId の集合・local: 送れなかった姿・shown(id): その子の会話の面があるか・
 *   paintRow(id, retry): 吹き出しを描く・settle(messageId): 受け取りを片付ける）
 * @param {Set<string>} h.submitting 送っている途中の会話（メインと共有。二重に送らない）
 * @param {() => Promise<void>} h.settled 設定の保存が済むのを待つ（日時を指定した送信だけ。今すぐの送信は押した時の設定を一緒に送る）
 * @param {(childId: string) => { cwd?: string, mode?: string }} h.sendOptions 送るときに添える作業場所・承認モード
 * @param {(childId: string) => object|undefined} h.captureSettings 押した時の子の設定（メインの captureSendSettings と同じ形。決められなければ undefined）
 * @param {{ get: (childId: string) => object, on: Record<string, (childId: string, ...args: any[]) => void> }} h.controls チップ（モデル・effort・作業場所・承認モード）
 * @param {{ schedules: (id: string) => object[], cancelSchedule: (id: string, hostId: string) => Promise<any>, sendScheduledNow: (id: string, hostId: string) => Promise<any> }} h.outbox 送信予定（送信待ちは会話の中の吹き出し）
 * @param {() => Promise<object>} h.environment 送信の日時の面の前提（常駐しているか）
 * @param {(childId: string) => string} h.cwdOf スキル候補を引く作業場所（添付のメニューでホストのファイルを最初に開く場所でもある）
 * @param {(id: string) => string | null} h.hostOf 子の会話のホスト（分からなければ null）
 * @param {(hostId: string | null) => string | undefined} h.hostName 添付のメニューの見出しに出すホストの名前
 * @param {(childId: string) => string} h.compactNote /compact を使えない理由
 * @param {(item: object) => void} h.onStop 中断ボタンを押した（送るものは呼び出し側が決める。web/work-stop.mjs）
 * @param {() => void} h.onStripLevel 帯を縮める段が変わった（呼び出し側が narrow を見て帯の字を描き直す）
 * @param {(childId: string) => void} h.onResume 再開ボタンを押した（web/interrupt.mjs の再開。呼び出し側が送る）
 * @param {(childId: string) => void} h.compact 文脈のメーターのメニューの［今すぐ圧縮］（この子の会話を圧縮する）
 * @param {() => void} h.compactionSettings メニューの［設定］（自動圧縮の設定のページを開く）
 */
export function createWorkComposer(h) {
  const operations = h.operations;
  const form = buildComposer(PREFIX);
  form.classList.add('wk-composer');
  form.noValidate = true;
  const els = composerEls(PREFIX, form);
  const unmountNotice = h.mountSendNotice?.(els.connNoteHost);
  // まだ文書に付いていない（付ける前）ので、hide は動かさずにその場で隠すだけ
  for (const part of UNUSED) if (els[part]) hide(els[part]);
  hide(form);
  hide(els.contextStrip);
  const input = els.prompt;
  // 入力欄の無い子（ホストに任せた根）には、入力欄の位置に中断だけを出す。入力欄の中断と同じ部品（同じ形）
  const solo = document.createElement('div');
  // コメントの束の置き場は、写しの欄から外した #commentTray の代わりに、solo の素の div を写して作る
  const trayHost = solo.cloneNode(false);
  trayHost.className = 'pv-c-tray';
  trayHost.id = `${PREFIX}CommentTray`;
  solo.className = 'work-stop-only';
  hide(solo);
  const soloButton = els.abort.cloneNode(true);
  soloButton.id = 'wkStopOnly';
  show(soloButton);
  solo.append(soloButton);
  hide(els.abort);
  h.slot.append(form);
  h.slot.append(solo);
  els.abort.onclick = soloButton.onclick = () => { if (shownItem) h.onStop?.(shownItem); };
  els.resume.onclick = () => { if (childId) h.onResume?.(childId); };
  // 中断中の入力欄のプレースホルダ（メインの syncResume と同じ。中断が終われば元へ戻す）
  let normalPlaceholder = null;

  let childId = null, shownItem = null, saveTimer = null, noteTimer = null;
  const attachedBy = new Map();   // 子 -> 添付の札（子ごと。メインの state.attached とは別）
  const loaded = new Set();       // 下書きを欄に入れ終えた子（読み直しのたびに入れ直さない）
  const sentPreviews = new Map(); // 送信中の messageId -> 送る直前のコメントと書き込みの写し（送れたら写した分だけ消す）
  let draftAtOpen;
  const notesOf = (id) => (id ? h.previewComments?.get(id) ?? [] : []);
  // 入力欄の上のコメントの束。この子の会話（childId）の scope だけを読む（メインの会話の束とは混ざらない）
  els.prompt.before(trayHost);
  const commentTray = h.mountCommentTray?.(trayHost, {
    scope: () => childId,
    open: (comment) => {
      if (comment.path) h.filePreview?.open({ path: comment.path, line: null }, null);
      else document.dispatchEvent(new CustomEvent('pleiad-chat-reopen', { detail: { id: comment.file } }));
    },
  }) ?? null;
  const unwatchComments = h.previewComments?.watch?.(() => { if (childId) sync(); }) ?? null;

  const say = (text, sticky = false) => {
    clearTimeout(noteTimer);
    els.settingsError.textContent = text ?? '';
    if (text && !sticky) noteTimer = setTimeout(() => { els.settingsError.textContent = ''; }, 6000);
  };

  let abortOn = !els.abort.hidden, soloOn = false, resumeOn = !els.resume.hidden;
  const paintSolo = (visible, disabled) => { setShownOnChange(solo, visible, { kind: 'fast' }); soloButton.disabled = disabled; };

  // ---- 書きかけ（子ごと。メインの下書きと同じ入れ物に、子の id で置く）
  const snapshot = () => {
    const text = input.value ?? '', attached = att.items.slice();
    // 版（revision）はメインの下書きと同じ決まり: 中身が変わったときだけ新しくする。送った版の受け取りと突き合わせる
    const old = h.drafts.get(childId);
    const same = old?.revision && old.text === text && JSON.stringify(old.attached ?? []) === JSON.stringify(attached);
    return { text, attached, editing: c.editor.snapshotEditing(), version: 2, revision: same ? old.revision : h.send.randomId(), dirty: true };
  };
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!childId || !loaded.has(childId)) return Promise.resolve();
    return h.drafts.set(childId, snapshot()).catch(() => {});
  }
  const saveDraftSoon = () => {
    if (!childId || !loaded.has(childId)) return;
    if (operations) operations.editDraft(childId, snapshot());
    else if (saveTimer === null) saveTimer = setTimeout(() => { saveDraft(); }, SAVE_WAIT_MS);
  };

  const c = createComposer({
    els, prefix: PREFIX, t,
    canSubmit: () => Boolean(childId),
    attach: {
      host: h.attachHost,
      owner: () => childId,
      store: { get: () => attachedBy.get(childId) ?? [], set: (items) => { if (childId) attachedBy.set(childId, items); } },
      accepts: () => c.wait.accepts(),
      say: (text) => say(text),
      notify: (text) => h.notify(text),
      onChange: () => saveDraftSoon(),
      changeOnAtoms: false,
      onRender: () => sync(),
      adopt: (owner, item) => h.adopt(owner, item),
      thumbnails: true,
      locale: () => (childId ? h.agentLang(childId) : undefined),
    },
    wait: { runMark, onChange: () => sync() },
    keys: [(e) => c.slash?.keydown(e)],
    onSubmit: () => submit(),
    onSchedule: () => c.sendMenu?.open(),
  });
  const att = c.attach;

  // ---- 入力欄の上の帯: 文脈のメーター（メインと同じメニュー）・圧縮の状態・使用量のチップ
  let contextParts = null;
  let paintContextMeter, paintContextStatus;
  const paintMeter = h.mountContextMeterMenu(els.contextMeterPop);
  const syncMeter = () => {
    const disabled = !contextParts?.canCompact || Boolean(contextParts?.compacting);
    paintMeter({
      prefix: PREFIX, disabled, reason: disabled ? contextParts?.why : undefined,
      compact: () => { closeMeter(); if (childId) h.compact(childId); },
      settings: () => { closeMeter(); h.compactionSettings(); },
    });
  };
  // 開いているか。隠す動きの間は hidden がまだ外れているので、開閉の印（aria-expanded）で見る
  const meterOpen = () => els.contextMeter.getAttribute('aria-expanded') === 'true';
  const closeMeter = (focus = false) => {
    hide(els.contextMeterPop, { kind: 'fast' });
    els.contextMeter.setAttribute('aria-expanded', 'false');
    if (focus) els.contextMeter.focus();
  };
  els.contextMeter.onclick = () => {
    if (meterOpen()) return closeMeter(true);
    show(els.contextMeterPop, { kind: 'fast' });
    els.contextMeter.setAttribute('aria-expanded', 'true');
    syncMeter();
    els.contextMeterPop.querySelector('button:not(:disabled)')?.focus();
  };
  const outsideMeter = (e) => { if (meterOpen() && !e.target.closest?.('.context-meter-wrap')) closeMeter(); };
  document.addEventListener('pointerdown', outsideMeter);
  document.addEventListener('focusin', outsideMeter);
  els.contextMeterWrap.addEventListener('keydown', (e) => {
    if (!meterOpen()) return;
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMeter(true); }
    else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
      const items = [...els.contextMeterPop.querySelectorAll('button:not(:disabled)')];
      const index = items.indexOf(document.activeElement);
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? items.length - 1 : (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      e.preventDefault(); items[next]?.focus();
    }
  });
  function paintStrip() {
    const parts = childId ? contextParts : null;
    if (!childId) els.usageChip.hidden = true;
    const meter = Boolean(parts?.amounts);
    setShownOnChange(els.contextMeterWrap, meter, { kind: 'fast' });
    if (meter) {
      paintContextMeter ??= mountContextStripMeter(els.contextMeter);
      paintContextMeter({ amounts: parts.amounts, narrow: narrow(), scheduled: false, time: '' });
      els.contextMeter.setAttribute('aria-label', parts.label);
      if (meterOpen()) syncMeter();
    } else closeMeter();
    els.contextStrip.dataset.phase = parts?.phase ?? '';
    paintContextStatus ??= mountContextStripStatus(els.contextStripStatus);
    paintContextStatus({ workDialog: true, narrow: narrow(), phase: parts?.phase, reason: parts?.reason, retry: parts?.retry });
    setShownOnChange(els.contextStrip, Boolean(childId && (parts || !els.usageChip.hidden)), { kind: 'fast' });
  }

  // 帯は列の幅で縮める（メインの fitContextStrip と同じ。段 0 は広い形、1 は 480px 以下と同じ形（.compact）、2 は棒も外す（.tight））。
  // 入り切らなければ 1 段縮め、縮めたときに要った幅を覚えて、列がそこまで広がったら 1 段戻す
  const phone = matchMedia('(max-width:480px)');
  let level = 0;
  const stripNeed = [];
  const narrow = () => phone.matches || level > 0;
  function fitStrip() {
    const strip = els.contextStrip;
    const width = strip.getBoundingClientRect().width;
    strip.classList.toggle('compact', narrow());
    if (strip.hidden || !width) return;
    const set = (next) => {
      level = next;
      strip.classList.toggle('compact', narrow());
      strip.classList.toggle('tight', level > 1);
    };
    // 札が要る幅。押せる範囲の ::before が帯の外へ 2px 出るので、scrollWidth ではなく札の右端で測る
    const need = () => {
      const left = strip.getBoundingClientRect().left;
      let right = 0;
      for (const node of strip.children) if (node.offsetParent) right = Math.max(right, node.getBoundingClientRect().right - left);
      return right;
    };
    const before = level;
    while (level > 0 && width >= stripNeed[level - 1]) set(level - 1);
    if (level !== before) h.onStripLevel?.();
    while (level < 2 && need() > width + 0.5) {
      stripNeed[level] = need();
      set(level + 1);
      h.onStripLevel?.();
    }
  }
  const watch = new ResizeObserver(() => fitStrip());
  for (const node of [els.contextStrip, els.contextMeterWrap, els.usageChip, els.contextStripStatus]) watch.observe(node);
  const onPhoneChange = () => { fitStrip(); h.onStripLevel?.(); };
  phone.addEventListener('change', onPhoneChange);

  // 設定のチップ（モデルと effort・作業場所・承認モード）。値は子の行、変えると次のターンから効く（メインと同じ予約）
  c.useControls({
    listFolders: h.listFolders,
    get: () => h.controls.get(childId),
    on: Object.fromEntries(Object.keys(h.controls.on).map((name) => [name, (...args) => h.controls.on[name](childId, ...args)])),
    agentCard: h.mountAgentCard,
    workspacePlace: h.mountWorkspacePlace,
  });
  c.useSchedule({
    context: () => ({ available: Boolean(childId && (input.value.trim() || att.items.length || notesOf(childId).length)) }),
    environment: () => h.environment(),
    onSchedule: (at) => submit({ at }),
    onSendNow: () => submit({ at: null }),
  });
  c.useSlash({
    cwd: () => (childId ? h.cwdOf(childId) : ''),
    backend: () => (childId ? h.backendOf?.(childId) ?? '' : ''),
    host: () => (childId ? h.hostOf(childId) : ''),
    canCompact: () => false,
    compactNote: () => (childId ? h.compactNote(childId) : ''),
    load: h.slashSkills,
    off: () => c.editor.inCode(),
  });

  // クリップ: メインと同じ「この端末から / ホストから」のメニュー（web/attach-menu.mjs）。面は欄の中（ダイアログの中）に置く。
  // フォルダーを送る入口（デスクトップ版のリモートの窓だけ）は、送り先がメインの会話なのでここでは出さない
  const attachMenu = setupAttachMenu({
    button: els.attach, id: 'wkAttachPop', anchor: els.cwdPop,
    sources: () => ({ folder: false }), upload: null,
    pickFiles: () => { if (childId) els.fileIn.click(); },
    recent: () => [], listFiles: h.attachHost.operations.listFiles,
    hostId: () => (childId ? h.hostOf(childId) : null), hostName: h.hostName, startDir: () => (childId ? h.cwdOf(childId) : ''),
    attachHost: (files) => { if (childId) att.attachHost(files); },
  });
  els.attach.title = t('chat.attach.source.buttonTitle');
  els.attach.setAttribute('aria-label', els.attach.title);
  els.attach.setAttribute('aria-haspopup', 'dialog');
  els.attach.setAttribute('aria-expanded', 'false');
  els.attach.addEventListener('pointerdown', att.rememberAt, true);
  els.attach.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') att.rememberAt(); }, true);
  els.fileIn.onchange = () => { att.attachFiles([...els.fileIn.files]); els.fileIn.value = ''; };
  // 箱のどこを押しても字の欄へ（チップ・ボタンは除く）
  els.cbox.addEventListener('pointerdown', (e) => {
    if (e.target === input || e.target.closest?.('button, a, [role=button], input')) return;
    queueMicrotask(() => input.focus());
  });
  input.addEventListener('blur', () => { saveDraft(); });
  const onVisibility = () => { if (document.visibilityState === 'hidden') saveDraft(); };
  if (!operations) {
    document.addEventListener('visibilitychange', onVisibility);
    addEventListener('pagehide', saveDraft);
  }

  // ---- 送信待ち・予定
  const restoreText = (text, attached = []) => {
    if (input.value.trim()) input.setRangeText(`${text}\n\n`, 0, 0);
    else input.value = text;
    for (const a of attached) if (!att.byPath?.(a.path)) att.restore([...att.items, a]);
    att.placeTail?.();   // 文中に無い添付は字の欄の末尾に札で置く（一覧の面が無いので、置かないと見えない）
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.focus();
    saveDraft();
  };
  /** 送るとき末尾に足した添付の印（composeSend）を外す。添付は札で戻すので、残すともう一度送ったとき印が二重になる */
  const withoutTailMarks = (prompt, list, id) => {
    let rest = prompt;
    for (const a of [...list].reverse()) {
      const line = h.format.attachmentLine(h.agentLang(id), a.path);
      if (rest.endsWith(line)) rest = rest.slice(0, -line.length).replace(/\s+$/, '');
    }
    return rest;
  };
  const scheduleActions = {
    get sendBlocked() { return h.connStatus?.sendBlocked; },
    now: async (entry) => { await h.outbox.sendScheduledNow(entry.id, entry.hostId); },
    cancel: async (entry) => { await h.outbox.cancelSchedule(entry.id, entry.hostId); },
    edit: async (entry) => {
      const id = childId;
      const taken = await h.outbox.cancelSchedule(entry.id, entry.hostId);
      if (childId !== id) return;
      const args = taken?.entry?.args ?? entry.args ?? {};
      restoreText(args.prompt ?? '', (args.attachments ?? []).map((a) => ({ path: a.path, name: a.name, kind: 'file', mime: a.mime ?? '', from: 'host' })));
    },
  };
  /**
   * 入力欄の上は送信予定だけ。送った発言は会話の中の吹き出しに出す（送信待ち・保留は web/conversation-view.mjs、
   * 送りかけは h.send.paintRow。メインと同じ表示）
   */
  function paintOutbox() {
    if (!childId) { renderOutbox(els.outbox, [], null); return; }
    const id = childId;
    renderOutbox(els.outbox, h.outbox.schedules(id), scheduleActions);
    h.send.paintRow(id, () => submit({ retry: true }));
  }
  /** 吹き出しの［編集］: 送信待ちを取り下げ、本文と添付を入力欄へ戻す（予定の［編集］と同じ形）。item は { id, status, args: { prompt, attachments } } */
  async function editQueued(item) {
    const id = childId;
    await h.editQueued(id, item.id);
    if (childId !== id) return;
    const list = item.args?.attachments ?? [];
    restoreText(withoutTailMarks(item.args?.prompt ?? '', list, id), list.map((a) => ({ path: a.path, name: a.name, kind: 'file', mime: a.mime ?? '', from: 'host' })));
  }

  // ---- 送る
  const sender = (operations?.createSender ?? createSender)({
    ...h.send, t,
    scheduled: () => {},
    clearSent,
    beforeSend: () => {}, afterSend: () => {},
    say: (text) => say(text),
  });
  const paths = (list) => JSON.stringify(list.map((a) => a.path).sort());
  /** 送った分の下書きを片付ける。送っている間に書き足していたら、書き足した分は残す（メインの clearSentDraft と同じ） */
  function clearSent(id, text, attachments, revision) {
    const shown = childId === id;
    const saved = h.drafts.get(id);
    if (operations && revision && saved?.revision !== revision) return;
    const draft = shown ? { text: input.value, attached: att.items } : saved;
    // コメントを末尾に足した文（commentMessage）と、欄の元の文（コメントを除いた文）のどちらでも同じ下書きと見る
    const raw = draft?.text ?? '';
    const body = parseCommentBlock(text).text;
    const sameText = raw === text || raw === body || raw.replace(/\s+$/, '') === body;
    if (!sameText || paths(draft.attached ?? []) !== paths(attachments)) return;
    if (shown) {
      input.value = ''; att.restore([]); els.slashHint.textContent = ''; c.slash?.close(); c.fit();
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else attachedBy.delete(id);
    h.drafts.set(id, { text: '', attached: [], version: 2, revision: h.send.randomId(), dirty: true }).catch(() => {});
  }
  /**
   * 送る。押した瞬間に欄を空にし、会話の中に吹き出し（下に「送信中」）を出す。送れなかった発言は吹き出しに残り、
   * ［再送する］は同じ発言を送り直す（retry。メインの submit と同じ形）。吹き出しを出せない描き方（読み直し）では、渡るまで欄に残す
   */
  async function submit({ at = null, retry = false } = {}) {
    const id = childId;
    if (!id || h.connStatus?.sendBlocked || h.submitting.has(id)) return;
    if (!retry) {
      if (c.wait.held) { c.wait.point(); return; }
      const blocked = att.blockReason();
      if (blocked) { h.notify(blocked); att.flash(); return; }
      c.slash?.close();
    }
    // 送る先・中身・設定・下書きの版は押した時に決める（メインの入力欄と同じ受け付けの道）。
    // 応答を待つ間に別の子へ移っても、送り先と片付ける下書きはこの子のまま
    const text = retry ? '' : input.value;
    const ordered = retry ? [] : att.ordered();
    // プレビューで付けたコメントと書き込み（CommentTray の束）。送る文の末尾に [コメント N 件] として足す。コメント・書き込みだけでも送れる
    const notes = retry ? [] : notesOf(id);
    const inkNow = retry ? [] : h.previewComments?.inkEntries?.(id) ?? [];
    const inksNow = sentInks(notes, inkNow);
    const pending = at ? null : h.send.receipts.get(id);
    if (!pending && !text.trim() && !ordered.length && !notes.length && !inksNow.length) return;
    if (retry && !pending) return;
    if (!retry) saveDraft();
    // 送りかけの発言（応答が無かった・送れなかった）が残っている間は、次の発言を送らない。その吹き出しの［再送する］か［取り消す］で片付ける
    if (!retry && pending) {
      if (text.trim() || ordered.length || notes.length || inksNow.length) { paintOutbox(); h.notify(t('chat.send.unknownPrevious')); }
      return;
    }
    const revision = h.drafts.get(id)?.revision ?? h.send.randomId();
    const sent = sendAttachments(ordered);   // 片付けるときに比べる添付（送った分）
    const options = h.sendOptions(id);
    const agentLang = h.agentLang(id);
    // 送る前のコメントと書き込みを写しておく。送信が成功した後で、写した分だけを消す（送れなかったときは残す）
    const sentPreview = retry ? sentPreviews.get(pending?.messageId)
      : h.previewComments?.snapshot ? { scope: id, sent: h.previewComments.snapshot(id) } : null;
    const sentEntries = inkEntries(id, sentPreview?.sent?.ink ?? null, sentPreview?.sent?.inkMeta ?? null);
    const inksForMessage = sentInks(notes, sentEntries);
    // 絵（パスの無い画像・Mermaid の図と、書き込み・札のあるパスのあるファイル）にコメントや書き込みが付いていれば、
    // 印を描き込んだ PNG を作って添付に足す（メインの入力欄と同じ）。作れない・送れない絵は付けず、文だけを送る
    let sendOrdered = ordered;
    let attachedImages = null;
    const attachOps = h.attachHost?.operations;
    const plans = !pending && !retry && !at && sentPreview && attachOps
      ? attachmentPlans(sentPreview, notes, sentEntries, h.previewComments?.capture) : [];
    if (plans.length) {
      h.submitting.add(id);
      sync();
      try {
        const pictures = await annotatePictures({ scope: id, notes, ink: sentPreview.sent?.ink ?? null,
          inkMeta: sentPreview.sent?.inkMeta ?? null, locale: agentLang, capture: h.previewComments?.capture });
        const extra = [];
        const attached = new Map();
        const sentPics = [];
        let images = ordered.filter(a => a.kind === 'image').length;
        for (const pic of pictures) {
          try {
            const file = typeof File === 'function'
              ? new File([pic.blob], pic.name, { type: 'image/png' })
              : { name: pic.name, type: 'image/png', size: pic.blob.size, slice: (a, b) => pic.blob.slice(a, b) };
            const r = await sendAttachment({ operations: attachOps, file, sessionId: id, hostId: null });
            if (!r?.path) continue;
            extra.push({ name: pic.name, path: r.path, kind: r.kind ?? 'image', mime: 'image/png', from: 'device', size: file.size, width: pic.width, height: pic.height });
            sentPics.push(pic.id);
            images += 1;
            for (const cid of pic.commentIds ?? []) attached.set(cid, images);
            attached.set('file:' + pic.id, images);
          } catch { /* 送れなかった絵は付けない */ }
        }
        if (extra.length) sendOrdered = [...ordered, ...extra];
        attachedImages = attached.size ? attached : null;
        if (sentPics.length) sentPreview.sent.pictures = new Set(sentPics);
      } catch { /* PNG にできなくても文だけで送る */ }
      finally { h.submitting.delete(id); sync(); }
      if (keepUnattachedInk(sentPreview, plans)) h.notify(t('chat.send.inkNotAttached'));
    }
    const input0 = { text: commentMessage(text, notes, agentLang, attachedImages, inksForMessage), ordered: sendOrdered, at, ...options, attachedKey: h.format.attachedKey, attachmentLine: h.format.attachmentLine,
      agentLang, inDoc: c.editor.attachmentKeys(), revision };
    const settings = at ? undefined : pending?.settings ?? h.captureSettings(id);
    // 設定を決められない子（行がまだ無い）は、これまでどおり保存を待ってから送る
    const captured = at ? null : pending ?? (settings ? sender.capture({ ...input0, sessionId: id, settings }) : null);
    if (captured && sentPreview) sentPreviews.set(captured.messageId, sentPreview);
    const bubble = Boolean(captured) && h.send.shown(id);
    if (bubble && !retry) clearSent(id, text, sent, revision);
    h.submitting.add(id);
    if (captured) { h.send.local.delete(captured.messageId); h.send.sending.add(captured.messageId); }
    sync();
    try {
      if (captured) {
        // 受け取りは同期で置かれる。応答を待たずに、会話の中へ「送信中」の吹き出しを出す
        const write = () => sender.sendCaptured(id, captured, async () => id);
        const sending = operations ? operations.send(captured.messageId, captured, write) : write();
        if (bubble) paintOutbox();
        await sending;
        // 送れた。送る前に写したコメントとえんぴつの書き込みだけを消す（送れなかったときは残し、［再送する］で送れたら消す）
        if (sentPreview && h.previewComments) {
          h.previewComments.clearSent(sentPreview.scope, sentPreview.sent);
          sentPreviews.delete(captured.messageId);
        }
        if (!bubble && !retry) clearSent(id, text, sent, revision);
        if (!operations) h.send.refreshOutbox(id).catch(() => {});
      } else {
        // 日時を指定した送信は予定として置く（設定は時刻が来たときの会話の設定。保存が済むのを待ってから置く）
        if (!operations) await h.settled(id);
        await sender.send({ ...input0, sessionId: id });
        if (sentPreview && h.previewComments) h.previewComments.clearSent(sentPreview.scope, sentPreview.sent);
      }
      if (childId === id) say('');
    } catch (e) {
      if (bubble) {
        // 受け取りが残っているなら、吹き出しの下に出す（応答が無かった・線が切れた = 結果不明、それ以外 = 送れなかった）。無いのは、サーバーが引き取った後
        if (h.send.receipts.get(id)?.messageId === captured.messageId) {
          h.send.local.set(captured.messageId, { kind: e.noReply || e.disconnected ? 'unknown' : 'failed', error: e.message });
          if (childId !== id) h.notify(`${t('chat.delivery.failed')} · ${e.message}`);
        }
      } else {
        if (captured) h.send.settle(captured.messageId);
        const message = at ? t('schedule.scheduleFailed', { error: e.message }) : t('chat.send.failed', { error: e.message });
        if (childId === id) say(message, true); else h.notify(message);
      }
    } finally {
      h.submitting.delete(id);
      if (captured) h.send.sending.delete(captured.messageId);
      sync();
      paintOutbox();
    }
  }

  /** 送信ボタンなどを今に合わせる */
  function sync() {
    if (!childId) return;
    els.send.disabled = h.connStatus?.sendBlocked || h.submitting.has(childId) || c.wait.blocksSend() || Boolean(att.blockReason());
    els.sendMore.disabled = els.send.disabled || !(input.value.trim() || att.items.length || notesOf(childId).length);
    h.onSync?.(els, childId);
  }
  input.addEventListener('input', () => { sync(); saveDraftSoon(); });

  // ---- 子の切り替え
  function loadDraftFor(id, serverDraft = null) {
    const local = h.drafts.get(id);
    // 端末の下書きがまだサーバーへ届いていない（dirty）なら端末が正本。そうでなければサーバーの写し（読み込みで届く）
    const d = local?.dirty || !serverDraft ? local : serverDraft;
    att.dropFailed();
    attachedBy.set(id, Array.isArray(d?.attached) ? d.attached.slice() : []);
    c.editor.restoreDraft(typeof d?.text === 'string' ? d.text : '', d?.editing);
    att.restore(attachedBy.get(id));
    att.placeTail?.();
    c.fit();
    loaded.add(id);
  }
  return {
    el: form, composer: c, els,
    /** 詳細に出している子を替える。委譲の子（ホストに任せていない）だけ入力欄を出す */
    show(item) {
      const id = item && item.source === 'task' && !item.host && item.childId ? item.childId : null;
      shownItem = item ?? null;
      // 同じ子の見出しの描き直し（状態・経過時間）では、欄の中身も開いている面も触らない
      if (id === childId) { setShownOnChange(form, Boolean(id)); return; }
      saveDraft();
      c.slash?.close();
      c.sendMenu?.close();
      c.controls?.close();
      attachMenu.reset();   // 開いていた場所・選んだホストのファイルは子ごと
      childId = id;
      commentTray?.sync();
      contextParts = null;   // 次の子の値は呼び出し側が setContext で入れる
      closeMeter();
      paintStrip();
      say('');
      setShownOnChange(form, Boolean(id));
      if (!id) { paintOutbox(); return; }
      draftAtOpen = h.drafts.get(id);
      loadDraftFor(id);
      c.controls?.paint();
      paintOutbox();
      sync();
    },
    /** 読み込み（loadSession）で届いたサーバーの下書きを、まだ書いていない欄にだけ入れる */
    offerDraft(id, draft) {
      if (id !== childId || !draft || input.value.trim() || att.items.length) return;
      const local = h.drafts.get(id);
      if (operations && local !== draftAtOpen) return;
      if (local?.dirty || (!draft.text && !(draft.attached ?? []).length)) return;
      loadDraftFor(id, draft);
    },
    /** 設定のチップや送信ボタンを今の値に合わせる（子の行・語彙が変わったとき） */
    paintControls() { if (childId) c.controls?.paint(); },
    paintOutbox,
    editQueued,
    sync,
    /** 外から入れる口（メインの入力欄の「会話で使う」・git の文と同じ形）。files は添付に積み、text は書きかけの末尾に足す */
    insert({ text = '', files = [] } = {}) {
      if (!childId) return false;
      let ok = true;
      if (files.length) ok = Boolean(att.attachHost(files));
      if (text) {
        const end = input.value.length;
        input.setRangeText(`${end ? String.fromCharCode(10) : ''}${text}`, end, end);
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      if (ok) input.focus();
      return ok;
    },
    /**
     * 中断ボタンを出し入れする（web/work-stop.mjs の結果）。solo は入力欄の無い子で、入力欄の位置に中断だけを出す
     */
    setStop({ show = false, disabled = false, solo: soloOnly = false } = {}) {
      const abortHidden = !(show && !soloOnly);
      const soloHidden = !(show && soloOnly);
      // 薄れている間は hidden がまだ外れているので、出ているかは頼んだ側（abortOn・soloOn）で持つ
      const refit = abortOn === abortHidden || soloOn === soloHidden;
      abortOn = !abortHidden; soloOn = !soloHidden;
      setShownOnChange(els.abort, abortOn, { kind: 'fast' });
      els.abort.disabled = disabled;
      paintSolo(!soloHidden, disabled);
      if (refit) c.controls?.fit();
    },
    /**
     * 「▶ 再開」と、欄の下の一行を出し入れする（メインの syncResume と同じ部品・同じ字。出す条件と字は web/interrupt.mjs）。
     * r: { show（ボタン）, label, disabled, note（一行。無ければ隠す）, quiet（書いていない間は見えない）, placeholder（中断中の欄の字。無ければ元へ戻す）}
     */
    setResume(r = {}) {
      const label = r.label ?? '';
      if (els.resumeLabel.textContent !== label) {
        els.resumeLabel.textContent = label;
        els.resume.title = label;
        els.resume.setAttribute('aria-label', label);
      }
      els.resume.disabled = Boolean(r.disabled || h.connStatus?.sendBlocked);
      // 薄れる間は中身を残し、隠れてから空にする（出し直されていたら空にしない）
      if (r.note) {
        if (els.resumeNote.textContent !== r.note) els.resumeNote.textContent = r.note;
        setShownOnChange(els.resumeNote, true, { kind: 'fast' });
      } else {
        const hiding = setShownOnChange(els.resumeNote, false, { kind: 'fast' });
        const clear = () => { if (els.resumeNote.hidden && els.resumeNote.textContent) els.resumeNote.textContent = ''; };
        if (els.resumeNote.hidden) clear(); else hiding.then(clear);
      }
      els.resumeNote.classList.toggle('quiet', Boolean(r.note && r.quiet));
      if (r.placeholder) {
        if (normalPlaceholder === null) normalPlaceholder = input.placeholder;
        input.placeholder = r.placeholder;
      } else if (normalPlaceholder !== null) { input.placeholder = normalPlaceholder; normalPlaceholder = null; }
      if (resumeOn !== Boolean(r.show)) { resumeOn = Boolean(r.show); setShownOnChange(els.resume, resumeOn, { kind: 'fast' }); c.controls?.fit(); }
    },
    /**
     * 入力欄の上の帯に、この子の文脈の使用量と圧縮の状態を出す。無ければ文脈の札を隠す（使用量のチップだけなら帯は残る）
     * parts: { nodes, label（メーター。無ければ出さない）, canCompact, compacting, why（圧縮できない理由）, text, actions, title（状態の文・ボタン）}
     */
    setContext(parts) { contextParts = parts ?? null; paintStrip(); },
    /** 使用量のチップの出入りが変わった（web/header-usage.mjs の onVisibility）。帯ごと出すか決め直す */
    syncStrip: paintStrip,
    /** 帯が 480px 以下と同じ縮んだ形か（メーターの字を短くする） */
    get narrow() { return narrow(); },
    /** 欄の上の一行（保存できなかった理由など） */
    say,
    get childId() { return childId; },
    get item() { return shownItem; },
    get visible() { return !form.hidden; },
    focus() { if (childId) input.focus(); },
    saveDraft,
    /** 欄に書きかけがあるか（Esc の動きがメインと同じになるよう、呼び出し側が見る） */
    hasDraft() { return Boolean(childId && (input.value.trim() || att.items.length)); },
    hide() { saveDraft(); attachMenu.reset(); childId = null; shownItem = null; commentTray?.sync(); setShownOnChange(form, false); },
    destroy() {
      const saved = saveDraft();
      childId = null;
      commentTray?.sync();
      commentTray?.destroy?.();
      unwatchComments?.();
      unmountNotice?.();
      clearTimeout(noteTimer);
      document.removeEventListener('pointerdown', outsideMeter);
      document.removeEventListener('focusin', outsideMeter);
      document.removeEventListener('visibilitychange', onVisibility);
      removeEventListener('pagehide', saveDraft);
      phone.removeEventListener('change', onPhoneChange);
      watch.disconnect();
      attachMenu.destroy();
      c.destroy();
      solo.remove();
      form.remove();
      return saved;
    },
  };
}
