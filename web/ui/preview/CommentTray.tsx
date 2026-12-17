// 入力欄の上の「送るコメント」の束（モック 03 の c-atom）。プレビューで付けたコメントと書き込み（線・四角）を、ファイルごとに 1 つの束にして見せる。
// 束: 左に小さな絵（最初のコメントの絵。札と範囲だけを重ね、えんぴつの線と四角は描かない）、右にファイル名・×（そのファイルのコメントと書き込みを外す）と行。
// 並びは「書き込みとコメント」の一覧と同じ（ファイルの中はコメント → 書き込み。書き込みの番号は送る文の「書き込み N」と同じ）。
// 行を押すと、そのファイルをプレビューで開いてそのコメント・書き込みを選ぶ（commentFocus・inkFocus。開いたプレビューが取り出す）。
// 送ると chat-delivery がコメントと書き込みを文に足し、コメントと書き込みを消す（束も消える）。
import { useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { whereDetail } from '../../comment-text.mjs';
import { lang, t } from '../../i18n.mjs';
import { trayGroups } from '../../preview-ink.mjs';
import { Button } from '../components/Button';
import { commentFocus, commentsGet, commentsRemoveFile, commentsWatch, type PvComment } from './comments';
import { InkGlyph } from './EditParts';
import { PvIcon } from './icons';
import { inkEntries, inkFocus, inkRemoveFile, inkRemoveItem, inkRevision, inkWatch, type InkItem } from './ink';
import { kindIcon, type PvKind } from './kinds';

/** 束の行から開くもの（コメント、または書き込み） */
export type TrayInk = {
  id: string; file: string; path: string; name: string; fileKind: PvKind; view: string;
  ref?: PvComment['ref']; ink: 'line' | 'rect'; x: number; y: number; w: number; h: number; page?: number;
};
export type TrayItem = PvComment | TrayInk;
type TrayGroup = { file: string; name: string; path: string; fileKind: PvKind;
  comments: { c: PvComment; n: number }[];
  inks: { entry: { file: string; view: string }; item: InkItem; pseudo: TrayInk; n: number }[] };
type Group = { comments: { c: PvComment; n: number }[] };
const NONE: PvComment[] = [];
/** 行のコメントの縮み絵の帯: 左右の余白と、細すぎて見えない帯の高さの下限（%） */
const LINE_SIDE = '6%';
const LINE_MIN = 8;

const pct = (value: number) => `${value * 100}%`;
// i18n-dynamic: preview.list.

/** 小さな絵と、その上の札・範囲。絵は最初に絵を持つコメントのもの（PDF はそのページのコメントだけを重ねる） */
function Thumb({ rows, fileKind, onOpen }: { rows: Group['comments']; fileKind: PvKind; onOpen: () => void }) {
  const pictured = rows.find(({ c }) => c.thumb);
  const first = rows[0]?.c;
  const marks = rows.filter(({ c }) => c.kind === 'lines' || (pictured && (first?.fileKind !== 'pdf' || c.page === pictured.c.page)));
  return <Button className="pv-th" tabIndex={-1} aria-hidden="true" onClick={onOpen}>
    <span className="pv-pic">
      {pictured ? <img src={pictured.c.thumb} alt="" draggable={false} /> : <PvIcon name={kindIcon(first?.fileKind ?? fileKind)} />}
      {marks.map(({ c, n }) => {
        if (c.kind === 'lines') {
          const total = Math.max(1, c.lines ?? c.l2 ?? 1);
          const top = ((c.l1 ?? 1) - 1) / total * 100;
          const height = Math.max(LINE_MIN, ((c.l2 ?? c.l1 ?? 1) - (c.l1 ?? 1) + 1) / total * 100);
          return <span key={c.id}>
            <span className="pv-mini-area" style={{ left:LINE_SIDE, right:LINE_SIDE, top:`${top}%`, height:`${height}%` }} />
            <span className="pv-mini-pin pv-tag" style={{ left:`calc(100% - ${LINE_SIDE})`, top:`${top + height / 2}%` }}>{n}</span>
          </span>;
        }
        const area: CSSProperties = { left:pct(c.x), top:pct(c.y), width:pct(c.w), height:pct(c.h) };
        return <span key={c.id}>
          {c.kind === 'area' && <span className="pv-mini-area" style={area} />}
          <span className="pv-mini-pin pv-tag" style={{ left:pct(c.x), top:pct(c.y) }}>{n}</span>
        </span>;
      })}
    </span>
  </Button>;
}

export function CommentTray({ scope, onOpen }: { scope: string | null; onOpen: (c: TrayItem) => void }) {
  const list = useSyncExternalStore(commentsWatch, () => scope ? commentsGet(scope) : NONE);
  // 書き込みは束・一覧のどちらからも変わるので、版（inkRevision）を見て描き直す
  useSyncExternalStore(inkWatch, inkRevision);
  if (!scope) return null;
  const entries = inkEntries(scope);
  if (!list.length && !entries.length) return null;
  const groups = trayGroups(list, entries) as TrayGroup[];
  const openComment = (c: PvComment) => { commentFocus(scope, c.id); onOpen(c); };
  const openInk = (row: TrayGroup['inks'][number]) => {
    inkFocus(scope, row.entry.file, row.entry.view, row.item);
    onOpen(row.pseudo);
  };
  const onKey = (run: () => void) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    run();
  };
  return <div className="pv-c-atoms" role="group" aria-label={t('preview.comment.tray')}>
    {groups.map(group => <div key={group.file} className="pv-c-atom">
      <Thumb rows={group.comments} fileKind={group.fileKind} onOpen={() => group.comments.length ? openComment(group.comments[0].c) : openInk(group.inks[0])} />
      <div className="pv-bd">
        <div className="pv-hd">
          <PvIcon name={kindIcon(group.fileKind)} />
          <span>{group.name}</span>
          <Button className="btn btn-icon pv-x" title={t('preview.comment.removeFile', { name: group.name })} aria-label={t('preview.comment.removeFile', { name: group.name })}
            onClick={() => { commentsRemoveFile(scope, group.file); inkRemoveFile(scope, group.file); }}>
            <PvIcon name="close" />
          </Button>
        </div>
        {group.comments.map(({ c, n }) => {
          const detail = whereDetail(c, lang);
          return <div key={c.id} className="pv-c-row" role="button" tabIndex={0}
            aria-label={t('preview.comment.open', { name: group.name, n })} onClick={() => openComment(c)} onKeyDown={onKey(() => openComment(c))}>
            <span className="pv-tag">{n}</span>
            <span className={`pv-tx${c.text ? '' : ' pv-tx-none'}`}>{c.text || t('preview.comment.noText')}</span>
            {detail && <span className="pv-wh">{detail}</span>}
          </div>;
        })}
        {group.inks.map(row => {
          const kind = row.item.t === 'rect' ? 'rect' : 'line';
          const label = kind === 'rect' ? t('preview.tool.rect') : t('preview.edit.line');
          const detail = whereDetail(row.pseudo, lang);
          const remove = t(`preview.list.deleteItem.${kind}`);
          return <div key={row.pseudo.id} className="pv-c-row ink">
            <div className="pv-c-open" role="button" tabIndex={0} aria-label={t('preview.comment.open', { name: group.name, n: row.n })}
              onClick={() => openInk(row)} onKeyDown={onKey(() => openInk(row))}>
              <InkGlyph item={row.item} /><span className="pv-kd">{label}</span>{detail && <span className="pv-wh">{detail}</span>}
            </div>
            <Button className="btn btn-icon pv-c-del" title={remove} aria-label={remove}
              onClick={() => inkRemoveItem(scope, row.entry.file, row.entry.view, row.item)}>
              <PvIcon name="trash" />
            </Button>
          </div>;
        })}
      </div>
    </div>)}
  </div>;
}

/**
 * 素の JavaScript の入力欄から取り付ける。scope は今の会話（読むたびに聞く）。会話が替わったら sync() で描き直す。
 * 入力欄が畳まれるとき（子の会話・スレッド）は destroy() で外す（外さないと、コメントが変わるたびに残った束が描き直しを予約し続ける）
 */
export function mountCommentTray(createRoot: typeof import('react-dom/client').createRoot, host: HTMLElement,
  ports: { scope: () => string | null; open: (c: TrayItem) => void }) {
  const root = createRoot(host);
  let alive = true;
  const paint = () => { if (alive) root.render(<CommentTray scope={ports.scope()} onOpen={ports.open} />); };
  paint();
  return { sync: paint, destroy: () => { if (alive) { alive = false; root.unmount(); } } };
}
