import { parseStructure } from '../../web/md-structure.mjs';
import { parseInline, serializeRuns } from '../../web/md-doc.mjs';
import { isText, requireValue } from '../workspace-data-core/validation.mjs';
import { safeLink } from './document.mjs';
import { clock, speakerName } from '../notetaker/record.mjs';

const text = value => ({ type: 'text', text: value });
const tick = String.fromCharCode(96);
const markNames = new Map([['strong', 'bold'], ['em', 'italic'], ['code', 'code'], ['link', 'link']]);
const punctuation = /\\([!-/:-@[-\x60{-~])/g;
const inline = value => parseInline(value).map(run => ({
  type: 'text',
  text: run.marks.some(mark => mark.t === 'code') ? run.text : run.text.replace(punctuation, '$1'),
  marks: run.marks.filter(mark => mark.t !== 'link' || safeLink(mark.url))
    .map(mark => ({ type: markNames.get(mark.t), ...(mark.t === 'link' ? { attrs: { href: mark.url } } : {}) })),
}));

function tableCells(line) {
  const cells = [];
  let value = '';
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\' && line[i + 1] === '|') { value += '|'; i++; }
    else if (line[i] === '|') { cells.push(value.trim()); value = ''; }
    else value += line[i];
  }
  cells.push(value.trim());
  if (line.trimStart().startsWith('|')) cells.shift();
  if (line.trimEnd().endsWith('|') && cells.at(-1) === '') cells.pop();
  return cells;
}

const detailsOpen = /^ {0,3}<details(?:\s[^>]*)?>(.*)$/i;
const detailsClose = /^ {0,3}<\/details>\s*$/i;
const summaryOf = /^\s*<summary(?:\s[^>]*)?>(.*?)<\/summary>(.*)$/is;

/**
 * 地の文と、行の頭から始まる <details>…</details>（トグル）とに分ける。コードの柵の中は見ない。
 * 入れ子の <details> は外側の本文に残し、本文を読み直すときに読む
 */
function splitDetails(markdown) {
  const pieces = [];
  let plain = [];
  let fence = null;
  let toggle = null;
  for (const line of markdown.split('\n')) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim()) fence = null;
    } else if (marker && !(marker[1][0] === tick && marker[2].includes(tick))) fence = marker[1];
    else if (toggle && detailsClose.test(line) && !--toggle.depth) {
      pieces.push(toggle);
      toggle = null;
      continue;
    } else if (detailsOpen.test(line)) {
      if (toggle) toggle.depth++;
      else {
        pieces.push({ text: plain.join('\n') });
        plain = [];
        toggle = { depth: 1, open: line, lines: [detailsOpen.exec(line)[1]] };
        continue;
      }
    }
    (toggle ? toggle.lines : plain).push(line);
  }
  if (toggle) plain = [toggle.open, ...toggle.lines.slice(1)];
  pieces.push({ text: plain.join('\n') });
  return pieces;
}

