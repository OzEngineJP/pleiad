// 発言へのリンクの見た目（中身を引くのは web/message-refs.mjs）。
// - <msg-ref-name>: 本文のリンクの字。住所の代わりに行き先の名前（会話の題・「#名前 のスレッド」）。引けない・別の Pleiad のときだけ短い住所
// - <msg-ref-card>: リンクを書いた行のすぐ下の引用カード。本文と図は普段の発言と同じ部品で描き、共通の畳み（web/fold.mjs）に一緒に入れる
//   （畳んだ高さは委譲の「依頼」と同じ。字のないシェブロンで開く）。読み込み途中は場所だけ先に出し、ほかは流れる棒（字では知らせない）
// - <msg-ref-preview>: 入力欄に貼ったリンクの札（web/composer/ref-preview.mjs が行の間に置く）。✕ でプレビューだけ外す
// md-render.mjs が本文の HTML にタグを書き、ここで React の部品を載せる（コードのコピーと同じ載せ方）。
// カードの本文は普段の発言と同じ描き方（web/quote-body.mjs）。ただし発言へのリンクは行き先の名前だけにし、カードの中にカードを入れ子にしない。
// @ の印・検索の当たりの印は付けない。図・画像の提示は履歴と同じ PresentContents（HistoryBodies の present と同じ枠）。
// 入力欄の札の 2 行目は 1 行の字（同じ描き方から記号を抜いた字）。図だけの発言は棒グラフの印と図の題
// カードは引用（押しても Enter でも移らない。開くのはすぐ上の青いリンクの行）。字は畳んだままでも選べる（inert にしない）。
// ページへのリンクのカードは、同じ引用カードの形に、ページの印・題・置き場所・本文（4,000 字まで）・最初の画像を載せ、
// 会話のカードと同じ畳み（web/fold.mjs）に入れる。開くと右の小さな画像を消し、画像を本文の中の元の位置に出す。
// ページは画面に映ってから読む（覚えている中身は待たずに出す）
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { hostOf, registerRefPreview, subscribeWaits, toggleRefDetail, waitsSnapshot } from '../composer/waits-hub.mjs';
import type { MountRoot } from '../entry';
import { cachedMessageRef, configureMessageRefs, knownPlace, pagePlaceOf, parseMessageLink, resolveMessageRef, resolvePageImage, resolvePlace, shortAddress, whenText } from '../../message-refs.mjs';
import { Dialog, DialogClose } from '../components/Dialog';
import { markdownPlainLine } from '../../render.mjs';
import { pageImageMeasureTargets, paintPageImages, refFoldMeasure } from '../../md-decorations.mjs';
import { paintPageBody, paintQuoteBody } from '../../quote-body.mjs';
import { mountFold } from '../../fold.mjs';
import { botIcon as botIconNode } from '../../channels/bot-icon.mjs';
import { cloudIcon, fileIcon, imageIcon, linkIcon, monitorIcon, openInBrowserIcon, tableIcon, trashIcon, visualizeIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { FoldControls } from './FoldControls';
import { PresentContents, presentKind, type PresentEvent } from './PresentCard';
import { t } from './history-text';

type Loose = Record<string, any>;
type Ref = Loose & { href: string; key: string; host: string; here: boolean; elsewhere: boolean; sessionId?: string };
/** ページの頭の本文の 1 段（web/message-refs.mjs の pagePeek） */
type PeekEntry = { kind: 'h' | 'p' | 'check'; text: string; checked?: boolean } | { kind: 'ul' | 'ol'; items: string[]; start?: number };
export type RefValue = {
  /** none: カードを出さない（読めない場所のページ・読むのに失敗したページ） */
  state: 'ok' | 'gone' | 'deny' | 'ext' | 'elsewhere' | 'far' | 'none';
  name?: string; avatar?: string; bot?: Loose; at?: number; chat?: boolean; place?: string; text?: string; host?: string;
  /** 実際に読んだホスト（画像・添付を同じホストから読む） */
  hostId?: string;
  /** 自分の発言・あなたの投稿（添付をその位置に置く描き方） */
  human?: boolean;
  attachments?: Loose[];
  /** 発言に結び付いた図・画像など（履歴と同じ形） */
  presents?: (PresentEvent & Loose)[];
  /** 本文の中の、保存済みの図に結び付いた可視化の参照の行（字で出さない） */
  references?: string[];
  /** 引くのに失敗した札（far）。覚えずに、次に引くときに読み直す */
  retry?: boolean;
  /** ページへのリンク。kind はページ・データベース・その行、where は置き場所（pc・plus） */
  page?: boolean; kind?: 'page' | 'row' | 'database'; where?: 'pc' | 'plus';
  /** ページの最初の数段と、右に出す最初の画像（data: の URL） */
  peek?: PeekEntry[]; image?: string | null;
  /** ページの本文のブロック（4,000 字まで）と、続きがある印。imageIds は本文に出せる画像の添付、images は読み済みの data: URL（最初は右の小さな画像だけ） */
  body?: Loose[]; truncated?: boolean; imageId?: string | null; imageIds?: string[]; images?: Record<string, string>;
  /** ほかの PC のページ（読み取り専用） */
  view?: boolean;
  /** 違うワークスペースのページで、今の画面のまま知らせる（デスクトップ版。住所は出さない） */
  stay?: boolean;
};
type Entry<T> = { value?: T; promise: Promise<T> };

// カードを開いた状態は、描き直しで部品が作り直されても残す。発言の id とリンクを鍵にする
// （同じ発言に同じリンクのカードは 1 枚だけ。web/md-render.mjs の refs.seen）。
const openFolds = new Map<string, true>();

/** このカードを載せた発言を鍵にする。チャットの発言は data-uuid、チャンネル・スレッドの投稿は data-post-id */
function foldKeyOf(host: HTMLElement, href: string) {
  const holder = host.closest<HTMLElement>('[data-uuid],[data-post-id]');
  const id = holder?.dataset.uuid ?? holder?.dataset.postId;
  return id ? `${id}\n${href}` : null;
}

const botIcon = botIconNode as (bot: unknown, className: string, variant?: number | null) => Node;
const resolveRef = resolveMessageRef as (ref: Ref) => Entry<RefValue>;
const resolveName = resolvePlace as (ref: Ref) => Entry<string | null>;
const resolveImage = resolvePageImage as (ref: Ref, attachmentId: string) => Entry<string | null>;

const X_PATH = '<path d="M6 6l12 12M18 6L6 18"/>';
/** ボットの顔の大きさ（web/channels/bot-icon.mjs の 20 の形） */
const BOT_FACE_PX = 20;
/** 読み込み途中のカードの棒の長さ */
const BAR_WIDTHS = ['92%', '58%'];
/** ページのカードの読み込み途中の棒（出来上がりの本文 4 行分） */
const PAGE_BAR_WIDTHS = ['92%', '84%', '70%', '46%'];
/** 画面に映る少し前から読み始める（スクロールして映ったときに、もう読めている） */
const NEAR_VIEW = '200px 0px';

const plainHead = markdownPlainLine as (text: string, references?: string[]) => string;
type Fold = ReturnType<typeof mountFold>;

/**
 * 中身を引く（同じリンクは 1 回だけ。載せた部品の href は変わらない）。arrived は待ってから届いた（出てくる動きを付ける）。引けなければ failed。
 * round を進めると引き直す（届くまでは、前に出していた中身をそのまま出す）
 */
function useResolved<T>(read: () => Entry<T> | null, round = 0) {
  const [first] = useState(read);
  const [state, setState] = useState({ value: first?.value, arrived: false, failed: false });
  useEffect(() => {
    const entry = round ? read() : first;
    if (!entry) return;
    if (entry.value !== undefined) {
      const value = entry.value;
      if (round) setState({ value, arrived: true, failed: false });
      return;
    }
    let live = true;
    if (round) setState((s) => (s.failed ? { ...s, failed: false } : s));
    entry.promise.then((value) => { if (live) setState({ value, arrived: true, failed: false }); },
      () => { if (live) setState((s) => ({ ...s, arrived: false, failed: true })); });
    return () => { live = false; };
  }, [first, round]);
  return state;
}

/** 要素が画面に映った（か、映る少し前まで来た）か。一度映ったら true のまま */
function useVisible(el: Element | null) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (!el || seen) return;
    const watch = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setSeen(true);
    }, { rootMargin: NEAR_VIEW });
    watch.observe(el);
    return () => watch.disconnect();
  }, [el, seen]);
  return seen;
}

