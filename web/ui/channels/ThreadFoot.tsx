// 流れの根の投稿の足元（docs/design-system.md「チャンネルの流れ」）。
//   ［（未読の点 | 💬）N 件の返信 · 状態の字 · 📎 n］［状態の札］
// 要約を押すとスレッドを開き、札を押すと状態の一覧（メニューは呼ぶ側の host.showChannelMenu）。札は状態なし・アーカイブでは出さない。
// 作業中の印・bot の顔・未読の点は、ほかの面と同じ DOM の部品を呼ぶ側が作って渡す（形を揃えるため）
import { useLayoutEffect, useRef, type MouseEvent } from 'react';
import { t } from '../../i18n.mjs';
import { folderIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';

export type FootStatus =
  | { kind: 'working'; faces: Element[]; names: string; mark: Element }
  | { kind: 'waiting'; name: string }
  | { kind: 'failed' }
  | { kind: 'last'; when: string }
  | null;

export type ThreadFootProps = {
  count: number;
  unread: Element | null;
  files: number;
  status: FootStatus;
  chip: { name: string; icon?: string } | null;
  onOpen: () => void;
  onChip: (button: HTMLButtonElement) => void;
};

/** ほかの面と同じ DOM の印を、そのまま差し込む */
function Existing({ node }: { node: Element }) {
  const mount = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    mount.current?.append(node);
    return () => node.remove();
  }, [node]);
  return <span className="dom-mount" ref={mount} />;
}

function StatusText({ status }: { status: FootStatus }) {
  if (!status) return null;
  switch (status.kind) {
    case 'working':
      return <span className="ts-status working">· {status.faces.map((face, i) => <Existing key={i} node={face} />)}
        {status.names ? ` ${status.names}` : ''} {t('channels:feed.threadWorking')}<Existing node={status.mark} /></span>;
    case 'waiting':
      return <span className="ts-status waiting">· <span className="ts-mark">◆</span> {t('channels:feed.threadWaiting', { name: status.name })}</span>;
    case 'failed':
      return <span className="ts-status failed">· <span className="ts-mark">✕</span> {t('channels:feed.state.failed')}</span>;
    default:
      return <span className="ts-status">· {t('channels:feed.lastReply', { when: status.when })}</span>;
  }
}

/** 状態の札の印。絵文字を選んだ状態はその字、選んでいない状態はフォルダーの形 */
export function StatusIcon({ icon }: { icon?: string }) {
  return icon ? <span className="ts-chip-icon" aria-hidden="true">{icon}</span> : <Glyph markup={folderIcon} className="ts-chip-icon" />;
}

export function ThreadFoot({ count, unread, files, status, chip, onOpen, onChip }: ThreadFootProps) {
  const openChip = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    onChip(event.currentTarget);
  };
  return <>
    {count > 0 && <Button className="thread-summary" aria-label={t('channels:feed.openThread', { count })} onClick={onOpen}>
      <span className="ts-count">{unread ? <Existing node={unread} /> : '💬 '}{t('channels:feed.replies', { count })}</span>
      <StatusText status={status} />
      {files > 0 && <span className="ts-files" title={t('channels:feed.files', { count: files })}>· 📎 {files}</span>}
    </Button>}
    {chip && <Button className="ts-chip" aria-haspopup="menu" aria-expanded="false" aria-label={t('channels:feed.statusChip', { name: chip.name })}
      onClick={openChip}><StatusIcon icon={chip.icon} />{chip.name}</Button>}
  </>;
}
