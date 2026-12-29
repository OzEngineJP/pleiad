import type { MountRoot } from '../entry';
import { ConnectionNotice, type ConnectionNoticeProps, type ConnectionView } from '../conversation-support/ConnectionNotice';
import { isOwnHost, ownHostIdOrNull, noHost, parsePlaceKey } from '../../host-ref.mjs';
import { requestBotAccess, waitForBotHost } from '../../bot-enablement.mjs';
import { flushSync } from 'react-dom';
import { Button } from '../components/Button';
import { createAbortConfirmation } from '../patterns/AbortConfirm';
import { ThreadReplyTarget, type ReplyTarget } from './ThreadReply';
import { ContextStripMeter, ContextStripStatus } from '../history/ContextUsage';
import { presentResendBand } from '../history/ResendBand';
import { mountWorkspacePlace } from '../composer/WorkspacePlacePop';
import { panel as panelRaw } from '../../composer-controls.mjs';
import { viewRows } from '../../channels/agent-run.mjs';
import { buildThreadContextView } from '../../channels/thread-context.mjs';
import { mountMentionList } from './MentionList';
import { getSelfPerson, personSrc } from '../parts/PersonFace';
import { mountWaitsBar } from '../composer/WaitsBar';
import { waitsInStrip } from '../composer/waits-strip.mjs';
import { placesChanged } from '../composer/waits-hub.mjs';
import { findMentionBlocks, setupMentionBlocks } from '../../channels/mention-blocks.mjs';
import { draftPlace } from '../../channels/ch-attach-model.mjs';
import { channelAttachmentHost } from '../../channels/ch-attachments.mjs';
import { createNextActions } from './NextActions';
import { compactCommand, firstMentioned, parsePlan, scanSkills } from '../../channels/feed-skills.mjs';
import { runMark } from '../../arc.mjs';
import { t as i18nT, lang } from '../../i18n.mjs';
import { announce } from '../../message-actions.mjs';
import { baseName } from '../../path-names.mjs';
import { placeLabel, omitHostInSingleLocal } from '../../workspace-hosts.mjs';
import { createRecall } from '../../composer/recall.mjs';
import { inputPrefs } from '../../composer/input-prefs.mjs';
import { commentMessage } from '../../comment-text.mjs';
import { inkEntries, sentInks } from '../../preview-ink.mjs';

type Translate = (key: string, args?: Record<string, string>) => string;
type WakeActions = { cancelWake: () => void; confirmWake: () => void };
type Loose = Record<string, any>;
// web/context-strip.mjs と同じ表記（あちらは generated/react.mjs を読むので、束ねる側からは読めない）
const compactNumber = (value: number) => `${Math.round(value / 1000)}k`;
const compactTime = (at: number) => new Date(at).toLocaleTimeString(lang, { hour: '2-digit', minute: '2-digit' });
// 旧 .mjs の JSDoc 型は部品の側の型を狭く推論するので、スレッドの入力欄では緩い型で呼ぶ
// composer.mjs は md-editor.mjs 経由で generated/react.mjs を読むので、束ねる側からは読めない。
// 呼ぶ側（channels/thread.mjs・channels/feed.mjs）が kit で渡す
export type ThreadComposerKit = {
  buildComposer: (prefix: string) => HTMLElement;
  composerEls: (prefix: string, root: HTMLElement) => Loose;
  createComposer: (options: Loose) => Loose;
  draftStore: () => Map<string, Loose>;
  persistDrafts: () => void;
  watchDrafts?: (listener: { occupied(key: string): Loose | null; restore(key: string, draft: Loose): void }) => () => void;
};
const panel = panelRaw as unknown as (chip: HTMLElement, pop: HTMLElement, options: Loose) => Loose;

const SAVE_WAIT_MS = 400;
const SERVER_DRAFT_WAIT_MS = 1500;
const NOTE_CLEAR_MS = 6000;
// 例外は 1 つ: いま動いているエージェントとモデルを見せる読むだけの札（承認済み 2026-12-01。選ぶ口ではない）。
// 作業場所のボタンは bot の触れてよいフォルダーだけを出す（メインは「この PC」固定。U-3-3）
const UNUSED = ['armedChip', 'draftSaved', 'resume', 'nextSettings', 'resumeNote', 'armedNote', 'draftFail', 'connNote'];
const FOLDER_PATH = 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z';
const CARET_PATH = 'M7 10l5 5 5-5';

function BranchGlyph() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true">
    {[[6.75, 5.4], [6.75, 18.6], [17.25, 8.1]].map(([cx, cy]) => <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r={2.4} />)}
    <path d="M6.75 7.8v8.4M17.25 10.5c0 3.3-2.4 4.35-5.4 4.8-2.85.45-5.1 1.05-5.1 2.1" />
  </svg>;
}

function ThreadPlaceChip({ label, branch }: { label: string; branch: string }) {
  return <>
    <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><path d={FOLDER_PATH} /></svg>
    <span className="v">{label}</span>
    <span className="git-br" hidden={!branch}>{branch && <><BranchGlyph />{branch}</>}</span>
    <svg className="i caret" viewBox="0 0 24 24" aria-hidden="true"><path d={CARET_PATH} /></svg>
  </>;
}

/** 素の div。根の入れ物と、入力欄の差し込み口に使う */
export function plainHost(): HTMLDivElement {
  return document.createElement('div');
}

/** React の根を載せる、レイアウトに出ない入れ物（display: contents）。画面の部品の取り付けで共有する */
export function contentsHost(): HTMLDivElement {
  const container = plainHost();
  container.style.display = 'contents';
  return container;
}

export function createComposerNotices(createRoot: MountRoot, t: Translate, actions: WakeActions) {
  const container = contentsHost();
  const root = createRoot(container);
  let hint!: HTMLDivElement;
  let wakeCard!: HTMLDivElement;
  let wakeText!: HTMLSpanElement;
  let wakeButton!: HTMLButtonElement;
  const showReplyTarget = (target?: ReplyTarget) => flushSync(() => root.render(<>
    <div className="ch-hint" ref={node => { if (node) hint = node; }} hidden />
    <div className="ch-wake-confirm card" ref={node => { if (node) wakeCard = node; }} hidden role="group" aria-label={t('channels:feed.wakeConfirm.label')}>
      <span className="ch-wake-count" ref={node => { if (node) wakeText = node; }} />
      <Button className="btn" onClick={actions.cancelWake}>{t('channels:feed.wakeConfirm.cancel')}</Button>
      <Button className="btn btn-primary" ref={node => { if (node) wakeButton = node; }} onClick={actions.confirmWake}>{t('channels:feed.wakeConfirm.wake')}</Button>
    </div>
    {target && <ThreadReplyTarget {...target} />}
  </>));
  showReplyTarget();
  const hints = createRoot(hint);
  let hintName = '';
  return {
    container, wakeCard, wakeText, wakeButton, showReplyTarget,
    showHint(name: string, call: () => void) {
      if (name === hintName) return;
      hintName = name;
      flushSync(() => hints.render(name && <>
        <span>{t('channels:feed.hint.nobody')}</span>
        <Button onMouseDown={event => event.preventDefault()} onClick={call}>{t('channels:feed.hint.call', { name })}</Button>
      </>));
      hint.hidden = !name;
    },
    destroy() { hints.unmount(); root.unmount(); container.remove(); },
  };
}

