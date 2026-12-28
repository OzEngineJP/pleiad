import {
  markdownToDoc, docToMarkdown, caret, enter, backspaceAtStart, insertText, insertPlain,
  applyTriggers, snapshotEditing, restoreEditing, replaceMarkdownRange, replaceKeepingPending, runsText, mergeEditingContent,
  rowTree, createHistory, posToOffset, offsetToPos, selectionMarkdown,
  deleteSelection, deleteAtEnd, pasteText, toggleMark, newAtom, insertAtom, removeAtoms, normalizeRows, indentList, renumber,
  createSpeech, textSignature, insertAtomBeside,
} from '../../web/md-doc.mjs';
import { textHash, normalizeEditingState } from '../../web/md-editing-state.mjs';
import { parseDrafts, serializeDrafts } from '../../web/channels/ch-attach-model.mjs';
import { lineIndent } from '../../web/md-structure.mjs';

export const name = 'md-editing-state';
export const title = '確定前の記号・同じ行の構造解除・送信境界・編集情報の保存と範囲操作';
const st = (text, b = 0, v = 0) => ({ blocks: markdownToDoc(text), sel: caret(b, v) });
const md = s => docToMarkdown(s.blocks);
const shape = s => s.blocks.map(b => b.kind).join(',');
const bars = s => { const S = rowTree(s.blocks); return s.blocks.map((b, i) => S.info[i] ? lineIndent(S.info[i].node).bars.length : 0); };
const select = (s, b, v = 0) => ({ blocks: s.blocks, sel: caret(b, v) });
const exit = (text = '> a\n> b') => backspaceAtStart(st(text, 1));