/**
 * ページのリンクの中身を、画面に映ってから引く（覚えている中身があれば、映るのを待たずにすぐ出す）。
 * box: 映ったかを見る要素（読み込み途中のカード・本文のリンクの札）
 */
function useSeenRef(target: Ref | null, box: Element | null) {
  const [eager] = useState(() => !target ||cachedMessageRef(target) !== undefined || typeof IntersectionObserver !== 'function');
  const seen = useVisible(eager ? null : box) || eager;
  // 映ったら引く（round を進めて読み直させる）。初めから覚えていたものは、出てくる動きを付けない
  return useResolved<RefValue>(() => (target && seen ? resolveRef(target) : null), seen && !eager ? 1 : 0);
}

function ChatMark() {
  return <svg className="ci" viewBox="0 0 16 16" aria-hidden="true">
    <path className="sf-body" d="M3.4 2.5h9.2A2.9 2.9 0 0 1 15.5 5.4v4.2a2.9 2.9 0 0 1-2.9 2.9H7.6l-3.3 2.4c-.5.35-1.1 0-1.1-.6v-1.8A2.9 2.9 0 0 1 .5 9.6V5.4A2.9 2.9 0 0 1 3.4 2.5Z" />
    <circle className="sf-dot" cx="4.9" cy="7.5" r="1.15" /><circle className="sf-dot" cx="8" cy="7.5" r="1.15" /><circle className="sf-dot" cx="11.1" cy="7.5" r="1.15" />
  </svg>;
}

