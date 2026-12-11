// ボードから書くときの行き先の段（docs/design-system.md「チャンネルのボード」の「新しいスレッド」）。入力欄の箱の上に置き、ボードの外では CSS で隠す。
// 状態の札（押すと状態の一覧のメニュー。メニューは呼ぶ側 web/channels/feed.mjs）と、閉じる ×（下書きは残す）。
import { t } from '../../i18n.mjs';
import { closeIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { StatusIcon } from './ThreadFoot';

export type BoardDestProps = {
  /** 行き先の状態。null は状態なし */
  status: { name: string; icon?: string } | null;
  /** 札のメニューが開いているか */
  menuOpen: boolean;
  onMenu: (chip: HTMLElement) => void;
  onClose: () => void;
};

export function BoardDest({ status, menuOpen, onMenu, onClose }: BoardDestProps) {
  const name = status?.name ?? t('session.status.none');
  return <>
    <Button className="ts-chip" aria-label={t('channels:board.dest', { name })} aria-haspopup="menu" aria-expanded={menuOpen ? 'true' : 'false'}
      onClick={(e) => onMenu(e.currentTarget)}>
      {status && <StatusIcon icon={status.icon} />}{name}
    </Button>
    <span className="bd-grow" />
    <Button className="btn btn-icon bd-x" aria-label={t('channels:board.closeCompose')} title={t('channels:board.closeComposeEsc')}
      onClick={onClose}><Glyph markup={closeIcon} /></Button>
  </>;
}