export default async function (t) {
  for (const marker of ['>', '-', '1.']) {
    const pending = insertPlain(st(''), marker), S = rowTree(pending.blocks);
    const at = lineIndent(S.info[0].node);
    t.ok(`${marker} は確定前に字下げ・引用線を付けない`, !at.bars.length && at.l1 === 0 && at.ln === 0 && at.mk === 0 && md(pending) === marker.replace(/[>.-]$/, '\\$&'), JSON.stringify(at));
    const spaced = insertText(pending, ' '), committed = applyTriggers(spaced, ' ')?.state;
    t.ok(`${marker} は Space で確定し、空行の Enter は同じ行で解除する`, committed && shape(committed) !== 'p' && shape(enter(committed)) === 'p' && enter(committed).sel.s.b === 0);
    const saved = snapshotEditing(pending.blocks);
    t.ok(`${marker} の確定前状態を復元できる`, shape({ blocks: restoreEditing(md(pending), saved) }) === 'p');
  }
  for (const text of ['> a\n> ', '> a\n> b', '- a\n- ', '- a\n- b', '1. a\n2. ', '1. a\n2. b']) {
    const before = st(text, 1), s = backspaceAtStart(before), typed = insertText(s, 'x');
    t.ok(`解除 ${JSON.stringify(text)} は2行・同じ行頭、入力後も本文`, s.blocks.length === 2 && s.sel.s.b === 1 && s.sel.s.v === 0 && shape(s).endsWith(',p') && shape(typed).endsWith(',p'));
    const S = rowTree(typed.blocks);
    let node = S.info[1].node, inside = false;
    while (node) { inside ||= node.t === 'bq' || node.t === 'item'; node = node.parent; }
    t.ok('送信本文を共通解析しても引用・項目の外', !inside && md(typed).includes('\n\n'));
    const h = createHistory(); h.reset(before); h.push(s, 'backspace');
    t.ok('Undo1回で構造・境界・選択を戻す、Redoで再解除', md(h.undo()) === text && md(h.redo()) === md(s));
    const restored = restoreEditing(md(s), JSON.parse(JSON.stringify(snapshotEditing(s.blocks))));
    t.ok('保存復元後も2編集行、原文一致', restored.length === 2 && docToMarkdown(restored) === md(s) && restored[1].kind === 'p');
  }
  const q = enter(st('> a', 0, 1));
  t.ok('Enter直後の空引用も2行とも引用線を保つ', q.blocks.length === 2 && bars(q).join() === '1,1' && md(q) === '> a\n> ');
  const deep = exit('> > a\n> > b');
  t.ok('多段引用は一段だけ外し外側を保つ', deep.blocks.length === 2 && deep.blocks[1].marker === '> ' && md(deep) === '> > a\n>\n> b' && bars(deep).join() === '2,1');
  const listInQuote = exit('> - a\n> - b');
  t.ok('引用内リストの解除は引用を保つ', shape(listInQuote) === 'ul,quote' && bars(listInQuote).join() === '1,1' && md(listInQuote) === '> - a\n>\n> b');
  t.ok('入れ子項目の先頭は親の続きへ戻し不要な境界を増やさない', md(exit('- a\n  - b')) === '- a\n  b');
  const s = exit(), raw = md(s), offset = posToOffset(s.blocks, { b: 1, v: 0 });
  t.ok('原文offsetは境界を含み、編集位置は境界を飛び越す', offset === 5 && offsetToPos(s.blocks, 4).b === 1 && offsetToPos(s.blocks, 4).v === 0 && offsetToPos(s.blocks, offset + 1).v === 1);
  const all = { ...s, sel: { s: { b: 0, v: 0 }, e: { b: 1, v: 1 } } };
  t.ok('複数行コピーは送信境界を含め、解除行だけのコピーは本文だけ', selectionMarkdown(all) === raw && selectionMarkdown({ ...s, sel: { s: { b: 1, v: 0 }, e: { b: 1, v: 1 } } }) === 'b');
  const cut = deleteSelection(all);
  t.ok('全体切取りは境界も消す', md(cut) === '' && cut.blocks.length === 1);
  t.ok('編集行の左右削除は1回で隣行と結合する', md(backspaceAtStart(s)) === '> ab' && md(deleteAtEnd(select(s, 0, 1))) === '> ab');
  const replace = replaceMarkdownRange(s, '本文', offset, offset + 1);
  t.ok('setRangeText相当の本文置換は境界と2行を保つ', md(replace) === '> a\n\n本文' && replace.blocks.length === 2 && replace.sel.s.b === 1 && replace.sel.s.v === 2);
  const multiline = replaceMarkdownRange(s, 'new\nline', offset, offset + 1);
  t.ok('範囲APIの複数行置換でも境界を編集行へ戻さない', md(multiline) === '> a\n\nnew\nline' && multiline.blocks.length === 3 && shape(multiline) === 'quote,p,p');
  const removeBoundary = replaceMarkdownRange(s, '', 4, 5);
  t.ok('原文APIで区切りを明示削除すれば通常の原文として扱う', md(removeBoundary) === '> a\nb' && shape(removeBoundary) === 'quote,quote');
  const replaceAll = replaceMarkdownRange(s, '> pasted\n> quote', 0, raw.length);
  t.ok('原文全置換は旧編集状態を持ち越さない', md(replaceAll) === '> pasted\n> quote' && shape(replaceAll) === 'quote,quote');
  const prepended = replaceMarkdownRange(s, 'queued\n\n', 0, 0);
  t.ok('送信待ちの本文を先頭へ戻しても既存下書きの境界を保つ', md(prepended) === 'queued\n\n' + raw && prepended.blocks.length === 4 && shape(prepended) === 'p,p,quote,p');
  const pasted = pasteText(s, 'new\ntext');
  t.ok('解除行へ複数行貼付しても境界と原文を保つ', md(pasted) === '> a\n\nnew\ntextb' && pasted.blocks.length === 3 && shape(pasted) === 'quote,p,p');
  const formatted = toggleMark({ ...s, sel: { s: { b: 1, v: 0 }, e: { b: 1, v: 1 } } }, 'strong');
  t.ok('解除行の書式変更でも境界を保つ', md(formatted) === '> a\n\n**b**');
  const code = applyTriggers(insertPlain(select(exit('> a\n> '), 1), '```'), '`')?.state;
  t.ok('解除行のコード作成は引用の外のコード（フェンスは引用を閉じるので区切りは要らない）', code && md(code) === '> a\n```\n\n```' && shape(code) === 'quote,code,code,code,p');
  const atom = insertAtom(select(s, 1), newAtom({ path: 'C:/test/a.png' }));
  t.ok('解除行頭の添付挿入は引用の外の添付', atom.blocks[1].kind === 'att' && md(atom) === '> a\n\n[添付] C:/test/a.png\nb');
  for (const removed of [removeAtoms(atom, () => true), backspaceAtStart(select(atom, 2)), deleteAtEnd(select(atom, 0, 1)), deleteSelection({ ...atom, sel: { s: { b: 1, v: 0 }, e: { b: 1, v: 1 } } })]) {
    t.ok('添付だけの削除は境界を次の本文へ戻す', md(removed) === raw && removed.blocks.length === 2 && removed.blocks[1].kind === 'p');
  }
  const uploading = insertAtom(select(s, 1), newAtom({ pid: 'pending-test' }));
  t.ok('未完了の添付を除いた送信原文にも本文境界を残す', md(uploading) === raw && docToMarkdown(restoreEditing(raw, snapshotEditing(uploading.blocks))) === raw && bars(uploading).at(-1) === 0);
  t.ok('未完了添付を含む範囲コピーも本文境界を保つ', selectionMarkdown({ ...uploading, sel: { s: { b: 0, v: 0 }, e: { b: 2, v: 1 } } }) === raw);
  t.ok('添付から次の本文行頭までの範囲削除は本文境界を保つ', md(deleteSelection({ ...atom, sel: { s: { b: 1, v: 0 }, e: { b: 2, v: 0 } } })) === raw);
  const saved = snapshotEditing(s.blocks);
  for (const bad of [{ ...saved, v: 2 }, { ...saved, hash: 'bad' }, { ...saved, rows: [...saved.rows].reverse() }, { ...saved, rows: saved.rows.map((r, i) => i ? { ...r, before: 'secret' } : r) }]) {
    t.ok('不正な編集情報は捨て、本文だけを原文通り読む', normalizeEditingState(raw, bad) === null && docToMarkdown(restoreEditing(raw, bad)) === raw && restoreEditing(raw, bad).length === 2);
  }
  for (const text of ['>alone\nlazy', '-\n\ntext', '1. a\n3. b', '> a\n\nb']) {
    t.ok('既存の原文のみのデータを勝手に書き換えない', docToMarkdown(restoreEditing(text)) === text);
  }
  const merged = mergeEditingContent([{ text: raw, editing: saved }, { text: 'draft' }]);
  t.ok('編集取り消しの結合でも内部境界を保持する', merged.text === raw + '\n\ndraft' && restoreEditing(merged.text, merged.editing).length === 4);
  const withAttachment = mergeEditingContent([{ text: docToMarkdown(atom.blocks), editing: snapshotEditing(atom.blocks), attached: [{ path: 'C:/test/a.png' }] }, { text: 'other' }]);
  const restoredAttachment = restoreEditing(withAttachment.text, withAttachment.editing, { resolve: p => p === 'C:/test/a.png' });
  t.ok('編集中の結合で添付の実体と区切りを保つ', restoredAttachment.some(b => b.kind === 'att') && docToMarkdown(restoredAttachment) === withAttachment.text);
  const channel = parseDrafts(serializeDrafts(new Map([['feed:x', { text: raw, attached: [], at: 1, editing: saved }]])));
  t.ok('チャンネルの保存形式を往復しても境界と2行を保つ', restoreEditing(channel.get('feed:x').text, channel.get('feed:x').editing).length === 2);
  let exact = true;
  for (let a = 0; a <= raw.length; a++) for (let b = a; b <= raw.length; b++) for (const value of ['', 'x', 'x\ny']) {
    const next = replaceMarkdownRange(s, value, a, b);
    exact &&= md(next) === raw.slice(0, a) + value + raw.slice(b);
  }
  t.ok('原文offsetの全範囲置換は指定した文字列と厳密に一致する', exact);
  // 送っている途中の添付は Markdown に出ないので、置き換えで読み直しても札を残す
  const order = s => s.blocks.map(b => b.pid ?? runsText(b.runs)).filter(Boolean).join('|');
  const sending = insertAtom(select(st('前\n\n後ろ'), 0, 1), newAtom({ pid: 'p1' }));
  const keep = (value, a, b) => replaceKeepingPending(sending, value, a, b);
  t.ok('置き換えた範囲の後ろの送信中の札は、ずれた位置に残る', order(keep('話した', 0, 1)) === '話した|p1|後ろ' && md(keep('話した', 0, 1)) === '話した\n\n後ろ');
  t.ok('置き換えた範囲の前の送信中の札は、そのまま残る', order(keep('話', 3, 5)) === '前|p1|話');
  t.ok('置き換えた範囲の中の送信中の札は、置き換えた文の後ろに残る', order(keep('全部', 0, 5)) === '全部|p1');
  const alone = insertAtom(st(''), newAtom({ pid: 'p2' }));
  t.ok('札だけの下書きの置き換えでも残る', order(replaceKeepingPending(alone, '話した', 0, 0)).includes('p2') && md(replaceKeepingPending(alone, '話した', 0, 0)) === '話した');
  t.ok('送信中の札が無ければ、今までの置き換えと同じ', JSON.stringify(replaceKeepingPending(s, 'x', 0, 1).sel) === JSON.stringify(replaceMarkdownRange(s, 'x', 0, 1).sel) && md(replaceKeepingPending(s, 'x', 0, 1)) === md(replaceMarkdownRange(s, 'x', 0, 1)));
  // 話した文の書き込み（音声入力）: 書くのは話した文だけで、添付はいまの文書のものを残す
  {
    const keyOf = b => b.pid ?? (b.path === 'up/a.png' ? 'p1' : b.path);   // p1 は届くと up/a.png になる
    const speechOf = (s, at = s.sel.s) => createSpeech(s, at, {}, keyOf);
    const file = pid => newAtom({ pid });
    const resolved = s => ({ ...s, blocks: s.blocks.map(b => (b.pid === 'p1' ? newAtom({ path: 'up/a.png' }) : b)) });
    const atEnd = s => ({ b: s.blocks.length - 1, v: 0 });
    const plainDraft = select(st('前\n\n後ろ'), 0, 1), typed = speechOf(plainDraft).compose(plainDraft, '話');
    const replaced = replaceMarkdownRange(plainDraft, '話', 1, 1);
    t.ok('添付の無い下書きは、Markdown の置き換えと同じ結果', md(typed) === md(replaced) && JSON.stringify(typed.sel) === JSON.stringify(replaced.sel));
    const fileLast = insertAtom(select(st('下書き'), 0, 3), file('p1'));
    const after = speechOf(fileLast, atEnd(fileLast)), opened = after.compose(fileLast, ''), spoken = after.compose(opened, '話した');
    t.ok('末尾の添付の後ろで話すと、次の行に入る', order(spoken) === '下書き|p1|話した' && md(spoken) === '下書き\n話した', order(spoken));
    t.ok('仮の ID の添付の札は、書き直すたびに残る', order(after.compose(spoken, '話した続き')) === '下書き|p1|話した続き');
    const done = after.compose(resolved(spoken), '話した');
    t.ok('録音中に届いた添付は、パスの行のまま残り、文とつながらない', /^下書き\n+\[添付\] up\/a\.png\n+話した$/.test(md(done)), JSON.stringify(md(done)));
    t.ok('字の行の控えは、添付が届いても変わらない', textSignature(done.blocks) === textSignature(spoken.blocks));
    t.ok('話す前に戻すと、届いた添付は残る', /^下書き\n+\[添付\] up\/a\.png$/.test(md(after.compose(done, null))), md(after.compose(done, null)));
    t.ok('添付が変わらなければ、話す前は録音を始めた状態そのもの', md(after.compose(spoken, null)) === md(fileLast) && order(after.compose(spoken, null)) === '下書き|p1');
    const early = select(st(''), 0, 0), first = speechOf(early), one = first.compose(early, 'あ');
    const pasted = insertAtomBeside(one, file('p2'));
    t.ok('録音中に貼った添付は、話した文の次に入る', order(first.compose(pasted, 'あい')) === 'あい|p2', order(first.compose(pasted, 'あい')));
    t.ok('続けて貼った添付は、貼った順に並ぶ', order(first.compose(insertAtomBeside(pasted, file('p3')), 'あ')) === 'あ|p2|p3');
    t.ok('話す前に戻しても、録音中に貼った添付は残る', order(first.compose(pasted, null)) === 'p2' && md(first.compose(pasted, null)) === '');
    const head = insertAtom(st(''), file('p4')), lead = speechOf(head, { b: 0, v: 0 });
    t.ok('添付の前で話すと、前の行に入る', order(lead.compose(lead.compose(head, ''), '先')) === '先|p4');
    const blank = insertAtomBeside(select(st(''), 0, 0), file('p5'));
    t.ok('空の行を添付で置き換えない（話す行が残る）', blank.blocks.filter(b => b.kind !== 'att' && !b.pad).length === 1);
    const whole = first.compose(resolved(insertAtomBeside(one, file('p1'))), 'あい');
    t.ok('話した所の Markdown の範囲に、後ろの添付は入らない', JSON.stringify(first.span(whole.blocks)) === '[0,2]', JSON.stringify(first.span(whole.blocks)));
    const lines = first.compose(early, 'あ\n\nい'), mid = { blocks: lines.blocks, sel: caret(0, 1) };
    t.ok('話した所の中に添付があるときは、置き換える範囲を返さない', first.span(resolved(insertAtomBeside(mid, file('p1'))).blocks) === null);
  }
  // 話した文を抜けば、話す前の Markdown と行の種類に戻る（添付の上下の行は、話すことでつながって読まれない）
  {
    const file = '[添付] up/a.png', opts = { resolve: p => p === 'up/a.png' ? {} : null };
    const read = text => markdownToDoc(text, opts), write = blocks => docToMarkdown(blocks, opts);
    const rows = blocks => blocks.filter(b => !b.pad).map(b => `${b.kind}/${b.marker}/${runsText(b.runs)}`);
    const parts = {
      箇条書き: '- 項目', 番号: '1. 一', 引用: '> 引用', 字下げのコード: '    b',
      囲みのコード: '```js\nx\n```', 表: '| a | b |\n|---|---|\n| 1 | 2 |', 段落: '本文',
    };
    // 前の行・後ろの行の組み合わせ × 添付の置き方。話し始めは、どの行の頭と末尾でも（添付の行・下書きの途中も）
    const layouts = {
      '添付なし': (x, y) => `${x}\n\n${y}`,
      '添付（空行あり）': (x, y) => `${x}\n\n${file}\n\n${y}`,
      '添付（空行なし）': (x, y) => `${x}\n${file}\n${y}`,
      '添付と字下げの行': (x, y) => `${x}\n\n${file}\n\n    b\n\n${y}`,
      '末尾の添付': (x, y) => `${x}\n\n${y}\n\n${file}`,
    };
    const failed = { rows: [], line: [], markdown: [], reread: [] };
    let count = 0;
    for (const [layout, draft] of Object.entries(layouts)) for (const [xn, x] of Object.entries(parts)) for (const [yn, y] of Object.entries(parts)) {
      const blocks = read(draft(x, y)), before = write(blocks);
      blocks.forEach((cur, b) => {
        const text = runsText(cur.runs);
        for (const v of new Set([0, cur.kind === 'att' ? 0 : text.length])) {
          const at = `${layout} ${xn}→${yn} ${b}:${v}`, s = { blocks, sel: caret(b, v) };
          const out = createSpeech(s, s.sel.s, opts).compose(s, '話した');
          const alone = cur.kind === 'att' || Boolean(cur.pad && !text);   // 添付の行・余白の行で話すと、文は新しい行
          const spoken = out.blocks[out.sel.s.b], after = write(out.blocks);
          count++;
          // 話していない行は、種類も記号も字もそのまま
          if (rows(out.blocks.filter(r => r !== spoken)).join('\n') !== rows(blocks.filter(r => alone || r !== cur)).join('\n')) failed.rows.push(at);
          // 話した行は、話した文を抜けば元の字（新しい行は本文の行）
          if (runsText(spoken.runs).replace('話した', '') !== (alone ? '' : text) || (alone && (spoken.kind !== 'p' || spoken.marker))) failed.line.push(at);
          // 字のある行の種類が変わらないなら、送る Markdown は話した文のほかに 1 字も変わらない。
          // ほかは区切りの空行と、行の頭の字下げ・引用の記号の書き方だけが変わりうる（空の行が埋まる・行の種類が変わる・新しい行が入る）。
          // 囲みの行（```）に話すと囲みが閉じなくなるので、比べない
          if (!text.startsWith('```')) {
            const same = !alone && text && spoken.kind === cur.kind && spoken.marker === cur.marker;
            const lines = md => md.split('\n').map(l => l.replace(/^[> \t]+/, '').trim()).filter(l => l && l !== '話した').join('\n');
            if (same ? after.replace('話した', '') !== before : lines(after.replace(alone ? '' : '話した', '')) !== lines(before)) failed.markdown.push(`${at} ${JSON.stringify(after)}`);
          }
          // 新しい行の文は、送った Markdown を読み直しても、前の項目・引用の続きにならない
          if (alone && !rows(read(after)).includes('p//話した')) failed.reread.push(`${at} ${JSON.stringify(after)}`);
        }
      });
    }
    const show = list => `${list.length}: ${list.slice(0, 6).join(' | ')}`;
    t.ok(`話していない行の種類と字は変わらない（${count} 通り）`, !failed.rows.length, show(failed.rows));
    t.ok('話した行は、話した文を抜けば元の字になる（新しい行は本文の行）', !failed.line.length, show(failed.line));
    t.ok('話した文を抜けば、話す前の Markdown に戻る', !failed.markdown.length, show(failed.markdown));
    t.ok('添付の上下で話し始めた文は、前の項目・引用の続きにならない', !failed.reread.length, show(failed.reread));
    // 添付を挟んだ行の後ろで話しても、区切りと行の種類は話す前のまま
    for (const x of Object.values(parts)) {
      const draft = `${x}\n\n${file}\n\n    b\n\n本文`, blocks = read(draft), last = blocks.length - 1;
      const s = { blocks, sel: caret(last, 2) }, speech = createSpeech(s, s.sel.s, opts);
      const first = speech.compose(s, '話'), next = speech.compose(first, '話した');
      t.ok(`途中の文を書き直しても、ほかの行は元の字のまま: ${JSON.stringify(draft)}`, write(next.blocks) === `${draft}話した` && write(speech.compose(next, null).blocks) === draft, JSON.stringify(write(next.blocks)));
    }
  }
  for (const [kind, marker, text] of [
    ['quote', 'secret', 'secret body'], ['h', 'body', 'body text'], ['code', 'lang', 'language'],
    ['cont', 'body', 'body'], ['ul', '> ', '> quote'], ['ol', '- ', '- item'],
    ['quote', '# ', '# heading'], ['h', '> body# ', '> body# heading'],
    ['code', '```', '```js'], ['p', '> ', '> quote'], ['att', 'body', 'body'],
  ]) {
    const forged = { v: 1, length: text.length, hash: normalizeEditingState(text, snapshotEditing(markdownToDoc(text))).hash, rows: [{ at: 0, kind, marker }] };
    t.ok('本文や別種の記号を隠す編集情報を捨てる: ' + kind + '/' + marker, normalizeEditingState(text, forged) === null && docToMarkdown(restoreEditing(text, forged)) === text);
  }
  for (const text of ['>','-','1.','> ', '- ', '1. ', '> > ', '> - ', '- a\n  > b', '> # heading', '- > ### heading', '> ```js\n> body\n> ```', '- ```js\n  code\n  ```', '    code', '- a\n  continuation', '> - a\n>   b', '- > - a\n  >   b']) {
    const blocks = markdownToDoc(text), saved = snapshotEditing(blocks);
    t.ok('正規の空行・入れ子・コードprefixを検証して復元: ' + JSON.stringify(text), !!saved && docToMarkdown(restoreEditing(text, saved)) === text);
  }
  for (const before of ['> '.repeat(40) + 'x', '> '.repeat(50_000) + 'x']) {
    for (const matching of [false, true]) {
      const text = matching ? 'a\n' + before + '\nb' : 'a\nb';
      const invalid = { v: 1, length: text.length, hash: textHash(text), rows: [
        { at: 0, kind: 'p', marker: '' }, { at: before.length + 3, kind: 'p', marker: '', before },
      ] };
      t.ok('巨大または曖昧な不正境界を本文一致に関わらず拒否', normalizeEditingState(text, invalid) === null);
    }
  }
  const pendingThenQuote = insertText(enter(insertPlain(st(''), '>')), '> ');
  const committedAfterPending = applyTriggers(pendingThenQuote, ' ').state;
  t.ok('未確定行の次で確定した引用だけ装飾する', bars(committedAfterPending).join() === '0,1');
  for (const marker of ['>', '-', '1.']) {
    const pending = insertPlain(st(''), marker);
    for (const prefix of ['queued\n', 'queued\n\n']) {
      const next = replaceMarkdownRange(pending, prefix, 0, 0);
      t.ok('改行で終わる先頭挿入は元行の未確定状態を移す: ' + marker,
        md(next) === prefix + marker.replace(/[>.-]$/, '\\$&') && next.blocks.at(-1).kind === 'p' && next.blocks.at(-1).marker === '' && bars(next).every(n => n === 0));
      t.ok('先頭挿入後の未確定状態を保存復元', restoreEditing(md(next), snapshotEditing(next.blocks)).at(-1).kind === 'p');
    }
  }
  for (const text of [
    '- A\n- B\n  > > x\n  > > y',
    '- A\n- B\n  > > > x\n  > > > y',
    '> - A\n> - B\n>   > > x\n>   > > y',
    '- A\n- B\n  - C\n    > > x\n    > > y',
  ]) {
    const exited = backspaceAtStart(st(text, text.split('\n').length - 1));
    const indented = indentList(select(exited, 1), 1), S = rowTree(indented.blocks);
    const parentItem = S.info[1].marks.filter(m => m.node.t === 'item').at(-1).node;
    let n = S.info.at(-1).node, retained = false;
    while (n) { retained ||= n === parentItem; n = n.parent; }
    t.ok('字下げ後の解除行と境界は移動した項目に所属: ' + JSON.stringify(text), retained && indented.blocks.length === exited.blocks.length);
    const savedIndent = snapshotEditing(indented.blocks), restoredIndent = restoreEditing(md(indented), savedIndent);
    t.ok('字下げの保存復元は編集行と境界も保持', docToMarkdown(restoredIndent) === md(indented) && JSON.stringify(snapshotEditing(restoredIndent)) === JSON.stringify(savedIndent));
    const outdented = indentList(select(indented, 1), -1);
    t.ok('Shift+Tabで本文と境界を同じ位置へ戻す', md(outdented) === md(exited));
  }
  const numbered = backspaceAtStart(st('8. A\n9. B\n   > > x\n   > > y', 3));
  numbered.blocks[0] = { ...numbered.blocks[0], marker: '9. ' };
  renumber(numbered.blocks);
  t.ok('番号が9から10へ増えると境界も1桁広がる', md(numbered) === '9. A\n10. B\n    > > x\n    >\n    > y');
  numbered.blocks[0] = { ...numbered.blocks[0], marker: '8. ' };
  renumber(numbered.blocks);
  t.ok('番号が10から9へ減ると境界も1桁戻る', md(numbered) === '8. A\n9. B\n   > > x\n   >\n   > y');
  for (const [text, changed, expected] of [
    ['> 8. A\n> 9. B\n>    > > x\n>    > > y', [[0, '8.']], '> 9. A\n> 10. B\n>     > > x\n>     >\n>     > y'],
    ['8. A\n9. B\n\n   8. C\n   9. D\n      > > x\n      > > y', [[0, '8.'], [2, '8.']], '9. A\n10. B\n\n    9. C\n    10. D\n        > > x\n        >\n        > y'],
  ]) {
    const s = backspaceAtStart(st(text, markdownToDoc(text).length - 1)), original = md(s);
    for (const [i, from] of changed) s.blocks[i] = { ...s.blocks[i], marker: s.blocks[i].marker.replace(from, '9.') };
    renumber(s.blocks);
    t.ok('引用内・複数段の番号の桁幅変更を境界へ反映', md(s) === expected);
    const saved = snapshotEditing(s.blocks);
    t.ok('複数段の桁幅変更後も編集情報を復元', JSON.stringify(snapshotEditing(restoreEditing(md(s), saved))) === JSON.stringify(saved));
    for (const [i, from] of changed) s.blocks[i] = { ...s.blocks[i], marker: s.blocks[i].marker.replace('9.', from) };
    renumber(s.blocks);
    t.ok('複数段の番号を狭めると元の境界へ戻る', md(s) === original);
  }
  const unchanged = structuredClone(s.blocks);
  normalizeRows(unchanged);
  t.ok('通常の構造再確認で解除を取り消さない', docToMarkdown(unchanged) === raw && unchanged[1].kind === 'p');
}