function LockMark() {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></svg>;
}

function Place({ chat, place }: { chat?: boolean; place: string }) {
  return <span className="ref-src">{chat ? <ChatMark /> : null}{place}</span>;
}

/** 送った人の頭（ボットは色の顔。web/channels/bot-icon.mjs の形をそのまま載せる） */
function Avatar({ value }: { value: RefValue }) {
  const slot = useRef<HTMLSpanElement>(null);
  const bot = value.bot;
  useLayoutEffect(() => {
    const host = slot.current;
    if (!host || !bot) return;
    const node = botIcon(bot, 'ref-av-bot', BOT_FACE_PX);
    host.append(node);
    return () => (node as ChildNode).remove();
  }, [bot?.color]);
  if (bot) return <span ref={slot} className="ref-face" />;
  return <span className="ref-av">{value.avatar}</span>;
}

/** 状態の札の印と字（消えた・見る権限が無い・別の Pleiad・違うワークスペース・古くて引けない） */
function statusOf(value: RefValue) {
  const page = Boolean(value.page);
  switch (value.state) {
    // ページは、消えたのか別の保存先へ移ったのかを区別できないので、ごみ箱の印を付けない
    case 'gone': return { mark: <Glyph markup={page ? fileIcon : trashIcon} />, text: page ? t('chat.refs.pageNotFound') : t('chat.refs.deleted'), gone: true };
    case 'deny': return { mark: <LockMark />, text: page ? t('chat.refs.pageNoAccess') : t('chat.refs.noAccess') };
    case 'ext': return { mark: <Glyph markup={openInBrowserIcon} />, text: page ? t('chat.refs.pageOtherPleiad') : t('chat.refs.otherPleiad'), host: value.host };
    case 'elsewhere': return { mark: <Glyph markup={linkIcon} />, text: page ? t('chat.refs.pageElsewhere') : t('chat.refs.elsewhere'),
      host: value.stay ? undefined : value.host, go: true };
    default: return { mark: <Glyph markup={linkIcon} />, text: t('chat.refs.far', { place: value.place ?? '' }), go: true };
  }
}

// ---------------------------------------------------------------- 本文のリンクの字

/** ページの印（データベースは表の印） */
const pageGlyph = (kind?: string) => (kind === 'database' ? tableIcon : fileIcon);

/** ページへのリンクの字: ページの印と題。画面に映ってから読む（カードと同じ 1 回の読み）。読めなければ短い住所 */
function PageName({ target, host }: { target: Ref; host: HTMLElement }) {
  const { value, failed } = useSeenRef(target, host);
  const waiting = value === undefined && !failed;
  const name = value?.state === 'ok' ? value.name : null;
  return <>
    <Glyph markup={pageGlyph(value?.kind)} />
    {waiting
      ? <span className="msg-link-name ld" aria-hidden="true" />
      : <span className="msg-link-name">{name || shortAddress(target)}</span>}
  </>;
}

function RefName({ href, host }: { href: string; host: HTMLElement }) {
  const [ref] = useState(() => parseMessageLink(href, undefined, host.dataset.refHost) as Ref | null);
  if (ref?.pageId) return <PageName target={ref} host={host} />;
  return <MessageName target={ref} />;
}

function MessageName({ target: ref }: { target: Ref | null }) {
  const reachable = Boolean(ref?.here && !ref.elsewhere);
  const { value, failed } = useResolved<string | null>(() => {
    if (!ref || !reachable || knownPlace(ref)) return null;
    return resolveName(ref);
  });
  if (!ref) return null;
  const known = reachable ? (knownPlace(ref) ?? value) : null;
  const waiting = reachable && known == null && value === undefined && !failed;
  return <>
    <Glyph markup={linkIcon} />
    {waiting
      ? <span className="msg-link-name ld" aria-hidden="true" />
      : <span className="msg-link-name">{known || shortAddress(ref)}</span>}
  </>;
}

