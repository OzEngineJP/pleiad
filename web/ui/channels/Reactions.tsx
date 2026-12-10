// 投稿のリアクション。札（.react-pill）を押すと自分の分を付け外し、＋（.react-add）で絵文字ピッカーを開く。
import type { MouseEvent } from 'react';
import { t } from '../../i18n.mjs';
import { openEmojiPicker } from '../../emoji-picker.mjs';
import { reactIcon } from '../../icons.mjs';
import { Button } from '../components/Button';
import { Glyph } from '../components/Glyph';
import { pillsOf } from './reaction-model.mjs';

type Author = { kind?: string };
type Post = { reactions?: Record<string, Author[]> };
type Toggle = (emoji: string, on: boolean, had?: boolean) => void;

/** 札の並び。入れ物（.reactions）は呼ぶ側の要素そのもの（スマホの格子の配置を変えないため） */
export function ReactionRow({ post, nameOf, onToggle }: {
  post: Post;
  nameOf: (author: Author) => string;
  onToggle: Toggle;
}) {
  const pills = pillsOf(post.reactions);
  return <>
    {pills.map((pill) => {
      const who = pill.authors.map(nameOf).join(t('channels:feed.reactionSep'));
      return <Button key={pill.emoji} className={`react-pill${pill.mine ? ' mine' : ''}`} data-emoji={pill.emoji}
        aria-pressed={pill.mine} title={who + (pill.mine ? t('channels:feed.reactionOff') : t('channels:feed.reactionOn'))}
        aria-label={`${pill.emoji} ${pill.count} · ${who}`} onClick={() => onToggle(pill.emoji, !pill.mine)}>
        <span className="react-emoji">{pill.emoji}</span><span className="react-n">{pill.count}</span>
      </Button>;
    })}
    {pills.length ? <ReactionAddButton post={post} onToggle={onToggle} /> : null}
  </>;
}

/** ＋（リアクションを足す）。札の行の右と、ホバーの道具の 2 か所で使う */
export function ReactionAddButton({ post, onToggle, className = 'react-add' }: { post: Post; onToggle: Toggle; className?: string }) {
  const label = t('channels:feed.react');
  const open = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    const anchor = event.currentTarget;
    const mine = new Set(pillsOf(post.reactions).filter((pill) => pill.mine).map((pill) => pill.emoji));
    openEmojiPicker({ anchor, title: t('channels:feed.reactPicker'), onPick: (emoji) => onToggle(emoji, true, mine.has(emoji)) });
  };
  return <Button className={className} title={label} aria-label={label} aria-haspopup="dialog" onClick={open}>
    <Glyph markup={reactIcon} />
  </Button>;
}
