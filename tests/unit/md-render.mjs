import { renderMarkdown, renderMarkdownBlocks } from '../../web/md-render.mjs';
import { mermaidImage, renderMermaidDiagram } from '../../web/md-mermaid.mjs';
import { renderAssistantMarkdown } from '../../web/render.mjs';
import { t as translate } from '../../web/i18n.mjs';

export const name = 'md-render';
export const title = '会話とページの Markdown 共通表示、表と Mermaid の境界';

export default async function (t) {
  const source = [
    '# 見出し', '', '1. 番号', '   - 入れ子', '', '- [x] 確認済み', '- [ ] 未確認',
    '', '> 引用', '', '---', '', '@メンバー と [リンク](https://example.com)',
    '', '![画像](https://example.com/image.png)', '', '```sh', 'echo hello', '```', '',
    '| 左 | 右 |', '| :--- | ---: |', '| a\\|b | 100 |', '',
    '```mermaid', 'flowchart TD', 'A --> B', '```',
  ].join('\n');
  const html = renderMarkdown(source, { t: translate });
  t.ok('チャットとページは同じ HTML を返す', renderAssistantMarkdown(source) === html);
  t.ok('会話の分割表示も同じブロックを描く', renderMarkdownBlocks(source, { t: translate }).map(({ html }) => html).join('') === html);
  t.ok('共通描画に渡した翻訳関数だけで表示名が決まる',
    renderMarkdown(source, { t: () => '"独立"' }).includes('aria-label="&quot;独立&quot;"') &&
    renderAssistantMarkdown(source) === html);
  t.ok('値と配置を維持した横スクロール領域に、共通の表のクラス（元の表の見た目）を付ける',
    /class="table-wrap" tabindex="0" role="region" aria-label="[^"]+"><table>/.test(html) &&
    html.includes('a|b') && html.includes('text-align:right'));
  t.ok('閉じた Mermaid の囲みだけを図として準備し、原文も残す',
    html.includes('<md-mermaid>') && html.includes('A --&gt; B') &&
    !renderMarkdown('```mermaid\nflowchart TD\nA --> B').includes('md-mermaid') &&
    !renderMarkdown('    mermaid\n    A --> B').includes('md-mermaid'));
  t.ok('ソース内設定を描画前に拒否する',
    (await renderMermaidDiagram('---\nconfig: {}\n---', {})).reason === 'config');
  t.ok('ライブラリがないときは短い理由に切り替える',
    (await renderMermaidDiagram('flowchart TD\nA --> B', {})).reason === 'unavailable');
  t.ok('拡大図の SVG は画像データとして符号化し、表示寸法を拡大する',
    (() => {
      const { src, width, height } = mermaidImage({ svg: '<svg/>', width: 10, height: 20 }, 1.5);
      return src === 'data:image/svg+xml;charset=utf-8,%3Csvg%2F%3E' && width === 15 && height === 30;
    })());
}