// ---------------------------------------------------------------- 引用カード

function LoadingCard({ target }: { target: Ref }) {
  const title = knownPlace(target);
  return <div className="msg-ref ld" aria-busy="true">
    <div className="ref-head">
      <span className="ref-bar c" /><span className="ref-bar" />
      {target.sessionId && title ? <Place chat place={title} /> : null}
    </div>
    <div className="ref-lines">{BAR_WIDTHS.map((width) => <span key={width} className="ref-bar" style={{ width }} />)}</div>
  </div>;
}

/** 図・画像 1 件。履歴の present（web/ui/history/HistoryBodies.tsx）と同じ枠と中身 */
function PresentFigure({ event }: { event: PresentEvent }) {
  const [card, setCard] = useState<HTMLElement | null>(null);
  const kind = presentKind(event);
  const visualize = kind === 'visualization' && !event.truncated && !event.error && !event.file?.tooLarge;
  const className = [`present present-${kind}`, visualize && 'visualize-seamless', visualize && event.mode === 'wide' && 'visualize-wide']
    .filter(Boolean).join(' ');
  return <figure className={className} ref={setCard}>{card && <PresentContents event={event} card={card} />}</figure>;
}

/** 畳みの測り直し。中身（図・画像）が後から届いて高さが変わったとき、畳むか・畳まないかをもう一度決める */
function remeasure(host: HTMLElement, rest: HTMLElement, fold: Fold) {
  // 開いている間・開閉の動きの途中（高さが途中の値）は測らない
  if (fold.isOpen() || !rest.isConnected || !rest.clientHeight || rest.getAnimations().length) return;
  // 本文の中の画像を開いた高さも含めた中身全体が、畳みの上限に収まるかで決める
  const { opened, closed, limit } = refFoldMeasure(rest);
  host.classList.toggle('fold-fit', !(opened > limit + 1));
  // 画像を詰めた中身が上限に収まるときは字は切れていないので、引用カードでは切れた字を薄くする mask を外す（共通の .fold は変えない）
  host.classList.toggle('fold-no-mask', !(closed > limit + 1));
}

/** 引用カードの本文を入れる共通の畳み。カードの字は畳んだままでも選べるよう、inert にしない */
function RefFold({ foldKey, children, onRevealChange }: { foldKey: () => string | null; children: React.ReactNode; onRevealChange?: (revealed: boolean) => void }) {
  const [fold, setFold] = useState<Fold | null>(null);
  const mount = useCallback((rest: HTMLDivElement | null) => {
    const host = rest?.parentElement;
    if (!rest || !host) return;
    // 測るのは自分で（共通の測りは、畳む動きの途中の高さを「収まる」と取り違えるため。見えるようになった時・中身の高さが変わった時に測る）
    const control = mountFold(host, rest, { inert: false });
    const tell = () => onRevealChange?.(control.isOpen() || host.classList.contains('fold-fit'));
    const remember = control.subscribe(() => {
      const key = foldKey();
      if (key) {
        if (control.isOpen()) openFolds.set(key, true);
        else openFolds.delete(key);
      }
      tell();
    });
    const key = foldKey();
    if (key && openFolds.has(key)) control.open(false);
    setFold(control);
    const content = rest.firstElementChild;
    const watching = new WeakSet<Element>();
    let watch: ResizeObserver | null = null;
    const measure = () => {
      if (watch) for (const img of pageImageMeasureTargets(rest)) {
        if (!watching.has(img)) { watching.add(img); watch.observe(img); }
      }
      remeasure(host, rest, control);
      tell();
    };
    watch = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    watch?.observe(rest);
    if (content) watch?.observe(content);
    measure();
    return () => { remember(); watch?.disconnect(); control.destroy(); };
  }, [foldKey, onRevealChange]);
  return <div className="ref-text">
    <div className="ref-rest" ref={mount}>
      <div className="ref-content">{children}</div>
    </div>
    {fold && <div className="fold-controls"><FoldControls fold={fold} more={t('chat.message.showMore')} less={t('chat.message.showLess')} /></div>}
  </div>;
}

/** 本文と図・画像。全体を共通の畳み（web/fold.mjs）に入れる */
function QuoteText({ value, foldKey, sessionId }: { value: RefValue; foldKey: () => string | null; sessionId?: string }) {
  const body = useRef<HTMLDivElement>(null);
  // 本文は普段の発言と同じ載せ方（web/quote-body.mjs）。画像は引用元の会話のホストから読む（web/host-media.mjs）
  useLayoutEffect(() => {
    if (body.current) paintQuoteBody(body.current, value, { sessionId: sessionId ?? null, hostId: value.hostId ?? null });
  }, [value, sessionId]);
  const presents = value.presents ?? [];
  return <RefFold foldKey={foldKey}>
    <div ref={body} className="ref-body md-content" />
    {presents.length ? <div className="ref-presents">{presents.map((event, index) => <PresentFigure key={index} event={event} />)}</div> : null}
  </RefFold>;
}

