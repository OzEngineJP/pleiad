// チャンネルの頭の表示の切り替え（docs/design-system.md「チャンネルのボード」）。共有の .seg をそのまま使う（動く下地は無い）。
//   ［投稿｜ボード］は題のすぐ後。狭い幅では字だけ。
//   並べ方（列｜縦）はボードのときだけ、頭の右端（メンバーの前）。投稿のときは場所を残して消す（頭の物が動かない）。
//   狭い幅では並べ方を ⋮ のメニューに入れる（メニューは呼ぶ側の host.showChannelMenu）。
import { boardViewIcon, colsLayoutIcon, moreIcon, postsViewIcon, rowsLayoutIcon } from '../../icons.mjs';
import { t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';

export type ChannelView = 'posts' | 'board';
export type ChannelLayout = 'cols' | 'list';
export type ChannelViewSwitchProps = {
  view: ChannelView;
  layout: ChannelLayout;
  narrow: boolean;
  onView: (view: ChannelView) => void;
  onLayout: (layout: ChannelLayout) => void;
  /** 狭い幅の ⋮（並べ方のメニューを開く） */
  onLayoutMenu: (button: HTMLElement) => void;
};

export function ViewSegment({ view, narrow, onView }: ChannelViewSwitchProps) {
  const item = (value: ChannelView, icon: string, label: string) => <Button className={view === value ? 'on' : undefined}
    aria-pressed={view === value} data-view={value} onClick={() => { if (view !== value) onView(value); }}>
    {!narrow && <Glyph markup={icon} />}{label}</Button>;
  return <>
    {item('posts', postsViewIcon, t('channels:board.view.posts'))}
    {item('board', boardViewIcon, t('channels:board.view.board'))}
  </>;
}

export function LayoutSegment({ view, layout, narrow, onLayout, onLayoutMenu }: ChannelViewSwitchProps) {
  if (narrow) {
    return view === 'board'
      ? <Button className="ch-lay-more" aria-label={t('channels:board.layout.label')} title={t('channels:board.layout.label')} aria-haspopup="menu" aria-expanded="false"
        onClick={(e) => onLayoutMenu(e.currentTarget)}><Glyph markup={moreIcon} /></Button>
      : null;
  }
  const item = (value: ChannelLayout, icon: string, label: string) => <Button className={layout === value ? 'on' : undefined}
    aria-pressed={layout === value} data-layout={value} aria-label={label} title={label} tabIndex={view === 'board' ? undefined : -1}
    onClick={() => { if (layout !== value) onLayout(value); }}><Glyph markup={icon} /></Button>;
  return <>
    {item('cols', colsLayoutIcon, t('channels:board.layout.cols'))}
    {item('list', rowsLayoutIcon, t('channels:board.layout.list'))}
  </>;
}
