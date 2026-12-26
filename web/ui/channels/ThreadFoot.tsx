// 流れの根の投稿の足元。
//   ［（未読の点 | 💬）N 件の返信 · 状態の字］［状態の札］
//   題か最後の返事があれば要約を 2 行にする: ［題（太字・1 行で切る） 顔 最後の返事の 1 行目 / （未読の点 | 💬）N 件の返信 · …］［状態の札］
//   最後の返事は題の右の空きに入り、1 行で切る。題が長くて空きが無いときだけ次の行に入る
// 要約を押すとスレッドを開き、札を押すと状態の一覧（メニューは呼ぶ側の host.showChannelMenu）。札は状態なし・アーカイブでは出さない。
// 作業中の印・bot の顔・未読の点は、ほかの面と同じ DOM の部品を呼ぶ側が作って渡す（形を揃えるため）
import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { t } from '../../i18n.mjs';
import { codeIcon, folderIcon, imageIcon, visualizeIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';

/**
 * 状態の字と印。marks は脇のスレッドの行と同じ DOM の部品（web/side.mjs の threadMarkNodes。あなた待ちの ◆・弧・衛星・注意の三角）。
 * 未読の点は要約の頭に別に出すので marks には入れない
 */
export type FootStatus =
  | { kind: 'working'; faces: Element[]; names: string; marks: Element[] }
  | { kind: 'waiting'; name: string; marks: Element[] }
  | { kind: 'failed'; marks: Element[]; text?: string }
  | { kind: 'last'; when: string; marks: Element[] }
  | { kind: 'at'; when: string; marks: Element[] }
  | null;

/** 最後の返事。face は人か bot の顔（どちらでもない書き手は字）。文の無い返事は kind（種類の名前を出す） */
export type FootLast = { face: Element | string; name: string; text: string; kind: 'image' | 'code' | 'diagram' | null } | null;

export type ThreadFootProps = {
  count: number;
  /** 要約の上の行に出す題（1 行目と同じ・題なしは ''。web/channels/foot-title.mjs） */
  title?: string;
  /** 最後の返事（返事が無い・前の版のホストでは null） */
  last?: FootLast;
  unread: Element | null;
  status: FootStatus;
  chip: { name: string; icon?: string } | null;
  /** スレッドのあるホストの名前。一覧にホストが 2 つ以上ある時だけ */
  place?: string | null;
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
      return <span className="ts-status failed">· <Marks marks={status.marks} /> {status.text ?? t('channels:feed.state.failed')}</span>;
    case 'at':
      return <span className="ts-status">{status.when}</span>;
    default:
      return <span className="ts-status">· {t('channels:feed.lastReply', { when: status.when })}<Marks marks={status.marks} /></span>;
  }
}

/** 状態の札の印。絵文字を選んだ状態はその字、選んでいない状態はフォルダーの形 */
export function StatusIcon({ icon }: { icon?: string }) {
  return icon ? <span className="ts-chip-icon" aria-hidden="true">{icon}</span> : <Glyph markup={folderIcon} className="ts-chip-icon" />;
}

function kindOf(kind: 'image' | 'code' | 'diagram') {
  switch (kind) {
    case 'image': return { label: t('channels:feed.replyKind.image'), icon: imageIcon };
    case 'code': return { label: t('channels:feed.replyKind.code'), icon: codeIcon };
    default: return { label: t('channels:feed.replyKind.diagram'), icon: visualizeIcon };
  }
}

/** 9 字分の幅（CSS の flex-basis）に収まる短い返事か。収まるなら、要る幅だけを取る（題の横で切れない） */
const isShort = (text: string) => [...text].reduce((width, char) => width + (/[ -~]/.test(char) ? .6 : 1), 1.7) < 11;

export function ThreadFoot({ count, title = '', last = null, unread, status, chip, place = null, onOpen, onChip, showEmpty = false }: ThreadFootProps) {
  const openChip = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onChip(event.currentTarget);
  };
  const empty = count === 0 && showEmpty && !title;
  const line = <>
    {(count > 0 || empty || unread) && <span className="ts-count">{unread ? <Existing node={unread} /> : '💬 '}{empty ? t('channels:feed.openThreadEmpty') : count > 0 && t('channels:feed.replies', { count })}</span>}
    <StatusText status={status} />
    {place && <span className="ts-host">· {place}</span>}
  </>;
  const kind = last?.kind ? kindOf(last.kind) : null;
  const said = kind?.label ?? last?.text ?? '';
  const head = title ? <span className="ts-title">{title}</span> : null;
  const spoken = !last ? title ? t('channels:feed.openThreadTitled', { count, title }) : t('channels:feed.openThread', { count })
    : title ? t('channels:feed.openThreadTitledLast', { count, title, name: last.name, text: said }) : t('channels:feed.openThreadLast', { count, name: last.name, text: said });
  const label = place ? `${spoken} · ${place}` : spoken;
  return <>
    {empty && <Button className="thread-summary" aria-label={t('channels:feed.openThreadEmpty')} onClick={onOpen}>{line}</Button>}
    {(count > 0 || (showEmpty && title)) && (title || last
      ? <Button className="thread-summary titled" title={title || undefined} aria-label={label} onClick={onOpen}>
        {last ? <span className="ts-top">{head}
          <span className={isShort(said) ? 'ts-last short' : 'ts-last'}>{typeof last.face === 'string' ? <span className="ts-bot-icon">{last.face}</span> : <Existing node={last.face} />}
            <span className="ts-said">{kind && <Glyph markup={kind.icon} />}{said}</span></span>
        </span> : head}
        <span className="ts-line">{line}</span>
      </Button>
      : <Button className="thread-summary" aria-label={label} onClick={onOpen}>{line}</Button>)}
    {chip && <Button className="ts-chip" aria-haspopup="menu" aria-expanded="false" aria-label={t('channels:feed.statusChip', { name: chip.name })}
      onClick={openChip}><StatusIcon icon={chip.icon} />{chip.name}</Button>}
  </>;
}