function RefCard({ href, host }: { href: string; host: HTMLElement }) {
  const [ref] = useState(() => parseMessageLink(href, undefined, host.dataset.refHost) as Ref | null);
  if (ref?.pageId) return <PageCard target={ref} host={host} href={href} />;
  return <MessageCard target={ref} href={href} host={host} />;
}

function MessageCard({ target: ref, href, host }: { target: Ref | null; href: string; host: HTMLElement }) {
  const foldKey = useCallback(() => foldKeyOf(host, href), [host, href]);
  const { value, arrived, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null));

  if (!ref || failed) return null;
  if (!value) return <LoadingCard target={ref} />;

  const arrive = arrived ? ' arrive' : '';
  if (value.state !== 'ok') return <StatusCard target={ref} value={value} arrive={arrive} />;

  // カードは引用。押しても Enter でも移らない（開くのはすぐ上の青いリンクの行）
  return <div className={`msg-ref${arrive}`}>
    <div className="ref-head">
      <Avatar value={value} />
      <span className="ref-name">{value.name}</span>
      <span className="ref-time">{whenText(value.at)}</span>
      {value.place ? <Place chat={value.chat} place={value.place} /> : null}
    </div>
    <QuoteText value={value} foldKey={foldKey} sessionId={ref.sessionId} />
  </div>;
}

type StatusProps = { target: Ref; value: RefValue; arrive: string };

/** 状態の札のカード。引用なので押しても移らない（開くのはすぐ上の青いリンクの行。別の Pleiad なら外のブラウザーで開く） */
function StatusCard({ target: ref, value, arrive }: StatusProps) {
  const status = statusOf(value);
  if (value.state === 'ext') {
    return <div className={`msg-ref st ext${arrive}`}>
      {status.mark}<span className="gone">{status.text}</span>
      <span className="md-att-up-host ref-host">{value.host ?? ref.host}</span>
    </div>;
  }
  return <div className={`msg-ref st${status.gone ? ' gone' : ''}${status.go ? ' go' : ''}${arrive}`}>
    {status.mark}<span className="gone">{status.text}</span>
    {status.host ? <span className="md-att-up-host ref-host">{status.host}</span> : null}
  </div>;
}

// ---------------------------------------------------------------- ページのカード

/** ページの置き場所の札（この PC・ほかの PC は画面の印、Plus は雲の印） */
function PagePlace({ where, name }: { where?: string; name: string }) {
  return <span className="ref-src"><Glyph markup={where === 'plus' ? cloudIcon : monitorIcon} />{name}</span>;
}

/** 読み込み途中のページのカード: 出来上がりと同じ並び（印・題・場所・本文 4 行分）。場所はリンクから分かるので先に出す */
function PageLoadingCard({ target, box }: { target: Ref; box?: (el: HTMLDivElement | null) => void }) {
  const place = pagePlaceOf(target) as { where: string; name: string };
  return <div ref={box} className="msg-ref page-ref ld" aria-busy="true">
    <div className="ref-head"><span className="ref-bar c" /><span className="ref-bar" /><PagePlace where={place.where} name={place.name} /></div>
    <div className="ref-lines">{PAGE_BAR_WIDTHS.map((width) => <span key={width} className="ref-bar" style={{ width }} />)}</div>
  </div>;
}

/**
 * ページの本文。ブロックを会話と同じ Markdown に直して同じ描き方（renderAssistantMarkdown。表・コード・✓/○ のチェックも同じ）で描く。
 * 画像は本文の中の元の位置に .ref-inimg で挟む（畳んだ間は高さ 0。開くと右の小さな画像と入れ替わる）。
 * 読むのは開いた（・畳まずに出す）とき。読み終わるまでは同じ位置に場所を取る。
 * 画像で区切られた前後は別々に Markdown にする（表・箇条書きは画像をまたがない）
 */
