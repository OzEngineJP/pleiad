import { Fragment } from 'react';

/**
 * 閲覧用の会話（Antigravity）の頭に並べる、一覧の記録から分かること（docs/specs/web.md）。
 * 項目は [名前, 値]。値の無い項目は呼び出し側で除いてある。
 */
export function OriginFacts({ facts }: { facts: string[][] }) {
  return <dl className="facts">
    {facts.map(([name, value]) => <Fragment key={name}><dt>{name}</dt><dd>{value}</dd></Fragment>)}
  </dl>;
}
