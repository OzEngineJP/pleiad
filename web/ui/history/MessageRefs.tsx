// 発言へのリンクの見た目（中身を引くのは web/message-refs.mjs）。
// - <msg-ref-name>: 本文のリンクの字。住所の代わりに行き先の名前（会話の題・「#名前 のスレッド」）。引けない・別の Pleiad のときだけ短い住所
// - <msg-ref-card>: リンクを書いた行のすぐ下の引用カード。本文と図は普段の発言と同じ部品で描き、共通の畳み（web/fold.mjs）に一緒に入れる
//   （畳んだ高さは委譲の「依頼」と同じ。字のないシェブロンで開く）。読み込み途中は場所だけ先に出し、ほかは流れる棒（字では知らせない）
// - <msg-ref-preview>: 入力欄に貼ったリンクの札（web/composer/ref-preview.mjs が行の間に置く）。✕ でプレビューだけ外す
// md-render.mjs が本文の HTML にタグを書き、ここで React の部品を載せる（コードのコピーと同じ載せ方）。
// カードの本文は普段の発言と同じ描き方（web/quote-body.mjs）。ただし発言へのリンクは行き先の名前だけにし、カードの中にカードを入れ子にしない。
// @ の印・検索の当たりの印は付けない。図・画像の提示は履歴と同じ PresentContents（HistoryBodies の present と同じ枠）。
// 入力欄の札の 2 行目は 1 行の字（同じ描き方から記号を抜いた字）。図だけの発言は棒グラフの印と図の題
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type MouseEvent } from 'react';
import { hostOf, registerRefPreview, subscribeWaits, toggleRefDetail, waitsSnapshot } from '../composer/waits-hub.mjs';
import type { MountRoot } from '../entry';
import { justOpenedMenu, knownPlace, openMessageRef, parseMessageLink, resolveMessageRef, resolvePlace, shortAddress, whenText } from '../../message-refs.mjs';
import { markdownPlainLine } from '../../render.mjs';
import { paintQuoteBody } from '../../quote-body.mjs';
import { mountFold } from '../../fold.mjs';
import { botIcon as botIconNode } from '../../channels/bot-icon.mjs';
import { openExternalLink } from '../../link-open.mjs';
import { imageIcon, linkIcon, openInBrowserIcon, trashIcon, visualizeIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { FoldControls } from './FoldControls';
import { PresentContents, presentKind, type PresentEvent } from './PresentCard';
import { t } from './history-text';

type Loose = Record<string, any>;
type Ref = Loose & { href: string; key: string; host: string; here: boolean; elsewhere: boolean; sessionId?: string };
export type RefValue = {
  state: 'ok' | 'gone' | 'deny' | 'ext' | 'elsewhere' | 'far';
  name?: string; avatar?: string; bot?: Loose; at?: number; chat?: boolean; place?: string; text?: string; host?: string;
  /** 自分の発言・あなたの投稿（添付をその位置に置く描き方） */
  human?: boolean;
  attachments?: Loose[];
  /** 発言に結び付いた図・画像など（履歴と同じ形） */
  presents?: (PresentEvent & Loose)[];
  /** 本文の中の、保存済みの図に結び付いた可視化の参照の行（字で出さない） */
  references?: string[];
  /** 引くのに失敗した札（far）。覚えずに、次に引くときに読み直す */
  retry?: boolean;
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

const X_PATH = '<path d="M6 6l12 12M18 6L6 18"/>';
/** ボットの顔の大きさ（web/channels/bot-icon.mjs の 20 の形） */
const BOT_FACE_PX = 20;
/** 読み込み途中のカードの棒の長さ */
const BAR_WIDTHS = ['92%', '58%'];

const plainHead = markdownPlainLine as (text: string, references?: string[]) => string;
type Fold = ReturnType<typeof mountFold>;

/** カードの本文・図の中の、押して使うもの（リンク・コードのコピー・図・画像の拡大・畳みの操作）。押しても元の発言へは移らない */
const BODY_CONTROLS = '.ref-text :is(a, button, md-code-copy, .present, .msg-att-zoom, .fold-fade, .fold-row)';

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
  switch (value.state) {
    case 'gone': return { mark: <Glyph markup={trashIcon} />, text: t('chat.refs.deleted'), gone: true };
    case 'deny': return { mark: <LockMark />, text: t('chat.refs.noAccess') };
    case 'ext': return { mark: <Glyph markup={openInBrowserIcon} />, text: t('chat.refs.otherPleiad'), host: value.host };
    case 'elsewhere': return { mark: <Glyph markup={linkIcon} />, text: t('chat.refs.elsewhere'), host: value.host, go: true };
    default: return { mark: <Glyph markup={linkIcon} />, text: t('chat.refs.far', { place: value.place ?? '' }), go: true };
  }
}

// ---------------------------------------------------------------- 本文のリンクの字

function RefName({ href }: { href: string }) {
  const [ref] = useState(() => parseMessageLink(href) as Ref | null);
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
  const visualize = kind === 'visualization' && !event.truncated && !event.error;
  const className = [`present present-${kind}`, visualize && 'visualize-seamless', visualize && event.mode === 'wide' && 'visualize-wide']
    .filter(Boolean).join(' ');
  return <figure className={className} ref={setCard}>{card && <PresentContents event={event} card={card} />}</figure>;
}

/** 畳みの測り直し。中身（図・画像）が後から届いて高さが変わったとき、畳むか・畳まないかをもう一度決める */
function remeasure(host: HTMLElement, rest: HTMLElement, fold: Fold) {
  // 開いている間・開閉の動きの途中（高さが途中の値）は測らない
  if (fold.isOpen() || !rest.isConnected || !rest.clientHeight || rest.getAnimations().length) return;
  host.classList.remove('fold-fit');
  const needed = rest.scrollHeight > rest.clientHeight + 1;
  host.classList.toggle('fold-fit', !needed);
  rest.inert = needed;
}

/** 本文と図・画像。全体を共通の畳み（web/fold.mjs）に入れる */
function QuoteText({ value, foldKey, sessionId }: { value: RefValue; foldKey: () => string | null; sessionId?: string }) {
  const body = useRef<HTMLDivElement>(null);
  const [fold, setFold] = useState<Fold | null>(null);
  const mount = useCallback((rest: HTMLDivElement | null) => {
    const host = rest?.parentElement;
    if (!rest || !host) return;
    // 測るのは自分で（共通の測りは、畳む動きの途中の高さを「収まる」と取り違えるため。見えるようになった時・中身の高さが変わった時に測る）
    const control = mountFold(host, rest);
    const remember = control.subscribe(() => {
      const key = foldKey();
      if (!key) return;
      if (control.isOpen()) openFolds.set(key, true);
      else openFolds.delete(key);
    });
    const key = foldKey();
    if (key && openFolds.has(key)) control.open(false);
    setFold(control);
    const content = rest.firstElementChild;
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => remeasure(host, rest, control)) : null;
    watch?.observe(rest);
    if (content) watch?.observe(content);
    return () => { remember(); watch?.disconnect(); control.destroy(); };
  }, [foldKey]);
  // 本文は普段の発言と同じ載せ方（web/quote-body.mjs）。画像は引用元の会話のホストから読む（web/host-media.mjs）
  useLayoutEffect(() => {
    if (body.current) paintQuoteBody(body.current, value, { sessionId: sessionId ?? null });
  }, [value, sessionId]);
  const presents = value.presents ?? [];
  return <div className="ref-text">
    <div className="ref-rest" ref={mount}>
      <div className="ref-content">
        <div ref={body} className="ref-body md-content" />
        {presents.length ? <div className="ref-presents">{presents.map((event, index) => <PresentFigure key={index} event={event} />)}</div> : null}
      </div>
    </div>
    {fold && <div className="fold-controls"><FoldControls fold={fold} more={t('chat.message.showMore')} less={t('chat.message.showLess')} /></div>}
  </div>;
}