function PageBody({ value, foldKey, target }: { value: RefValue; foldKey?: () => string | null; target: Ref }) {
  const body = useRef<HTMLDivElement>(null);
  const [revealedFor, setRevealedFor] = useState<RefValue | null>(null);
  const revealed = !foldKey || revealedFor === value;
  const reveal = useCallback((yes: boolean) => { if (yes) setRevealedFor(value); }, [value]);
  const baseImages = useMemo(() => {
    const first = value.imageId && value.image ? { [value.imageId]: value.image } : {};
    return { ...(value.images ?? {}), ...first };
  }, [value]);
  const [loadedState, setLoadedState] = useState<{ value: RefValue; images: Record<string, string | null> }>({ value, images: {} });
  const loaded = useMemo(() => (loadedState.value === value ? loadedState.images : {}), [loadedState, value]);
  const images = useMemo(() => ({ ...baseImages, ...loaded }), [baseImages, loaded]);
  const requested = useRef<{ value: RefValue; ids: Set<string> } | null>(null);

  useEffect(() => {
    if (!revealed) return;
    if (requested.current?.value !== value) requested.current = { value, ids: new Set() };
    const done = requested.current.ids;
    let live = true;
    for (const id of value.imageIds ?? []) {
      if (baseImages[id] || done.has(id)) continue;
      done.add(id);
      void resolveImage(target, id).promise.then((url) => {
        if (!live) return;
        setLoadedState((state) => {
          const current = state.value === value ? state.images : {};
          return { value, images: { ...current, [id]: url } };
        });
      });
    }
    return () => { live = false; };
  }, [revealed, target, value, baseImages]);

  useLayoutEffect(() => {
    if (body.current) paintPageBody(body.current, value, baseImages);
  }, [value, baseImages]);

  useLayoutEffect(() => {
    if (body.current) paintPageImages(body.current, images);
  }, [images, value]);

  if (!foldKey) return <article className="md present-viewer-markdown" ref={body} />;
  return <RefFold foldKey={foldKey} onRevealChange={reveal}><div ref={body} className="ref-body md-content" /></RefFold>;
}

/** ページへのリンクのカード。引用（押しても開かない。開くのはすぐ上の青いリンクの行）。本文は会話のカードと同じ畳みに入れる */
function PageCard({ target: ref, host, href }: { target: Ref; host: HTMLElement; href: string }) {
  const foldKey = useCallback(() => foldKeyOf(host, href), [host, href]);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const { value, arrived, failed } = useSeenRef(ref, box);
  if (failed || value?.state === 'none') return null;
  if (!value) return <PageLoadingCard target={ref} box={setBox} />;

  const arrive = arrived ? ' arrive' : '';
  if (value.state !== 'ok') return <StatusCard target={ref} value={value} arrive={arrive} />;

  return <div className={`msg-ref page-ref${value.image ? ' has-thumb' : ''}${arrive}`}>
    <div className="ref-head">
      <span className="ref-glyph"><Glyph markup={pageGlyph(value.kind)} /></span>
      <span className="ref-name">{value.name}</span>
      {value.place ? <PagePlace where={value.where} name={value.place} /> : null}
    </div>
    {value.body?.length ? <PageBody value={value} foldKey={foldKey} target={ref} /> : null}
    {value.image ? <img className="ref-thumb" src={value.image} alt="" /> : null}
  </div>;
}

// ---------------------------------------------------------------- 入力欄の札

/** onFail(keep): 引けなかった。keep は出せる札（引くのに失敗した far）があり、出したままにできる */
type PreviewProps = { href: string; host: HTMLElement; round: number; onRemove: () => void; onFail: (keep: boolean) => void };

