import { useEffect, useMemo, useRef, useState } from 'react';
import { markdownContent, parseTable } from '../../file-preview-content.mjs';
import { t } from '../../i18n.mjs';
import { renderMermaidSource } from '../../md-mermaid-browser.mjs';
import { withCsp } from '../../render.mjs';
import { Dialog } from '../components/Dialog';
import type { ChatRef } from '../preview/comments';
import { useHtmlPaper } from '../preview/html-paper';
import { Preview, usePhone, type PreviewFile, type PreviewHandle, type PreviewHost } from '../preview/Preview';
import type { Tool } from '../preview/Head';
import { VisualizationFrame } from './VisualizationFrame';

/** 会話の中の画像以外のもの（本文のコードの塊・Mermaid・提示の文書・HTML・可視化）。モーダルのプレビューが同じ道具で開く */
export type ChatItem =
  | { kind: 'md' | 'code' | 'mermaid' | 'html'; text: string }
  | { kind: 'visual'; content: string | (() => Promise<string>); bundle?: { hash?: string; entry?: string } | null; hostId?: string | null };

export type ImageLightboxProps = {
  src?: string;
  caption?: string;
  path?: string;
  origin?: HTMLElement;
  /** 書き込みを分ける範囲（会話） */
  scope: string;
  /** コメントの道具を出すか（束のあるメインの会話のプレビューだけで出す） */
  comments?: boolean;
  /** パスの無いもの（会話の中の画像・図など）の鍵と指し方。パスがあればパスが鍵 */
  id?: string;
  chatRef?: ChatRef;
  /** 画像でないもの。あれば src は使わない */
  item?: ChatItem;
  /** 開いたときに選んでおく道具（ホバーのコメントの入口は 'comment'） */
  initialTool?: Tool;
  onClose: () => void;
  openPreview: () => void;
  /** 元の画像の保存先の URL（無ければ保存は描いた画像から作る） */
  download?: string;
  reveal?: () => void;
  openDefault?: () => void;
  defaultAppAllowed: () => Promise<boolean>;
};

const SVG = /(?:\.svg(?:$|[?#]))|^data:image\/svg\+xml[;,]/i;

const translate = (key: string, options?: Record<string, unknown>) => String(t(key, options));
/** 会話の中の文書に、ファイルは付いていない（相対の画像などは読めない） */
const noAsset = () => Promise.reject(new Error('resource'));

function ChatHtml({ text, title, onReady }: { text: string; title: string; onReady: (error?: unknown) => void }) {
  return <iframe className="html-preview" title={title} sandbox="" referrerPolicy="no-referrer" srcDoc={withCsp(text)} onLoad={() => onReady()} />;
}

/** 可視化はページ全体を 1 枚の紙にする（高さとホイールの橋。web/ui/preview/html-paper.ts）。提示の HTML（ChatHtml）は橋が無いので面の大きさの紙 */
function ChatVisual({ item, title, onReady }: { item: Extract<ChatItem, { kind: 'visual' }>; title: string; onReady: (error?: unknown) => void }) {
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => { onReady(); }, [onReady]);
  useHtmlPaper(frame, item);
  return <VisualizationFrame frameRef={frame} content={item.content} bundle={item.bundle} hostId={item.hostId} title={title} preview fill />;
}

const KINDS = { md: 'md', code: 'code', mermaid: 'mermaid', html: 'html', visual: 'html' } as const;

/** 会話の中のものを大きく見るモーダル（画像・図・コード・文書）。中身は右パネルと同じプレビューの部品（拡大・書き込み・書き出し・コメント） */
export function ImageLightbox({ src = '', caption, path, origin, scope, comments, id, chatRef, item, initialTool, onClose, openPreview, download, reveal, openDefault, defaultAppAllowed }: ImageLightboxProps) {
  const [canOpenDefault, setCanOpenDefault] = useState(false);
  const [max, setMax] = useState(false);
  // スマホではモーダルをいつも全画面で開く（最大化の切り替えは出さない）
  const phone = usePhone();
  const handle = useRef<PreviewHandle>(null);
  useEffect(() => {
    if (!path || !openDefault) return;
    let active = true;
    void defaultAppAllowed().then(allowed => { if (active) setCanOpenDefault(allowed); }, () => {});
    return () => { active = false; };
  }, [path, defaultAppAllowed, openDefault]);
  const name = path?.split(/[\\/]/).at(-1) || caption || t(item ? 'filePreview.kind.text' : 'filePreview.kind.image');
  const file = useMemo((): PreviewFile => item
    ? { id:id ?? `chat:${name}`, name, kind:KINDS[item.kind], ref:chatRef, text:item.kind === 'visual' ? undefined : item.text }
    : { id:path || id || src, name, kind:SVG.test(path || src) ? 'svg' : 'image', path, src, ref:chatRef },
  [item, path, src, name, id, chatRef]);
  const host = useMemo((): PreviewHost => ({
    download, reveal, openDefault:canOpenDefault ? openDefault : undefined,
    ...(item ? {
      content:{ renderMarkdown:markdownContent, loadAsset:noAsset, parseTable, translate },
      mermaid:renderMermaidSource,
      html:({ onReady }) => item.kind === 'visual'
        ? <ChatVisual item={item} title={name} onReady={onReady} />
        : <ChatHtml text={item.kind === 'html' ? item.text : ''} title={name} onReady={onReady} />,
    } : {}),
  }), [download, reveal, openDefault, canOpenDefault, item, name]);
  return <Dialog label={caption || name} opener={origin} onClose={onClose} className={`pv-modal${max || phone ? ' is-max' : ''}`}
    escape={() => !handle.current?.escape()}>
    <Preview file={file} where="modal" scope={scope} comments={comments} initialTool={initialTool} host={host} handle={handle} win={{
      toPanel:path ? () => { onClose(); openPreview(); } : undefined,
      max:phone ? undefined : { on:max, toggle:() => setMax(value => !value) },
      close:onClose,
    }} />
  </Dialog>;
}
