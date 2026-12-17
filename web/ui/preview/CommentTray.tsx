// 入力欄の上の「送るコメント」の束（モック 03 の c-atom）。プレビューで付けたコメントを、ファイルごとに 1 つの束にして見せる。
// 束: 左に小さな絵（最初のコメントの絵。札と範囲だけを重ね、えんぴつの線と四角は描かない）、右にファイル名・×（そのファイルのコメントを外す）と行。
// 行を押すと、そのファイルをプレビューで開いてそのコメントを選ぶ（commentFocus。開いたプレビューが取り出す）。
// 送ると chat-delivery がコメントを文に足し、コメントと書き込みを消す（束も消える）。
import { useSyncExternalStore, type CSSProperties, type KeyboardEvent } from 'react';
import { whereShort } from '../../comment-text.mjs';
import { lang, t } from '../../i18n.mjs';
import { Button } from '../components/Button';
import { commentFocus, commentsGet, commentsRemoveFile, commentsWatch, type PvComment } from './comments';
import { PvIcon } from './icons';
import { kindIcon } from './kinds';

type Group = { file: string; name: string; rows: { c: PvComment; n: number }[] };
const NONE: PvComment[] = [];
/** 行のコメントの縮み絵の帯: 左右の余白と、細すぎて見えない帯の高さの下限（%） */
const LINE_SIDE = '6%';
const LINE_MIN = 8;

function groupsOf(list: readonly PvComment[]) {
  const groups: Group[] = [];
  list.forEach((c, index) => {
    const group = groups.find(value => value.file === c.file);
    if (group) group.rows.push({ c, n:index + 1 });
    else groups.push({ file:c.file, name:c.name, rows:[{ c, n:index + 1 }] });
  });
  return groups;
}

const pct = (value: number) => `${value * 100}%`;

/** 小さな絵と、その上の札・範囲。絵は最初に絵を持つコメントのもの（PDF はそのページのコメントだけを重ねる） */
function Thumb({ rows, onOpen }: { rows: Group['rows']; onOpen: () => void }) {
  const pictured = rows.find(({ c }) => c.thumb);
  const first = rows[0].c;
  const marks = rows.filter(({ c }) => c.kind === 'lines' || (pictured && (first.fileKind !== 'pdf' || c.page === pictured.c.page)));
  return <Button className="pv-th" tabIndex={-1} aria-hidden="true" onClick={onOpen}>
    <span className="pv-pic">
      {pictured ? <img src={pictured.c.thumb} alt="" draggable={false} /> : <PvIcon name={kindIcon(first.fileKind)} />}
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

export function CommentTray({ scope, onOpen }: { scope: string | null; onOpen: (c: PvComment) => void }) {
  const list = useSyncExternalStore(commentsWatch, () => scope ? commentsGet(scope) : NONE);
  if (!scope || !list.length) return null;
  const open = (c: PvComment) => { commentFocus(scope, c.id); onOpen(c); };
  const onKey = (c: PvComment) => (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    open(c);
  };
  return <div className="pv-c-atoms" role="group" aria-label={t('preview.comment.tray')}>
    {groupsOf(list).map(({ file, name, rows }) => <div key={file} className="pv-c-atom">
      <Thumb rows={rows} onOpen={() => open(rows[0].c)} />
      <div className="pv-bd">
        <div className="pv-hd">
          <PvIcon name={kindIcon(rows[0].c.fileKind)} />
          <span>{name}</span>
          <Button className="btn btn-icon pv-x" title={t('preview.comment.removeFile', { name })} aria-label={t('preview.comment.removeFile', { name })}
            onClick={() => commentsRemoveFile(scope, file)}>
            <PvIcon name="close" />
          </Button>
        </div>
        {rows.map(({ c, n }) => <div key={c.id} className="pv-c-row" role="button" tabIndex={0}
          aria-label={t('preview.comment.open', { name, n })} onClick={() => open(c)} onKeyDown={onKey(c)}>
          <span className="pv-tag">{n}</span>
          <span className={`pv-tx${c.text ? '' : ' pv-tx-none'}`}>{c.text || t('preview.comment.noText')}</span>
          <span className="pv-wh">{whereShort(c, lang)}</span>
        </div>)}
      </div>
    </div>)}
  </div>;
}

/**
 * 素の JavaScript の入力欄から取り付ける。scope は今の会話（読むたびに聞く）。会話が替わったら sync() で描き直す。
 * 入力欄が畳まれるとき（子の会話・スレッド）は destroy() で外す（外さないと、コメントが変わるたびに残った束が描き直しを予約し続ける）
 */
export function mountCommentTray(createRoot: typeof import('react-dom/client').createRoot, host: HTMLElement,
  ports: { scope: () => string | null; open: (c: PvComment) => void }) {
  const root = createRoot(host);
  let alive = true;
  const paint = () => { if (alive) root.render(<CommentTray scope={ports.scope()} onOpen={ports.open} />); };
  paint();
  return { sync: paint, destroy: () => { if (alive) { alive = false; root.unmount(); } } };
}