function RefPreview({ href, host, round, onRemove, onFail }: PreviewProps) {
  const [ref] = useState(() => parseMessageLink(href) as Ref | null);
  const { value, arrived, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null), round);
  useEffect(() => { host.dataset.state = value ? 'ok' : 'loading'; }, [host, value]);
  // 引き直す（round が進む）たびに onFail を作り直すので、知らせるのは中身が変わったときだけ。
  // 出せないページ（none）は、札を出したままにしない
  useEffect(() => { if (failed || value?.retry) onFail(Boolean(value) && value?.state !== 'none'); }, [failed, value]);
  // 札の面を名乗る（同じリンクをもう一度入れようとしたとき、あなた待ちの操作がこの面を光らせる）
  const face = useRef<HTMLDivElement>(null);
  const shown = Boolean(ref) && value?.state !== 'none';
  useEffect(() => (face.current ? registerRefPreview(face.current, href) : undefined), [href, shown]);
  if (!ref || value?.state === 'none') return null;
  const arrive = arrived ? ' arrive' : '';

  let mini;
  if (!value && ref.pageId) {
    const place = pagePlaceOf(ref) as { where: string; name: string };
    mini = <div className="ref-mini" aria-busy="true">
      <div className="ref-l1"><span className="ref-bar c" /><span className="ref-bar" /><PagePlace where={place.where} name={place.name} /></div>
      <div className="ref-l2"><span className="ref-bar" /></div>
    </div>;
  } else if (!value) {
    const title = knownPlace(ref);
    mini = <div className="ref-mini" aria-busy="true">
      <div className="ref-l1"><span className="ref-bar c" /><span className="ref-bar" />{ref.sessionId && title ? <Place chat place={title} /> : null}</div>
      <div className="ref-l2"><span className="ref-bar" /></div>
    </div>;
  } else if (value.state !== 'ok') {
    const status = statusOf(value);
    mini = <div className={`ref-mini st${arrive}`}>
      {status.mark}<span className={status.gone ? 'gone' : undefined}>{status.text}</span>
      {status.host ? <span className="md-att-up-host ref-host">{status.host}</span> : null}
    </div>;
  } else if (value.page) {
    // ページ: 1 行目は印・題・置き場所、2 行目は最初の段の字
    const first = value.peek?.[0];
    const line = !first ? '' : 'text' in first ? first.text : first.items.join(' · ');
    mini = <div className={`ref-mini${arrive}`}>
      <div className="ref-l1">
        <span className="ref-glyph"><Glyph markup={pageGlyph(value.kind)} /></span>
        <span className="ref-name">{value.name}</span>
        {value.place ? <PagePlace where={value.where} name={value.place} /> : null}
      </div>
      {line ? <div className="ref-l2">{line}</div> : null}
    </div>;
  } else {
    const head = plainHead(String(value.text ?? ''), value.references);
    // 字が無い発言の 2 行目: 図は棒グラフの印と図の題、画像・添付は画像の印
    const figure = (value.presents ?? []).find((p) => presentKind(p) === 'visualization');
    const attached = (value.attachments?.length ?? 0) > 0 || (value.presents ?? []).some((p) => presentKind(p) === 'image');
    mini = <div className={`ref-mini${arrive}`}>
      <div className="ref-l1">
        <Avatar value={value} />
        <span className="ref-name">{value.name}</span>
        {value.place ? <Place chat={value.chat} place={value.place} /> : null}
      </div>
      <div className="ref-l2">{head || (figure
        ? <><Glyph markup={visualizeIcon} />{figure.caption ?? ''}</>
        : attached ? <><Glyph markup={imageIcon} />{t('chat.refs.image')}</> : null)}</div>
    </div>;
  }
  return <div ref={face} className="md-att-up">
    {mini}
    <span className="md-att-acts">
      {/* 詳細は発言の全文なので、発言の札にだけ出す（ページの札は ✕ だけ） */}
      {value?.state === 'ok' && !value.page ? <MoreButton href={href} host={host} /> : null}
      <Button className="btn btn-icon md-att-act" tabIndex={-1} title={t('chat.refs.removePreview')} aria-label={t('chat.refs.removePreview')} onClick={onRemove}>
        <Glyph markup={X_PATH} />
      </Button>
    </span>
  </div>;
}

/**
 * 札の「詳細を見る」（あなた待ちの改修）。押すと、この発言の全文を詳細の小窓（スマホは上から下りるシート）に出す。
 * 開いた文字の質問のリンクなら、その待ちの詳細（「答えずに外す」付き）。出すのは、待ちを出す 4 つの入力欄（registerWaitsHost）の中の札だけ。
 * 見た目と出し方は ✕ と同じ（ポインターを載せると出る。詳細を開いている間は出したまま）
 */
function MoreButton({ href, host }: { href: string; host: HTMLElement }) {
  const snap = useSyncExternalStore(subscribeWaits, waitsSnapshot);
  const composer = hostOf(host);
  if (!composer) return null;
  const open = Boolean(snap.detail && snap.detail.href === href && snap.detail.host === composer);
  return <Button className="btn md-att-act pv-more" tabIndex={-1} aria-expanded={open} onClick={() => toggleRefDetail(href, composer)}>
    {t('inbox.waits.details')}
  </Button>;
}

// ---------------------------------------------------------------- あなた待ちの詳細（web/ui/composer/WaitsBar.tsx）

/** 発言の中身（同じリンクは 1 回だけ引く）。href が変わるときは呼ぶ側が key で作り直す */
export function useMessageRef(href: string | null) {
  const [ref] = useState(() => (href ? parseMessageLink(href) as Ref | null : null));
  const { value, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null));
  return { ref, value: value?.state === 'ok' ? value : null, failed: failed || Boolean(value && value.state !== 'ok') };
}

/** 送った人の頭（札・引用カードと同じ顔） */
export function RefAvatar({ value }: { value: RefValue }) { return <Avatar value={value} />; }