function RefCard({ href, host }: { href: string; host: HTMLElement }) {
  const [ref] = useState(() => parseMessageLink(href) as Ref | null);
  const foldKey = useCallback(() => foldKeyOf(host, href), [host, href]);
  const { value, arrived, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null));

  if (!ref || failed) return null;
  if (!value) return <LoadingCard target={ref} />;

  // 押したら元の発言へ移る。投稿を押したときの動きには渡さない。長押しでメニューを開いた直後と、書いている途中の欄の中では移らない。
  // 本文の中のリンク・コピーは、普段の発言と同じ動き（カードの動きにしない）
  const go = (e: MouseEvent | KeyboardEvent) => {
    if ((e.target as Element | null)?.closest?.(BODY_CONTROLS)) return;
    e.stopPropagation();
    e.preventDefault();
    if (justOpenedMenu() || host.closest('[contenteditable="true"]')) return;
    openMessageRef(ref);
  };
  const enter = (e: KeyboardEvent) => { if (e.key === 'Enter' && e.target === e.currentTarget) go(e); };
  const arrive = arrived ? ' arrive' : '';

  if (value.state === 'ext') {
    const status = statusOf(value);
    return <a className={`msg-ref st ext${arrive}`} href={ref.href} target="_blank" rel="noopener noreferrer nofollow" title={t('chat.refs.openExternal')}
      onClick={(e) => {
        e.stopPropagation();
        e.preventDefault();
        if (!justOpenedMenu()) openExternalLink(ref.href);
      }}>
      {status.mark}<span className="gone">{status.text}</span>
      <span className="md-att-up-host ref-host">{value.host ?? ref.host}</span>
    </a>;
  }
  if (value.state !== 'ok') {
    const status = statusOf(value);
    if (!status.go) return <div className={`msg-ref st${status.gone ? ' gone' : ''}${arrive}`}>{status.mark}<span className="gone">{status.text}</span></div>;
    return <div className={`msg-ref st go${arrive}`} role="link" tabIndex={0} data-link={ref.href} onClick={go} onKeyDown={enter}>
      {status.mark}<span className="gone">{status.text}</span>
      {status.host ? <span className="md-att-up-host ref-host">{status.host}</span> : null}
    </div>;
  }

  return <div className={`msg-ref${arrive}`} role="link" tabIndex={0} data-link={ref.href}
    aria-label={t('chat.refs.open', { name: value.name, place: value.place })} onClick={go} onKeyDown={enter}>
    <div className="ref-head">
      <Avatar value={value} />
      <span className="ref-name">{value.name}</span>
      <span className="ref-time">{whenText(value.at)}</span>
      {value.place ? <Place chat={value.chat} place={value.place} /> : null}
    </div>
    <QuoteText value={value} foldKey={foldKey} sessionId={ref.sessionId} />
  </div>;
}