export function parseMarkdown(markdown, resolve = () => null) {
  requireValue(isText(markdown), 'Invalid Markdown');
  function toggle(lines) {
    const source = lines.join('\n');
    const summary = summaryOf.exec(source);
    const blocks = parseMarkdown(summary ? summary[2] : source, resolve);
    return { type: 'pageToggle', content: [{ type: 'toggleTitle', content: summary ? inline(summary[1].trim()) : [] },
      ...(blocks.length ? blocks : [{ type: 'paragraph', content: [] }])] };
  }
  function convert(node) {
    const nested = () => node.children.flatMap(convert);
    switch (node.t) {
      case 'heading': return [{ type: 'heading', attrs: { level: node.level }, content: inline(node.text) }];
      case 'hr': return [{ type: 'horizontalRule' }];
      case 'para': {
        const value = node.rows.map(row => row.text).join('\n');
        const link = /^(!?)\[([^\]\n]*)\]\(<?([^<>)\s]+)>?\)$/.exec(value);
        if (link) {
          const [, image, label, url] = link;
          const resolved = resolve(url);
          if (resolved?.pageId && !image) return [{ type: 'childPage', attrs: { ...resolved, title: label } }];
          if ((image && safeLink(url) && !/^mailto:/i.test(url)) || resolved?.attachmentId) return [{ type: image ? 'image' : 'file',
            attrs: { ...(resolved ?? { url }), [image ? 'alt' : 'name']: label } }];
        }
        return [{ type: 'paragraph', content: inline(value) }];
      }
      case 'code': {
        const language = node.info.split(/\s+/)[0];
        return [{ type: language === 'mermaid' ? 'mermaid' : 'codeBlock', attrs: { language },
          content: [text(node.rows.map(row => row.text).join('\n'))] }];
      }
      case 'bq': {
        // GitHub の注記（> [!NOTE]）はコールアウト。印の行は落とす（コールアウトに種類は無い）
        const first = node.children[0];
        const marker = first?.t === 'para' && /^\[!([A-Za-z]+)\][ \t]*$/.test(first.rows[0]?.text ?? '');
        if (!marker) return [{ type: 'blockquote', content: nested() }];
        const rest = first.rows.slice(1);
        const content = [...(rest.length ? convert({ ...first, rows: rest }) : []), ...node.children.slice(1).flatMap(convert)];
        return [{ type: 'pageCallout', content: content.length ? content : [{ type: 'paragraph', content: [] }] }];
      }
      case 'item': {
        const content = nested();
        const first = content[0];
        const leading = first?.type === 'paragraph' && first.content[0];
        const checked = /^\[([ xX])\](?:\s+|$)/.exec(leading?.text ?? '');
        if (checked) {
          leading.text = leading.text.slice(checked[0].length);
          return [{ type: 'checklistItem', attrs: { checked: checked[1] !== ' ' }, content: first.content }, ...content.slice(1)];
        }
        return [{ type: 'listItem', content }];
      }
      case 'list': {
        const type = node.ordered ? 'orderedList' : 'bulletList';
        const attrs = node.ordered ? { start: node.startNum ?? 1 } : {};
        const blocks = [];
        let items = [];
        const flush = () => { if (items.length) blocks.push({ type, attrs, content: items }); items = []; };
        for (const child of nested()) {
          if (child.type === 'listItem') items.push(child);
          else { flush(); blocks.push(child); }
        }
        flush();
        return blocks;
      }
      case 'table': {
        const [header, separator, ...rows] = node.rows.map(row => tableCells(row.text));
        const align = header.map((_, i) => {
          const cell = separator[i] ?? '';
          return cell.startsWith(':') ? (cell.endsWith(':') ? 'center' : 'left') : (cell.endsWith(':') ? 'right' : null);
        });
        return [{ type: 'markdownTable', attrs: { header, align, rows: rows.map(row => header.map((_, i) => row[i] ?? '')) } }];
      }
      default: return nested();
    }
  }
  return splitDetails(markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n'))
    .flatMap(piece => piece.lines ? [toggle(piece.lines)] : convert(parseStructure(piece.text).root));
}

const reverseMarks = new Map([...markNames].map(([name, type]) => [type, name]));
function inlineMarkdown(nodes) {
  return serializeRuns(nodes.map(node => ({
    text: node.type === 'hardBreak' ? '  \n' : node.text ?? '',
    marks: (node.marks ?? []).flatMap(mark => {
      const t = reverseMarks.get(mark.type);
      return t ? [{ id: JSON.stringify(mark), t, d: t === 'strong' ? '**' : t === 'em' ? '*' : tick, url: mark.attrs?.href }] : [];
    }),
  })));
}