/** 発言の全文（畳まない。普段の発言と同じ描き方） */
export function RefFullText({ value, sessionId }: { value: RefValue; sessionId?: string }) {
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (body.current) paintQuoteBody(body.current, value, { sessionId: sessionId ?? null, hostId: value.hostId ?? null });
  }, [value, sessionId]);
  const presents = value.presents ?? [];
  return <>
    <div ref={body} className="ref-body md-content" />
    {presents.length ? <div className="ref-presents">{presents.map((event, index) => <PresentFigure key={index} event={event} />)}</div> : null}
  </>;
}

// ---------------------------------------------------------------- 本文・入力欄に載せる

type Root = ReturnType<MountRoot>;
const roots = new WeakMap<HTMLElement, Root>();

/** 繋がったときに載せ、外れたら（同じコマで付け直されなければ）外す */
function mountOn(host: HTMLElement, makeRoot: MountRoot, render: (root: Root) => void) {
  if (roots.has(host)) return;
  const root = makeRoot(host);
  roots.set(host, root);
  render(root);
}
function unmountFrom(host: HTMLElement) {
  queueMicrotask(() => {
    if (host.isConnected) return;
    roots.get(host)?.unmount();
    roots.delete(host);
  });
}

function PagePreview({ target, initial, full, from, close }: {
  target: Ref; initial?: RefValue; full: Promise<RefValue>; from: Element | null; close: () => void;
}) {
  const { value, failed } = useResolved<RefValue>(() => ({ promise: full }));
  const page = value ?? (initial?.state === 'ok' ? initial : undefined);
  const title = page?.name ?? initial?.name ?? t('workspacePages.actions.untitled');
  const error = failed || page?.state === 'none' ? t('app.noReply')
    : page?.kind === 'database' ? t('chat.refs.pageNoAccess')
    : page && page.state !== 'ok' ? statusOf(page).text : null;
  return <Dialog className="present-preview-dialog" label={title} onClose={close}
    opener={from instanceof HTMLElement ? from : undefined}>
    <div className="present-preview-head">
      <span className="present-preview-icon"><Glyph markup={pageGlyph(page?.kind)} /></span>
      <span className="present-preview-title"><b>{title}</b><span>{page?.place ?? initial?.place}</span></span>
      <DialogClose onClose={close} />
    </div>
    <div className="present-preview-body">
      {error ? <p role="alert">{error}</p> : page ? <PageBody value={page} target={target} /> : <PageLoadingCard target={target} />}
    </div>
  </Dialog>;
}

export function presentPagePreview(root: Root, target: Ref, initial: RefValue | undefined, from: Element | null, full: Promise<RefValue>) {
  root.render(<PagePreview target={target} initial={initial} from={from} full={full} close={() => root.unmount()} />);
}

export function registerMessageRefs(makeRoot: MountRoot, previewPage?: (target: Ref, initial: RefValue | undefined, from: Element | null, full: Promise<RefValue>) => void) {
  if (previewPage) configureMessageRefs({ previewPage });
  if (!globalThis.customElements) return;
  if (!customElements.get('msg-ref-name')) {
    customElements.define('msg-ref-name', class extends HTMLElement {
      connectedCallback() { mountOn(this, makeRoot, (root) => root.render(<RefName href={this.dataset.href ?? ''} host={this} />)); }
      disconnectedCallback() { unmountFrom(this); }
    });
  }
  if (!customElements.get('msg-ref-card')) {
    customElements.define('msg-ref-card', class extends HTMLElement {
      connectedCallback() { mountOn(this, makeRoot, (root) => root.render(<RefCard href={this.dataset.href ?? ''} host={this} />)); }
      disconnectedCallback() { unmountFrom(this); }
    });
  }
  if (!customElements.get('msg-ref-preview')) {
    // 入力欄の札。置く側（web/composer/ref-preview.mjs）が href と onRemove・onFail を入れてから繋ぎ、引き直すときは reload を呼ぶ
    customElements.define('msg-ref-preview', class extends HTMLElement {
      href = '';
      round = 0;
      onRemove = () => {};
      onFail: (keep: boolean) => void = () => {};
      paint(root: Root | undefined) {
        root?.render(<RefPreview href={this.href} host={this} round={this.round}
          onRemove={() => this.onRemove()} onFail={(keep) => this.onFail(keep)} />);
      }
      /** 引き直す（出している札はそのままで、届いたら入れ替える） */
      reload() { this.round += 1; this.paint(roots.get(this)); }
      connectedCallback() { mountOn(this, makeRoot, (root) => this.paint(root)); }
      disconnectedCallback() { unmountFrom(this); }
    });
  }
}