export type ThreadPlaceState = {
  hostName: string;
  cwd: string;
  git?: { branch?: string; head?: string } | null;
  recent?: { value: string; time?: number }[];
  allowedFolders?: { path: string; accessLabel?: string }[];
  unlimitedFolders?: boolean;
  place: {
    hosts: Loose[];
    mainHostId: string;
    localHostId?: string;
    childHostIds: string[];
    singleLocal?: boolean | null;
    mainLocked?: boolean;
    /** ホストだけを選ぶ（フォルダーと「子にも許可」は出さない） */
    hostOnly?: boolean;
    childDisabled?: boolean;
    explanation?: string;
    summaryNote?: string;
    folderUnavailable?: boolean;
  };
  disabled?: boolean;
};

export type ThreadComposerOptions = {
  connection?: Pick<ConnectionNoticeProps, 'store' | 'act'>;
  host: Loose;
  kit: ThreadComposerKit;
  /** 部品の id の頭（スレッド 'th'・チャンネルの流れ 'chFeed'）。#thPrompt・#chFeedPrompt のように付く */
  prefix?: string;
  /** 欄の `!`（受ける bot の会話の作業場所で走らせる）。会話を持たない流れでは false */
  shell?: boolean;
  /** ↑ で呼び出す、自分が送った投稿（新しい順。at は ms）。無ければ ↑ の呼び出しは付けない */
  recall?: () => { text: string; at: number }[];
  /** 字の欄と送信の読み上げの名前（辞書のキー）。流れは「投稿の本文」「投稿」。省くとチャットと同じ「メッセージ」「送信」 */
  labels?: { input: string; send: string };
  bucket?: () => string | null;
  candidates: () => Loose[];
  blockBots?: () => Loose[];
  /** 入力欄の `@名前` を青い字の塊にする人（組織のチャンネルの人。第 2 段 A5）。無ければ人の @ は字のまま */
  /** 塊（顔＋名前＋×）にする人。you は自分あての「あなた」（顔は自分の顔）。avatarVersion は顔の画像の版 */
  blockPeople?: () => { uid: string; name: string; you?: boolean; avatarVersion?: number | null }[];
  suggest?: () => Loose | null;
  backendLabel?: (backend: string) => string;
  wakePreview?: (text: string) => Promise<{ required: boolean; botIds: string[] }>;
  replyTo?: () => string | null;
  onSend: (post: Loose) => Promise<void>;
  onPutBack?: () => void;
  receiver?: () => Loose | null;
  session?: () => { sessionId: string | null; cwd: string; backend?: string; guessed?: boolean } | null;
  sessionOf?: ((bot: Loose) => { sessionId: string | null; cwd: string; backend?: string } | null) | null;
  skills?: {
    key: (text: string) => string;
    load: (key: string) => Promise<Loose[]>;
    headLabel?: (key: string) => Node | string | null;
    badge?: (skill: Loose) => Node | null;
    warm?: () => void;
  } | null;
  /** 止める。mark = 確かめを開いた時の stopMark()（確かめを通らない呼び出しは無し） */
  onStop?: (mark?: Record<string, number>) => void;
  /** 確かめを開いた時に走っていた応答の印（botId → 開始時刻 ms）。止める時に onStop へ渡し、応答が替わったら確かめを閉じる */
  stopMark?: () => Record<string, number>;
  /**
   * 確かめを開いた時に、走っている応答の印をその場で読み直す（ほかのホストのスレッドは画面の状態が古くなるため）。
   * 読み直さない（手元のスレッド）なら null を返す。resolve した印で止め、reject したら止めずに「確かめられなかった」と出す
   * （印なしで止めると、確かめている間に始まった次の応答まで止まる）。stopMark() が読み直した印を返すようになってから resolve する
   */
  readStopMark?: () => Promise<Record<string, number>> | null;
  /** 「中断」の確かめに出す、一緒に止まる動いている委譲の子の数（開いている間は描くたびに呼ぶ） */
  liveChildren?: () => number;
  /** 子の数が変わりうる合図の購読（解除する関数を返す）。確かめを開いた時に購読し、閉じたときに解除される */
  watchChildren?: (changed: () => void) => () => void;
  schedules?: () => Loose[];
  /** 欄の /compact。無ければ /compact を特別に扱わない（流れは圧縮する会話を持たない） */
  compact?: ((sessionId: string) => Promise<void>) | null;
  pending?: () => { id: string; text: string }[];
  withdrawPending?: (postId: string) => Promise<void>;
  edit?: Loose;
  nextActionScope?: () => Loose | null;
  botOf?: (id: string) => Loose | undefined;
  placeState?: () => ThreadPlaceState | null;
  place?: {
    onCwd?: (path: string) => void;
    onChildHost?: (hostId: string, allowed: boolean) => void;
    /** 始めるホストを選んだ（place.hostOnly の欄） */
    onHost?: (hostId: string) => void;
    chosenHost?: () => string | null;
    onOpen?: () => void;
  };
  /** 送れない理由（始めるホストが止まっている）。書くことはできる */
  blocked?: () => string | null;
  hostNotice?: () => Omit<ConnectionView, 'kind'> | undefined;
  openSharing?: () => void;
  /** この入力欄の「あなた待ち」の場所（`c/<チャンネル>/<スレッド>`・投稿は `c/<チャンネル>/`）。無ければ段の左に「あなた待ち」を出さない */
  waitPlace?: () => string | null;
  /** この入力欄のコメントの束の scope（読むたびに聞く）。無ければ束を出さない（流れの欄など） */
  commentScope?: () => string | null;
};

