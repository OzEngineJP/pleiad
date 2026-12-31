import { useState } from 'react';
import { t } from '../../../../i18n.mjs';
import { copyOrNotify } from '../../../../file-actions.mjs';
import { Button } from '../../../components/Button';
import { MarkdownContent } from '../../../components/MarkdownContent';

/** SKILL.md の frontmatter を単純な key: value だけ切り出す。入れ子・配列は値の文字列のまま出す */
export function frontmatter(text: unknown): { meta: [string, string][]; body: string } {
  const src = String(text ?? '');
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(src);
  if (!match) return { meta: [], body: src };
  const meta: [string, string][] = [];
  for (const line of match[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z_][\w.-]*)\s*:\s*(.*)$/.exec(line);
    if (kv) meta.push([kv[1], kv[2].trim().replace(/^["'](.*)["']$/, '$1')]);
    else if (meta.length && line.trim()) meta[meta.length - 1][1] += ` ${line.trim()}`;
  }
  return { meta, body: src.slice(match[0].length) };
}

/** 場所を短く見せる（ホームの下なら ~/…）。全体は、開いた中の title とコピーで分かる */
export function shortPath(path: string) {
  const full = String(path ?? '');
  const home = /^(?:[A-Za-z]:[\\/]Users|\/(?:Users|home))[\\/][^\\/]+/.exec(full)?.[0];
  return home ? `~${full.slice(home.length).replace(/\\/g, '/')}` : full;
}

/** 中身の確認（行を押すと下に開く）。パスとコピー、Skill は frontmatter の表、本文 */
export function DocPeek({ kind, path, content, nested }: { kind: string; path: string; content?: string | null; nested?: boolean }) {
  const [copied, setCopied] = useState(false);
  const { meta, body } = kind === 'skill' ? frontmatter(content) : { meta: [], body: String(content ?? '') };
  const copy = async () => { if (await copyOrNotify(path)) setCopied(true); };
  const label = t(copied ? 'context.copied' : 'context.copyPath');
  return <div className={`cx-peek${nested ? ' kid' : ''}`}>
    <div className="row-line">
      <span className="cx-path" title={path}>{shortPath(path)}</span>
      <Button className="btn btn-icon" aria-label={t('context.copyPath')} title={label} onClick={copy}>
        <svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V6a2 2 0 0 1 2-2h9" />
        </svg>
      </Button>
    </div>
    {meta.length > 0 && <div className="fm">
      {meta.map(([key, value]) => <span key={key} style={{ display: 'contents' }}><span className="k">{key}</span><span className="v">{value}</span></span>)}
    </div>}
    <MarkdownContent className="body" source={body || t('context.emptyFile')} translate={t} />
  </div>;
}
