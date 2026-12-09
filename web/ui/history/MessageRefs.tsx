// 発言へのリンクの見た目（中身を引くのは web/message-refs.mjs）。
// - <msg-ref-name>: 本文のリンクの字。住所の代わりに行き先の名前（会話の題・「#名前 のスレッド」）。引けない・別の Pleiad のときだけ短い住所
// - <msg-ref-card>: リンクを書いた行のすぐ下の引用カード。本文は 4 行で切り、「続きを読む」でその場に広げる。
//   読み込み途中は場所だけ先に出し、ほかは流れる棒（字では知らせない）
// - <msg-ref-preview>: 入力欄に貼ったリンクの札（web/composer/ref-preview.mjs が行の間に置く）。✕ でプレビューだけ外す
// md-render.mjs が本文の HTML にタグを書き、ここで React の部品を載せる（コードのコピーと同じ載せ方）。
// カードの本文は普段の発言と同じ Markdown の描き方（太字・コード・箇条書き・リンク・画像）。ただし発言へのリンクは行き先の名前だけにし、
// カードの中にカードを入れ子にしない。図（mermaid）は描かずコードのまま。@ の印・検索の当たりの印は付けない。
// 入力欄の札の 2 行目は 1 行の字（同じ描き方から記号を抜いた字）
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import type { MountRoot } from '../entry';
import { IMAGE_TILES, justOpenedMenu, knownPlace, openMessageRef, parseMessageLink, resolveMessageRef, resolvePlace, shortAddress, whenText } from '../../message-refs.mjs';
import { markdownPlainLine, mountRenderedMarkdown, renderRefBody } from '../../render.mjs';
import { botIcon as botIconNode } from '../../channels/bot-icon.mjs';
import { openExternalLink } from '../../link-open.mjs';
import { imageIcon, linkIcon, openInBrowserIcon, trashIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { t } from './history-text';

type Loose = Record<string, any>;
type Ref = Loose & { href: string; key: string; host: string; here: boolean; elsewhere: boolean; sessionId?: string };
type RefValue = {
  state: 'ok' | 'gone' | 'deny' | 'ext' | 'elsewhere' | 'far';
  name?: string; avatar?: string; bot?: Loose; at?: number; chat?: boolean; place?: string; text?: string; images?: string[]; host?: string;
  /** 引くのに失敗した札（far）。覚えずに、次に引くときに読み直す */
  retry?: boolean;
};
type Entry<T> = { value?: T; promise: Promise<T> };

const botIcon = botIconNode as (bot: unknown, className: string, variant?: number | null) => Node;
const resolveRef = resolveMessageRef as (ref: Ref) => Entry<RefValue>;
const resolveName = resolvePlace as (ref: Ref) => Entry<string | null>;

const X_PATH = '<path d="M6 6l12 12M18 6L6 18"/>';
/** ボットの顔の大きさ（web/channels/bot-icon.mjs の 20 の形） */
const BOT_FACE_PX = 20;
/** 「続きを読む」で広げる動き */
const EXPAND_MS = 260;
const EXPAND_EASE = 'cubic-bezier(.2,.7,.2,1)';
/** 幅が測れないとき（隠れた所に描いた）に長いとみなす行数・字数 */
const LONG_LINES = 4;
const LONG_CHARS = 180;
/** 読み込み途中のカードの棒の長さ */
const BAR_WIDTHS = ['92%', '58%'];

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
const bodyHtml = renderRefBody as (text: string) => string;
const plainHead = markdownPlainLine as (text: string) => string;

/** カードの本文の中の、押して使うもの（リンク・コードのコピー）。押しても元の発言へは移らない */
const BODY_CONTROLS = '.ref-body :is(a, button, md-code-copy)';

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

function Images({ images }: { images: string[] }) {
  return <div className="ref-imgs" role="img" aria-label={t('chat.refs.images', { count: images.length })}>
    {images.slice(0, IMAGE_TILES).map((src, index) => <span key={src} className="ref-img">
      <img src={src} alt="" loading="lazy" decoding="async" />
      {index === IMAGE_TILES - 1 && images.length > IMAGE_TILES ? <span className="ref-img-more">+{images.length - IMAGE_TILES}</span> : null}
    </span>)}
  </div>;
}

function RefCard({ href, host }: { href: string; host: HTMLElement }) {
  const [ref] = useState(() => parseMessageLink(href) as Ref | null);
  const { value, arrived, failed } = useResolved<RefValue>(() => (ref ? resolveRef(ref) : null));
  const body = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const text = value?.state === 'ok' ? value.text ?? '' : '';
  const html = useMemo(() => (text ? bodyHtml(text) : ''), [text]);

  // 本文は普段の発言と同じ載せ方（web/ui/history/MessageBody.tsx の MarkdownBody）
  useLayoutEffect(() => {
    if (body.current) mountRenderedMarkdown(body.current, html);
  }, [html]);
  // 4 行で切れたかは描いた後に測る（幅が無いときは元の字の行数・字数で見積もる）
  useLayoutEffect(() => {
    const node = body.current;
    if (!node || open) return;
    setLong(node.clientHeight ? node.scrollHeight > node.clientHeight + 1 : text.split('\n').length > LONG_LINES || text.length > LONG_CHARS);
  }, [html, open]);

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

  const expand = (e: MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const node = body.current;
    const from = node?.offsetHeight ?? 0;
    flushSync(() => setOpen(true));
    const to = node?.offsetHeight ?? 0;
    if (node && to > from && node.animate && !reducedMotion()) {
      node.animate([{ height: `${from}px`, overflow: 'hidden' }, { height: `${to}px`, overflow: 'hidden' }], { duration: EXPAND_MS, easing: EXPAND_EASE });
    }
  };

  return <div className={`msg-ref${open ? ' open' : ''}${arrive}`} role="link" tabIndex={0} data-link={ref.href}
    aria-label={t('chat.refs.open', { name: value.name, place: value.place })} onClick={go} onKeyDown={enter}>
    <div className="ref-head">
      <Avatar value={value} />
      <span className="ref-name">{value.name}</span>
      <span className="ref-time">{whenText(value.at)}</span>
      {value.place ? <Place chat={value.chat} place={value.place} /> : null}
    </div>
    {html ? <div ref={body} className="ref-body md-content" /> : null}
    {html && long && !open ? <Button className="ref-more" onClick={expand}>{t('chat.refs.readMore')}</Button> : null}
    {value.images?.length ? <Images images={value.images} /> : null}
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
    const head = plainHead(String(value.text ?? ''));
    mini = <div className={`ref-mini${arrive}`}>
      <div className="ref-l1">
        <Avatar value={value} />
        <span className="ref-name">{value.name}</span>
        {value.place ? <Place chat={value.chat} place={value.place} /> : null}
      </div>
      <div className="ref-l2">{head || (value.images?.length ? <><Glyph markup={imageIcon} />{t('chat.refs.image')}</> : null)}</div>
    </div>;
  }
  return <div className="md-att-up">
    {mini}
    <span className="md-att-acts">
      <Button className="btn btn-icon md-att-act" tabIndex={-1} title={t('chat.refs.removePreview')} aria-label={t('chat.refs.removePreview')} onClick={onRemove}>
        <Glyph markup={X_PATH} />
      </Button>
    </span>
  </div>;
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