export function createThreadComposer(createRoot: MountRoot, {
  host, bucket = () => null, candidates, blockBots = () => [], blockPeople = () => [], suggest = () => null, backendLabel, wakePreview,
  replyTo = () => null, onSend, onPutBack, receiver = () => null, session = () => null, sessionOf = null, skills = null, onStop = () => {},
  stopMark = () => ({}), readStopMark = () => null, liveChildren = () => 0, watchChildren, schedules = () => [], compact = null, pending = () => [], withdrawPending = async () => {},
  edit: editHost = {}, nextActionScope, botOf, place: placeHandlers, placeState: placeSource, kit,
  connection, prefix: PREFIX = 'th', shell: useShell = true, recall: recallItems, labels, waitPlace, commentScope, blocked = () => null, hostNotice, openSharing,
}: ThreadComposerOptions) {
  const t = i18nT;
  const { buildComposer, composerEls, createComposer, draftStore, persistDrafts } = kit;
  const form = buildComposer(PREFIX) as HTMLFormElement;
  // 見た目はスレッドと流れで同じ（channels-thread.css の .th-composer）
  form.classList.add('th-composer');
  form.noValidate = true;
  const els = composerEls(PREFIX, form);
  // 差し込み口: 字の欄のすぐ下（箱の中、チップの行の上）。投稿へのリンクのプレビューなど、入力欄に付く物をここへ置く。空なら場所を取らない
  const slot = plainHost();
  slot.className = 'composer-slot';
  slot.id = `${PREFIX}ComposerSlot`;
  els.prompt.after(slot);
  // プレビューで付けたコメントの束（メインの会話と同じ部品）。そのスレッドの scope のものだけを出し、送ると末尾に足す
  let commentTray: { sync: () => void; destroy?: () => void } | null = null;
  let unwatchComments: (() => void) | null = null;
  if (commentScope && host.mountCommentTray) {
    const trayHost = plainHost();
    trayHost.className = 'pv-c-tray';
    trayHost.id = `${PREFIX}CommentTray`;
    els.prompt.before(trayHost);
    commentTray = host.mountCommentTray(trayHost, {
      scope: () => commentScope(),
      // パスの無いものは、会話の中の元の要素から開き直す（メインの会話と同じ）。
      // パスのあるものはこのスレッドの右パネル（bot の会話のタブ）で開く。束から開くので、右パネルの基準はスレッドの中の束（web/channels/thread.mjs の contextForPanel）
      open: (c: Loose) => (c.path ? host.filePreview?.open({ path: c.path, line: null }, trayHost)
        : document.dispatchEvent(new CustomEvent('pleiad-chat-reopen', { detail: { id: c.file } }))),
    });
    unwatchComments = host.previewComments?.watch?.(() => syncSend()) ?? null;
  }
  // 読み上げの名前の差し替え（data-i18n-* も替えて、辞書を当て直したときに戻らないようにする）
  if (labels) {
    els.prompt.dataset.i18nAriaLabel = labels.input;
    els.prompt.setAttribute('aria-label', t(labels.input));
    els.send.dataset.i18nTitle = labels.send;
    els.send.dataset.i18nAriaLabel = labels.send;
    els.send.title = t(labels.send);
    els.send.setAttribute('aria-label', t(labels.send));
  }
  for (const part of UNUSED) if (els[part]) els[part].hidden = true;
  const meterId = els.contextMeter?.id;
  if (els.contextMeterPop) els.contextMeterPop.hidden = true;
  if (els.contextMeterWrap) els.contextMeterWrap.hidden = true;
  if (els.workEntry) els.workEntry.hidden = false;
  if (els.modelChip) els.modelChip.hidden = true;
  if (els.cwdChip) els.cwdChip.hidden = true;
  // 「中断」は押してすぐ止めず、確かめてから止める（押し間違いで止めない）。チャットの入力欄と同じ部品
  const abortConfirm = createAbortConfirmation(createRoot);
  // 確かめを開いた時に走っていた応答の印。確かめている間に応答が替わったら閉じ、押したときはこの印で止める（新しい応答を止めない）
  // null = 印が取れなかった（読み直しが失敗した）。確かめは閉じず、「中断」を押しても止めずに、もう一度押すように出す
  let askedMark: Record<string, number> | null = {};
  let askTicket = 0;                           // 前の確かめの読み直しの結果が、今の確かめの印を書き換えないように
  const markReplaced = () => {
    if (!askedMark) return false;
    const asked = Object.entries(askedMark);
    const now = stopMark();
    return asked.length ? !asked.some(([botId, at]) => now[botId] === at) : Object.keys(now).length > 0;
  };
  if (els.abort) {
    els.abort.hidden = true;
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
        // 読み直しの途中で押されたら、その結果（新しい印・取れたかどうか）を待つ
        confirm: () => {
          const stop = () => { if (askedMark) onStop(askedMark); else say(t('ui:interrupt.confirm.failed')); };
          if (fresh) void fresh.then(stop); else stop();   // 読み直さない（手元のスレッド）なら、今までどおりすぐ止める
        },
      });
    };
  }

  // ---- スレッドの持ち物（提案・集団宛ての確認・@ の候補）
  const notices = host.createComposerNotices(t, {
    cancelWake: () => dismissWake(),
    confirmWake: () => {
      if (pendingWake && !busy() && !disabled) void sendBody(pendingWake.body, pendingWake.target, pendingWake.botIds);
    },
  });
  const { wakeCard, wakeText, wakeButton } = notices;
  const mentionWrap = contentsHost();
  const mentionRoot = createRoot(mentionWrap);
  const { list, attach: attachMention } = mountMentionList(mentionRoot, { id: `${PREFIX}Mentions`, label: t('channels:feed.mention.label') });
  els.cbox.before(notices.container);
  els.cbox.prepend(mentionWrap);   // 箱（position:relative）の中。候補は箱の左端・すぐ上に出る（form の端からでは、広い画面で箱から離れる）
  const input = els.prompt;
  input.setAttribute('aria-controls', list.id);

  // ---- 作業場所ボタン（#thCwdChip / #thCwdPop。メイン「この PC」固定 + 子ホスト選択 + bot の触れてよいフォルダー限定）
  let placeState: ThreadPlaceState | null = null;
  let placeChipRoot: ReturnType<MountRoot> | null = null;
  let placePopView: ReturnType<typeof mountWorkspacePlace> | null = null;
  let placePanel: ReturnType<typeof panel> | null = null;
  if (els.cwdChip && els.cwdPop) {
    placeChipRoot = createRoot(els.cwdChip);
    const listFolders = host.listFolders ?? (() => Promise.reject(new Error('listFolders is required')));
    placePanel = panel(els.cwdChip, els.cwdPop, {
      align: 'left',
      render: () => { placePopView?.reset(); placePopView?.render(); },
      onShow: () => placeHandlers?.onOpen?.(),
      onHide: () => placePopView?.cancel(),
    });
    placePopView = mountWorkspacePlace(createRoot, els.cwdPop, {
      target: {},
      on: {
        cwd: (path: string) => placeHandlers?.onCwd?.(path),
        childHost: (id: string, allowed: boolean) => placeHandlers?.onChildHost?.(id, allowed),
        mainHost: (id: string) => { placePanel?.hide(true); placeHandlers?.onHost?.(id); },
      },
      hide: (focus?: boolean) => placePanel?.hide(focus),
      listFolders,
    });
  }

  function buildPlaceTarget(state: ThreadPlaceState) {
    return {
      cwd: state.cwd,
      recent: state.recent ?? [],
      ...(state.allowedFolders !== undefined ? { allowedFolders: state.allowedFolders, unlimitedFolders: Boolean(state.unlimitedFolders) } : {}),
      place: {
        ...state.place,
        mainLocked: state.place.mainLocked ?? !state.place.hostOnly,
        childDisabled: Boolean(disabled || state.disabled || state.place.childDisabled),
      },
    };
  }

  function paintPlace() {
    if (!els.cwdChip || !placeChipRoot) return;
    if (placeSource) placeState = placeSource();
    if (!placeState) {
      els.cwdChip.hidden = true;
      placePanel?.hide(false);
      return;
    }
    const folderName = placeState.cwd ? baseName(placeState.cwd) : t('chat.composer.cwd');
    const label = placeState.place.hostOnly && !placeState.cwd ? placeState.hostName
      : placeLabel({ hostName: omitHostInSingleLocal(placeState.place) ? '' : placeState.hostName, folderName });
    const branch = placeState.git ? (placeState.git.branch ?? (placeState.git.head ? t('git.detached', { hash: placeState.git.head }) : '')) : '';
    els.cwdChip.hidden = false;
    els.cwdChip.disabled = Boolean(disabled || placeState.disabled);
    els.cwdChip.dataset.value = placeState.cwd;
    const baseTitle = placeState.cwd ? t('composer.place.chipTitle', { place: label }) : t('chat.composer.cwd');
    const baseAria = t('composer.place.chipAria', { place: label });
    els.cwdChip.title = branch ? `${baseTitle} · ${t('git.chipBranch', { branch })}` : baseTitle;
    els.cwdChip.setAttribute('aria-label', branch ? `${baseAria} · ${t('git.chipBranch', { branch })}` : baseAria);
    flushSync(() => placeChipRoot!.render(<ThreadPlaceChip label={label} branch={branch} />));
    placePopView?.paint(buildPlaceTarget(placeState));
    if (placePanel?.open) placePanel.place();
  }

  function syncPlace(next: ThreadPlaceState | null) {
    placeState = next;
    paintPlace();
  }

  let disabled = false, noteTimer: ReturnType<typeof setTimeout> | null = null;
  let draftKey: string | null = null, saveTimer: ReturnType<typeof setTimeout> | null = null;
  let pendingWake: { body: Loose; target: string; botIds: string[] } | null = null, pendingEdit: Loose | null = null;
  let nextActions: Loose | undefined;
  let recall: Loose | null = null;
  const sending = new Set<string>();
  const failures = new Map<string, string>();
  const busy = () => sending.has(draftKey ?? '');
  const dismissWake = () => { pendingWake = null; wakeCard.hidden = true; };
  const say = (text: string, sticky = false) => {
    if (noteTimer) clearTimeout(noteTimer);
    els.settingsError.textContent = text ?? '';
    if (text && !sticky) noteTimer = setTimeout(() => { els.settingsError.textContent = ''; }, NOTE_CLEAR_MS);
  };

  // 許可・添付転送を待つ間、欄には次の文だけを出す。遅延保存や画面を閉じるときの保存には送る分も含める。
  let awaitingPost: ReturnType<typeof takeSent> | null = null;
  function snapshotDraft() {
    const snap = edit.snapshot() ?? pendingEdit;
    const chosenHost = placeHandlers?.chosenHost?.();
    const rest = input.value ?? '';
    const text = awaitingPost ? [awaitingPost.text, rest].filter(Boolean).join('\n\n') : rest;
    const attached = awaitingPost ? [...awaitingPost.attached, ...c.attach.items] : c.attach.items;
    const editing = awaitingPost ? (rest ? null : awaitingPost.editing) : input.editor.snapshotEditing();
    return { ...(chosenHost ? { chosenHost } : {}), text, attached, editing, at: Date.now(), ...(snap ? { edit: snap } : {}) };
  }
  function saveDraft() {
    if (saveTimer) clearTimeout(saveTimer);
    saveTimer = null;
    if (!draftKey) return;
    const d = snapshotDraft();
    if (!d.text.trim() && !d.attached.length && !d.edit) draftStore().delete(draftKey); else draftStore().set(draftKey, d);
    persistDrafts();
    saveServerDraft(d);
  }
  // サーバーの写しは、スレッド（key）ごとに「まだ書いていない最新の分」を 1 つ持つ。入力が止まって SERVER_DRAFT_WAIT_MS で書くが、
  // 空にしたとき・スレッドを離れるとき・閉じるときは待たずに書く（待つ間に開き直すと、サーバーの古い写しが戻るため）。
  // 書いている最中の分は serverWrites に控え、同じスレッドを開き直した読み込みは、その書き込みの終わりを待つ
  const serverPending = new Map<string, { text: string; editing: Loose | null; at: number; timer: ReturnType<typeof setTimeout> | null }>();
  const serverWrites = new Map<string, Promise<unknown>>();
  // ホストを区別するのは端末だけ。画面の切り替え後も元のホストに元のキーで読み書きする。
  // 宛先の無い画面（自分のホストが無く、PC も全部止まっている）では呼ぶ時点で投げるので、async で約束の失敗にする（書きかけは端末に残る）
  async function serverDraft(owner: string, op: 'drafts.save' | 'drafts.load', data: Loose = {}) {
    const place = parsePlaceKey(owner);
    const args = { key: place?.id ?? owner, ...data };
    return host.invokeOn ? host.invokeOn(place?.hostId ?? null, op, args) : host.invoke(op, args);
  }
  const writeServerDraft = (key: string) => {
    const next = serverPending.get(key);
    if (!next) return;
    if (next.timer) clearTimeout(next.timer);
    serverPending.delete(key);
    const write = serverDraft(key, 'drafts.save', { text: next.text, editing: next.editing, at: next.at }).catch(() => {});
    serverWrites.set(key, write);
    void write.finally(() => { if (serverWrites.get(key) === write) serverWrites.delete(key); });
  };
  const flushServerDrafts = () => { for (const key of [...serverPending.keys()]) writeServerDraft(key); };
  const saveServerDraft = ({ text, editing, at }: { text: string; editing: Loose | null; at: number }) => {
    const key = draftKey;
    if (!key) return;
    const before = serverPending.get(key);
    if (before?.timer) clearTimeout(before.timer);
    serverPending.delete(key);
    if (edit.active || pendingEdit) return;
    const next = { text, editing, at, timer: null as ReturnType<typeof setTimeout> | null };
    serverPending.set(key, next);
    if (text.trim()) next.timer = setTimeout(() => writeServerDraft(key), SERVER_DRAFT_WAIT_MS); else writeServerDraft(key);
  };
  async function loadServerDraft(key: string) {
    if (!key || input.value.trim()) return;
    await serverWrites.get(key);
    // 送る分を預かって空になった欄へ、開いたときに頼んだ読み込みが同じ文を戻さないようにする。
    if (draftKey !== key || busy() || input.value.trim()) return;
    const got = await serverDraft(key, 'drafts.load').catch(() => null);
    if (draftKey !== key || busy() || input.value.trim() || draftStore().has(key) || !got?.text) return;
    input.editor.restoreDraft(got.text, got.editing);
    blocks.decorate();
    c.fit();
  }

  const saveDraftSoon = () => { if (saveTimer === null) saveTimer = setTimeout(saveDraft, SAVE_WAIT_MS); };
  function adopt(owner: string, item: Loose) {
    const d = draftStore().get(owner) ?? { text: '', attached: [], at: 0 };
    draftStore().set(owner, { ...d, attached: [...d.attached, item], at: Date.now() });
    persistDrafts();
  }

  const c = createComposer({
    canSubmit: () => !disabled,
    els, prefix: PREFIX, t, pill: true,
    attach: {
      host: channelAttachmentHost(host as never), bucket, owner: () => draftKey ?? '', accepts: () => !disabled, say, adopt,
      onChange: () => { dismissWake(); saveDraft(); paintHint(); },
    },
    wait: { runMark, onChange: () => syncSend() },
    keys: [(e: KeyboardEvent) => mention.keydown(e), (e: KeyboardEvent) => blocks.keydown(e), (e: KeyboardEvent) => c.slash?.keydown(e), (e: KeyboardEvent) => nextActions?.keydown(e), (e: KeyboardEvent) => Boolean(recall?.keydown(e))],
    onSubmit: () => submit(),
    onSchedule: () => c.sendMenu?.open(),
  });
  const dictation = host.voice?.dictation?.mount(c, () => draftKey, undefined, () => ({
    place: draftPlace(draftKey),
    mentions: findMentionBlocks(input.value ?? '', blockBots() as never).flatMap((hit: Loose) => (hit.bot ? [hit.bot.id] : [])),
  }));
  const att = c.attach;
  const mention = attachMention({ input, candidates: candidates as never, idPrefix: `${PREFIX}-mention`, backendLabel, onChange: () => paintHint() });
  // 人の塊の顔: 自分（「あなた」）は今の自分の名前の 1 字と画像、ほかの人は名簿の画像の版があるときだけ画像（無ければ名前の 1 字）
  const blockFolks = () => blockPeople().map((p) => {
    const self = getSelfPerson();
    return p.you ? { ...p, faceName: self.name || p.name, src: personSrc(self, undefined) } : { ...p, src: personSrc(self, p.uid, p.avatarVersion) };
  });
  const blocks = setupMentionBlocks({ input, bots: blockBots as never, people: blockFolks as never });
  // このスレッドのコメントの束（プレビューのコメント）。無ければ空
  const commentNotes = (): Loose[] => {
    const scope = commentScope?.() ?? null;
    return scope ? host.previewComments?.get(scope) ?? [] : [];
  };
  // 書き込み（線・四角）の組。コメントだけ無くても書き込みだけで送れる
  const commentInks = (): Loose[] => {
    const scope = commentScope?.() ?? null;
    return scope ? host.previewComments?.inkEntries?.(scope) ?? [] : [];
  };
  const hasComments = () => commentNotes().length > 0 || commentInks().length > 0;
  c.useSchedule({
    context: () => ({ available: Boolean(input.value.trim() || att.items.length || hasComments()) && !disabled }),
    environment: async () => (await host.scheduleEnvironment?.().catch(() => null)) ?? { persistent: true, hostZone: null },
    onSchedule: (at: number) => submit({ at }),
    onSendNow: () => submit({ at: null }),
  });
  const mountResendBand = ((note: HTMLElement, row: HTMLElement, actions: WakeActions) =>
    (presentResendBand as unknown as (...args: unknown[]) => unknown)(createRoot(new DocumentFragment()), note, row, actions)) as never;
  const sendBlocked = () => Boolean(connection?.store.getState().connectionNotice.sendBlocked);
  const edit = c.useEdit({
    mountBand: mountResendBand,
    kind: 'reply', texts: { running: t('channels:thread.resend.running'), editorLabel: labels ? t(labels.input) : undefined }, announce: (text: string) => announce(text),
    host: {
      blocked: sendBlocked,
      read: () => ({ text: input.value, attached: att.ordered(), editing: input.editor.snapshotEditing() }),
      write: ({ text, attached, editing }: Loose) => { c.shell?.reset?.(); att.restore(attached); input.editor.restoreDraft(text, editing); att.placeTail(); blocks.decorate(); c.fit(); paintHint(); },
      send: (ctx: Loose) => editHost.send(ctx), branch: (ctx: Loose) => editHost.branch(ctx),
      decorate: (id: string, on: boolean, tail: Loose) => editHost.decorate?.(id, on, tail), locate: (id: string) => editHost.locate?.(id),
      change: () => saveDraftSoon(),
    },
  });
  // 欄の「/」のスキル候補と /compact。宛先は本文の @ が先（先頭の 1 体）。@ が無ければ受ける bot（前に答えた bot）
  const destSession = () => {
    const bot = sessionOf ? firstMentioned(input.value ?? '', blockBots()) : null;
    return (bot && sessionOf ? sessionOf(bot) : null) ?? session();
  };
  // 「/」の候補は、本文で @ した bot それぞれの動く場所の分を合わせる（流れの欄と同じ web/channels/feed-skills.mjs）。@ が無ければ受ける bot のもの
  c.useSlash(skills ? {
    cwd: () => skills.key(input.value ?? ''),
    // 引く bot が 1 体もいないとき（受ける bot もいない）は、既定の場所の候補を出す
    load: (key: string) => (parsePlan(key).groups.length ? skills.load(key) : scanSkills(host, '')),
    headLabel: skills.headLabel,
    badge: skills.badge,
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
  if (useShell) c.useShell({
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
    try { await host.runShell({ sessionId: s.sessionId, runId: `th-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`, command, ...(s.cwd && !s.guessed ? { cwd: s.cwd } : {}) }); say(''); }
    catch (err: any) { c.shell.enter(); input.value = command; say(t('chat.shell.runFailed', { error: err?.message ?? String(err) }), true); }
  }
  const restoreOutboxText = (text: string) => {
    if (input.value.trim()) input.setRangeText(text + '\n\n', 0, 0);
    else input.value = text;
    input.focus();
    saveDraft();
  };
  const scheduleRequest = (entry: Loose, op: string) => host.invokeOn
    ? host.invokeOn(entry.hostId, op, { id: entry.id })
    : host.invoke(op, { id: entry.id });
  const scheduleActions = {
    get sendBlocked() { return sendBlocked(); },
    now: async (entry: Loose) => { await scheduleRequest(entry, 'sessions.sendScheduledNow'); },
    cancel: async (entry: Loose) => { await scheduleRequest(entry, 'sessions.cancelSchedule'); },
    edit: async (entry: Loose) => {
      const taken = await scheduleRequest(entry, 'sessions.cancelSchedule');
      const text = taken?.entry?.args?.prompt ?? entry.args?.prompt ?? '';
      const id = entry.hostId ?? ownHostIdOrNull();
      if (id) placeHandlers?.onHost?.(id);
      restoreOutboxText(text);
    },
  };
  const pendingAction = async (postId: string, name: string) => {
    const row = pending().find(p => p.id === postId);
    await withdrawPending(postId);
    if (name === 'edit' && row) restoreOutboxText(row.text);
  };
  function paintSchedules() {
    host.renderOutbox?.(els.outbox, schedules(), scheduleActions);
  }

  els.attach.addEventListener('pointerdown', att.rememberAt, true);
  els.attach.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') att.rememberAt(); }, true);
  els.attach.addEventListener('click', () => { if (!disabled) els.fileIn.click(); });
  els.fileIn.onchange = () => { att.attachFiles([...els.fileIn.files]); els.fileIn.value = ''; };

  const sendTitle = els.send.title;
  function syncSend() {
    const reason = blocked();
    els.send.disabled = sendBlocked() || busy() || disabled || Boolean(reason) || Boolean(att.blockReason());
    els.send.title = reason ?? sendTitle;
  }

  function paintHint() {
    nextActions?.refresh();
    const text = input.value.trim();
    const bot = text && !disabled && !receiver() ? suggest() : null;
    notices.showHint(bot && !/@/.test(text) ? bot.name : '', () => {
      input.setRangeText(`@${bot?.name} `, 0, 0, 'end');
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    });
  }

  const attempts = new Map<string, { key: string; id: string }>();
  const clientIdOf = (owner: string, body: Loose, at: number | null) => {
    const key = JSON.stringify([body, at ?? null]);
    if (attempts.get(owner)?.key !== key) attempts.set(owner, { key, id: `${PREFIX}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` });
    return attempts.get(owner)!.id;
  };
  /**
   * 送る分を欄から取る（押した瞬間に空にする。チャットの入力欄と同じ）。channels.post の応答は bot を起こし終えてから返り、
   * 遠隔の窓では往復も足されるので、応答を待って消すと、スレッドに載った後も送った字が欄に残る。
   * 押した後に打った字・貼った物は空の欄に入り、次の下書きになる。送れなかった・途中でやめたときは putBack で戻す
   */
  function takeSent() {
    saveDraft();
    if (draftKey) writeServerDraft(draftKey);
    const taken = {
      text: input.value as string, attached: c.attach.items as Loose[], editing: input.editor.snapshotEditing(),
      held: input.editor.holdDraft(), undoItems: att.clear(),
    };
    awaitingPost = taken;
    dismissWake();
    paintHint();
    c.fit();
    return taken;
  }
  /** 取った分を持ち主の下書きへ戻す。取った後に書き足していたら、戻す分を先頭に置き、書き足した分は後ろに残す */
  function putBack(owner: string, taken: ReturnType<typeof takeSent>) {
    if ((draftKey ?? '') === owner) {
      recall?.release();   // ↑ で呼び出した文を出している間なら、書きかけの欄へ戻してから足す
      att.restore([...taken.attached, ...c.attach.items], taken.undoItems);
      taken.held.restore();
      att.placeTail();
      blocks.decorate();
      c.fit();
      paintHint();
      saveDraft();
      onPutBack?.();
      return;
    }
    const d = draftStore().get(owner);
    const text = [taken.text, d?.text ?? ''].filter((part) => part.trim()).join('\n\n');
    const attached = [...taken.attached, ...(d?.attached ?? [])];
    if (!text && !attached.length) return;
    draftStore().set(owner, { ...d, text, attached, editing: d?.text?.trim() ? null : taken.editing, at: Date.now() });
    persistDrafts();
    if (owner) serverDraft(owner, 'drafts.save', { text, at: Date.now() }).catch(() => {});
  }
  function postErrorText(err: any, target: string | null) {
    if (err?.code !== 'CHANNEL_NOT_FOUND') return err?.message ?? String(err);
    if (target == null || isOwnHost(target)) return t('channels:feed.composer.channelMissing');
    const name = host.hostName?.(target);
    return name ? t('channels:feed.composer.channelUnavailable', { host: name }) : t('channels:feed.composer.channelUnavailableUnnamed');
  }
  // 下書きのキーが同じでも、投稿と下書き保存に使う表示中のホストは変わり得る。
  const postHost = (): string | null => host.viewHostId?.() ?? ownHostIdOrNull();
  async function sendBody(body: Loose, target: string | null, confirmedWake?: string[] | null, at: number | null = null) {
    const owner = draftKey ?? '';
    // プレビューで付けたコメントと書き込みは、送る文の末尾に [コメント N 件] として足す（メインの会話と同じ）。コメント・書き込みだけでも送れる
    const scope = commentScope?.() ?? null;
    const notes = scope ? host.previewComments?.get(scope) ?? [] : [];
    const agentLang = viewRows(host).find((s: Loose) => s.id === session()?.sessionId)?.agentLocale ?? lang;
    // 送る前の写し。送れた後で、写した分だけを消す（送れなかったとき・送っている間に足した分は残す）
    const sentPreview = scope && host.previewComments?.snapshot ? { scope, sent: host.previewComments.snapshot(scope) } : null;
    const inks = scope ? sentInks(notes, inkEntries(scope, sentPreview?.sent?.ink ?? null, sentPreview?.sent?.inkMeta ?? null)) : [];
    const text = commentMessage(body.text, notes, agentLang, null, inks);
    const post: Loose = { ...body, text };
    const clientId = clientIdOf(owner, post, at);
    sending.add(owner);
    failures.delete(owner);
    syncSend();
    wakeButton.disabled = true;
    say('');
    // 投稿前に取りやめたら finally で戻す。スレッドを離れた場合は保存済みの下書きに任せる。
    const taken = takeSent();
    try {
      if (target !== postHost()) { dismissWake(); return; }
      if (host.botEnablementOn || host.botEnablement) {
        if (!target) throw noHost('channels.post');
        const allowed = await requestBotAccess(host, target, input);
        if (!allowed) return;
        target = allowed;
      }
      const cancelled = () => awaitingPost !== taken || (draftKey ?? '') !== owner || target !== postHost();
      if (cancelled()) return;
      const ready = post.attachments.length ? await att.forHost(post, target, cancelled, taken.attached) : post;
      if (!ready || cancelled()) return;
      awaitingPost = null;
      saveDraft();
      try { await onSend({ ...ready, target, ...(confirmedWake ? { confirmedWake } : {}), clientId, ...(at ? { at } : {}) }); }
      catch (err) { putBack(owner, taken); throw err; }
      attempts.delete(owner);
      if (sentPreview && host.previewComments) host.previewComments.clearSent(sentPreview.scope, sentPreview.sent);
      if (!at && (draftKey ?? '') === owner) recall?.sent(recalledText({ text: body.text, at: Date.now() }));
    } catch (err: any) {
      const msg = t('channels:feed.composer.failed', { error: postErrorText(err, target) });
      if ((draftKey ?? '') === owner) { dismissWake(); say(msg, true); } else failures.set(owner, msg);
    } finally {
      sending.delete(owner);
      if (awaitingPost === taken) {
        awaitingPost = null;
        putBack(owner, taken);
      }
      syncSend();
      wakeButton.disabled = false;
    }
  }
  function composePost() {
    const body = att.compose(input.value);
    const answerTo = replyTo();
    return answerTo ? { ...body, answerTo } : body;
  }
  async function submit({ at = null }: { at?: number | null } = {}) {
    if (sendBlocked()) return;
    if (edit.active) return edit.send();
    if (busy() || disabled || pendingWake) return;
    if (c.shell?.active) return runShell();
    if (c.shell?.blocked) return c.shell.flash?.();
    c.slash?.close();
    const body = composePost();
    if (!body.text.trim() && !body.attachments.length && !hasComments()) return;
    const held = blocked();
    if (held) { say(held); return; }
    const block = att.blockReason();
    if (block) { say(block); att.flash(); return; }
    // /compact: 宛先の bot の、このスレッドの会話を圧縮する（投稿にはしない。コメントが付いているときは投稿に回す）
    if (compact && !body.attachments.length && !hasComments() && compactCommand(body.text, blockBots())) {
      const s = destSession();
      if (!s?.sessionId) { say(t('channels:thread.compactNoSession')); return; }
      const owner = draftKey ?? '';
      const sent = input.value;
      sending.add(owner); syncSend();
      try { await compact(s.sessionId); if (owner === (draftKey ?? '') && input.value === sent) { input.value = ''; saveDraft(); paintHint(); c.fit(); } }
      catch (err: any) { if (owner === (draftKey ?? '')) say(t('channels:feed.composer.failed', { error: postErrorText(err, postHost()) }), true); }
      finally { sending.delete(owner); syncSend(); }
      return;
    }
    let target = postHost();
    if (at) { await sendBody(body, target, null, at); return; }
    if (wakePreview && /[@＠](?:here|everyone)(?![\p{L}\p{N}_-])/iu.test(body.text)) {
      const owner = draftKey ?? '';
      sending.add(owner);
      syncSend();
      try {
        if (!target) throw noHost('channels.wakePreview');
        target = await waitForBotHost(host, target);
        if (!target || target !== postHost() || owner !== (draftKey ?? '')) return;
        const preview = await wakePreview(body.text);
        if (target !== postHost() || owner !== (draftKey ?? '') || JSON.stringify(composePost()) !== JSON.stringify(body)) return;
        if (preview.required) {
          pendingWake = { body, target, botIds: preview.botIds };
          wakeText.textContent = t('channels:feed.wakeConfirm.count', { count: String(preview.botIds.length) });
          wakeCard.hidden = false;
          wakeButton.focus();
          return;
        }
      } catch (err: any) { if (owner === (draftKey ?? '')) say(t('channels:feed.composer.failed', { error: postErrorText(err, target) }), true); return; }
      finally { sending.delete(owner); syncSend(); }
    }
    await sendBody(body, target);
  }
  input.addEventListener('input', () => { recall?.input(); dismissWake(); if (els.settingsError.textContent && !busy()) say(''); paintHint(); saveDraftSoon(); });
  // 入力欄を離れる・画面が隠れる・閉じるときは、端末の写しと一緒にサーバーの写しも待たずに書く
  const leave = () => { saveDraft(); flushServerDrafts(); };
  input.addEventListener('blur', leave);
  const onHidden = () => { if (document.visibilityState === 'hidden') leave(); };
  document.addEventListener('visibilitychange', onHidden);
  const onPageHide = (event: PageTransitionEvent) => {
    leave();
    // ページの破棄が確定したときだけ、許可待ちの投稿と購読を手放す。
    if (event.persisted === false) dispose();
  };
  // 先に登録された wireHosts の接続終了よりも前に下書きを送る。
  addEventListener('pagehide', onPageHide, true);
  els.cbox.addEventListener('pointerdown', (e: PointerEvent) => {
    if ((e.target as Element | null)?.closest('button, .md-b, [contenteditable], input, .clist')) return;
    e.preventDefault();
    input.focus();
  });

  if (nextActionScope) nextActions = createNextActions({
    createRoot, strip: plainHost(), host, input, box: els.cbox, scope: nextActionScope as never, botOf: botOf as never,
    blocked: () => disabled || busy() || edit.active || pendingEdit || c.shell?.active || c.shell?.blocked || att.items.length > 0,
  });

  // ↑ で送った投稿を呼び出す（チャットの入力欄と同じ web/composer/recall.mjs。設定 › 入力のオン・オフに従う）。
  // 並びは画面が持っている投稿から作るので、待ちの行（読み込み中）は出ない
  // 会話の名前（sessionId・title）は持たない（同じスレッド・流れの中だけを呼び出すので「別の会話から」の印は出ない）
  const recalledText = (item: Loose) => ({ sessionId: null, title: '', text: String(item.text ?? ''), at: new Date(item.at).toISOString() });
  if (recallItems) recall = createRecall({
    prompt: input, box: els.cbox, t,
    enabled: () => inputPrefs(host.state?.prefs).historyRecall,
    blocked: () => disabled || edit.active || Boolean(pendingEdit) || !list.hidden || Boolean(els.skillList && !els.skillList.hidden),
    shell: () => Boolean(c.shell?.active),
    load: async () => recallItems().filter(item => String(item.text ?? '').trim()).map(recalledText),
    current: () => draftKey,
    take: () => ({ text: input.value, attached: att.items, editing: input.editor.snapshotEditing() }),
    restore: (d: Loose) => { att.restore(d?.attached); input.editor.restoreDraft(d?.text ?? '', d?.editing); att.placeTail(); blocks.decorate(); c.fit(); paintHint(); },
    put: (item: Loose) => { att.restore([]); input.editor.restoreDraft(item.text, null); blocks.decorate(); c.fit(); paintHint(); },
    touch: () => matchMedia('(pointer:coarse)').matches,
  });

  // ---- 上段の帯: 文脈のメーター（読むだけ）・自動圧縮の状態（読むだけ）
  let contextData: Loose | null = null;
  let contextShown = false;
  let meterRoot: ReturnType<MountRoot> | null = null;
  let statusRoot: ReturnType<MountRoot> | null = null;
  const stripPhone = matchMedia('(max-width:480px)');
  let stripLevel = 0;
  const stripNeed: number[] = [];
  const stripIsNarrow = () => stripPhone.matches || stripLevel > 0;
  function syncStripVisible() {
    if (!els.contextStrip) return;
    const prev = els.contextStrip.hidden;
    els.contextStrip.hidden = els.workEntry.hidden && els.usageChip.hidden && !contextShown && !waitsInStrip(els.contextStrip);
    els.contextStrip.classList.toggle('compact', stripIsNarrow());
    if (prev && !els.contextStrip.hidden) fitStripSoon();
  }
  // 幅の測定は、たまった描画の変更を同期で確定させる。切り替えの同期処理からは外し、次のフレームで測る。
  let fitFrame = 0;
  function fitStripSoon() {
    if (fitFrame) return;
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0;
      if (els.contextStrip?.isConnected) fitStrip();
    });
  }
  function fitStrip() {
    const strip = els.contextStrip;
    if (!strip) return;
    const width = strip.getBoundingClientRect().width;
    strip.classList.toggle('compact', stripIsNarrow());
    if (strip.hidden || !width) return;
    const set = (next: number) => {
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
      : { show: false } as Loose;
    contextShown = Boolean(view.show);
    if (els.contextStripStatus && !statusRoot) statusRoot = createRoot(els.contextStripStatus);
    const statusId = els.contextStripStatus?.id?.replace(/Status$/, 'Text');
    if (!view.show) {
      if (els.contextMeterWrap) els.contextMeterWrap.hidden = true;
      if (statusRoot) flushSync(() => statusRoot!.render(<ContextStripStatus id={statusId} />));
      els.contextStrip?.removeAttribute('data-phase');
      syncStripVisible();
      return;
    }
    if (els.contextStrip) els.contextStrip.dataset.phase = view.phase ?? '';
    if (els.contextMeterWrap) els.contextMeterWrap.hidden = !view.showMeter;
    if (view.showMeter && els.contextMeterWrap) {
      if (!meterRoot) meterRoot = createRoot(els.contextMeterWrap);
      flushSync(() => meterRoot!.render(
        <ContextStripMeter id={meterId} label={view.meterLabel} amounts={view.amounts} narrow={stripIsNarrow()}
          scheduled={view.scheduled} time={view.time} readOnly subject={view.subject || undefined} />
      ));
    }
    if (statusRoot) flushSync(() => statusRoot!.render(<ContextStripStatus {...view.status} id={statusId} />));
    syncStripVisible();
  }
  function setContext(next: Loose | null) {
    const value = next ?? null;
    // 帯が元から出ていない（null → null）なら、描き直しも測定も要らない
    if (!value && !contextData) return;
    contextData = value;
    paintContextNow();
    fitStripSoon();
  }
  const stripWatch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fitStrip()) : null;
  if (stripWatch) {
    for (const node of [els.contextStrip, els.contextMeterWrap, els.usageChip, els.contextStripStatus, els.workEntry]) {
      if (node) stripWatch.observe(node);
    }
  }
  const noteHost = els.connNoteHost;
  const connectionRoot = connection && noteHost ? createRoot(new DocumentFragment()) : null;
  function paintNotice() {
    if (!connection || !noteHost) return;
    const notice = hostNotice?.();
    connectionRoot?.render(<ConnectionNotice {...connection} noteHost={noteHost} recheck={() => {}} leave={() => {}}
      fallback={notice && { ...notice, kind: 'host', action: 'openSharing' }}
      act={action => action === 'openSharing' ? openSharing?.() : connection.act(action)} />);
  }
  if (connection && noteHost) {
    paintNotice();
    syncSend();
  }
  const unsubscribe = connection?.store.subscribe((next, prev) => {
    if (next.connectionNotice.id !== prev.connectionNotice.id) { syncSend(); edit.refresh(); paintSchedules(); }
  });
  const onStripPhoneChange = () => { paintContextNow(); fitStrip(); };
  stripPhone.addEventListener('change', onStripPhoneChange);
  // 段の左の「あなた待ち」（web/ui/composer/WaitsBar.tsx）。一覧を開くときは @・/ の候補を閉じる
  const waitsBar = waitPlace && els.contextStrip
    ? mountWaitsBar(createRoot, {
      strip: els.contextStrip, form, input: input as unknown as HTMLTextAreaElement, place: waitPlace, idPrefix: PREFIX,
      closeSuggest: () => { mention.close(); c.slash?.close(); },
      onShownChange: () => { syncStripVisible(); fitStripSoon(); },
    })
    : null;

  function restoreDraft(d?: Loose | null) {
    att.restore(d?.attached);
    input.editor.restoreDraft(d?.text ?? '', d?.editing);
    att.placeTail();
    blocks.decorate();
    if (d?.edit) pendingEdit = d.edit;
  }
  const unwatchDrafts = kit.watchDrafts?.({
    occupied: key => key === draftKey && (busy() || input.value || c.attach.items.length || edit.active || pendingEdit || awaitingPost) ? snapshotDraft() : null,
    restore(key, draft) {
      if (key !== draftKey) return;
      restoreDraft(draft);
      if (pendingEdit && editHost.target?.(pendingEdit.id, pendingEdit)) syncEdit();
      syncSend();
      paintHint();
      c.fit();
    },
  });

  return {
    dismissWake,
    showReplyTarget: notices.showReplyTarget,
    hasOpenSuggestions: () => !list.hidden || Boolean(els.skillList && !els.skillList.hidden),
    el: form,
    /** 差し込み口（字の欄のすぐ下）。入力欄に付くプレビューなどを入れる */
    slot,
    recall,
    nextActions,
    work: { strip: els.contextStrip, entry: els.workEntryButton, wrap: els.workEntry, usageChip: els.usageChip, runChip: els.modelChip, cwdChip: els.cwdChip },
    setContext,
    syncPlace,
    syncStripVisible,
    hasContext: () => contextShown,
    // 許可・添付転送を待つ間も、ボードの置き場と送信先は送る文で決める。
    get draftText() { return awaitingPost?.text ?? input.value; },
    input,
    editor: c.editor,
    attach: att,
    composer: c,
    focus: () => input.focus({ preventScroll: true }),
    setPlaceholder(text: string) { input.placeholder = text; },
    setDisabled(on: boolean, reason = '') {
      disabled = Boolean(on);
      input.disabled = disabled;
      els.attach.disabled = disabled;
      form.classList.toggle('disabled', disabled);
      paintPlace();
      paintNotice();
      syncSend();
      say(on ? reason : '', true);
      paintHint();
    },
    refresh() { blocks.decorate(); paintHint(); paintSchedules(); paintPlace(); paintNotice(); syncSend(); commentTray?.sync(); c.fit(); },
    setStop({ show = false, disabled: stopDisabled = false } = {}) {
      // 応答が自然に終わった・次の応答に替わったら確かめも閉じる（止めるものが無い・開いた時と別の応答なのに「中断する」を押せる状態を残さない）
      if (!show || (abortConfirm.open && markReplaced())) abortConfirm.close();
      els.abort.hidden = !show;
      els.abort.disabled = stopDisabled;
      c.fit();
    },
    paintSchedules,
    pendingAction,
    say,
    clear() { dismissWake(); input.value = ''; att.clear(); say(''); saveDraft(); paintHint(); },
    mention,
    setDraftKey(key: string | null) {
      if (key === draftKey) return;
      abortConfirm.close();
      dismissWake();
      recall?.release();   // 呼び出した文を下書きとして残さない
      leave();
      awaitingPost = null;   // 送る分も保存済み。元のスレッドに戻っても二重に足さない
      edit.reset();
      pendingEdit = null;
      dictation?.reset();
      draftKey = key;
      const d = key ? draftStore().get(key) : null;
      restoreDraft(d);
      if (!d && key) void loadServerDraft(key);
      say(failures.get(key ?? '') ?? '', true);
      failures.delete(key ?? '');
      recall?.reset();
      syncSend();
      commentTray?.sync();
      paintHint();
      // 書きかけの鍵はスレッド・チャンネルごと。替わったら入力欄の上の「あなた待ち」をこの場所の分に選び直す
      if (waitsBar) placesChanged();
    },
    saveDraft,
    edit,
    syncEdit,
    bindDropZone: (zone: HTMLElement) => att.bindDropZone(zone),
    voiceSlot: () => c.voiceSlot(),
    destroy() {
      leave();
      dispose();
    },
  };

  function syncEdit() {
    if (edit.sending) return;
    if (pendingEdit) {
      const saved = pendingEdit;
      pendingEdit = null;
      // 2 つ目は、その場で直していたか（{ save: true }）。見立ての形が違う
      edit.restore(saved, (id: string, was: Loose) => editHost.target?.(id, was) ?? null);
      return;
    }
    if (!edit.active) return;
    const found = editHost.target?.(edit.id, edit.tail);
    if (!found) edit.targetLost(); else edit.setTail(found.tail);
  }

  function dispose() {
    unwatchDrafts?.();
    awaitingPost = null;
    unwatchComments?.();
    unsubscribe?.();
    connectionRoot?.unmount();
    commentTray?.destroy?.();
    dictation?.destroy();
    abortConfirm.dispose();
    waitsBar?.destroy();
    placePanel?.hide(false);
    placePopView?.dispose();
    placeChipRoot?.unmount();
    meterRoot?.unmount();
    statusRoot?.unmount();
    mentionRoot.unmount();
    mentionWrap.remove();
    nextActions?.destroy();
    stripWatch?.disconnect();
    stripPhone.removeEventListener('change', onStripPhoneChange);
    document.removeEventListener('visibilitychange', onHidden);
    removeEventListener('pagehide', onPageHide, true);
    notices.destroy();
    c.destroy();
  }
}