export function writeMarkdown(blocks, { pageLink = id => 'pleiad-page:' + id,
  attachmentLink = id => 'pleiad-attachment:' + id, renderDatabase, titleOf } = {}) {
  function render(node) {
    const { type, attrs = {}, content = [] } = node;
    const inline = () => inlineMarkdown(content);
    const nested = () => content.map(render).join('\n\n');
    switch (type) {
      case 'paragraph': return inline();
      case 'heading': return '#'.repeat(attrs.level ?? 1) + ' ' + inline();
      case 'checklistItem': return '- [' + (attrs.checked ? 'x' : ' ') + '] ' + inline();
      case 'horizontalRule': return '---';
      case 'codeBlock':
      case 'mermaid': {
        const body = content.map(child => child.text ?? '\n').join('');
        const longest = (body.match(new RegExp(tick + '+', 'g')) ?? []).reduce((length, run) => Math.max(length, run.length), 2);
        const fence = tick.repeat(longest + 1);
        const language = type === 'mermaid' ? 'mermaid' : (attrs.language ?? '').replace(/[\s\x60]/g, '');
        return fence + language + '\n' + body + '\n' + fence;
      }
      case 'blockquote': return nested().split('\n').map(line => '> ' + line).join('\n');
      // 読んだ形のまま appendMarkdown へ戻せるように、読み取りでも同じ書き方にする（parseMarkdown と対）
      case 'pageCallout': return ['[!NOTE]', ...nested().split('\n')].map(line => '> ' + line).join('\n');
      case 'pageToggle': {
        const [title, ...body] = content;
        return '<details>\n<summary>' + (title?.type === 'toggleTitle' ? render(title) : '') + '</summary>\n\n'
          + body.map(render).join('\n\n') + '\n\n</details>';
      }
      case 'bulletList':
      case 'orderedList': return content.map((item, i) => {
        const first = type === 'bulletList' ? '- ' : (i + (attrs.start ?? 1)) + '. ';
        return render(item).split('\n').map((line, j) => (j ? ' '.repeat(first.length) : first) + line).join('\n');
      }).join('\n');
      case 'childPage': return '[' + (titleOf?.(attrs.pageId) || attrs.title || attrs.pageId) + '](' + pageLink(attrs.pageId) + ')';
      case 'file':
      case 'image': return (type === 'image' ? '!' : '') + '[' + (attrs.alt || attrs.name || (attrs.attachmentId && titleOf?.(attrs.attachmentId)) || '') + ']('
        + (attrs.attachmentId ? attachmentLink(attrs.attachmentId) : attrs.url) + ')';
      case 'markdownTable': {
        const line = cells => '| ' + cells.map(cell => cell.replaceAll('|', '\\|').replace(/\r?\n/g, '<br>')).join(' | ') + ' |';
        const marks = new Map([[null, '---'], ['left', ':---'], ['center', ':---:'], ['right', '---:']]);
        return [line(attrs.header), line(attrs.align.map(a => marks.get(a))), ...attrs.rows.map(line)].join('\n');
      }
      case 'databaseView': {
        const table = renderDatabase?.(attrs);
        return table ? render(table) : '[' + (titleOf?.(attrs.databaseId) || 'Database view') + '](pleiad-database:' + attrs.databaseId + '/' + attrs.viewId + ')';
      }
      case 'toggleTitle': return inline();
      // ノートテイカー: 見出し・要約（ToDo はチェックリスト）・メモ・文字起こし（時刻と話し手）。節の名前は言語に寄せない
      case 'notetaker': {
        const plain = value => inlineMarkdown([{ type: 'text', text: String(value ?? '').replace(/\r?\n/g, ' ') }]);
        const name = key => speakerName(attrs.transcript, key);
        const parts = [attrs.title ? '**' + plain(attrs.title) + '**' : ''];
        for (const section of attrs.summary?.sections ?? []) {
          parts.push(section.items.map(item => (section.kind === 'todos' ? '- [' + (item.done ? 'x' : ' ') + '] ' : '- ')
            + plain(item.text) + (item.owner ? ' (@' + plain(name(item.owner)) + ')' : '')).join('\n'));
        }
        const memo = (attrs.memo ?? []).filter(row => row.text);
        if (memo.length) parts.push(memo.map(row => (row.checked === undefined ? '- ' : '- [' + (row.checked ? 'x' : ' ') + '] ') + plain(row.text)).join('\n'));
        const rows = attrs.transcript?.rows ?? [];
        if (rows.length) parts.push(rows.map(row => clock(row.at) + ' ' + plain(name(row.speaker)) + ': ' + plain(row.text)).join('  \n'));
        return parts.filter(Boolean).join('\n\n');
      }
      default: return nested();
    }
  }
  return blocks.map(render).join('\n\n') + (blocks.length ? '\n' : '');
}