// ---------------------------------------------------------------- 入力欄の札

/** onFail(keep): 引けなかった。keep は出せる札（引くのに失敗した far）があり、出したままにできる */
type PreviewProps = { href: string; host: HTMLElement; round: number; onRemove: () => void; onFail: (keep: boolean) => void };

function RefPreview({ href, host, round, onRemove, onFail }: PreviewProps) {
  const [ref] = useState(() => parseMessageLink(href) as Ref | null);
  const { value, arrived, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null), round);
  useEffect(() => { host.dataset.state = value ? 'ok' : 'loading'; }, [host, value]);
  // 引き直す（round が進む）たびに onFail を作り直すので、知らせるのは中身が変わったときだけ
  useEffect(() => { if (failed || value?.retry) onFail(Boolean(value)); }, [failed, value]);
  // 札の面を名乗る（同じリンクをもう一度入れようとしたとき、あなた待ちの操作がこの面を光らせる）
  const face = useRef<HTMLDivElement>(null);
  useEffect(() => (face.current ? registerRefPreview(face.current, href) : undefined), [href, Boolean(ref)]);
  if (!ref) return null;
  const arrive = arrived ? ' arrive' : '';

  let mini;
  if (!value) {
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
      {value?.state === 'ok' ? <MoreButton href={href} host={host} /> : null}
      <Button className="btn btn-icon md-att-act" tabIndex={-1} title={t('chat.refs.removePreview')} aria-label={t('chat.refs.removePreview')} onClick={onRemove}>
        <Glyph markup={X_PATH} />
      </Button>
    </span>
  </div>;
}

/**
 * 札の「詳細を見る」（あなた待ちの改修。docs/design-system.md「あなた待ち」）。押すと、この発言の全文を詳細の小窓（スマホは上から下りるシート）に出す。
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
    if (body.current) paintQuoteBody(body.current, value, { sessionId: sessionId ?? null });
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

export function registerMessageRefs(makeRoot: MountRoot) {
  if (!globalThis.customElements) return;
  if (!customElements.get('msg-ref-name')) {
    customElements.define('msg-ref-name', class extends HTMLElement {
      connectedCallback() { mountOn(this, makeRoot, (root) => root.render(<RefName href={this.dataset.href ?? ''} />)); }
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
