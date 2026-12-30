import type { ReactNode } from 'react';
import { HelpTip } from './HelpTip';
import { useShows } from './useShows';
import './patterns.css';

/** 設定のページの節。小見出し・？・右端の操作を並べ、その下に行（SettingRow など）を置く */
export function SettingSection({ item, title, heading, help, actions, sub = false, className, children }: {
  /** 設定の検索の一覧に載せない節（見出しがデータで決まる節）。見た目は変わらない */
  unlisted?: boolean;
  /** 出す条件（web/setting-shows.mjs の名前）。出ない画面・ホストでは節ごと描かない */
  item?: string;
  title?: string;
  heading?: ReactNode;
  /** 節の全部の行にかかる説明（2 文まで） */
  help?: string;
  /** 見出しの右端の操作（「追加」「取り直す」など） */
  actions?: ReactNode;
  /** 節の中の小さな節（見出しは同じ字のまま字下げする） */
  sub?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  const shows = useShows();
  if (item && !shows(item)) return null;
  const Heading = sub ? 'h5' : 'h4';
  return <section className={`setting-section${sub ? ' setting-section-sub' : ''}${className ? ` ${className}` : ''}`}>
    {title && <div className="setting-section-head">
      <Heading data-setting-label={title}>{heading ?? title}</Heading>
      {help && <HelpTip name={title} text={help} />}
      {actions && <div className="setting-section-actions">{actions}</div>}
    </div>}
    {children}
  </section>;
}
