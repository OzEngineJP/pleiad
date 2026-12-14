// 流れの根の投稿の足元（docs/design-system.md「チャンネルの流れ」）。
//   ［（未読の点 | 💬）N 件の返信 · 状態の字］［状態の札］
//   題があれば要約を 2 行にする: ［題（太字・1 行で切る） / （未読の点 | 💬）N 件の返信 · …］［状態の札］
// 要約を押すとスレッドを開き、札を押すと状態の一覧（メニューは呼ぶ側の host.showChannelMenu）。札は状態なし・アーカイブでは出さない。
// 作業中の印・bot の顔・未読の点は、ほかの面と同じ DOM の部品を呼ぶ側が作って渡す（形を揃えるため）
import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { t } from '../../i18n.mjs';
import { folderIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';

/**
 * 状態の字と印。marks は脇のスレッドの行と同じ DOM の部品（web/side.mjs の threadMarkNodes。あなた待ちの ◆・弧・衛星・注意の三角）。
 * 未読の点は要約の頭に別に出すので marks には入れない
 */
export type FootStatus =
  | { kind: 'working'; faces: Element[]; names: string; marks: Element[] }
  | { kind: 'waiting'; name: string; marks: Element[] }
  | { kind: 'failed'; marks: Element[] }
  | { kind: 'last'; when: string; marks: Element[] }
  | null;

export type ThreadFootProps = {
  count: number;
  /** 要約の上の行に出す題（1 行目と同じ・題なしは ''。web/channels/foot-title.mjs） */
  title?: string;
  unread: Element | null;
  status: FootStatus;
  chip: { name: string; icon?: string } | null;
  onOpen: () => void;
  onChip: (button: HTMLButtonElement) => void;
  /** 返信 0 件でも足元を出す（進行中の通話の開始のカードの「スレッドを開く」。ほかの投稿は出さないので既定は false） */
  showEmpty?: boolean;
};

/** ほかの面と同じ DOM の印を、そのまま差し込む */
export function Existing({ node }: { node: Element }) {
  const mount = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    mount.current?.append(node);
    return () => node.remove();
  }, [node]);
  return <span className="dom-mount" ref={mount} />;
}

function Marks({ marks }: { marks: Element[] }) {
  if (!marks?.length) return null;
  return <span className="ts-marks">{marks.map((node, i) => <Existing key={i} node={node} />)}</span>;
}

function StatusText({ status }: { status: FootStatus }) {
  if (!status) return null;
  switch (status.kind) {
    case 'working':
      return <span className="ts-status working">· {status.faces.map((face, i) => <Existing key={i} node={face} />)}
        {status.names ? ` ${status.names}` : ''} {t('channels:feed.threadWorking')}<Marks marks={status.marks} /></span>;
    case 'waiting':
      return <span className="ts-status waiting">· <Marks marks={status.marks} /> {t('channels:feed.threadWaiting', { name: status.name })}</span>;
    case 'failed':
      return <span className="ts-status failed">· <Marks marks={status.marks} /> {t('channels:feed.state.failed')}</span>;
    default:
      return <span className="ts-status">· {t('channels:feed.lastReply', { when: status.when })}<Marks marks={status.marks} /></span>;
  }
}

/** 状態の札の印。絵文字を選んだ状態はその字、選んでいない状態はフォルダーの形 */
export function StatusIcon({ icon }: { icon?: string }) {
  return icon ? <span className="ts-chip-icon" aria-hidden="true">{icon}</span> : <Glyph markup={folderIcon} className="ts-chip-icon" />;
}

export function ThreadFoot({ count, title = '', unread, status, chip, onOpen, onChip, showEmpty = false }: ThreadFootProps) {
  const openChip = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onChip(event.currentTarget);
  };
  const empty = count === 0 && showEmpty;
  const line = <>
    <span className="ts-count">{unread ? <Existing node={unread} /> : '💬 '}{empty ? t('channels:feed.openThreadEmpty') : t('channels:feed.replies', { count })}</span>
    <StatusText status={status} />
  </>;
  return <>
    {empty && <Button className="thread-summary" aria-label={t('channels:feed.openThreadEmpty')} onClick={onOpen}>{line}</Button>}
    {count > 0 && (title
      ? <Button className="thread-summary titled" title={title} aria-label={t('channels:feed.openThreadTitled', { count, title })} onClick={onOpen}>
        <span className="ts-title">{title}</span>
        <span className="ts-line">{line}</span>
      </Button>
      : <Button className="thread-summary" aria-label={t('channels:feed.openThread', { count })} onClick={onOpen}>{line}</Button>)}
    {chip && <Button className="ts-chip" aria-haspopup="menu" aria-expanded="false" aria-label={t('channels:feed.statusChip', { name: chip.name })}
      onClick={openChip}><StatusIcon icon={chip.icon} />{chip.name}</Button>}
  </>;
}
